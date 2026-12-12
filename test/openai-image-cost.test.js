const test = require('node:test');
const assert = require('node:assert/strict');
const { MODEL_IDS, validateDimensions, estimateOutputCost, calculateStandardUsageCost } = require('../lib/openai-image-cost');

test('2.5 output estimate matches official calculator vectors without using the GPT Image 2 table', () => {
  const vectors = [
    ['low',1024,1024,196], ['medium',1024,1024,439], ['high',1024,1024,1756],
    ['xhigh',1024,1024,3122], ['max',1024,1024,7024],
    ['low',2048,2048,397], ['low',2880,2880,659],
    ['low',1536,1024,158], ['low',1024,1536,158],
    // 16 * 1040 / 2560 = 6.5: nearest-even short grid is 6, not Math.round's 7.
    ['low',2560,1040,112]
  ];
  for (const model of MODEL_IDS.filter(id=>id.startsWith('gpt-image-2.5-'))) for (const [quality,width,height,expected] of vectors) {
    const estimate=estimateOutputCost({model,quality,width,height});
    assert.equal(estimate.outputTokensPerImage,expected,`${model}/${quality}/${width}x${height}`);
    assert.equal(estimate.outputCostUsdMicros,expected*30);
    assert.equal(estimate.includesInputCosts,false);
    assert.equal(estimate.isGuaranteedChargeBound,false);
    assert.ok(Object.isFrozen(estimate));
  }
  const batch=estimateOutputCost({model:MODEL_IDS[0],quality:'low',width:1024,height:1024,n:4});
  assert.equal(batch.imageOutputTokens,784);assert.equal(batch.outputCostUsdMicros,23520);
  assert.equal(estimateOutputCost({model:MODEL_IDS[0],quality:'low',width:2880,height:2880}).experimental,true);
});

test('cost estimates reject unsupported models, auto, invalid dimensions and unsafe application counts', () => {
  const valid={model:MODEL_IDS[0],quality:'low',width:1024,height:1024};
  for (const overrides of [{model:'gpt-image-2'},{model:'__proto__'},{quality:'auto'},{quality:'constructor'},
    {width:'1024'},{width:1025},{width:0},{width:4096},{width:640,height:640},{width:3840,height:1024},
    {width:3840,height:3840},{width:NaN},{height:Infinity},{n:0},{n:5},{n:1.5},{n:'1'}]) {
    assert.throws(()=>estimateOutputCost({...valid,...overrides}));
  }
  assert.equal(validateDimensions(1280,512),655360);
  assert.equal(validateDimensions(3840,2160),8294400);
  assert.throws(()=>estimateOutputCost());
});

test('standard usage cost includes measured text and reference inputs without assuming cache discounts', () => {
  const cost=calculateStandardUsageCost({textInputTokens:1000,imageInputTokens:2000,imageOutputTokens:3000});
  assert.equal(cost.textCostUsdMicros,5000);assert.equal(cost.imageInputCostUsdMicros,16000);
  assert.equal(cost.imageOutputCostUsdMicros,90000);assert.equal(cost.providerCostUsdMicros,111000);
  assert.ok(Object.isFrozen(cost));
  assert.equal(calculateStandardUsageCost({textInputTokens:0,imageInputTokens:0,imageOutputTokens:0}).providerCostUsdMicros,0);
  for (const bad of [undefined,{}, {textInputTokens:0,imageInputTokens:0},
    {textInputTokens:-1,imageInputTokens:0,imageOutputTokens:0},
    {textInputTokens:'1',imageInputTokens:0,imageOutputTokens:0},
    {textInputTokens:Number.MAX_SAFE_INTEGER,imageInputTokens:0,imageOutputTokens:0}]) {
    assert.throws(()=>calculateStandardUsageCost(bad));
  }
});
