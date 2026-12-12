const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./constants');
const GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';

// No production branch: existing email-only login is not payment identity verification.
function loadAlipayConfig(env = process.env) {
  if (env.ALIPAY_MODE !== 'sandbox') return null;
  try {
    const file = path.join(ROOT, '.alipay-sandbox.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || (process.getuid && stat.uid !== process.getuid())) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const app = data.appIds?.[0];
    if (!app || typeof app.appPublicKey !== 'string' || !app.appPublicKey) return null;
    const sellerId = data.sandboxAccounts?.partner?.userId;
    if (app.pid !== undefined && app.pid !== null && app.pid !== sellerId) return null;
    const value = { ...app, sellerId };
    for (const key of ['appId', 'appPrivatePkcsKey', 'alipayPublicKey', 'sellerId']) {
      if (typeof value[key] !== 'string' || !value[key] || value[key].trim() !== value[key]) return null;
    }
    if (!/^\d+$/.test(value.appId) || !/^\d+$/.test(value.sellerId)) return null;
    if (![value.appPrivatePkcsKey, value.alipayPublicKey].every(key => /^[A-Za-z0-9+/=]+$/.test(key))) return null;
    const origin = new URL(env.ALIPAY_LOCAL_ORIGIN || '');
    if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(origin.hostname) || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) return null;
    return { mode: 'sandbox', appId: value.appId, privateKey: value.appPrivatePkcsKey,
      alipayPublicKey: value.alipayPublicKey, sellerId: value.sellerId, gateway: GATEWAY,
      returnUrl: `${origin.origin}/payments/return` };
  } catch { return null; }
}
module.exports = { loadAlipayConfig, GATEWAY };
