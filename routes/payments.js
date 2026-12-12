const { getPaymentRuntime } = require('../lib/payment-runtime');
const { requireSession } = require('../lib/auth');
const { loadDataStore, getDataStoreReadiness } = require('../lib/store');
const { send, sendJson, readJsonBody, readRequestBody } = require('../lib/http-utils');
const notifyUrl = '/api/payments/notify';
function parseNotification(buffer) {
  const params = Object.create(null);
  for (const [key, value] of new URLSearchParams(buffer.toString('utf8'))) {
    if (!key || key.length > 100 || value.length > 8192 || Object.hasOwn(params, key) || Object.keys(params).length >= 64) throw new Error('Invalid notification');
    params[key] = value;
  }
  return params;
}
async function handlePayments(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/payments' && !requireSession(req, loadDataStore()).ok) {
    send(res, 200, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>请先登录 · 账户充值</title><link rel="stylesheet" href="/app/payment-styles.css"><body class="payment-page"><main class="payment-shell"><h1>请先登录测试工作台</h1><p>充值页面需要网站登录状态。请先返回工作台登录，再点击余额旁的“充值”。</p><p>付款结果由服务端确认，请勿相信回跳参数。</p><a href="/">前往工作台登录</a></main></body></html>', 'text/html; charset=utf-8');
    return;
  }
  // A browser return is navigation only; never use its fields to credit or settle an order.
  if (req.method === 'GET' && pathname === '/payments/return') {
    const site = getPaymentRuntime().config?.siteOrigin;
    send(res, 303, '', 'text/plain; charset=utf-8', { Location: site ? `${site}/` : '/', 'Referrer-Policy': 'no-referrer' }); return;
  }
  const runtime = getPaymentRuntime();
  const { config, service: payments } = runtime;
  const production = runtime.capability.mode === 'production';
  if (!config) { sendJson(res, 503, { error: { message: '沙箱充值未配置。生产支付未开放。' } }); return; }
  const authNow = () => requireSession(req, loadDataStore());
  // 支付宝异步通知入口：本地沙箱未传 notify_url，收到通知时仍须验签并持久化后才确认。
  if (pathname === notifyUrl) {
    try {
      if (req.method !== 'POST' || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('Invalid request');
      const params=parseNotification(await readRequestBody(req, 32768));
      if(production && /^mf[a-f0-9]{32}$/.test(params.out_trade_no||'')) {
        if(!runtime.moment)throw new Error('Moment payments unavailable');
        await runtime.moment.notify(params);
      } else await payments.notify(params);
      send(res, 200, 'success');
    } catch (error) {
      if (error.code === 'STORE_COMMIT_UNCERTAIN' || !getDataStoreReadiness().ready) throw error;
      send(res, 200, 'fail');
    }
    return;
  }
  try {
    if (pathname !== notifyUrl && !authNow().ok) { const a = authNow(); sendJson(res, a.status, { error:{ message:a.error } }); return; }
    if (production && /\/(refund|refund-query)$/.test(pathname)) { sendJson(res, 403, { error:{ message:'生产支付不支持退款。' } }); return; }
    if (pathname === '/payments' && req.method === 'GET') {
      payments.list(req); // Do not render account UI for an unauthenticated request.
      let page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>充值（沙箱）</title><link rel="stylesheet" href="/app/payment-styles.css"><body class="payment-page"><main class="payment-shell"><header class="payment-header"><div class="payment-title"><a href="/">← 返回工作台</a><h1>账户充值</h1><span class="sandbox-label">沙箱测试</span></div><div class="payment-account"><span>沙箱测试余额</span><strong id="sandboxBalance" class="payment-balance">—</strong></div></header><p>沙箱测试，不产生真实资金</p><div class="payment-grid"><section class="payment-panel"><h2>选择充值金额</h2><div class="amounts" role="group" aria-label="充值金额"><button data-tier="small" aria-pressed="true">¥10</button><button data-tier="twenty" aria-pressed="false">¥20</button><button data-tier="medium" aria-pressed="false">¥30</button><div class="amount-custom"><button data-tier="custom" aria-pressed="false" aria-controls="customAmountLabel">其他金额</button><label id="customAmountLabel" hidden><span>¥</span><input id="customAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="输入金额" aria-label="其他充值金额（元）" aria-describedby="amountHint"></label></div></div><p id="amountHint">其他金额 ¥0.01–1,000，最多两位小数</p><div class="payment-summary"><span>本次测试支付</span><strong id="total">¥10.00</strong></div><button id="create">支付宝测试支付 ¥10.00</button><p>仅使用沙箱账号，不扣真实资金</p><p id="status" role="status" aria-live="polite"></p></section></div><section class="payment-panel payment-records"><div class="orders-heading"><h2>充值记录</h2><button id="refresh">刷新本人订单</button></div><div id="orders"></div></section><script src="/app/payments.js"></script></main></body></html>';
      const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      page = page.replace('<body ', `<body data-payment-mode="${escape(config.mode)}" data-payment-app-id="${escape(config.appId)}" `);
      if (production) page = page
        .replace('充值（沙箱）', '账户充值')
        .replace('<span class="sandbox-label">沙箱测试</span>', '')
        .replace('<p>沙箱测试，不产生真实资金</p>', '')
        .replace('沙箱测试余额', '账户余额')
        .replace('本次测试支付', '本次充值')
        .replace('支付宝测试支付', '充值')
        .replace('<p>仅使用沙箱账号，不扣真实资金</p>', '')
        .replace('<p>测试余额不能用于图片生成，与真实余额分开。</p>', '')
        .replace('<hr><p>付款状态由服务端确认，不以页面跳转为准。</p>', '')
        .replace('<p>仅管理员本人订单支持全额测试退款；未知退款保持冻结，至少10秒后查询。</p>', '');
      send(res, 200, page, 'text/html; charset=utf-8'); return;
    }
    if (req.method === 'GET' && pathname === '/api/payments') {
      if (!production) { sendJson(res, 200, { ...payments.list(req), mode:config.mode, appId:config.appId }); return; }
      const orders = payments.list(req).slice(-20).reverse().map(o => ({ ...o, credited:o.status === 'paid' }));
      const a = authNow(); if (!a.ok) { sendJson(res,a.status,{error:{message:a.error}}); return; }
      sendJson(res,200,{mode:config.mode,appId:config.appId,isAdmin:a.user.isAdmin === true,balanceMicros:a.user.balanceMicros,orders}); return;
    }
    if (req.method !== 'POST') { sendJson(res, 405, { error: { message: '方法不支持。' } }); return; }
    // Same-origin protection in addition to existing HttpOnly/SameSite session cookie.
    const siteOrigin = config.siteOrigin ?? new URL(config.returnUrl).origin;
    if (req.headers.origin !== siteOrigin) throw new Error('Origin rejected');
    const body = await readJsonBody(req, 2048);
    if (pathname === '/api/payments') {
      let amount = body.amount;
      if (production && body.tier === 'custom') {
        if (typeof amount !== 'string' || !/^[\x09-\x0d ]*\d+(?:\.\d{1,2})?[\x09-\x0d ]*$/.test(amount)) throw new Error('Invalid amount');
        const [whole, fraction = ''] = amount.replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,'').split('.');
        amount = `${whole}.${fraction.padEnd(2,'0')}`;
      }
      const result = await payments.create(req, body.tier, body.key, amount);
      if (!production) { sendJson(res, 200, result); return; }
      const a = authNow(), raw = loadDataStore().productionPayments?.orders[result.id];
      if (!a.ok) { sendJson(res,a.status,{error:{message:a.error}}); return; }
      if (!raw || raw.account !== a.email || raw.mode !== config.mode || raw.appId !== config.appId || raw.sellerId !== config.sellerId) throw new Error('Context rejected');
      if (raw.status !== 'pending' || raw.credited || Date.parse(raw.expiresAt) - Date.now() < 60000) {
        sendJson(res,400,{order:result,error:{code:raw.status === 'pending' ? 'PAYMENT_INTENT_EXPIRED' : 'PAYMENT_INTENT_TERMINAL',message:'旧订单已结束，请点击再次充值创建新订单。'}}); return;
      }
      const html = await runtime.client.page(Object.freeze(structuredClone(raw)));
      const latest = authNow();
      if (!latest.ok || latest.email !== a.email || latest.token !== a.token) { sendJson(res,latest.status || 403,{error:{message:'登录已失效。'}}); return; }
      sendJson(res,200,{order:result,html}); return;
    }
    const match = pathname.match(/^\/api\/payments\/([A-Za-z0-9]+)\/(query|close|refund|refund-query)$/);
    if (!match) { sendJson(res, 404, {}); return; }
    const [, id, action] = match;
    const result = action.startsWith('refund') ? await payments.refund(req, id, action === 'refund-query') : await payments[action](req, id, production && action === 'close' ? body : undefined);
    sendJson(res, 200, result);
  } catch (error) {
    if (error.code === 'STORE_COMMIT_UNCERTAIN' || !getDataStoreReadiness().ready) throw error;
    if (production) {
      const auth = authNow();
      if (!auth.ok) { sendJson(res, auth.status, { error:{ message:auth.error } }); return; }
    }
    sendJson(res, 400, { error: { message: '支付请求未完成，请重新登录或稍后查询。未知退款保持冻结。' } });
  }
}
module.exports = { handlePayments, parseNotification };
