const http = require('node:http');
const { HOST, PORT, API_PREFIX, BACKGROUND_REFRESH_INTERVAL_MS } = require('./lib/constants');
const { sendJson, attachResponseErrorHandler, readJsonBody } = require('./lib/http-utils');
const { initializeDataStore, withDataStoreMutation } = require('./lib/store');
const { markStaleSubmittingUnknown } = require('./lib/spend-logs');
const { sanitizeErrorMessage } = require('./lib/api-market-client');
const { refreshPendingLogsInBackground } = require('./lib/background-refresh');
const { handleAuth } = require('./routes/auth');
const { handleMe } = require('./routes/me');
const { handleAdmin } = require('./routes/admin');
const { proxyApiMarket } = require('./routes/api-market');
const { handleStoredImage } = require('./routes/stored-images');
const { handlePublicConfig } = require('./routes/public-config');
const { serveStatic } = require('./routes/static');

const admittedOperations = new Set();
function unavailable(res) {
  sendJson(res, 503, { error: { message: 'Store unavailable; operator recovery required.' } });
}
function routeError(res, error, kind) {
  if (error?.code === 'STORE_COMMIT_UNCERTAIN' || !require('./lib/store').getDataStoreReadiness().ready) return unavailable(res);
  const syntax = error instanceof SyntaxError;
  const status = syntax ? 400 : kind === 'provider' ? 502 : kind === 'payment' ? 503 : 500;
  const message = syntax ? '请求 JSON 格式无效。' : kind === 'provider' ? sanitizeErrorMessage(error) : kind === 'payment' ? '支付暂不可用。' : error.message || '请求失败。';
  sendJson(res, status, { error: { message } });
}
async function dispatch(req, res) {
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); }
  catch { return sendJson(res, 400, { error: { message: '请求地址无效。' } }); }
  if (require('./routes/moment-payments').paths.includes(url.pathname)) {
    try { return await require('./routes/moment-payments').handleMomentPayments(req,res,url); }
    catch(error) { return routeError(res,error,'payment'); }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && url.pathname.startsWith('/api/') && url.pathname !== '/api/payments/notify') {
    try {
      if (!require('./lib/auth-origin').allowedMutation(req)) return sendJson(res, 403, { error: { message: '请求来源无效。' } });
    } catch { return sendJson(res, 503, { error: { message: '服务配置不可用。' } }); }
  }
  let kind = 'normal';
  try {
    if (url.pathname === '/payments' || url.pathname === '/payments/return' || url.pathname === '/api/payments' || url.pathname.startsWith('/api/payments/')) {
      kind = 'payment'; return await require('./routes/payments').handlePayments(req, res, url.pathname);
    }
    if (url.pathname === '/api/public-config') return handlePublicConfig(req, res);
    if (url.pathname === '/api/image-quotes') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
      const auth = require('./lib/auth').requireSession(req, require('./lib/store').loadDataStore());
      if (!auth.ok) return require('./lib/auth').sendAuthError(res, auth);
      const raw = await readJsonBody(req, 128 * 1024);
      return require('./routes/openai-images').handleImageQuotes(req, res, raw);
    }
    if (url.pathname === '/api/image-inputs' || url.pathname.startsWith('/api/image-inputs/')) return await require('./routes/direct-uploads').handleDirectUpload(req,res,url.pathname);
    if (url.pathname.startsWith('/api/stored-images/')) return await handleStoredImage(req, res, url.pathname);
    if (url.pathname.startsWith('/api/auth/')) return await handleAuth(req, res, url.pathname);
    if (url.pathname === '/api/me' || url.pathname === '/api/me/tasks' || url.pathname === '/api/me/logs' || url.pathname.startsWith('/api/me/logs/')) return await handleMe(req, res, url.pathname, url);
    if (url.pathname.startsWith('/api/admin/')) return await handleAdmin(req, res, url.pathname, url);
    if (url.pathname.startsWith(API_PREFIX)) { kind = 'provider'; return await proxyApiMarket(req, res, url.pathname); }
    return serveStatic(req, res, url.pathname);
  } catch (error) { routeError(res, error, kind); }
}
const server = http.createServer((req, res) => {
  attachResponseErrorHandler(res);
  if (shuttingDown || !require('./lib/store').getDataStoreReadiness().ready) return unavailable(res);
  // Socket close is not completion: a disconnected submission still owns work.
  const operation = dispatch(req, res);
  admittedOperations.add(operation);
  operation.finally(() => admittedOperations.delete(operation)).catch(() => {});
});

