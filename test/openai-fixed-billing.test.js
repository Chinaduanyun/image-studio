const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
for(const [mod,names] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const name of names)mod[name]=()=>{throw new Error('network forbidden');};
const sharp=require('sharp'),store=require('../lib/store');
const {quoteDirectImages}=require('../lib/openai-images-pricing');
const {settleDirectTask}=require('../lib/openai-image-billing');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
const {configurationFingerprint,loadVerifiedAccess}=require('../lib/openai-image-access');
const {createRuntimeLoader}=require('../lib/openai-images-config');
const {prepare,saveFixture}=require('./auth-fixture.cjs');
const {handleDirectGeneration}=require('../routes/openai-images');
const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic'};
function fixture(t){const old=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'direct-fixed-'));process.env.DATA_DIR=dir;t.after(()=>{if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});});store.saveDataStore(store.emptyStore());return dir;}
async function admit(id){const quote=quoteDirectImages({...options,resolution:'1k'});const d=await prepareDirectDescriptor({id,email:'test@example.invalid',pricingSnapshot:quote,options,mainModel:'gpt-6.1-terra'});saveFixture({...store.emptyStore(),users:{'test@example.invalid':{email:'test@example.invalid',active:true,balanceMicros:1000000-quote.totalMicros}}});await store.withDataStoreMutation(data=>data.spendLogs.push({id,email:'test@example.invalid',model:options.model,type:'generation',settled:false,status:'queued',pricingSnapshot:quote,pricingVersion:quote.pricingVersion,billingPolicy:quote.billingPolicy,fixedQuoteMicros:quote.totalMicros,chargedMicros:quote.totalMicros,estimatedCostMicros:quote.totalMicros,...d.admission}));return d;}
function row(id){return store.loadDataStore().spendLogs.find(l=>l.id===id);}
test('fixed output price uses approved quality conversion once and retains resolution floors',()=>{
 const low=quoteDirectImages({...options,resolution:'1k'});assert.equal(low.totalMicros,300000);assert.equal(low.platformCoversInputAndMainModel,true);assert.equal(low.mainModel,'gpt-6.1-terra');
 const high=quoteDirectImages({...options,quality:'high',resolution:'1k'});assert.equal(high.totalMicros,1756*30*13.5);
 assert.equal(quoteDirectImages({...options,n:2,resolution:'1k'}).ok,false);assert.equal(quoteDirectImages({...options,quality:'max',resolution:'4k'}).ok,false);
});
test('complete archived single image settles locked price once even when procurement usage unknown',async t=>{
 fixture(t);const d=await admit('success');const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
 const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){return{ok:true,responseId:'resp_success',status:'completed',terminal:true,result:{ok:true,images:[{index:0,bytes:png}],delivery:'complete',issues:[],usage:{state:'unknown'}}};},async retrieve(){assert.fail('no GET');}}});
 await runner.start('success',d);assert.equal(row('success').settled,true);assert.equal(row('success').actualCostMicros,300000);assert.equal(row('success').status,'completed');assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,700000);
 assert.equal(await settleDirectTask('success'),false);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,700000);
});
test('terminal failure refunds once but unknown dispatch and private progress never blindly refund',async t=>{
 fixture(t);const d=await admit('failed');
 const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){return{ok:true,responseId:'resp_failed',status:'failed',terminal:true};},async retrieve(){return{ok:false};}}});
 await runner.start('failed',d);assert.equal(row('failed').status,'failed');assert.equal(row('failed').chargedMicros,0);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,1000000);await settleDirectTask('failed');assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,1000000);
 const unknown=await admit('unknown');await createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){return{ok:false,certainty:'unknown'};},async retrieve(){return{ok:false};}}}).start('unknown',unknown);assert.equal(row('unknown').settled,false);assert.equal(row('unknown').chargedMicros,300000);
});
test('cold recovery replays interrupted terminal or rejected refund exactly once without provider calls',async t=>{
 fixture(t);
 for(const kind of ['terminal','rejected','queued']) {
  const d=await admit(kind);let fail=true;
  const callback=async id=>{if(fail)throw new Error('crash before refund');return settleDirectTask(id);};
  const runner=createOpenAIImageTaskRunner({onState:callback,client:{async submit(){return kind==='rejected'?{ok:false,certainty:'rejected'}:{ok:true,responseId:'resp_terminal',status:'failed',terminal:true};},async retrieve(){assert.fail('no GET');}}});
  if(kind!=='queued')await assert.rejects(runner.start(kind,d));
  const before=row(kind);if(kind!=='queued')assert.ok(['terminal_without_result','not_submitted'].includes(before.executionState));
  fail=false;
  const cold=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){assert.fail('no POST');},async retrieve(){assert.fail('no GET');}}});
  await cold.recoverLocal();await cold.recoverLocal({retry:true});assert.equal(row(kind).settled,true);assert.equal(row(kind).chargedMicros,0);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,1000000);
 }
});

