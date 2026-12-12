// Cost primitives only: these values are NOT a customer quote or an admission bound.
// Sources verified 2026-10-31:
// https://developers.openai.com/api/docs/guides/image-generation
// Its public GPT Image token calculator uses 16/24/48/64/96 grid lengths for 2.5.
// https://developers.openai.com/api/docs/models/gpt-image-2.5-flare
// https://developers.openai.com/api/docs/models/gpt-image-2.5-sunburst
const MODEL_IDS = Object.freeze([
  'gpt-image-2.5-flare', 'gpt-image-2.5-flare-2026-09-08',
  'gpt-image-2.5-sunburst', 'gpt-image-2.5-sunburst-2026-09-08',
  'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'
]);
const QUALITY_GRIDS = Object.freeze({ low:16, medium:24, high:48, xhigh:64, max:96 });
// USD per million tokens. Direct Images API does not receive cached-input pricing.
const STANDARD_RATES = Object.freeze({ textInput:5, imageInput:8, imageOutput:30 });
const COST_SOURCE_VERSION = 'openai-image-2.5-standard-2026-10-31';
function reject() { throw new Error('Invalid OpenAI image cost parameters'); }
function integer(value, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) reject();
  return value;
}
function safeNumber(value) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) reject();
  return Number(value);
}
function validateModel(model) { if (!MODEL_IDS.includes(model)) reject(); }
function validateDimensions(width, height) {
  integer(width, 1); integer(height, 1);
  if (width > 3840 || height > 3840 || width % 16 || height % 16) reject();
  const pixels = width * height;
  if (pixels < 655360 || pixels > 8294400 || Math.max(width,height) > 3 * Math.min(width,height)) reject();
  return pixels;
}
function roundRatioToEven(numerator, denominator) {
  const quotient = numerator / denominator, remainder = numerator % denominator;
  const twice = remainder * 2n;
  return twice > denominator || (twice === denominator && quotient % 2n === 1n) ? quotient + 1n : quotient;
}
function estimateOutputCost({ model, quality, width, height, n = 1 } = {}) {
  validateModel(model);
  if (!Object.hasOwn(QUALITY_GRIDS, quality)) reject(); // auto has no fixed estimate.
  const pixels = validateDimensions(width,height);
  integer(n,1); if (n > 4) reject(); // Existing application limit, not the upstream limit.
  const longGrid = BigInt(QUALITY_GRIDS[quality]);
  const shortGrid = roundRatioToEven(longGrid * BigInt(Math.min(width,height)), BigInt(Math.max(width,height)));
  const numerator = longGrid * shortGrid * BigInt(2000000 + pixels);
  const base = (numerator + 3999999n) / 4000000n;
  const factor = model.startsWith('gpt-image-2.6-') ? ({low:42n,medium:33n}[quality] || 10n) : 10n;
  const outputTokensPerImage = safeNumber((base * factor + 5n) / 10n);
  const imageOutputTokens = safeNumber(BigInt(outputTokensPerImage) * BigInt(n));
  return Object.freeze({ sourceVersion:model.startsWith('gpt-image-2.6-') ? 'openai-image-2.6-standard-2026-11-05' : COST_SOURCE_VERSION, model, quality, width, height, n,
    experimental:pixels > 3686400, outputTokensPerImage, imageOutputTokens,
    outputCostUsdMicros:safeNumber(BigInt(imageOutputTokens) * BigInt(STANDARD_RATES.imageOutput)),
    includesInputCosts:false, isGuaranteedChargeBound:false });
}
// Accept explicit, separately measured token counts; do not guess missing API usage.
// One token at $X / million tokens costs exactly X micro-USD for these integer rates.
function calculateStandardUsageCost({ textInputTokens, imageInputTokens, imageOutputTokens } = {}) {
  integer(textInputTokens); integer(imageInputTokens); integer(imageOutputTokens);
  const textCostUsdMicros = safeNumber(BigInt(textInputTokens) * BigInt(STANDARD_RATES.textInput));
  const imageInputCostUsdMicros = safeNumber(BigInt(imageInputTokens) * BigInt(STANDARD_RATES.imageInput));
  const imageOutputCostUsdMicros = safeNumber(BigInt(imageOutputTokens) * BigInt(STANDARD_RATES.imageOutput));
  const providerCostUsdMicros = safeNumber(BigInt(textCostUsdMicros) + BigInt(imageInputCostUsdMicros) + BigInt(imageOutputCostUsdMicros));
  return Object.freeze({ sourceVersion:COST_SOURCE_VERSION, textInputTokens, imageInputTokens, imageOutputTokens,
    textCostUsdMicros, imageInputCostUsdMicros, imageOutputCostUsdMicros, providerCostUsdMicros });
}
module.exports = { MODEL_IDS, QUALITY_GRIDS, STANDARD_RATES, COST_SOURCE_VERSION, validateDimensions, estimateOutputCost, calculateStandardUsageCost };
