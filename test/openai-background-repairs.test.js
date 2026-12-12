const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
for(const [mod,names] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const name of names)mod[name]=()=>{throw new Error('network forbidden');};
const sharp=require('sharp'),store=require('../lib/store'),disk=require('../lib/openai-image-files');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
const {normalizeResponse}=require('../lib/openai-responses');
const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic'};
function env(t){const old=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'background-repair-'));process.env.DATA_DIR=dir;t.after(()=>{if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});});store.saveDataStore(store.emptyStore());return dir;}
async function admit(id){const d=await prepareDirectDescriptor({id,email:'test@example.invalid',pricingSnapshot:{opaque:true},options,mainModel:'gpt-5.4-mini'});await store.withDataStoreMutation(data=>data.spendLogs.push({id,email:'test@example.invalid',type:'generation',status:'queued',settled:false,chargedMicros:19,pricingSnapshot:{opaque:true},...d.admission}));return d;}
const row=id=>store.loadDataStore().spendLogs.find(l=>l.id===id);
const image=()=>sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
async function response(id,png,status='completed'){return normalizeResponse({id:`resp_${id}`,status,output:[{type:'image_generation_call',status:'completed',result:png.toString('base64')}]});}
test('nonterminal paid image bytes are durable privately and do not finalize response or charge',async t=>{
 env(t);const d=await admit('progress'),png=await image();let posts=0;
 const runner=createOpenAIImageTaskRunner({client:{async submit(){posts++;return response('progress',png,'in_progress');},async retrieve(){return{ok:false};}}});
 assert.equal((await runner.start('progress',d)).state,'background_pending');const receipts=disk.readProgressSpools('progress');assert.equal(receipts.length,1);assert.equal(receipts[0].envelope.images[0].base64,png.toString('base64'));assert.equal(row('progress').imageFiles,undefined);assert.equal(row('progress').chargedMicros,19);assert.equal(row('progress').settled,false);
 await createOpenAIImageTaskRunner({client:{async submit(){assert.fail('no POST');},async retrieve(){return{ok:false};}}}).recoverLocal();assert.equal(row('progress').executionState,'background_pending');assert.equal(posts,1);
});
test('ID journal rename/fsync faults still independently preserve terminal images and recover locally',async t=>{
 env(t);const png=await image();
 for(const stage of ['rename','file-sync','dir-sync']) {
  const id=stage.replaceAll('-','_'),d=await admit(id);let posts=0;
  const rename=fs.renameSync,sync=fs.fsyncSync;
  if(stage==='rename')fs.renameSync=function(a,b){if(String(b).includes('pending-responses'))throw new Error('journal rename');return rename.apply(this,arguments);};
  else fs.fsyncSync=function(fd){const p=fs.readlinkSync(`/proc/self/fd/${fd}`),stat=fs.fstatSync(fd);if(p.includes('pending-responses') && (stage==='dir-sync'?stat.isDirectory():stat.isFile()))throw new Error('journal sync');return sync.apply(this,arguments);};
  try {await assert.rejects(createOpenAIImageTaskRunner({client:{async submit(){posts++;return response(id,png);},async retrieve(){assert.fail('no GET');}}}).start(id,d));}
  finally{fs.renameSync=rename;fs.fsyncSync=sync;}
  assert.equal(disk.readSpool(id).envelope.images[0].base64,png.toString('base64'));
  await createOpenAIImageTaskRunner({client:{async submit(){assert.fail('no POST');},async retrieve(){assert.fail('no GET');}}}).recoverLocal();assert.equal(row(id).executionState,'result_ready');assert.equal(posts,1);assert.equal(row(id).chargedMicros,19);
 }
});
test('settings and typed-manifest mutations cannot adopt old receipt or poll',async t=>{
 env(t);
 for(const change of ['quality','manifest']) {
  const d=await admit(change);let gets=0;
  const runner=createOpenAIImageTaskRunner({client:{async submit(){return{ok:true,responseId:`resp_${change}`,status:'queued'};},async retrieve(){gets++;return{ok:false};}}});await runner.start(change,d);
  await store.withDataStoreMutation(data=>{const l=data.spendLogs.find(l=>l.id===change);if(change==='quality')l.executionSettings.quality='high';else l.inputManifest.push({role:'mask',sourceIndex:0,sha256:'a'.repeat(64)});});
  await runner.pollPending({force:true});await runner.recoverLocal({retry:true});assert.equal(gets,0);assert.equal(row(change).status,'attention_required');assert.equal(row(change).chargedMicros,19);
 }
});
test('damaged oldest spool retains evidence and cannot starve healthy later task',async t=>{
 const dir=env(t);const bad=await admit('bad'),good=await admit('good'),png=await image();let gets=0;
 const runner=createOpenAIImageTaskRunner({client:{async submit(token){return{ok:true,responseId:posts++===0?'resp_bad':'resp_good',status:'queued'};},async retrieve(id){gets++;assert.equal(id,'resp_good');return response('good',png);}}});let posts=0;
 await runner.start('bad',bad);await runner.start('good',good);fs.mkdirSync(path.join(dir,'pending-results'),{mode:0o700});const file=path.join(dir,'pending-results/bad.json.tmp');fs.writeFileSync(file,'{',{mode:0o600});
 const results=await runner.pollPending({force:true});assert.equal(results.length,2);assert.equal(row('bad').status,'attention_required');assert.equal(row('good').executionState,'result_ready');assert.equal(gets,1);assert.equal(posts,2);assert.equal(fs.readFileSync(file,'utf8'),'{');assert.equal(row('bad').chargedMicros,19);
});
test('ordinary direct poll error does not suppress legacy background refresh',async t=>{
 env(t);let legacy=0;
 const overrides={
  '../lib/api-market-config':{loadApiMarketConfig:()=>({apiKey:'synthetic'})},
  '../lib/image-task-runner':{async recoverTasks(){}},
  '../lib/openai-image-runtime':{getOpenAIImageRuntime:()=>({runner:{async pollPending(){throw new Error('local receipt fault');}}})},
  '../lib/spend-logs':{markStaleSubmittingUnknown:()=>false,logNeedsRefresh:()=>true,async refreshLogsFromUpstream(){legacy++;}}
 };
 const previous=[];
 for(const [name,exports] of Object.entries(overrides)){const id=require.resolve(name);previous.push([id,require.cache[id]]);require.cache[id]={id,filename:id,loaded:true,exports};}
 const backgroundPath=require.resolve('../lib/background-refresh'),oldBackground=require.cache[backgroundPath];delete require.cache[backgroundPath];
 const error=console.error;console.error=()=>{};
 try {await store.withDataStoreMutation(data=>data.spendLogs.push({id:'legacy',type:'generation',status:'processing'}));await require('../lib/background-refresh').refreshPendingLogsInBackground();assert.equal(legacy,1);}
 finally {console.error=error;delete require.cache[backgroundPath];if(oldBackground)require.cache[backgroundPath]=oldBackground;for(const [id,value] of previous){delete require.cache[id];if(value)require.cache[id]=value;}}
});

