const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {quoteDirectImages,FORMAT_POLICY}=require('../lib/openai-images-pricing');
const base={model:'gpt-image-2.6-flare',quality:'low',complexity:'low',n:1,prompt:'a',pricingVersion:'openai-direct-fixed-format-v5',width:1024,height:1024,resolution:'1k',background:'auto',outputFormat:'png',priceInputs:[],originalInputCount:0};
function harness(){const policy=quoteDirectImages(base).policy;const ns={state:{referenceImages:[],publicConfig:{pricing:{directFixedV2:policy,sizeResolutionMap:require('../lib/pricing').SIZE_RESOLUTION_MAP}}},els:{model:{value:base.model},quality:{value:'low'},aspectRatio:{value:'1:1'},resolution:{value:'1k'},outputFormat:{value:'png'},prompt:{value:'a'},useResponses:{checked:false},frameCount:{value:'9'}}};for(const f of ['image-settings','pricing'])vm.runInNewContext(fs.readFileSync(`app/${f}.js`,'utf8'),{window:{ImageGen:ns}});return ns;}
test('v5 uses only USD estimate times eight, no floors or prompt-length surcharge',()=>{
 for(const protocol of ['images-generations','responses-background'])for(const format of ['png','jpeg','webp','gif','svg']){
  const o={...base,protocol,outputFormat:format,...(format==='gif'?{frameCount:9,frameDurationMs:200}:{})};const q=quoteDirectImages(o),long=quoteDirectImages({...o,prompt:'长'.repeat(8000)});assert.equal(q.ok,true);assert.equal(q.pricingVersion,'openai-direct-fixed-format-v5');assert.equal(q.totalMicros,long.totalMicros);assert.equal(q.totalMicros,Math.ceil(q.totalReserveUsdMicros*8/10000)*10000);assert.deepEqual(quoteDirectImages(q),q);
 }
 assert.equal(quoteDirectImages(base).totalMicros,220000);assert.equal(quoteDirectImages({...base,outputFormat:'svg'}).totalMicros,400000);
 assert.equal(quoteDirectImages({...base,outputFormat:'svg',svg:{model:'gpt-6.1-terra',reasoning:{effort:'low'}}}).totalMicros,490000);
 const historical=quoteDirectImages(base).policy;assert.equal(historical.margin,0);assert.ok(Object.values(historical.floors).every(n=>n===0));
});
test('v5 reference estimate ignores file size and keeps default transport and actual payload prompt identity',()=>{
 const input={width:2160,height:3840,size:1385591,sha256:'a'};const q=quoteDirectImages({...base,width:864,height:1536,priceInputs:[input],originalInputCount:1});assert.equal(q.totalMicros,250000);assert.equal(q.components.inputs,13312);assert.equal(q.protocol,'images-edits');assert.equal(q.totalMicros,quoteDirectImages({...q,priceInputs:[{...input,size:100}]}).totalMicros);
 const normalize=require('../routes/openai-images').normalizeDirectPayload;for(const version of ['openai-direct-fixed-format-v4','openai-direct-fixed-format-v5'])assert.equal(normalize({model:base.model,prompt:'a',bestEffortAccepted:true},'a',{pricingVersion:version}).useResponses,false);
});
test('v5 frontend matches actual policy across inputs, formats, author effort and route and is prompt-invariant',()=>{
 const ns=harness();for(const quality of ['low','high','max'])for(const output_format of ['png','gif','svg'])for(const use_responses of [false,true])for(const effort of ['none','low']){
  const svg=output_format==='svg'?{model:'gpt-6.1-terra',reasoning:{effort}}:undefined;const settings={model:base.model,quality,output_format,use_responses,...(svg?{svg}:{})};const front=ns.estimatePrice(settings);const back=quoteDirectImages({...base,quality,outputFormat:output_format,protocol:use_responses?'responses-background':'images-generations',...(svg?{svg}:{}),...(output_format==='gif'?{frameCount:9,frameDurationMs:200}:{})});assert.equal(front.totalMicros,back.totalMicros);assert.equal(front.totalMicros,ns.estimatePrice({...settings,prompt:'长提示词'.repeat(1000)}).totalMicros);assert.equal(front.isFixedPrice,true);assert.equal(front.isStartingFloor,false);
 }
 ns.state.referenceImages=[{}];const pending=ns.estimatePrice();assert.equal(pending.pendingInputEstimate,true);assert.equal(pending.isFixedPrice,false);assert.equal(pending.detail,'读取图片后显示价格');assert.equal(ns.formatConfigPrice(220000),'¥0.22');
 const html=fs.readFileSync('index.html','utf8');assert.match(html,/<span>本次价格<\/span>/);assert.doesNotMatch(html,/平台承担|采购成本|tokenizer|预留费用/);
});
