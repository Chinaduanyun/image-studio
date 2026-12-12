const { sendJson } = require('../lib/http-utils');
const { QUICK_BATCH_ENABLED } = require('../lib/constants');
const { maxActiveRequests } = require('../lib/task-workspace');
const {
  SIMPLE_PRICE_MAP,
  SIZE_RESOLUTION_MAP,
  OFFICIAL_PRICE_MAP,
  pricingConfig
} = require('../lib/pricing');

const progressConfig = Object.freeze({
  expectedDurationMs: 85000,
  softCapPercent: 90,
  hardCapPercent: 98,
  overtimeCurveSeconds: 45
});

function handlePublicConfig(req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: { message: 'Method Not Allowed' } });
    return;
  }

  sendJson(res, 200, {
    ...(process.env.APP_ORIGIN ? { appOrigin: require('../lib/auth-origin').appOrigin() } : {}),
    features: { quickBatchEnabled: QUICK_BATCH_ENABLED, hybridImages: process.env.IMAGE_PROVIDER_MODE === 'cpa', marketFallbackEnabled: Boolean(require('../lib/market-image').marketConfig()) },
    officialImages: require('../lib/openai-image-runtime').getOpenAIImageRuntime().capabilities,
    pricing: {
      version: pricingConfig.version,
      currencyRate: pricingConfig.currencyRate,
      markupMultiplier: pricingConfig.markupMultiplier,
      totalMultiplier: pricingConfig.totalMultiplier,
      billingPolicy: pricingConfig.billingPolicy,
      microsPerUnit: pricingConfig.microsPerUnit,
      modelProfiles: pricingConfig.modelProfiles,
      simplePriceMap: SIMPLE_PRICE_MAP,
      sizeResolutionMap: SIZE_RESOLUTION_MAP,
      officialPriceMap: OFFICIAL_PRICE_MAP,
      directFixedV2:require('../lib/openai-images-pricing').FORMAT_POLICY,
      directFixed: {
        version:require('../lib/openai-images-pricing').PRICING_VERSION,
        qualityCoefficients:require('../lib/openai-images-pricing').APPROVED_COEFFICIENTS,
        floors:require('../lib/openai-images-pricing').FLOORS_RMB_MICROS,
        grid:{low:16,medium:24,high:48},outputUsdMicrosPerToken:30,
        platformCoversInputAndMainModel:true
      }
    },
    limits: { maxActiveRequests: maxActiveRequests() },
    progress: progressConfig
  });
}

module.exports = {
  progressConfig,
  handlePublicConfig
};
