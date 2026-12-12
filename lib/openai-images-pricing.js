const cost = require('./openai-image-cost');
// Application batches retain the immutable single-image financial snapshot.
function quoteDirectImageBatch(options={}) {
  const requestedCount=options.n ?? 1;
  if(!Number.isSafeInteger(requestedCount)||requestedCount<1||requestedCount>4)return {ok:false,code:'invalid_batch_count'};
  const unit=quoteDirectImages({...options,n:1});
  if(!unit.ok)return unit;
  const totalMicros=unit.totalMicros*requestedCount;
  if(!Number.isSafeInteger(totalMicros))return {ok:false,code:'invalid_batch_total'};
  return {ok:true,requestedCount,n:requestedCount,mode:'fixed',isFixedPrice:true,unitMicros:unit.totalMicros,totalMicros,pricingVersion:unit.pricingVersion,unit};
}
const APPROVED_COEFFICIENTS = Object.freeze({ low:10.5, medium:12, high:13.5 });
const FLOORS_RMB_MICROS = Object.freeze({ '1k':300000, '2k':550000, '4k':850000 });
const PRICING_VERSION = 'openai-direct-fixed-output-v1';
function getQualityPricingReadiness(quality) {
  return Object.freeze({ quality, ready:Object.hasOwn(APPROVED_COEFFICIENTS,quality), code:Object.hasOwn(APPROVED_COEFFICIENTS,quality) ? null : 'quality_policy_unavailable' });
}
// Website fixed selling price. The owner covers ALL input/mainline cost variance;
// this is deliberately not advertised as measured or bounded procurement cost.
function quoteLegacyDirectImages(options={}) {
  try {
    const {quality,resolution,n=1}=options;
    if(!Object.hasOwn(APPROVED_COEFFICIENTS,quality) || !Object.hasOwn(FLOORS_RMB_MICROS,resolution) || n!==1)throw new Error();
    const estimate=cost.estimateOutputCost(options);
    const coefficientTenths=Math.round(APPROVED_COEFFICIENTS[quality]*10);
    const converted=(BigInt(estimate.outputCostUsdMicros)*BigInt(coefficientTenths)+5n)/10n;
    const unitMicros=Math.max(Number(converted),FLOORS_RMB_MICROS[resolution]);
    if(!Number.isSafeInteger(unitMicros) || unitMicros<=0)throw new Error();
    return Object.freeze({ok:true,model:options.model,quality,resolution,width:options.width,height:options.height,n,
      unitMicros,totalMicros:unitMicros,minimumPerImageMicros:FLOORS_RMB_MICROS[resolution],
      totalMultiplier:APPROVED_COEFFICIENTS[quality],pricingVersion:PRICING_VERSION,billingPolicy:PRICING_VERSION,
      outputEstimateUsdMicros:estimate.outputCostUsdMicros,mainModel:'gpt-6.1-terra',
      platformCoversInputAndMainModel:true,isFixedPrice:true});
  }catch{return Object.freeze({ok:false,code:'quality_or_size_policy_unavailable'});}
}
function normalizeUsage(usage) {
  const unknown = () => Object.freeze({ state:'unknown' });
  if (!usage || typeof usage !== 'object') return unknown();
  const input = usage.input_tokens_details;
  const output = usage.output_tokens_details;
  const valid = value => Number.isSafeInteger(value) && value >= 0;
  if (!input || !valid(input.text_tokens) || !valid(input.image_tokens) || !valid(usage.input_tokens) || !valid(usage.output_tokens)) return unknown();
  if (!Number.isSafeInteger(input.text_tokens + input.image_tokens) || input.text_tokens + input.image_tokens !== usage.input_tokens) return unknown();
  // The Images API's output_tokens is image output. If a modality breakdown is
  // present require it to disambiguate, rather than charging text as image output.
  let imageOutputTokens = usage.output_tokens;
  if (output !== undefined) {
    if (!output || !valid(output.image_tokens) || !valid(output.text_tokens) || output.image_tokens + output.text_tokens !== usage.output_tokens) return unknown();
    if (output.text_tokens !== 0) return unknown();
    imageOutputTokens = output.image_tokens;
  }
  if (usage.total_tokens !== undefined && (!valid(usage.total_tokens) || usage.total_tokens !== usage.input_tokens + usage.output_tokens)) return unknown();
  try { return Object.freeze({ state:'complete', ...cost.calculateStandardUsageCost({textInputTokens:input.text_tokens,imageInputTokens:input.image_tokens,imageOutputTokens}) }); }
  catch { return unknown(); }
}
const LEGACY_FORMAT_POLICY=Object.freeze({version:'openai-direct-fixed-format-v2',mode:'fixed',fx:8,margin:0.50,floors:{'1k':800000,'2k':1500000,'4k':2500000,gif:3000000,svg:12000000},risk:'estimated-not-guaranteed',promptUsdMicrosPerByte:6,requestUsdMicros:6000,inputUsdMicrosPerMegapixel:80000,inputUsdMicrosPerFile:10000,outerUsdMicros:40960,outerMaxOutputTokens:8192,gifMultiplier:1.5,svgAuthorUsdMicros:750000});
// v2 is immutable for admitted tasks; only trusted stored snapshots select it.
const V3_POLICY=Object.freeze({...LEGACY_FORMAT_POLICY,version:'openai-direct-fixed-format-v3',floors:{...LEGACY_FORMAT_POLICY.floors,'1k':500000},staticOuterUsdMicros:0});
const V4_POLICY=Object.freeze({version:'openai-direct-fixed-format-v4',mode:'fixed',fx:8,margin:0.5,floors:{...V3_POLICY.floors},risk:'estimated-not-guaranteed',promptUsdMicrosPerByte:6,requestUsdMicros:6000,inputEstimate:'business-fit-2048-tiles-512-v1',inputMaxEdge:2048,inputTileSize:512,inputBaseTokens:256,inputTokensPerTile:256,inputUsdMicrosPerToken:8,responsesMainModel:'gpt-6-luna',responsesBaseUsdMicros:4096,responsesPromptBytesPerUsdMicro:8,responsesInputUsdMicrosPerFile:2048,outerMaxOutputTokens:8192,gifMultiplier:1.5,svgAuthorUsdMicros:750000});
// Configuration estimates, not measured provider invoices. Existing versions stay immutable.
const V5_POLICY=Object.freeze({version:'openai-direct-fixed-format-v5',mode:'fixed',fx:8,margin:0,floors:{'1k':0,'2k':0,'4k':0,gif:0,svg:0},risk:'estimated-not-guaranteed',promptInputTokens:512,promptInputUsdMicrosPerToken:5,promptUsdMicros:2560,requestUsdMicros:0,inputEstimate:'business-fit-2048-tiles-512-v2',inputMaxEdge:2048,inputTileSize:512,inputBaseTokens:128,inputTokensPerTile:128,inputUsdMicrosPerToken:8,responsesMainModel:'gpt-6-luna',responsesInputTokens:1024,responsesOutputTokens:256,responsesInputUsdMicrosPerMillion:100000,responsesOutputUsdMicrosPerMillion:500000,responsesOriginalInputTokens:2048,outerMaxOutputTokens:8192,gifMultiplier:1,svgAuthorInputTokens:2048,svgAuthorOutputTokens:4096,svgAuthorReasoningLowTokens:2048,svgAuthorInputUsdMicrosPerToken:1,svgAuthorOutputUsdMicrosPerToken:5,svgAuthorUsdMicros:22528});
// New admissions only: identical v5 estimates with an owner-approved RMB0.40 floor.
const FORMAT_POLICY=Object.freeze({...V5_POLICY,version:'openai-direct-fixed-format-v6',floors:{'1k':400000,'2k':400000,'4k':400000,gif:400000,svg:400000}});
function quoteDirectImages(options={}) {
 if(!require('./openai-image-contract').isV2(options.model))return quoteLegacyDirectImages(options);
 const policy=options.pricingVersion===LEGACY_FORMAT_POLICY.version?LEGACY_FORMAT_POLICY:options.pricingVersion===V3_POLICY.version?V3_POLICY:options.pricingVersion===V4_POLICY.version?V4_POLICY:options.pricingVersion===V5_POLICY.version?V5_POLICY:FORMAT_POLICY;
 const v5=policy===V5_POLICY || policy===FORMAT_POLICY, v4=policy===V4_POLICY || v5;
 try {
  require('./openai-image-contract').validateSettings(options,{inputCount:options.priceInputs?.length || (options.images||[]).length,svgSelection:options.svg ? true : undefined});
  const estimate=cost.estimateOutputCost(options), inputs=options.priceInputs||[];
  if(typeof options.prompt!=='string'||!options.prompt.trim()||options.prompt.length>8000||!Object.hasOwn(policy.floors,options.resolution))throw new Error();
  let pixels=0;for(const i of inputs){if(!Number.isSafeInteger(i.width)||!Number.isSafeInteger(i.height)||i.width<1||i.height<1||!Number.isSafeInteger(i.size)||i.size<1)throw new Error();pixels+=i.width*i.height;}
  const format=options.outputFormat,protocol=options.protocol||(v4?(options.useResponses?'responses-background':inputs.length?'images-edits':'images-generations'):'responses-background');
  const components={output:format==='gif'?Math.ceil(estimate.outputCostUsdMicros*options.frameCount*1.5):estimate.outputCostUsdMicros,prompt:Buffer.byteLength(options.prompt,'utf8')*6,request:6000,inputs:Math.ceil(pixels*0.08)+inputs.length*10000,outer:protocol==='images-edits'?0:(!['gif','svg'].includes(format)&&policy.staticOuterUsdMicros!==undefined?policy.staticOuterUsdMicros:policy.outerUsdMicros),author:format==='svg'?750000:0};
  if(v4){components.inputs=inputs.reduce((sum,i)=>{const ratio=Math.min(1,2048/Math.max(i.width,i.height));return sum+(256+256*Math.ceil(Math.ceil(i.width*ratio)/512)*Math.ceil(Math.ceil(i.height*ratio)/512))*8;},0);components.outer=protocol==='responses-background'?4096+Math.ceil(Buffer.byteLength(options.prompt,'utf8')/8)+2048*(options.originalInputCount??inputs.length):0;}
  if(v5){
   const originalInputCount=options.originalInputCount??inputs.length;
   if(!Number.isSafeInteger(originalInputCount)||originalInputCount<0||originalInputCount>inputs.length)throw new Error();
   components.prompt=policy.promptUsdMicros;components.request=0;
   components.output=format==='gif'?estimate.outputCostUsdMicros*options.frameCount:estimate.outputCostUsdMicros;
   components.inputs=inputs.reduce((sum,i)=>{const ratio=Math.min(1,policy.inputMaxEdge/Math.max(i.width,i.height));const tiles=Math.ceil(Math.ceil(i.width*ratio)/policy.inputTileSize)*Math.ceil(Math.ceil(i.height*ratio)/policy.inputTileSize);return sum+(policy.inputBaseTokens+policy.inputTokensPerTile*tiles)*policy.inputUsdMicrosPerToken;},0);
   components.outer=protocol==='responses-background'?Math.ceil(((policy.responsesInputTokens+originalInputCount*policy.responsesOriginalInputTokens)*policy.responsesInputUsdMicrosPerMillion+policy.responsesOutputTokens*policy.responsesOutputUsdMicrosPerMillion)/1000000):0;
   components.author=format==='svg'?policy.svgAuthorUsdMicros+(options.svg?.reasoning?.effort==='low'?policy.svgAuthorReasoningLowTokens*policy.svgAuthorOutputUsdMicrosPerToken:0):0;
  }
  const reserve=Object.values(components).reduce((a,b)=>a+b,0),floor=policy.floors[format]||policy.floors[options.resolution];
  const totalMicros=Math.ceil((v5?Math.max(floor,reserve*policy.fx):Math.max(floor,reserve*16))/10000)*10000;
  if(!Number.isSafeInteger(totalMicros))throw new Error();
  const priceInputs=inputs.map(i=>({width:i.width,height:i.height,size:i.size,sha256:i.sha256}));
  return Object.freeze({ok:true,model:options.model,quality:options.quality,resolution:options.resolution,width:options.width,height:options.height,n:1,prompt:options.prompt,complexity:options.complexity,background:options.background,outputFormat:format,...(options.outputCompression!==undefined?{outputCompression:options.outputCompression}:{}),...(options.frameCount!==undefined?{frameCount:options.frameCount,frameDurationMs:options.frameDurationMs}:{}),...(options.svg?{svg:options.svg}:{}),protocol,priceInputs,...(v4?{originalInputCount:options.originalInputCount??inputs.length}:{}),components,policy,totalReserveUsdMicros:reserve,unitMicros:totalMicros,totalMicros,pricingVersion:policy.version,billingPolicy:policy.version,mode:'fixed',isFixedPrice:true,mainModel:protocol==='responses-background'?(v4?'gpt-6-luna':'gpt-6.1-terra'):null,isGuaranteedChargeBound:false,authorIdentity:format==='svg'?(options.svg?.model||'unknown'):null});
 }catch{return Object.freeze({ok:false,code:'quality_or_size_policy_unavailable'});}
}
module.exports = { quoteDirectImageBatch, FORMAT_POLICY, quoteLegacyDirectImages, APPROVED_COEFFICIENTS, FLOORS_RMB_MICROS, PRICING_VERSION, getQualityPricingReadiness, quoteDirectImages, normalizeUsage,
  estimateOutputCost:cost.estimateOutputCost, STANDARD_RATES:cost.STANDARD_RATES };
