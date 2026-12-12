const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function harness() {
  const calls=[];
  const fields={model:'gpt-image-2.6-flare',prompt:'hello',imageCount:'1',aspectRatio:'1:1',resolution:'1k',quality:'max',outputFormat:'gif',outputCompression:'90',background:'auto',complexity:'high',frameCount:'9',frameDurationMs:'200'};
  const ns={els:Object.fromEntries(Object.entries(fields).map(([k,value])=>[k,{value}])),state:{referenceImages:[],publicConfig:{officialImages:{models:[{id:fields.model,features:{gif:{ready:true},generation:{ready:true},edit:{ready:true},markup:{ready:true}}}]},pricing:{directFixedV2:require('../lib/openai-images-pricing').FORMAT_POLICY,sizeResolutionMap:{'1:1':{'1k':'1024x1024'}}}}},requestJson:async(path,opts)=>{calls.push({path,settings:JSON.parse(opts.body)});return {ok:true,json:{mode:'fixed',isFixedPrice:true,totalMicros:12300000,pricingVersion:'openai-direct-fixed-format-v2'}};}};
  const context=vm.createContext({window:{ImageGen:ns},console,URL,AbortSignal,TextEncoder});
  for(const file of ['image-settings','pricing','generation'])vm.runInContext(fs.readFileSync(`app/${file}.js`,'utf8'),context,{filename:file});
  return {ns,calls};
}
test('actual settings/pricing/generation modules serialize GIF and quote canonical settings',async()=>{
  const {ns,calls}=harness(); const settings=ns.getSettings();
  assert.equal(settings.complexity,'high');assert.equal(settings.frame_count,9);assert.equal(settings.output_compression,undefined);
  assert.equal(ns.estimatePrice(settings).isStartingFloor,false);
  assert.equal(ns.estimatePrice(settings).pendingInputEstimate,false);
  assert.equal(settings.use_responses,false);
  const quote=await ns.quoteImage26(settings);assert.equal(quote.totalMicros,12300000);assert.equal(calls[0].path,'/api/image-quotes');assert.equal(calls[0].settings.quality,'max');
});
test('reference conflict is non-destructive and rejects quote before network',async()=>{
  const {ns,calls}=harness();ns.state.referenceImages=[{value:'original'}];const settings=ns.getSettings();
  await assert.rejects(ns.quoteImage26(settings),/仅支持生成/);assert.equal(ns.state.referenceImages[0].value,'original');assert.equal(calls.length,0);
});
test('frame/pixel constraints and feature readiness fail closed',async()=>{
 const {ns}=harness();const settings=ns.getSettings();settings.frame_count=17;assert.match(ns.validateImage26(settings),/2–16/);settings.frame_count=9;settings.frame_duration_ms=201;assert.match(ns.validateImage26(settings),/步长/);settings.frame_duration_ms=200;ns.state.publicConfig.officialImages.models[0].features.gif.ready=false;assert.match(ns.validateImage26(settings),/尚未授权/);
});
test('editor format is independent and GIF/SVG never reusable as inputs',()=>{
 const {ns}=harness();ns.els.editOutputFormat={value:'webp'};ns.els.editComplexity={value:'low'};const settings=ns.extendImageSettings({model:ns.els.model.value,output_format:'gif'},true);assert.equal(settings.output_format,'webp');assert.equal(settings.complexity,'low');assert.equal(ns.isEditableMedia({format:'svg',url:'/x.svg'}),false);assert.equal(ns.isEditableMedia('/x.gif'),false);
});
