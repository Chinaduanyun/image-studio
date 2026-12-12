const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
const {quoteDirectImages,FORMAT_POLICY}=require('../lib/openai-images-pricing');
const base={model:'gpt-image-2.6-flare',quality:'low',complexity:'low',n:1,prompt:'a',width:1024,height:1024,resolution:'1k',background:'auto',outputFormat:'png',priceInputs:[],originalInputCount:0};
function variants(){const list=[];for(const model of ['gpt-image-2.6-flare','gpt-image-2.6-sunburst'])for(const quality of ['low','medium','high','xhigh','max'])for(const protocol of ['images-generations','responses-background'])for(const outputFormat of ['png','jpeg','webp','gif','svg'])for(const inputs of [[],[{width:2160,height:3840,size:100,sha256:'a'}]]){if(inputs.length&&['gif','svg'].includes(outputFormat))continue;const options={...base,model,quality,protocol:inputs.length&&protocol==='images-generations'?'images-edits':protocol,outputFormat,priceInputs:inputs,originalInputCount:inputs.length,...(outputFormat==='gif'?{frameCount:2,frameDurationMs:200}:{})};list.push(options);}return list;}
test('v6 raises only below 0.40 on both models/all supported configurations and leaves v5 immutable',()=>{
 assert.ok(Object.values(FORMAT_POLICY.floors).every(n=>n===400000));
 for(const options of variants()){
  const prior=quoteDirectImages({...options,pricingVersion:'openai-direct-fixed-format-v5'}),next=quoteDirectImages(options);assert.equal(prior.ok,true);assert.equal(next.ok,true);assert.equal(next.pricingVersion,'openai-direct-fixed-format-v6');assert.equal(next.totalMicros,Math.max(400000,prior.totalMicros));assert.deepEqual(next.components,prior.components);assert.deepEqual(quoteDirectImages(next),next);assert.deepEqual(quoteDirectImages(prior),prior);
 }
 assert.equal(quoteDirectImages(base).totalMicros,400000);assert.equal(quoteDirectImages({...base,quality:'high'}).totalMicros,450000);
});
test('v6 frontend uses published floor while retaining exact estimates above floor',()=>{
 const ns={state:{referenceImages:[],publicConfig:{pricing:{directFixedV2:FORMAT_POLICY,sizeResolutionMap:require('../lib/pricing').SIZE_RESOLUTION_MAP}}},els:{model:{value:base.model},quality:{value:'low'},aspectRatio:{value:'1:1'},resolution:{value:'1k'},outputFormat:{value:'png'},prompt:{value:'a'},useResponses:{checked:false},frameCount:{value:'2'}}};
 for(const f of ['image-settings','pricing'])vm.runInNewContext(fs.readFileSync(`app/${f}.js`,'utf8'),{window:{ImageGen:ns}});
 for(const o of variants()){
  ns.state.referenceImages=o.priceInputs;const front=ns.estimatePrice({model:o.model,quality:o.quality,output_format:o.outputFormat,use_responses:o.protocol==='responses-background',frame_count:o.frameCount});assert.equal(front.totalMicros,quoteDirectImages(o).totalMicros,JSON.stringify(o));assert.equal(front.isFixedPrice,true);assert.equal(front.isConfigPrice,true);
 }
});
test('v5 and v6 snapshots remain financial identities and replay defaults preserve explicit transport',()=>{
 const {snapshotValid}=require('../lib/openai-image-billing');
 for(const version of ['openai-direct-fixed-format-v5','openai-direct-fixed-format-v6']){
  const p=quoteDirectImages({...base,pricingVersion:version});const settings={model:base.model,prompt:base.prompt,n:1,width:1024,height:1024,quality:'low',complexity:'low',background:'auto',outputFormat:'png',protocol:'images-generations',mainModel:null};const inputManifest=[];const log={id:'floor40',taskId:'openai_floor40',provider:'openai-direct',providerContractVersion:2,executionVersion:'openai-images-execution-v2',model:base.model,pricingSnapshot:p,pricingVersion:version,billingPolicy:version,executionSettings:settings,inputManifest,executionDigest:crypto.createHash('sha256').update(JSON.stringify({settings,inputManifest})).digest('hex'),estimatedCostMicros:p.totalMicros,fixedQuoteMicros:p.totalMicros,chargedMicros:p.totalMicros};assert.equal(snapshotValid(log),true);assert.equal(snapshotValid({...log,chargedMicros:p.totalMicros+10000}),false);
  const n=require('../routes/openai-images').normalizeDirectPayload({model:base.model,prompt:'a',bestEffortAccepted:true},'a',{pricingVersion:version});assert.equal(n.useResponses,false);
 }
});
