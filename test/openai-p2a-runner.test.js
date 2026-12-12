const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const sharp=require('sharp');
const store=require('../lib/store');
const files=require('../lib/openai-image-files');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
let dir,previous,png;
beforeEach(async()=>{previous=process.env.DATA_DIR;dir=fs.mkdtempSync(path.join(os.tmpdir(),'p2a-'));process.env.DATA_DIR=dir;store.saveDataStore(store.emptyStore());png=await sharp({create:{width:32,height:32,channels:4,background:{r:2,g:3,b:4,alpha:0.5}}}).png().toBuffer();});
afterEach(()=>{if(previous===undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR=previous;fs.rmSync(dir,{recursive:true,force:true});});
async function admit(id='task',extra={}) {
 const descriptor=await prepareDirectDescriptor({id,email:'synthetic@example.invalid',pricingSnapshot:{opaque:'quote'},options:{model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic',...extra}});
 assert.equal(descriptor.ok,true);
 await store.withDataStoreMutation(data=>data.spendLogs.push({id,email:'synthetic@example.invalid',type:'generation',settled:false,chargedMicros:44,pricingSnapshot:{opaque:'quote'},status:'queued',...descriptor.admission}));
 return descriptor;
}
const result=(png,n=1)=>({ok:true,certainty:'received',images:Array.from({length:n},(_,index)=>({index,bytes:png})),issues:[],delivery:'complete',usage:{state:'unknown'}});
function row(id='task'){return store.loadDataStore().spendLogs.find(r=>r.id===id);}
test('n=4 one durable dispatch, duplicate start, all bytes retained, unknown usage and financial fields untouched',async()=>{
 const d=await admit('task',{n:4});let calls=0,release;const gate=new Promise(r=>release=r);
 const runner=createOpenAIImageTaskRunner({client:{async dispatch(){calls++;assert.equal(row().dispatchState,'dispatch_intent');assert.equal(JSON.parse(fs.readFileSync(store.getDataFilePath())).spendLogs[0].dispatchState,'dispatch_intent');await gate;return result(png,4);}}});
 const a=runner.start('task',d),b=runner.start('task',d);assert.equal(a,b);let drained=false;const drain=runner.drain().then(()=>drained=true);await new Promise(r=>setImmediate(r));assert.equal(drained,false);release();assert.equal((await a).state,'result_ready');await drain;
 assert.equal(calls,1);assert.equal(row().imageFiles.length,4);assert.deepEqual(row().actualUsage,{state:'unknown'});assert.equal(row().providerCostUsdMicros,undefined);assert.equal(row().chargedMicros,44);assert.equal(row().settled,false);assert.ok(files.readSpool('task'));assert.ok(!JSON.stringify(row()).includes('base64'));runner.stopScheduling();assert.equal((await runner.start('task',d)).state,'stopped');
});
test('typed lossless native inputs, auxiliary is not reference',async()=>{
 const d=await admit('task',{images:[png,png],markup:png});
 const runner=createOpenAIImageTaskRunner({client:{async dispatch(){return result(png);}}});await runner.start('task',d);
 assert.deepEqual(row().inputFiles.map(f=>f.role),['base','reference','markup']);assert.equal(new Set(row().inputFiles.map(f=>f.fileName)).size,3);
 for(const f of row().inputFiles) assert.deepEqual(fs.readFileSync(path.join(store.getImageStoreDir(),f.fileName)),png);
});
test('unadmitted and cross-account descriptors never dispatch; invalid preparation rejected',async()=>{
 const d=await admit();let calls=0;const runner=createOpenAIImageTaskRunner({client:{dispatch(){calls++;}}});
 await store.withDataStoreMutation(data=>data.spendLogs[0].email='other@example.invalid');assert.equal((await runner.start('task',d)).state,'not_admitted');assert.equal(calls,0);
 const invalid=await prepareDirectDescriptor({id:'bad',email:'a',pricingSnapshot:{},options:{}});assert.equal(invalid.ok,false);
});
test('restart classifies queued versus dispatch unknown without network or financial mutation',async()=>{
 await admit('queued');await admit('marked');await store.withDataStoreMutation(data=>data.spendLogs[1].dispatchState='dispatch_intent');
 const runner=createOpenAIImageTaskRunner({client:{dispatch(){throw new Error('must not post');}}});await runner.recoverLocal();assert.equal(row('queued').executionCertainty,'not_submitted');assert.equal(row('marked').executionCertainty,'unknown');assert.equal(row('marked').chargedMicros,44);
});
test('spool rename fault preserves complete temp; cold local recovery never reposts',async()=>{
 const d=await admit();const rename=fs.renameSync;let fired=false;
 fs.renameSync=function(a,b){if(String(b).endsWith('/pending-results/task.json')){fired=true;throw new Error('injected');}return rename.apply(this,arguments);};
 try {await createOpenAIImageTaskRunner({client:{async dispatch(){return result(png);}}}).start('task',d);} finally {fs.renameSync=rename;}
 assert.ok(fired);assert.ok(fs.existsSync(path.join(dir,'pending-results/task.json.tmp')));
 const runner=createOpenAIImageTaskRunner({client:{dispatch(){assert.fail('no recovery network');}}});await runner.recoverLocal();assert.equal(row().executionState,'result_ready');assert.ok(files.readSpool('task'));
});
test('partial siblings and complete usage preserved; tombstone during dispatch never publishes',async()=>{
 const d=await admit('partial',{n:4});const runner=createOpenAIImageTaskRunner({client:{async dispatch(){return {...result(png),delivery:'partial',issues:[{index:1,code:'invalid_image'}],usage:{state:'complete',textInputTokens:1,imageInputTokens:2,imageOutputTokens:3}};}}});await runner.start('partial',d);assert.equal(row('partial').delivery,'partial');assert.equal(row('partial').providerCostUsdMicros,111);
 const deleted=await admit('deleted');await createOpenAIImageTaskRunner({client:{async dispatch(){await store.withDataStoreMutation(data=>data.spendLogs.find(r=>r.id==='deleted').assetsDeletedAt='tombstone');return result(png);}}}).start('deleted',deleted);assert.equal(row('deleted').imageFiles,undefined);assert.ok(files.readSpool('deleted'));
});
test('mismatched receipt cannot publish and archive failure can retry locally',async()=>{
 const d=await admit();await createOpenAIImageTaskRunner({client:{async dispatch(){return result(png);}}}).start('task',d);
 await store.withDataStoreMutation(data=>{delete data.spendLogs[0].imageFiles;data.spendLogs[0].email='foreign@example.invalid';});
 const runner=createOpenAIImageTaskRunner({client:{dispatch(){assert.fail('network');}}});await runner.recoverLocal();assert.equal(row().imageFiles,undefined);assert.equal(row().status,'attention_required');
});
test('real store pre-rename dispatch failure prevents POST',async()=>{
 const d=await admit();const rename=fs.promises.rename;let calls=0;
 fs.promises.rename=async function(a,b){if(b===store.getDataFilePath()) throw new Error('injected');return rename.apply(this,arguments);};
 try {await assert.rejects(createOpenAIImageTaskRunner({client:{dispatch(){calls++;}}}).start('task',d));} finally {fs.promises.rename=rename;}
 assert.equal(calls,0);assert.equal(row().dispatchState,undefined);
});
test('paid spool fsync and directory-sync faults retain receipt candidates for local recovery',async()=>{
 for(const stage of ['file','directory']) {
  const id=`sync_${stage}`,d=await admit(id);const sync=fs.fsyncSync;let fired=false;
  fs.fsyncSync=function(fd){const stat=fs.fstatSync(fd);const target=fs.readlinkSync(`/proc/self/fd/${fd}`);if(!fired && target.includes('pending-results') && (stage==='file' ? stat.isFile() : stat.isDirectory())){fired=true;throw new Error('injected');}return sync.apply(this,arguments);};
  try {await createOpenAIImageTaskRunner({client:{async dispatch(){return result(png);}}}).start(id,d);} finally {fs.fsyncSync=sync;}
  assert.ok(fired);assert.ok(files.readSpool(id));await createOpenAIImageTaskRunner({client:{dispatch(){assert.fail('network');}}}).recoverLocal();assert.equal(row(id).executionState,'result_ready');
 }
});
test('real post-rename store uncertainty fail-stops dispatch, cold disk marker is evidence',async()=>{
 const d=await admit();const open=fs.promises.open;let calls=0,renamed=false;const rename=fs.promises.rename;
 fs.promises.rename=async function(a,b){const result=await rename.apply(this,arguments);if(b===store.getDataFilePath())renamed=true;return result;};
 fs.promises.open=async function(file,...args){const h=await open.call(this,file,...args);if(file===dir){const sync=h.sync.bind(h);h.sync=async()=>{if(renamed)throw new Error('injected directory sync');return sync();};}return h;};
 try {await assert.rejects(createOpenAIImageTaskRunner({client:{dispatch(){calls++;}}}).start('task',d),{code:'STORE_COMMIT_UNCERTAIN'});} finally {fs.promises.open=open;fs.promises.rename=rename;}
 assert.equal(calls,0);assert.equal(JSON.parse(fs.readFileSync(store.getDataFilePath())).spendLogs[0].dispatchState,'dispatch_intent');assert.equal(store.getDataStoreReadiness().ready,false);
});
