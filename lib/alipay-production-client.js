const { AlipaySdk } = require('alipay-sdk');
const { isProductionAlipayConfig } = require('./alipay-production-config');
function reject() { throw new Error('Production payment adapter rejected'); }
function record(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function orderId(id) { return typeof id === 'string' && /^pr[a-f0-9]{32}$/.test(id); }
// Absolute expiry uses conventional China/Alipay UTC+08 interpretation, not host TZ.
function timestamp(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0,19).replace('T',' '); }
function createProductionAlipayClient(config, { Sdk = AlipaySdk, clock = Date.now } = {}) {
  if (!isProductionAlipayConfig(config)) reject();
  const binding = Object.freeze({ mode:config.mode, appId:config.appId, sellerId:config.sellerId });
  const bound = b => record(b) && Object.keys(binding).every(k => b[k] === binding[k]);
  let sdk;
  try { sdk = new Sdk({ appId:config.appId, privateKey:config.privateKey, alipayPublicKey:config.alipayPublicKey, gateway:config.gateway, keyType:config.keyType, signType:'RSA2', timeout:10000, camelcase:false }); } catch { reject(); }
  return Object.freeze({
    binding,
    async exec(method, biz, requestedBinding) {
      try {
        if (!bound(requestedBinding) || !['alipay.trade.query','alipay.trade.close'].includes(method) || !record(biz) || Object.keys(biz).length !== 1 || !Object.hasOwn(biz,'out_trade_no') || !(orderId(biz.out_trade_no) || (method === 'alipay.trade.query' && /^mf[a-f0-9]{32}$/.test(biz.out_trade_no)))) reject();
        const response = await sdk.exec(method, { bizContent:{ out_trade_no:biz.out_trade_no }, timestamp:timestamp(clock()) }, { validateSign:true });
        if (!record(response)) reject();
        return Object.freeze({ verified:true, binding, response });
      } catch { reject(); }
    },
    async verify(params) {
      try {
        if (!record(params) || params.app_id !== binding.appId || params.seller_id !== binding.sellerId || params.sign_type !== 'RSA2' || typeof params.sign !== 'string' || !params.sign) return false;
        return (await sdk.checkNotifySignV2(structuredClone(params))) === true;
      } catch { return false; }
    },
    momentPage(order) {
      try {
        const { POLICY } = require('./moment-payment-schema');
        if (!record(order) || !Object.isFrozen(order) || order.appId !== binding.appId || order.sellerId !== binding.sellerId || !/^mf[a-f0-9]{32}$/.test(order.id) || Object.keys(POLICY).some(k => order[k] !== POLICY[k]) || order.status !== 'pending' || Date.parse(order.expiresAt)-clock()<60000) reject();
        // Official SDK GET capability gives signed fields without parsing/executing HTML.
        const signed = new URL(sdk.pageExec('alipay.trade.page.pay','GET',{
          notifyUrl:config.notifyUrl,returnUrl:config.returnUrl,timestamp:timestamp(clock()),
          bizContent:{out_trade_no:order.id,total_amount:'0.01',subject:'Moment Film real one-fen payment test',product_code:'FAST_INSTANT_TRADE_PAY',time_expire:timestamp(Date.parse(order.expiresAt))}
        }));
        if (signed.origin !== 'https://openapi.alipay.com' || signed.pathname !== '/gateway.do' || signed.hash) reject();
        const fields=Object.create(null);
        for(const [k,v] of signed.searchParams){if(Object.hasOwn(fields,k)||!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)||v.length>16384)reject();fields[k]=v;}
        if(fields.method!=='alipay.trade.page.pay'||fields.app_id!==binding.appId||fields.sign_type!=='RSA2'||!fields.sign)reject();
        return {action:'https://openapi.alipay.com/gateway.do',fields};
      } catch { reject(); }
    },
    page(order) {
      try {
        const now = clock(), expiry = Date.parse(order?.expiresAt), created = Date.parse(order?.createdAt);
        if (!record(order) || !Object.isFrozen(order) || !bound(order) || !orderId(order.id) || !Number.isSafeInteger(order.amountFen) || order.amountFen < 1 || order.amountFen > 100000 || order.creditMicros !== order.amountFen * 10000 || order.creditPolicyVersion !== 1 || order.status !== 'pending' || order.credited !== false || typeof order.account !== 'string' || !order.account || typeof order.key !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(order.key) || !Number.isFinite(now) || !Number.isFinite(created) || !Number.isFinite(expiry) || expiry < created || Math.floor(expiry/1000)*1000 - now < 60000 || expiry - now > 15*86400000) reject();
        const html = sdk.pageExec('alipay.trade.page.pay', 'POST', {
          notifyUrl:config.notifyUrl, returnUrl:config.returnUrl, timestamp:timestamp(now),
          bizContent:{ out_trade_no:order.id, total_amount:(order.amountFen/100).toFixed(2), subject:'Image Studio 账户充值', product_code:'FAST_INSTANT_TRADE_PAY', time_expire:timestamp(Math.floor(expiry/1000)*1000) }
        });
        if (typeof html !== 'string' || !html) reject();
        return html;
      } catch { reject(); }
    }
  });
}
module.exports = { createProductionAlipayClient };