test('fresh-process terminal refund recovery is exactly once and never posts',async t=>{
 const dir=fixture(t),d=await admit('process_refund');
 const runner=createOpenAIImageTaskRunner({onState:async()=>{throw new Error('interrupted callback');},client:{async submit(){return{ok:true,responseId:'resp_process_refund',status:'failed',terminal:true};},async retrieve(){assert.fail('no GET');}}});await assert.rejects(runner.start('process_refund',d));
 const code=`for(const [mod,names] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const name of names)mod[name]=()=>{throw new Error('network forbidden');};const store=require('./lib/store');const {createOpenAIImageTaskRunner}=require('./lib/openai-image-task-runner');const {settleDirectTask}=require('./lib/openai-image-billing');const r=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){throw new Error('POST forbidden');},async retrieve(){throw new Error('GET forbidden');}}});(async()=>{await r.recoverLocal();await r.recoverLocal({retry:true});const data=store.loadDataStore();console.log(JSON.stringify({balance:data.users['test@example.invalid'].balanceMicros,settled:data.spendLogs[0].settled,charged:data.spendLogs[0].chargedMicros}));})().catch(()=>process.exitCode=1);`;
 const child=require('node:child_process').spawnSync(process.execPath,['-e',code],{cwd:path.join(__dirname,'..'),env:{PATH:process.env.PATH,DATA_DIR:dir},encoding:'utf8',timeout:10000});assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),{balance:1000000,settled:true,charged:0});
});

test('cold completion settles actual locked quote after response-ID store persistence failure',async t=>{
 fixture(t);const d=await admit('cold_result');const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();const rename=fs.promises.rename;
 const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){fs.promises.rename=async()=>{throw new Error('store fault');};return{ok:true,responseId:'resp_cold_result',status:'completed',terminal:true,result:{ok:true,images:[{index:0,bytes:png}],issues:[],delivery:'complete',usage:{state:'unknown'}}};},async retrieve(){assert.fail('no GET');}}});
 try{await assert.rejects(runner.start('cold_result',d));}finally{fs.promises.rename=rename;}
 const cold=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){assert.fail('no POST');},async retrieve(){assert.fail('no GET');}}});await cold.recoverLocal();assert.equal(row('cold_result').settled,true);assert.equal(row('cold_result').actualCostMicros,300000);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,700000);
});

test('paid progress followed by failure is attention-required, never an automatic refund',async t=>{
 fixture(t);const d=await admit('progress');const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
 const runner=createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async submit(){return{ok:true,responseId:'resp_progress',status:'in_progress',terminal:false,result:{ok:true,images:[{index:0,bytes:png}],delivery:'complete',usage:{state:'unknown'}}};},async retrieve(){return{ok:true,responseId:'resp_progress',status:'failed',terminal:true};}}});
 await runner.start('progress',d);await runner.pollPending({force:true});assert.equal(row('progress').settled,false);assert.equal(row('progress').chargedMicros,300000);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,700000);
});

