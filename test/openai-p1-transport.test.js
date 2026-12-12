const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {EventEmitter}=require('node:events');
const net=require('node:net'),tls=require('node:tls'),https=require('node:https');
// Real networking is denied before any provider module is loaded.
for (const [module,names] of [[net,['connect','createConnection']],[tls,['connect']],[https,['request','get']],[require('node:dns'),['lookup','resolve']]]) for(const name of names) module[name]=()=>{throw new Error('Real network forbidden');};
const {createRuntimeLoader}=require('../lib/openai-images-config');
const {createImageClient,prepareRequest,normalizeResult,LIMITS}=require('../lib/openai-images');
const {createProxyAgent}=require('../lib/proxy-agent');
const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'test'};
function runtime(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'openai-p1-transport-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));const file=path.join(dir,'secret');fs.writeFileSync(file,JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}),{mode:0o600});return createRuntimeLoader(file)();}
function socket(){const value=new EventEmitter();value.destroyed=false;value.setTimeout=()=>{};value.write=()=>{};value.destroy=()=>{value.destroyed=true;};return value;}
for(const stage of ['tcp','connect','proxy-tls','target-tls']) test(`dedicated proxy ${stage} separate connection deadline tears down sockets`,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const sockets=[];
  t.mock.method(net,'connect',()=>{const s=socket();sockets.push(s);return s;});
  t.mock.method(tls,'connect',settings=>{assert.equal(settings.rejectUnauthorized,true);if(settings.socket)assert.equal(settings.servername,'api.openai.com');const s=socket();sockets.push(s);return s;});
  const agent=createProxyAgent(stage==='proxy-tls'?'https://proxy.invalid':'http://proxy.invalid',undefined,15,true);
  let error;agent.createConnection({hostname:'api.openai.com',port:443},value=>{error=value;});
  if(['connect','target-tls'].includes(stage))sockets[0].emit('connect');
  if(stage==='target-tls')sockets[0].emit('data',Buffer.from('HTTP/1.1 200 OK\r\n\r\n'));
  t.mock.timers.tick(16);assert.ok(error);assert.ok(sockets.every(s=>s.destroyed));agent.destroy();
});
test('overall deadline bounds trickling response and teardown; no retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});let calls=0,req,res;const agent=socket();
  const client=createImageClient(runtime(t),{proxyAgent:()=>agent,request:(_options,callback)=>{
    calls++;req=socket();req.end=()=>{res=socket();res.statusCode=200;res.headers={};res.complete=false;callback(res);res.emit('data',Buffer.from('{'));};return req;
  }});
  const pending=client.dispatch(await prepareRequest(options));
  t.mock.timers.tick(LIMITS.overallMs-1);res.emit('data',Buffer.from(' '));t.mock.timers.tick(2);
  assert.deepEqual(await pending,{ok:false,code:'deadline_exceeded',certainty:'unknown'});assert.equal(calls,1);assert.ok(req.destroyed&&res.destroyed&&agent.destroyed);
});
test('one-use token and synchronous abort in request construction never end aborted request',async t=>{
  const controller=new AbortController();let ends=0,calls=0;const agent=socket();let req;
  const client=createImageClient(runtime(t),{proxyAgent:()=>agent,request:()=>{calls++;controller.abort();req=socket();req.end=()=>ends++;return req;}});
  const token=await prepareRequest(options);assert.equal((await client.dispatch(token,{signal:controller.signal})).certainty,'not_submitted');
  assert.equal(ends,0);assert.ok(req.destroyed);assert.equal((await client.dispatch(token)).code,'invalid_prepared_request');assert.equal(calls,1);
});
test('truncated and oversized success responses are uncertain with immediate teardown',async t=>{
  for(const mode of ['truncated','oversized']){
    let res;const agent=socket();const client=createImageClient(runtime(t),{proxyAgent:()=>agent,request:(_settings,callback)=>{const req=socket();req.end=()=>{res=socket();res.statusCode=200;res.headers={};res.complete=false;callback(res);
      if(mode==='truncated')res.emit('aborted');else res.emit('data',{length:LIMITS.responseBytes+1});};return req;}});
    const result=await client.dispatch(await prepareRequest(options));assert.equal(result.certainty,'unknown');assert.ok(res.destroyed&&agent.destroyed);
  }
});

test('complete bounded paid body survives late deadline abort and repeated transport errors during normalization',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const png=await require('sharp')({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  let release,entered,req,res,calls=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  const controller=new AbortController(),agent=socket();
  const client=createImageClient(runtime(t),{proxyAgent:()=>agent,
    normalizeResponse:async (...args)=>{entered();await gate;return normalizeResult(...args);},
    request:(_settings,callback)=>{calls++;req=socket();req.end=()=>{
      res=socket();res.statusCode=200;res.headers={};res.complete=true;callback(res);
      res.emit('data',Buffer.from(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));res.emit('end');
    };return req;}
  });
  const pending=client.dispatch(await prepareRequest(options),{signal:controller.signal});await started;
  assert.ok(req.destroyed&&res.destroyed&&agent.destroyed);
  t.mock.timers.tick(LIMITS.overallMs+1);controller.abort();
  for(let i=0;i<2;i++){req.emit('error',new Error('late request'));res.emit('error',new Error('late response'));}
  res.emit('aborted');res.complete=false;res.emit('close');
  release();const result=await pending;
  assert.equal(result.ok,true);assert.equal(result.certainty,'received');assert.deepEqual(result.images[0].bytes,png);
  assert.equal(result.usage.state,'unknown');assert.equal(calls,1);
});
