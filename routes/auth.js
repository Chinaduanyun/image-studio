const { sendJson, readJsonBody } = require('../lib/http-utils');
const { withDataStoreMutation } = require('../lib/store');
const { setSessionCookie, getBearerToken, clearSessionCookie } = require('../lib/auth');
const { allowedMutation } = require('../lib/auth-origin');
const service = require('../lib/auth-service');
const registration = require('../lib/registration-invitations');
async function handleAuth(req, res, pathname) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (pathname === '/api/auth/registration-invites' && req.method === 'GET') {
    const { status, ...response } = registration.list(req);
    return sendJson(res, status, response.error ? { error: { message: response.error } } : response);
  }
  const action = { '/api/auth/register': registration.register, '/api/auth/registration-invites': body => registration.create(req, body), '/api/auth/registration-invites/revoke': body => registration.revoke(req, body), '/api/auth/login': service.login, '/api/auth/redeem': service.redeem, '/api/auth/issue': body => service.issue(req, body), '/api/auth/change': body => service.change(req, body) }[pathname];
  if (!action && pathname !== '/api/auth/logout') return sendJson(res, 404, { error: { message: '不支持的认证接口。' } });
  if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
  if (!allowedMutation(req)) return sendJson(res, 403, { error: { message: '请求来源无效。' } });
  if (!service.rateLimit(req)) return sendJson(res, 429, { error: { message: '认证失败或暂不可用。' } });
  if (pathname === '/api/auth/logout') {
    const token = getBearerToken(req);
    await withDataStoreMutation(data => { delete data.sessions[token]; });
    clearSessionCookie(res, req);
    return sendJson(res, 200, { ok: true });
  }
  const body = await readJsonBody(req, 4096);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: { message: '请求无效。' } });
  if (['/api/auth/register', '/api/auth/registration-invites', '/api/auth/registration-invites/revoke'].includes(pathname)) {
    const keys = pathname === '/api/auth/register' ? ['token', 'email', 'password'] : pathname.endsWith('/revoke') ? ['id'] : ['password'];
    if (Object.keys(body).some(key => !keys.includes(key))) return sendJson(res, 400, { error: { message: '请求无效。' } });
  }
  const result = await action(body);
  if (result.error) return sendJson(res, result.status, { error: { message: result.error, ...(result.code ? { code: result.code } : {}) } });
  if (result.token) setSessionCookie(res, result.token, req);
  const { status, ...response } = result;
  sendJson(res, status, response);
}
module.exports = { handleAuth, handleLogin: (req, res) => handleAuth(req, res, '/api/auth/login'), handleLogout: (req, res) => handleAuth(req, res, '/api/auth/logout') };
