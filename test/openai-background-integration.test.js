const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Readable}=require('node:stream');
// No provider DNS/socket is possible, even if a route regresses.
for(const [mod,methods] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const method of methods)mod[method]=()=>{throw new Error('external network forbidden');};
const store=require('../lib/store');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
const {prepare,saveFixture}=require('./auth-fixture.cjs');
const {handleGeneration,handleTask}=require('../routes/api-market');
const spend=require('../lib/spend-logs');
const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic'};
function environment(t){const previous=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'openai-integration-'));process.env.DATA_DIR=dir;t.after(()=>{if(previous===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=previous;fs.rmSync(dir,{recursive:true,force:true});});store.saveDataStore(store.emptyStore());return dir;}
async function admitted(){const d=await prepareDirectDescriptor({id:'async_task',email:'test@example.invalid',pricingSnapshot:{opaque:true},options,mainModel:'gpt-5.4-mini'});await store.withDataStoreMutation(data=>data.spendLogs.push({id:'async_task',email:'test@example.invalid',type:'generation',status:'queued',settled:false,chargedMicros:19,pricingSnapshot:{opaque:true},...d.admission}));return d;}
function capture(){return{writeHead(status){this.status=status;},end(body){this.json=JSON.parse(body);}};}
function authData(){return prepare({...store.emptyStore(),users:{'test@example.invalid':{email:'test@example.invalid',active:true,balanceMicros:123000000}},sessions:{synthetic:{email:'test@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z'}}});}
test('background acknowledgement journal recovers ID after failed store commit without submitting twice',async t=>{
 environment(t);const d=await admitted();const rename=fs.promises.rename;let posts=0;
 const runner=createOpenAIImageTaskRunner({client:{async submit(){posts++;fs.promises.rename=async()=>{throw new Error('injected store failure');};return{ok:true,responseId:'resp_durable',status:'queued',terminal:false};},async retrieve(){throw new Error('not needed');}}});
 try{await assert.rejects(runner.start('async_task',d));}finally{fs.promises.rename=rename;}
 assert.equal(posts,1);assert.equal(store.loadDataStore().spendLogs[0].providerResponseId,undefined);
 const restored=createOpenAIImageTaskRunner({client:{async submit(){assert.fail('no second POST');},async retrieve(){return{ok:false};}}});await restored.recoverLocal();assert.equal(store.loadDataStore().spendLogs[0].providerResponseId,'resp_durable');assert.equal(store.loadDataStore().spendLogs[0].status,'processing');
});
test('GET result cannot be adopted after account identity changes while awaiting provider',async t=>{
 environment(t);const d=await admitted();const client={async submit(){return{ok:true,responseId:'resp_owned',status:'queued',terminal:false};},async retrieve(){await store.withDataStoreMutation(data=>data.spendLogs[0].email='other@example.invalid');return{ok:true,responseId:'resp_owned',status:'completed',terminal:true};}};
 const runner=createOpenAIImageTaskRunner({client});await runner.start('async_task',d);assert.equal((await runner.pollPending({force:true}))[0].state,'blocked');assert.equal(store.loadDataStore().spendLogs[0].providerStatus,'queued');
});
test('official model route is gated before billing and CPA, task query never enters legacy Market refresh',async t=>{
 environment(t);saveFixture(authData());const before=store.loadDataStore();
 const req=Readable.from([Buffer.from(JSON.stringify({model:options.model,prompt:'test'}))]);req.method='POST';req.headers={authorization:'Bearer synthetic','idempotency-key':'synthetic-key'};const res=capture();await handleGeneration(req,res,{apiKey:''});
 assert.equal(res.status,503);assert.equal(res.json.error.code,'openai_images_unavailable');assert.deepEqual(store.loadDataStore(),before);
 await store.withDataStoreMutation(data=>data.spendLogs.push({id:'local',email:'test@example.invalid',type:'generation',provider:'openai-direct',taskId:'openai_local',status:'processing',settled:false,chargedMicros:10}));
 const result=capture();await handleTask({method:'GET',headers:{authorization:'Bearer synthetic'}},result,'/api/api-market/v1/tasks/openai_local',{apiKey:''});assert.equal(result.status,200);assert.equal(result.json.provider,'openai-direct');
 const log=store.loadDataStore().spendLogs[0];assert.equal(spend.logNeedsRefresh(log),false);assert.equal(spend.applyTaskJsonToLog(store.loadDataStore(),log,{status:'failed'}),false);assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,123000000);
});
