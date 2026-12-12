const { AlipaySdk } = require('alipay-sdk');
function createAlipayClient(config) {
  const sdk = new AlipaySdk({ appId: config.appId, privateKey: config.privateKey,
    alipayPublicKey: config.alipayPublicKey, gateway: config.gateway,
    signType: 'RSA2', timeout: 10000, camelcase: false });
  return {
    verify: params => sdk.checkNotifySignV2(params),
    page: order => sdk.pageExec('alipay.trade.page.pay', 'POST', {
      returnUrl: config.returnUrl,
      bizContent: { out_trade_no: order.id, total_amount: amount(order.amountFen),
        subject: '沙箱测试，不产生真实资金', product_code: 'FAST_INSTANT_TRADE_PAY', timeout_express: '15m' }
    }),
    exec: (method, bizContent) => sdk.exec(method, { bizContent }, { validateSign: true })
  };
}
function amount(fen) { return `${Math.floor(fen / 100)}.${String(fen % 100).padStart(2, '0')}`; }
function parseFen(value) {
  if (typeof value !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const fen = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(fen) ? fen : null;
}
module.exports = { createAlipayClient, amount, parseFen };