test('fresh process recovery restores acknowledged ID without POST or network',async t=>{
 const dir=env(t),d=await admit('cold');
 await createOpenAIImageTaskRunner({client:{async submit(){return{ok:true,responseId:'resp_cold',status:'queued'};},async retrieve(){return{ok:false};}}}).start('cold',d);
 const code=`for(const [mod,names] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const name of names)mod[name]=()=>{throw new Error('network forbidden');};const store=require('./lib/store');const {createOpenAIImageTaskRunner}=require('./lib/openai-image-task-runner');const runner=createOpenAIImageTaskRunner({client:{async submit(){throw new Error('POST forbidden');},async retrieve(){throw new Error('GET forbidden');}}});runner.recoverLocal().then(()=>{const log=store.loadDataStore().spendLogs[0];console.log(JSON.stringify({id:log.providerResponseId,state:log.executionState,charge:log.chargedMicros}));}).catch(()=>process.exitCode=1);`;
 const child=require('node:child_process').spawnSync(process.execPath,['-e',code],{cwd:path.join(__dirname,'..'),env:{PATH:process.env.PATH,DATA_DIR:dir},encoding:'utf8',timeout:10000});
 assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),{id:'resp_cold',state:'background_pending',charge:19});
});

test('first private directory creation fsyncs its parent before file publication',async t=>{
 const dir=env(t),sync=fs.fsyncSync,rename=fs.renameSync,events=[];const png=await image();
 fs.fsyncSync=function(fd){events.push(['sync',fs.readlinkSync(`/proc/self/fd/${fd}`)]);return sync.apply(this,arguments);};fs.renameSync=function(a,b){events.push(['rename',String(b)]);return rename.apply(this,arguments);};
 try {disk.writeResponseReceipt('a',{id:'a'});disk.writeSpool('b',{id:'b'});await disk.saveAsset('c','result',0,png,'result');}
 finally{fs.fsyncSync=sync;fs.renameSync=rename;}
 for(const sub of ['pending-responses','pending-results','images']){const index=events.findIndex(e=>e[0]==='rename' && e[1].includes(`/${sub}/`));assert.ok(index>0,sub);assert.ok(events.slice(0,index).some(e=>e[0]==='sync'&&e[1]===dir),sub);}
});
test('missing siblings and excessive image calls remain partial evidence with valid bytes',async()=>{
 const png=await image();
 for(const missing of [undefined,'']) {const r=await normalizeResponse({id:'resp_partial',status:'completed',output:[{type:'image_generation_call',result:png.toString('base64')},{type:'image_generation_call',result:missing}]});assert.equal(r.result.images.length,1);assert.equal(r.result.delivery,'partial');assert.ok(r.result.issues.some(i=>i.index===1 && i.code==='invalid_image'));}
 const r=await normalizeResponse({id:'resp_excess',status:'completed',output:Array.from({length:11},()=>({type:'image_generation_call',result:png.toString('base64')}))});assert.equal(r.result.delivery,'partial');assert.ok(r.result.issues.some(i=>i.code==='image_count_mismatch'));
});
