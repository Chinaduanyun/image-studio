const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const pricing=require('../lib/openai-images-pricing'),store=require('../lib/store');
const {snapshotValid,settleDirectTask}=require('../lib/openai-image-billing');
const {createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
const base={model:'gpt-image-2.6-flare',prompt:'a',n:1,width:1024,height:1024,resolution:'1k',quality:'low',complexity:'low',background:'auto',outputFormat:'png',priceInputs:[],pricingVersion:'openai-direct-fixed-format-v3'};
test('new low static quote is 0.50 with no hidden full outer reserve; old v2 and higher formats remain readable',()=>{
 for(const model of ['gpt-image-2.6-flare','gpt-image-2.6-sunburst']){
  const q=pricing.quoteDirectImages({...base,model});assert.equal(q.totalMicros,500000);assert.equal(q.pricingVersion,'openai-direct-fixed-format-v3');assert.equal(q.components.outer,0);assert.deepEqual(pricing.quoteDirectImages(q),q);
  const old=pricing.quoteDirectImages({...base,model,pricingVersion:'openai-direct-fixed-format-v2'});assert.equal(old.totalMicros,1150000);assert.equal(old.components.outer,40960);assert.deepEqual(pricing.quoteDirectImages(old),old);
 }
 for(const format of ['gif','svg']){
  const o={...base,outputFormat:format,...(format==='gif'?{frameCount:9,frameDurationMs:200}:{})};
  assert.equal(pricing.quoteDirectImages(o).totalMicros,pricing.quoteDirectImages({...o,pricingVersion:'openai-direct-fixed-format-v2'}).totalMicros);
 }
 assert.ok(pricing.quoteDirectImages({...base,prompt:'长'.repeat(2000)}).totalMicros>500000);
 assert.ok(pricing.quoteDirectImages({...base,priceInputs:[{width:1024,height:1024,size:100,sha256:'a'}]}).totalMicros>500000);
});
function log(version,id){
 const p=pricing.quoteDirectImages({...base,pricingVersion:version});
 const {resolution,priceInputs,...settings}=base;settings.mainModel='gpt-6.1-terra';settings.protocol='responses-background';
 const inputManifest=[];return {id,email:'test@example.invalid',type:'generation',model:base.model,provider:'openai-direct',providerContractVersion:2,executionVersion:'openai-images-execution-v2',taskId:`openai_${id}`,executionSettings:settings,inputManifest,executionDigest:crypto.createHash('sha256').update(JSON.stringify({settings,inputManifest})).digest('hex'),pricingSnapshot:p,pricingVersion:p.pricingVersion,billingPolicy:p.billingPolicy,estimatedCostMicros:p.totalMicros,fixedQuoteMicros:p.totalMicros,chargedMicros:p.totalMicros,status:'processing',settled:false,executionState:'terminal_without_result',providerStatus:'failed'};
}
test('v2 and v3 interrupted refund recovery uses each immutable original price exactly once without network',async t=>{
 const old=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'price50-'));process.env.DATA_DIR=dir;t.after(()=>{if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});});
 const logs=['openai-direct-fixed-format-v2','openai-direct-fixed-format-v3'].map((v,i)=>log(v,`price_${i}`));for(const l of logs)assert.equal(snapshotValid(l),true);
 require('./auth-fixture.cjs').saveFixture({...store.emptyStore(),users:{'test@example.invalid':{email:'test@example.invalid',active:true,balanceMicros:1000000}},spendLogs:logs});
 const r=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{submit(){assert.fail('POST forbidden');},retrieve(){assert.fail('GET forbidden');}}});
 await r.recoverLocal();await r.recoverLocal({retry:true});const d=store.loadDataStore();assert.equal(d.users['test@example.invalid'].balanceMicros,2650000);assert.ok(d.spendLogs.every(l=>l.settled&&l.chargedMicros===0));
 const changed=structuredClone(log('openai-direct-fixed-format-v2','tampered'));changed.pricingSnapshot.pricingVersion='openai-direct-fixed-format-v3';assert.equal(snapshotValid(changed),false);
});
test('new composer defaults and editor complexity are cheap; stored draft restore is not involved',()=>{
 const names=['model','aspectRatio','resolution','quality','outputFormat','background','complexity','editComplexity','imageCount','outputCompression'];const els=Object.fromEntries(names.map(k=>[k,{value:''}]));
 // Freeze startup before side effects; this case exercises initDefaults explicitly.
 const ns={els,state:{},getStoredSession:()=>({}),renderAuthState(){throw new Error('startup intentionally blocked');},defaults:{},setSelectValue:(e,v)=>{if(e&&v!==undefined)e.value=String(v);}};
 for(const fn of ['updatePromptStats','updateModelUi','updateAdvancedSummary','resetProgress','renderReferences','renderNotifyToggle'])ns[fn]=()=>{};
 const source=fs.readFileSync(path.join(__dirname,'../app/main.js'),'utf8');
 assert.match(source,/\n  ns\.startApp\(\);\n/);
 vm.runInNewContext(source.replace('\n  ns.startApp();\n','\n'),{window:{ImageGen:ns},document:{addEventListener(){},getElementById(){return {addEventListener(){}};}}});ns.initDefaults();
 assert.deepEqual(Object.fromEntries(['quality','outputFormat','background','aspectRatio','complexity','editComplexity'].map(k=>[k,els[k].value])),{quality:'low',outputFormat:'png',background:'auto',aspectRatio:'auto',complexity:'low',editComplexity:'low'});
 const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');assert.match(html,/<select id="complexity"><option value="low">/);assert.match(html,/id="priceHelp"/);assert.doesNotMatch(html,/<p class="field-note">独立于画质/);
});
