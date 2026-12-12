// Process-local capability. Secrets never leave this module's internal snapshot.
let cached;
function getPaymentRuntime() {
  if (cached) return cached;
  try {
    const production = process.env.ALIPAY_MODE === 'production';
    const config = production
      ? require('./alipay-production-config').loadProductionAlipayConfig()
      : require('./alipay-config').loadAlipayConfig();
    if (!config) throw new Error('Unavailable');
    const pinned = Object.freeze({ ...config });
    // The production adapter authenticates the original loader-issued capability.
    const client = production
      ? require('./alipay-production-client').createProductionAlipayClient(config)
      : require('./alipay-client').createAlipayClient(pinned);
    const service = production
      ? require('./production-payments').createProductionPayments(pinned, client)
      : require('./alipay-payments').createPayments(pinned, client);
    let momentConfig=null,moment=null;
    if(production) {
      // Invalid enabled configuration blocks only this independent capability.
      try { momentConfig=require('./moment-payment-config').loadMomentPaymentConfig();
        if(momentConfig)moment=require('./moment-payments').createMomentPayments(pinned,client);
      } catch { momentConfig=null;moment=null; }
    }
    cached = Object.freeze({ config:pinned, client, service, momentConfig, moment, capability:Object.freeze({ available:true, mode:pinned.mode, appId:pinned.appId }) });
  } catch {
    cached = Object.freeze({ capability:Object.freeze({ available:false, mode:null, appId:null }) });
  }
  return cached;
}
module.exports = { getPaymentRuntime };
