const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
// Fail closed before loading the provider consumer.
for(const [mod,methods] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]])for(const method of methods)mod[method]=()=>{throw new Error('external network forbidden');};
const sharp=require('sharp');
const {prepareBackgroundRequest,createBackgroundImageClient,normalizeResponse}=require('../lib/openai-responses');
const {createRuntimeLoader}=require('../lib/openai-images-config');
const store=require('../lib/store');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic'};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'openai-background-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function transport(handler){const calls=[];return {calls,proxyAgent:(url,_,timeout,strict)=>{assert.equal(strict,true);return{destroy(){}};},request:(settings,cb)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=body=>{calls.push({settings,body:body?JSON.parse(body):null});queueMicrotask(()=>{const res=new EventEmitter();res.destroy=()=>{};res.complete=true;res.statusCode=200;res.headers={};cb(res);res.emit('data',Buffer.from(JSON.stringify(handler(calls.at(-1)))));res.emit('end');});};return req;}};}
test('background submission returns pollable ID, forces image tool and never silently changes unsupported contracts',async t=>{
 const dir=fixture(t),file=path.join(dir,'secret');fs.writeFileSync(file,JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}),{mode:0o600});
 const io=transport(()=>({id:'resp_synthetic',status:'queued',output:[]}));const client=createBackgroundImageClient(createRuntimeLoader(file)(),io);
 const token=await prepareBackgroundRequest(options,'gpt-5.4-mini');assert.equal(token.ok,true);
 assert.equal((await client.submit(token)).responseId,'resp_synthetic');
 assert.equal((await client.submit(token)).ok,false);assert.equal(io.calls.length,1);
 const sent=io.calls[0];assert.equal(sent.settings.hostname,'api.openai.com');assert.equal(sent.settings.path,'/v1/responses');
 assert.equal(sent.body.background,true);assert.equal(sent.body.store,true);assert.equal(sent.body.tools[0].model,options.model);assert.deepEqual(sent.body.tool_choice,{type:'image_generation'});
 await client.retrieve('resp_synthetic');assert.equal(io.calls[1].settings.method,'GET');assert.equal(io.calls[1].settings.path,'/v1/responses/resp_synthetic');
 assert.equal((await client.retrieve('../escape')).ok,false);assert.equal(io.calls.length,2);
 assert.equal((await prepareBackgroundRequest(options)).code,'main_model_unavailable');
 assert.equal((await prepareBackgroundRequest({...options,n:2},'gpt-5.4-mini')).code,'background_count_unsupported');
 assert.equal((await prepareBackgroundRequest({...options,markup:Buffer.from('x')},'gpt-5.4-mini')).code,'background_markup_unsupported');
});
test('response identity validated, valid images preserved separately from unknown image procurement usage',async()=>{
 const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
 const json={id:'resp_done',status:'completed',output:[{type:'image_generation_call',status:'completed',result:png.toString('base64')},{type:'image_generation_call',result:'invalid'}],usage:{input_tokens:2,output_tokens:3,total_tokens:5}};
 const result=await normalizeResponse(json,'resp_done');assert.equal(result.result.images.length,1);assert.equal(result.result.delivery,'partial');assert.equal(result.result.usage.state,'unknown');assert.equal(result.mainUsage.totalTokens,5);
 assert.equal((await normalizeResponse(json,'resp_foreign')).ok,false);assert.equal((await normalizeResponse({...json,status:'invented'})).ok,false);
});
test('durable response ID survives runner restart, failed GET retries same ID with one POST and local receipt recovery',async t=>{
 const dir=fixture(t),previous=process.env.DATA_DIR;process.env.DATA_DIR=dir;t.after(()=>{if(previous===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=previous;});store.saveDataStore(store.emptyStore());
 const d=await prepareDirectDescriptor({id:'async_task',email:'synthetic@example.invalid',pricingSnapshot:{opaque:'unchanged'},options,mainModel:'gpt-5.4-mini'});assert.equal(d.ok,true);
 await store.withDataStoreMutation(data=>data.spendLogs.push({id:'async_task',email:'synthetic@example.invalid',type:'generation',status:'queued',settled:false,chargedMicros:42,pricingSnapshot:{opaque:'unchanged'},...d.admission}));
 let posts=0,gets=0;const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
 const client={async submit(){posts++;assert.equal(store.loadDataStore().spendLogs[0].dispatchState,'dispatch_intent');return{ok:true,responseId:'resp_saved',status:'queued',terminal:false};},async retrieve(id){gets++;assert.equal(id,'resp_saved');if(gets===1)return{ok:false,certainty:'unknown'};return normalizeResponse({id,status:'completed',output:[{type:'image_generation_call',result:png.toString('base64')}],usage:{input_tokens:2,output_tokens:3,total_tokens:5}},id);}};
 const first=createOpenAIImageTaskRunner({client});assert.equal((await first.start('async_task',d)).state,'background_pending');
 assert.equal(JSON.parse(fs.readFileSync(store.getDataFilePath())).spendLogs[0].providerResponseId,'resp_saved');first.stopScheduling();await first.drain();
 const second=createOpenAIImageTaskRunner({client});await second.recoverLocal();assert.equal(store.loadDataStore().spendLogs[0].status,'processing');
 assert.equal((await second.pollPending({force:true}))[0].state,'background_pending');assert.equal((await second.pollPending({force:true}))[0].state,'result_ready');
 const log=store.loadDataStore().spendLogs[0];assert.equal(log.imageFiles.length,1);assert.equal(log.mainModelUsage.totalTokens,5);assert.equal(log.actualUsage.state,'unknown');assert.equal(log.chargedMicros,42);assert.equal(log.settled,false);assert.equal(posts,1);assert.equal(gets,2);
 await second.pollPending();assert.equal(gets,2);assert.ok(!JSON.stringify(log).includes('base64'));
});