let backgroundRefreshTimer = null;
let paymentReconciler;
let momentPaymentRecovery;

let releaseStoreLock;
async function startServer() {
  require('./lib/auth-origin').appOrigin();
  releaseStoreLock = require('./lib/store-lock').acquireStoreLock(require('./lib/store').getDataDir());
  process.once('exit', () => releaseStoreLock?.());
  await initializeDataStore();
  await withDataStoreMutation((data) => markStaleSubmittingUnknown(data, Date.now(), 0, true));
  // Only the local state classification gates listen: recoverTasks(true) runs the
  // disk-only classification (spool cleanup, never-submitted refunds, unknown
  // submissions) first. The network half (upstream polling, spool archival) is kicked
  // off after listen instead, so a 180s upstream query can never block the site.
  const runner = require('./lib/image-task-runner');
  await runner.recoverTasks(true, { network: false });
  await require('./lib/openai-image-runtime').getOpenAIImageRuntime().runner.recoverLocal();
  if (shuttingDown) return;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      server.off('error', reject);
      if (!shuttingDown) {
        console.log(`Local server listening at http://${HOST}:${PORT}`);
        paymentReconciler = require('./lib/payment-reconciler').startPaymentReconciler(require('./lib/payment-runtime').getPaymentRuntime(), { onFatal: () => { console.error('Payment reconciliation stopped: store unavailable.'); } });
        momentPaymentRecovery = require('./lib/moment-payment-recovery').startMomentPaymentRecovery(require('./lib/payment-runtime').getPaymentRuntime());
        startupRecovery = runner.recoverTasks(false).catch(() => {});
        backgroundRefreshTimer = setInterval(refreshPendingLogsInBackground, BACKGROUND_REFRESH_INTERVAL_MS);
        backgroundRefreshTimer.unref?.();
        refreshPendingLogsInBackground();
      }
      resolve();
    });
  });
}

let startupRecovery = Promise.resolve();
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(backgroundRefreshTimer);
  paymentReconciler?.stop();
  momentPaymentRecovery?.stop();
  require('./lib/openai-image-runtime').getOpenAIImageRuntime().runner.stopScheduling();
  // Stop scheduling immediately and again after complete startup coordination.
  const backgroundStopped = require('./lib/background-refresh').stopBackgroundRefresh();
  try {
    await startup;
    clearInterval(backgroundRefreshTimer);
    paymentReconciler?.stop();
    momentPaymentRecovery?.stop();
    await momentPaymentRecovery?.drain();
    await paymentReconciler?.drain();
    const closed = server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
    await Promise.all([closed, backgroundStopped, require('./lib/background-refresh').stopBackgroundRefresh(), startupRecovery]);
    while (admittedOperations.size) await Promise.allSettled([...admittedOperations]);
    await require('./lib/image-task-runner').drainActiveTasks();
    await require('./lib/openai-image-runtime').getOpenAIImageRuntime().runner.drain();
    await require('./lib/store').drainDataStoreMutations();
    releaseStoreLock?.();
    process.exit(0);
  } catch {
    releaseStoreLock?.();
    process.exit(1);
  }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const startup = startServer();
startup.catch((error) => {
  console.error(`Server initialization failed: ${error.message}`);
  process.exitCode = 1;
});
