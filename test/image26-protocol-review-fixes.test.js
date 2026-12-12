const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const store = require('../lib/store');
const disk = require('../lib/openai-image-files');
const {saveFixture} = require('./auth-fixture.cjs');
const {quoteDirectImages} = require('../lib/openai-images-pricing');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner} = require('../lib/openai-image-task-runner');
const {settleDirectTask} = require('../lib/openai-image-billing');
const options = {model:'gpt-image-2.6-flare',prompt:'test',n:1,width:1024,height:1024,quality:'low',complexity:'high',background:'auto',outputFormat:'png'};
function fixture(t) {
  const prior = process.env.DATA_DIR, dir = fs.mkdtempSync(path.join(os.tmpdir(),'review-fixes-'));
  process.env.DATA_DIR = dir;
  t.after(()=>{if(prior===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=prior;fs.rmSync(dir,{recursive:true,force:true});});
  saveFixture({...store.emptyStore(),users:{'test@example.invalid':{email:'test@example.invalid',active:true,balanceMicros:100000000}},sessions:{synthetic:{email:'test@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z'}}});
  return dir;
}
const capture = ()=>({writeHead(status){this.status=status;},end(body){this.json=JSON.parse(body);}});
const req = {headers:{authorization:'Bearer synthetic'}};
async function routes(t) {
  const modulePath=require.resolve('../lib/openai-image-runtime'), old=require.cache[modulePath], actual=require(modulePath);
  let calls=0;
  require.cache[modulePath]={id:modulePath,filename:modulePath,loaded:true,exports:{...actual,getOpenAIImageRuntime:()=>({capabilities:{ready:true,models:[{id:options.model,features:Object.fromEntries(['generation','edit','mask','markup','svg'].map(k=>[k,{ready:true}]))}]},runner:{async start(){calls++;},async uploadFile(){calls++;}}})}};
  delete require.cache[require.resolve('../routes/openai-images')];
  t.after(()=>{delete require.cache[require.resolve('../routes/openai-images')];require.cache[modulePath]=old;});
  return {route:require('../routes/openai-images'),calls:()=>calls};
}
test('explicit author exact replay survives disabled current selection; fresh selection denied',async t=>{
  fixture(t);
  const old=process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED;
  t.after(()=>{if(old===undefined)delete process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED;else process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED=old;});
  process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED='true';
  const {route,calls}=await routes(t);
  const raw={model:options.model,prompt:'test',output_format:'svg',bestEffortAccepted:true,svg:{model:'gpt-6.1-terra',reasoning:{effort:'none'}}};
  const preview=capture();await route.handleImageQuotes(req,preview,raw);assert.equal(preview.status,200);
  Object.assign(raw,{acceptedPriceMicros:preview.json.totalMicros,acceptedPricingVersion:preview.json.pricingVersion});
  const admitted=capture();await route.handleDirectGeneration(req,admitted,raw,'author','author');assert.equal(admitted.status,202);
  const frozen=JSON.stringify(store.loadDataStore());
  process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED='false';
  const replay=capture();await route.handleDirectGeneration(req,replay,raw,'author','author');assert.equal(replay.status,200);
  assert.equal(JSON.stringify(store.loadDataStore()),frozen);assert.equal(calls(),1);
  const changed=capture();await route.handleDirectGeneration(req,changed,{...raw,svg:{model:'gpt-6.1-terra',reasoning:{effort:'low'}}},'author','author');assert.equal(changed.status,409);
  const fresh=capture();await route.handleDirectGeneration(req,fresh,raw,'fresh','fresh');assert.equal(fresh.status,400);
  assert.equal(JSON.stringify(store.loadDataStore()),frozen);assert.equal(calls(),1);
});

test('quote and admission share staged structural validation with no debit or provider preparation',async t=>{
  const dir=fixture(t), {route,calls}=await routes(t);
  const uploads=require('../lib/direct-image-uploads');
  const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  const alpha=await sharp({create:{width:16,height:16,channels:4,background:{r:0,g:0,b:0,alpha:0.5}}}).png().toBuffer();
  const small=await sharp(alpha).resize(8,8).png().toBuffer();
  const jpeg=await sharp(png).jpeg().toBuffer();
  const base=await uploads.stageImage('test@example.invalid',png),mask=await uploads.stageImage('test@example.invalid',alpha),wrong=await uploads.stageImage('test@example.invalid',small),jpg=await uploads.stageImage('test@example.invalid',jpeg);
  const common={model:options.model,prompt:'test',bestEffortAccepted:true};
  const before=JSON.stringify(store.loadDataStore());
  const invalid=[{image_inputs:[base.token,base.token]},{image_inputs:[],mask_input:mask.token},{image_inputs:[base.token],mask_input:base.token},{image_inputs:[base.token],mask_input:wrong.token},{image_inputs:[jpg.token],mask_input:mask.token}];
  for(const [i,settings] of invalid.entries()) {
    const raw={...common,...settings};
    const q=capture();await route.handleImageQuotes(req,q,raw);assert.equal(q.status,400);
    const a=capture();await route.handleDirectGeneration(req,a,raw,`invalid${i}`,`invalid${i}`);assert.equal(a.status,400);
    assert.equal(JSON.stringify(store.loadDataStore()),before);assert.equal(calls(),0);
  }
  for(const auxiliary of ['mask_input','markup_input']) {
    const q=capture();await route.handleImageQuotes(req,q,{...common,image_inputs:[base.token],[auxiliary]:mask.token});assert.equal(q.status,200);
  }
  assert.ok(fs.readdirSync(dir).every(name=>!name.startsWith('pending-')));
  const {validateStagedInputs}=require('../lib/openai-image-contract');
  assert.doesNotThrow(()=>validateStagedInputs({uploadTokens:Array.from({length:10},(_,i)=>`token${i}`),stagedInputs:Array.from({length:10},()=>({size:10*1024*1024,width:4096,height:4096}))}));
});

for(const kind of ['progress','malformed','invalid','unsafe-only','conflict']) {
  for(const reverse of [false,true]) {
    test(`wire selection ${kind}, reversed=${reverse}: independent durable candidates`,async t=>{
      const dir=fixture(t);
      const quote=quoteDirectImages({pricingVersion:"openai-direct-fixed-format-v3",...options,resolution:'1k',protocol:'responses-background'});
      const descriptor=await prepareDirectDescriptor({id:'wire',email:'test@example.invalid',pricingSnapshot:quote,options,mainModel:'gpt-6.1-terra'});
      await store.withDataStoreMutation(data=>{data.users['test@example.invalid'].balanceMicros-=quote.totalMicros;data.spendLogs.push({id:'wire',email:'test@example.invalid',...descriptor.admission,status:'processing',settled:false,dispatchState:'dispatch_intent',executionState:'submission_unknown',pricingSnapshot:quote,pricingVersion:quote.pricingVersion,billingPolicy:quote.billingPolicy,fixedQuoteMicros:quote.totalMicros,estimatedCostMicros:quote.totalMicros,chargedMicros:quote.totalMicros});});
      const row=store.loadDataStore().spendLogs[0];
      const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const identity={id:row.id,email:row.email,taskId:row.taskId,model:row.model,n:row.executionSettings.n,executionDigest:row.executionDigest,quote:hash(quote)};
      const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
      const valid={id:'resp_wire',status:'completed',output:[{type:'image_generation_call',result:png.toString('base64')}]};
      const weak=kind==='malformed'?'not JSON':JSON.stringify({...valid,...(kind==='conflict'?{id:'resp_other'}:{}),...(kind==='progress'?{status:'in_progress'}:{}),...(['invalid','unsafe-only'].includes(kind)?{output:[{type:'image_generation_call',result:Buffer.from('unsafe').toString('base64')}]}:{})});
      const bodies=kind==='unsafe-only'?[weak,'malformed JSON']:[weak,JSON.stringify(valid)];
      if(reverse)bodies.reverse();
      for(const body of bodies)disk.writeWireReceipt('wire',{version:1,identity,protocol:'responses-background',bodySha256:crypto.createHash('sha256').update(body).digest('hex'),boundedRawBody:body});
      // Exercise both actual reader orders, not just insertion order (filenames sort by digest).
      const original=disk.readWireReceipts;
      disk.readWireReceipts=id=>{const receipts=original(id);return reverse?receipts.reverse():receipts;};
      t.after(()=>{disk.readWireReceipts=original;});
      const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){assert.fail('POST forbidden');},async retrieve(){assert.fail('GET forbidden');}}});
      if(!(kind==='progress'&&!reverse)) {await runner.recoverLocal();await runner.recoverLocal({retry:true});}
      let freshData;
      if(kind==='progress'&&!reverse) {
        const child=require('node:child_process').spawnSync(process.execPath,['-e',`const {createOpenAIImageTaskRunner}=require('./lib/openai-image-task-runner');const {settleDirectTask}=require('./lib/openai-image-billing');const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){throw Error('POST forbidden')},async retrieve(){throw Error('GET forbidden')}}});(async()=>{await runner.recoverLocal();await runner.recoverLocal({retry:true});console.log(JSON.stringify(require('./lib/store').loadDataStore()));})().catch(()=>process.exitCode=1);`],{cwd:path.join(__dirname,'..'),env:{PATH:process.env.PATH,DATA_DIR:dir},encoding:'utf8',timeout:10000});
        assert.equal(child.status,0,child.stderr);freshData=JSON.parse(child.stdout);
      }
      const result=(freshData||store.loadDataStore()).spendLogs[0], success=!['unsafe-only','conflict'].includes(kind);
      assert.equal(result.settled,success);assert.equal(result.chargedMicros,quote.totalMicros);
      assert.equal((freshData||store.loadDataStore()).users['test@example.invalid'].balanceMicros,100000000-quote.totalMicros);
      if(!success)assert.equal(result.status,'attention_required');
      if(kind==='progress'&&!reverse) {
        const child=require('node:child_process').spawnSync(process.execPath,['-e',`const {createOpenAIImageTaskRunner}=require('./lib/openai-image-task-runner');const {settleDirectTask}=require('./lib/openai-image-billing');const store=require('./lib/store');const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){throw Error('POST forbidden')},async retrieve(){throw Error('GET forbidden')}}});(async()=>{await runner.recoverLocal();await runner.recoverLocal({retry:true});console.log(JSON.stringify(store.loadDataStore().spendLogs[0]));})().catch(()=>process.exitCode=1);`],{cwd:path.join(__dirname,'..'),env:{PATH:process.env.PATH,DATA_DIR:dir},encoding:'utf8',timeout:10000});
        assert.equal(child.status,0,child.stderr);assert.equal(JSON.parse(child.stdout).settled,true);
      }
    });
  }
}
