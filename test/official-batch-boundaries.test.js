const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const store=require('../lib/store'),runtime=require('../lib/openai-image-runtime'),runnerModule=require('../lib/openai-image-task-runner');
const pricing=require('../lib/openai-images-pricing'),{canonicalPayloadHash}=require('../lib/common');
const email='boundaries@example.invalid',model='gpt-image-2.6-sunburst';
const raw={model,prompt:'boundary fixture',n:4,quality:'low',complexity:'low',output_format:'png',resolution:'1k',size:'1:1',use_responses:false,bestEffortAccepted:true,acceptedPriceMicros:1600000,acceptedPricingVersion:pricing.FORMAT_POLICY.version};
async function fixture(t,{prepare,mutation,limit}={}){
 const old={dir:process.env.DATA_DIR,limit:process.env.MAX_ACTIVE_REQUESTS,runtime:runtime.getOpenAIImageRuntime,prepare:runnerModule.prepareDirectDescriptor,mutation:store.withDataStoreMutation};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batch-boundary-'));process.env.DATA_DIR=dir;if(limit)process.env.MAX_ACTIVE_REQUESTS=String(limit);
 require('./auth-fixture.cjs').saveFixture({...store.emptyStore(),users:{[email]:{email,active:true,balanceMicros:10000000}},sessions:{synthetic:{email,expiresAt:'2099-01-01T00:00:00.000Z'}}});
 const starts=[];runtime.getOpenAIImageRuntime=()=>({capabilities:{ready:true,models:[{id:model,features:{generation:{ready:true},edit:{ready:true}}}]},runner:{start:async(id,d)=>{starts.push({id,d});}}});
 if(prepare)runnerModule.prepareDirectDescriptor=prepare(old.prepare);
 if(mutation)store.withDataStoreMutation=mutation(old.mutation);
 const key=require.resolve('../routes/openai-images');delete require.cache[key];const route=require(key);
 t.after(()=>{runtime.getOpenAIImageRuntime=old.runtime;runnerModule.prepareDirectDescriptor=old.prepare;store.withDataStoreMutation=old.mutation;delete require.cache[key];for(const [k,v]of[['DATA_DIR',old.dir],['MAX_ACTIVE_REQUESTS',old.limit]]){if(v===undefined)delete process.env[k];else process.env[k]=v;}fs.rmSync(dir,{recursive:true,force:true});});
 const call=async(body=raw,id='boundaries')=>{let status,bodyOut;await route.handleDirectGeneration({headers:{cookie:'imageGenToken=synthetic'}},{writeHead(s){status=s;},end(b){bodyOut=JSON.parse(b);}},body,id,true);return {status,body:bodyOut};};
 return {route,call,starts,dir};
}
test('concurrent identical admission is one debit/group; capacity counts groups, not children',async t=>{
 const f=await fixture(t,{limit:1});const responses=await Promise.all([f.call(),f.call(),f.call()]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,200,202]);assert.equal(new Set(responses.map(r=>r.body.batchId)).size,1);assert.equal(f.starts.length,4);assert.equal(store.loadDataStore().spendLogs.length,4);assert.equal(store.loadDataStore().users[email].balanceMicros,8400000);assert.equal(require('../lib/task-workspace').activeRequestCount(store.loadDataStore(),email),1);assert.equal((await f.call(raw,'different')).status,409);assert.equal(f.starts.length,4);
 for(const n of [1,2,3])assert.equal((await f.call({...raw,n})).status,409);
});
test('failure while preparing a later child never charges, admits logs or starts provider',async t=>{
 let count=0;const f=await fixture(t,{prepare:original=>async options=>++count===3?{ok:false}:original(options)});assert.equal((await f.call()).status,400);assert.equal(count,3);assert.equal(store.loadDataStore().users[email].balanceMicros,10000000);assert.equal(store.loadDataStore().spendLogs.length,0);assert.equal(f.starts.length,0);
});
test('uncertain atomic store commit stops before any child starts',async t=>{
 let calls=0;const uncertain=Object.assign(new Error('synthetic commit uncertainty'),{code:'STORE_COMMIT_UNCERTAIN'});const f=await fixture(t,{mutation:original=>async fn=>{if(++calls===2)throw uncertain;return original(fn);}});await assert.rejects(f.call(),e=>e===uncertain);assert.equal(f.starts.length,0);assert.equal(store.loadDataStore().spendLogs.length,0);assert.equal(store.loadDataStore().users[email].balanceMicros,10000000);
});
test('invalid quantities and stale total reject before admission; n1 identity remains its original shape',async t=>{
 const f=await fixture(t);for(const n of [0,5,2.5,'4'])assert.equal((await f.call({...raw,n})).status,400);assert.equal((await f.call({...raw,acceptedPriceMicros:400000})).status,400);assert.equal(store.loadDataStore().spendLogs.length,0);
 const single={...raw,n:1,acceptedPriceMicros:400000};const response=await f.call(single,'single');assert.equal(response.status,202);assert.equal(response.body.batchId,undefined);const log=store.loadDataStore().spendLogs[0],normalized=f.route.normalizeDirectPayload(single,email);const hash=canonicalPayloadHash({options:{...normalized.options,images:undefined,mask:undefined},size:normalized.size,resolution:normalized.resolution,inputManifest:[],useResponses:false});assert.equal(log.requestHash,hash);assert.equal(log.batchId,undefined);assert.equal(log.settings.n,1);assert.equal(f.starts.length,1);
});
test('safe group projection never exposes execution secrets or resurrects closed uncertainty',()=>{
 const unit={id:'a',type:'generation',email,model,batchId:'batch_a',batchSize:2,batchIndex:0,settings:{n:1,use_responses:true},taskId:'openai_a',status:'completed',settled:true,chargedMicros:400000,actualCostMicros:400000,estimatedCostMicros:400000,imageFiles:[],executionDigest:'secret-digest',providerResponseId:'resp_secret',stagedInputs:[{token:'secret-upload'}]};
 const failed={...unit,id:'b',batchIndex:1,status:'submission_refunded_closed',chargedMicros:0,actualCostMicros:0,executionCertainty:'unknown'};
 const dto=runtime.publicDirectBatch([failed,unit]);assert.equal(dto.status,'partial');assert.equal(dto.active,false);assert.equal(dto.requestedCount,2);assert.equal(dto.settings.use_responses,true);assert.deepEqual(dto.children.map(c=>c.id),['a','b']);for(const secret of ['secret-digest','resp_secret','secret-upload'])assert.equal(JSON.stringify(dto).includes(secret),false);
});

test('accepted batch replays saved inputs after staging removal without new preparation or starts',async t=>{
 const f=await fixture(t);const bytes=await require('sharp')({create:{width:32,height:32,channels:3,background:'#abc'}}).png().toBuffer();const upload=await require('../lib/direct-image-uploads').stageImage(email,bytes);
 const body={...raw,image_inputs:[upload.token],acceptedPriceMicros:1600000};const first=await f.call(body,'staged');assert.equal(first.status,202);assert.equal(f.starts.length,4);
 fs.unlinkSync(path.join(f.dir,'direct-uploads',upload.token+'.json'));fs.unlinkSync(path.join(f.dir,'direct-uploads',upload.token+'.image'));
 const again=await f.call(body,'staged');assert.equal(again.status,200);assert.equal(again.body.batchId,first.body.batchId);assert.equal(again.body.children.length,4);assert.equal(f.starts.length,4);assert.equal(store.loadDataStore().users[email].balanceMicros,8400000);assert.equal((await f.call({...body,n:3},'staged')).status,409);
});
