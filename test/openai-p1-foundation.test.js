const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
// Install before provider modules are consumed. All tests are injected/offline.
for (const [module, methods] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]]) {
  for (const method of methods) module[method] = () => { throw new Error('Real network forbidden in Phase1 tests'); };
}
const sharp = require('sharp');
const registry = require('../lib/image-models');
const config = require('../lib/openai-images-config');
const pricing = require('../lib/openai-images-pricing');
const adapter = require('../lib/openai-images');
const model = 'gpt-image-2.5-flare';
const options = {model,quality:'low',width:1024,height:1024,prompt:'synthetic',n:1};
function fixture(t, value={apiKey:'synthetic-key',proxyUrl:'http://synthetic:secret@127.0.0.1:9999'}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'openai-p1-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'private.json'); fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  return {file,load:config.createRuntimeLoader(file)};
}
const png = (width=16,height=16,alpha=1) => sharp({create:{width,height,channels:4,background:{r:0,g:0,b:0,alpha}}}).png().toBuffer();
function fakeTransport(handler) {
  const calls=[]; const agents=[];
  return { calls,agents,proxyAgent:(...args)=>{ const agent={args,destroyed:false,destroy(){this.destroyed=true;}}; agents.push(agent);return agent; },
    request:(settings,callback)=>{ const req=new EventEmitter();req.destroy=()=>{req.destroyed=true;};req.end=body=>{calls.push({settings,body:JSON.parse(body)});queueMicrotask(()=>handler(callback,req));};return req; } };
}
function respond(callback,status,body,headers={}) {
  const res=new EventEmitter();res.statusCode=status;res.headers=headers;res.complete=true;res.destroy=()=>{res.destroyed=true;};
  callback(res);res.emit('data',Buffer.from(typeof body==='string' ? body : JSON.stringify(body)));res.emit('end');return res;
}
test('registry is deeply immutable, legacy readable but not selectable',()=>{
  const models=registry.getImageModels();assert.equal(models.filter(m=>m.selectable).length,3);
  assert.equal(registry.getImageModel('gpt-image-2-official').selectable,false);
  assert.equal(registry.getImageModel('unknown'),null);
  assert.ok(Object.isFrozen(models[1].capabilities.count));
  assert.equal(registry.isDirectImageModel(model+'-2026-09-08'),true);
});
test('private cached runtime redacts credentials and never asserts verified access',t=>{
  const {file,load}=fixture(t);const runtime=load();assert.equal(runtime.configured,true);assert.equal(runtime.ready,false);
  assert.doesNotMatch(JSON.stringify(runtime),/synthetic|127|private/);
  fs.unlinkSync(file);assert.equal(load(),runtime);
  assert.throws(()=>config.withRuntime({...runtime},()=>{}),/unavailable/);
});
test('private config rejects unsafe modes, symlinks, fields, headers, proxies; caches failure',t=>{
  const {file}=fixture(t);
  fs.chmodSync(file,0o644);const load=config.createRuntimeLoader(file);assert.equal(load().configured,false);fs.chmodSync(file,0o600);assert.equal(load().configured,false);
  const link=file+'.link';fs.symlinkSync(file,link);assert.equal(config.createRuntimeLoader(link)().configured,false);
  for (const value of [{apiKey:'x\r\ny',proxyUrl:'http://localhost'}, {apiKey:'x',proxyUrl:'socks5://localhost'}, {apiKey:'x',proxyUrl:'http://localhost/path'}, {apiKey:'x',proxyUrl:'http://localhost',enabled:true}, {apiKey:'x',proxyUrl:'http://%zz:x@localhost'}]) {
    fs.writeFileSync(file,JSON.stringify(value));assert.equal(config.createRuntimeLoader(file)().configured,false);
  }
  fs.chmodSync(file,0o1600);assert.equal(config.createRuntimeLoader(file)().configured,false);fs.chmodSync(file,0o600);
  fs.writeFileSync(file,'x'.repeat(5000));assert.equal(config.createRuntimeLoader(file)().configured,false);
  assert.equal(config.createRuntimeLoader('relative')().configured,false);
});
test('owner-approved fixed output selling price covers platform input risk; actual usage is never guessed zero',()=>{
  assert.deepEqual(pricing.APPROVED_COEFFICIENTS,{low:10.5,medium:12,high:13.5});
  assert.deepEqual(pricing.FLOORS_RMB_MICROS,{'1k':300000,'2k':550000,'4k':850000});
  for (const quality of ['low','medium','high']) {
    assert.equal(pricing.getQualityPricingReadiness(quality).ready,true);
    const quote=pricing.quoteDirectImages({...options,quality,resolution:'1k'});
    assert.equal(quote.ok,true);assert.equal(quote.platformCoversInputAndMainModel,true);assert.equal(quote.isFixedPrice,true);
  }
  for (const quality of ['xhigh','max','auto','__proto__']) {assert.equal(pricing.getQualityPricingReadiness(quality).ready,false);assert.equal(pricing.quoteDirectImages({...options,quality,resolution:'1k'}).ok,false);}
  for (const usage of [null,{}, {input_tokens:0,output_tokens:0}, {input_tokens:3,output_tokens:2,input_tokens_details:{text_tokens:1,image_tokens:1}}]) assert.equal(pricing.normalizeUsage(usage).state,'unknown');
  const usage={input_tokens:3,output_tokens:4,total_tokens:7,input_tokens_details:{text_tokens:1,image_tokens:2}};
  assert.equal(pricing.normalizeUsage(usage).providerCostUsdMicros,141);
  assert.equal(pricing.normalizeUsage({...usage,output_tokens_details:{image_tokens:3,text_tokens:1}}).state,'unknown');
  assert.equal(pricing.normalizeUsage({...usage,output_tokens:Number.MAX_SAFE_INTEGER}).state,'unknown');
});
test('preparation rejects unsupported payloads before any dispatch',async()=>{
  for (const patch of [{quality:'auto'},{n:5},{prompt:'x'.repeat(8001)},{outputFormat:'jpeg',background:'transparent'},{outputCompression:80},{width:1025},{response_format:'b64_json'},{images:['https://untrusted.invalid/x']},{images:Array(17).fill(Buffer.from('x'))},{mask:Buffer.from('x')},{images:[Buffer.alloc(5*1024*1024+1)]}]) {
    assert.equal((await adapter.prepareRequest({...options,...patch})).ok,false,JSON.stringify(Object.keys(patch)));
  }
});
test('native edits retain base plus separate alpha PNG references and verified JSON schema',async t=>{
  const base=await png(),aux=await png(16,16,0);
  const runtime=fixture(t).load();
  for (const role of ['markup','mask']) {
    const token=await adapter.prepareRequest({...options,images:[base],[role]:aux});assert.equal(token.ok,true);
    const fake=fakeTransport(callback=>respond(callback,400,'secret upstream body'));
    const result=await adapter.createImageClient(runtime,fake).dispatch(token);
    assert.equal(result.certainty,'rejected');const {body}=fake.calls[0];
    assert.equal(body.images[0].image_url,`data:image/png;base64,${base.toString('base64')}`);
    assert.equal(body[role].image_url,`data:image/png;base64,${aux.toString('base64')}`);
    assert.equal(fake.calls[0].settings.path,'/v1/images/edits');assert.equal(body.response_format,undefined);
  }
  for (const patch of [{markup:aux,mask:aux},{markup:base},{mask:await png(32,16,0)},{markup:Buffer.from('invalid')}]) assert.equal((await adapter.prepareRequest({...options,images:[base],...patch})).ok,false);
});
test('generation exact destination and dedicated proxy, normalized siblings and unknown usage',async t=>{
  const image=(await png()).toString('base64');
  const fake=fakeTransport(callback=>respond(callback,200,{data:[{b64_json:image},{b64_json:'not base64'}],usage:{}},{'x-request-id':'req_safe'}));
  const token=await adapter.prepareRequest({...options,model:model+'-2026-09-08',n:2,outputFormat:'webp',outputCompression:80});
  const result=await adapter.createImageClient(fixture(t).load(),fake).dispatch(token);
  assert.equal(result.ok,true);assert.equal(result.images.length,1);assert.equal(result.delivery,'partial');assert.equal(result.usage.state,'unknown');assert.equal(result.requestId,'req_safe');
  const call=fake.calls[0];assert.equal(call.settings.hostname,'api.openai.com');assert.equal(call.settings.path,'/v1/images/generations');assert.equal(call.settings.rejectUnauthorized,true);
  assert.equal(call.body.model,model+'-2026-09-08');assert.equal(call.body.response_format,undefined);
  assert.equal(fake.agents[0].args[0],'http://synthetic:secret@127.0.0.1:9999/');assert.equal(fake.agents[0].args[2],15000);assert.equal(fake.agents[0].destroyed,true);
});
test('transport errors, redirects, malformed responses, aborts do not retry or leak',async t=>{
  const runtime=fixture(t).load();
  for (const [status,body,certainty] of [[302,'secret','unknown'],[401,'secret','rejected'],[429,'secret','rejected'],[500,'secret','unknown'],[200,'not json','unknown'],[200,{data:[]},'unknown'],[400,'x'.repeat(4097),'unknown']]) {
    const fake=fakeTransport(callback=>respond(callback,status,body));const result=await adapter.createImageClient(runtime,fake).dispatch(await adapter.prepareRequest(options));
    assert.equal(result.certainty,certainty);assert.equal(fake.calls.length,1);assert.doesNotMatch(JSON.stringify(result),/secret|synthetic|Bearer/);assert.equal(fake.agents[0].destroyed,true);
  }
  const token=await adapter.prepareRequest(options);
  const fake=fakeTransport(()=>{}),controller=new AbortController();const pending=adapter.createImageClient(runtime,fake).dispatch(token,{signal:controller.signal});controller.abort();assert.equal((await pending).certainty,'unknown');assert.equal(fake.calls.length,1);assert.equal(fake.agents[0].destroyed,true);
  const stopped=new AbortController();stopped.abort();assert.equal((await adapter.createImageClient(runtime,fake).dispatch(await adapter.prepareRequest(options),{signal:stopped.signal})).certainty,'not_submitted');
  assert.equal((await adapter.createImageClient({},fake).dispatch(await adapter.prepareRequest(options))).code,'configuration_unavailable');
});