test('explicit settled tombstone clears exact direct receipts but leaves other tasks intact',async t=>{
 const dir=fixture(t),disk=require('../lib/openai-image-files'),png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
 for(const id of ['deleted','other']){disk.writeResponseReceipt(id,{id});disk.writeSpool(id,{id});disk.writeProgressSpool(id,{id});await disk.saveAsset(id,'result',0,png,'result');}
 require('../lib/image-assets').cleanupTaskFiles({id:'deleted',provider:'openai-direct',settled:true,assetsDeletedAt:'tombstone',imageFiles:[],inputFiles:[]},true);
 for(const sub of ['pending-results','pending-responses']){const names=fs.readdirSync(path.join(dir,sub));assert.ok(names.every(n=>!n.startsWith('deleted.')));assert.ok(names.some(n=>n.startsWith('other.')));}
 assert.ok(fs.existsSync(path.join(store.getImageStoreDir(),'other_result_0.png')));
});

test('access readiness requires private evidence bound to key proxy and both actual image models',t=>{
 const dir=fixture(t),key=path.join(dir,'key'),proof=path.join(dir,'access');fs.writeFileSync(key,JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}),{mode:0o600});const config=createRuntimeLoader(key)();assert.equal(loadVerifiedAccess(proof,config),false);
 const e={version:1,configurationFingerprint:configurationFingerprint(config),mainModel:'gpt-6.1-terra',imageModels:['gpt-image-2.5-flare','gpt-image-2.5-sunburst'],method:'background-image-generation-confirmed',verifiedAt:new Date().toISOString()};
 fs.writeFileSync(proof,JSON.stringify(e),{mode:0o600});assert.equal(loadVerifiedAccess(proof,config),true);fs.chmodSync(proof,0o644);assert.equal(loadVerifiedAccess(proof,config),false);fs.chmodSync(proof,0o600);fs.writeFileSync(proof,JSON.stringify({...e,configurationFingerprint:'a'.repeat(64)}));assert.equal(loadVerifiedAccess(proof,config),false);
});
test('explicit operator waiver enables only its matching configuration and is never verified conformance',t=>{
 const dir=fixture(t),key=path.join(dir,'waiver-key'),file=path.join(dir,'waiver');fs.writeFileSync(key,JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}),{mode:0o600});const config=createRuntimeLoader(key)();
 const {loadOperatorAuthorization}=require('../lib/openai-image-access');
 const e={version:1,configurationFingerprint:configurationFingerprint(config),mainModel:'gpt-6.1-terra',imageModels:['gpt-image-2.5-flare','gpt-image-2.5-sunburst'],method:'operator-authorized-without-live-test',authorizedAt:new Date().toISOString()};
 fs.writeFileSync(file,JSON.stringify(e),{mode:0o600});assert.equal(loadOperatorAuthorization(file,config),true);assert.equal(loadVerifiedAccess(file,config),false);
 fs.writeFileSync(file,JSON.stringify({...e,configurationFingerprint:'a'.repeat(64)}));assert.equal(loadOperatorAuthorization(file,config),false);
 fs.writeFileSync(file,JSON.stringify(e));fs.chmodSync(file,0o644);assert.equal(loadOperatorAuthorization(file,config),false);
});
test('admission concurrent duplicate requests debit exactly once and conflicting payload never submits',async t=>{
 fixture(t);saveFixture({...store.emptyStore(),users:{'test@example.invalid':{email:'test@example.invalid',active:true,balanceMicros:2000000}},sessions:{synthetic:{email:'test@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z'}}});
 const runtimePath=require.resolve('../lib/openai-image-runtime'),old=require.cache[runtimePath];let starts=0;
 const actual=require('../lib/openai-image-runtime');require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{...actual,getOpenAIImageRuntime:()=>({capabilities:{ready:true,models:[{id:'gpt-image-2.6-flare',features:{generation:{ready:true}}}]},runner:{start(){starts++;return new Promise(()=>{});}}})}};
 delete require.cache[require.resolve('../routes/openai-images')];const route=require('../routes/openai-images');
 const quote=quoteDirectImages({...options,n:1,model:'gpt-image-2.6-flare',complexity:'high',outputFormat:'png',background:'auto',resolution:'1k',protocol:'images-generations'});
 const req={headers:{authorization:'Bearer synthetic'}},raw={model:'gpt-image-2.6-flare',prompt:'synthetic',n:1,size:'1:1',resolution:'1k',quality:'low',bestEffortAccepted:true,acceptedPriceMicros:quote.totalMicros,acceptedPricingVersion:quote.pricingVersion};
 const capture=()=>({writeHead(s){this.status=s;},end(b){this.json=JSON.parse(b);}}),a=capture(),b=capture();
 try {
  for (const changed of [{acceptedPriceMicros:1},{acceptedPricingVersion:'old'}]) {
    const mismatch=capture();await route.handleDirectGeneration(req,mismatch,{...raw,...changed},'mismatch','mismatch');
    assert.equal(mismatch.status,400);assert.equal(store.loadDataStore().spendLogs.length,0);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,2000000);assert.equal(starts,0);
  }
  const legacyRaw={...raw,model:options.model};
  const legacyOptions=route.normalizeDirectPayload(legacyRaw,'test@example.invalid').options;
  const legacyHash=require('../lib/common').canonicalPayloadHash({options:{...legacyOptions,images:undefined,mask:undefined},size:'1:1',resolution:'1k',inputManifest:[]});
  const legacyDescriptor=await prepareDirectDescriptor({id:'legacy',email:'test@example.invalid',pricingSnapshot:quoteDirectImages({...options,resolution:'1k'}),options,mainModel:'gpt-6.1-terra'});
  const legacyQuote=quoteDirectImages({...options,resolution:'1k'});
  await store.withDataStoreMutation(data=>data.spendLogs.push({id:'legacy',email:'test@example.invalid',clientRequestId:'legacy',requestHash:legacyHash,status:'completed',settled:true,...legacyDescriptor.admission,pricingSnapshot:legacyQuote,chargedMicros:300000,actualCostMicros:300000}));
  const beforeLegacy=JSON.stringify(row('legacy'));
  const legacyReplay=capture();await route.handleDirectGeneration(req,legacyReplay,{...legacyRaw,acceptedPriceMicros:1},'legacy','legacy');
  assert.equal(legacyReplay.status,200);assert.equal(JSON.stringify(row('legacy')),beforeLegacy);assert.equal(starts,0);
  await store.withDataStoreMutation(data=>{data.spendLogs=data.spendLogs.filter(log=>log.id!=='legacy');});
  const preview=capture();await route.handleImageQuotes(req,preview,raw);assert.equal(preview.status,200);assert.equal(preview.json.totalMicros,quote.totalMicros);assert.equal(preview.json.pricingVersion,quote.pricingVersion);
  await Promise.all([route.handleDirectGeneration(req,a,raw,'same','same'),route.handleDirectGeneration(req,b,raw,'same','same')]);assert.equal(starts,1);assert.equal(store.loadDataStore().spendLogs.length,1);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,2000000-quote.totalMicros);
  const c=capture();await route.handleDirectGeneration(req,c,{...raw,prompt:'different'},'same','same');assert.equal(c.status,409);assert.equal(starts,1);
  const statfs=fs.statfsSync;fs.statfsSync=()=>({bavail:0,bsize:4096});
  try {
    const replay=capture();await route.handleDirectGeneration(req,replay,{...raw,acceptedPriceMicros:1},'same','same');assert.equal(replay.status,200);assert.equal(replay.json.billing.chargedMicros,quote.totalMicros);assert.equal(starts,1);
    const newPrice=capture();await route.handleDirectGeneration(req,newPrice,{...raw,acceptedPriceMicros:1},'new','new');assert.equal(newPrice.status,400);
  }finally{fs.statfsSync=statfs;}
 }
 finally{delete require.cache[require.resolve('../routes/openai-images')];delete require.cache[runtimePath];if(old)require.cache[runtimePath]=old;}
});
