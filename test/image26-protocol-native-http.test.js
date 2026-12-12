const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {EventEmitter} = require('node:events');
for (const [mod,names] of [[require('node:net'),['connect','createConnection']],[require('node:tls'),['connect']],[require('node:https'),['request','get']],[require('node:dns'),['lookup','resolve']]]) {
  for (const name of names) mod[name]=()=>{throw Error('Real network forbidden');};
}
const {createRuntimeLoader} = require('../lib/openai-images-config');
const {prepareFileEditRequest,createImageClient,normalizeResult} = require('../lib/openai-images');
function socket() {const s=new EventEmitter();s.destroy=()=>{};return s;}

test('captured v2 native HTTP body, one-use dispatch, wire captured before real media validation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-http-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'key');fs.writeFileSync(file,JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}),{mode:0o600});
  const runtime=createRuntimeLoader(file)();
  const options={model:'gpt-image-2.6-flare',prompt:'test',n:1,width:1024,height:1024,quality:'high',complexity:'high',background:'auto',outputFormat:'png'};
  const token=await prepareFileEditRequest(options,[{role:'base',fileId:'file-base',format:'png',width:16,height:16},{role:'markup',fileId:'file-overlay',format:'png',width:16,height:16,hasAlpha:true,transparent:true}]);
  assert.equal(token.ok,true);
  let calls=0,wire;
  const bytes=await require('sharp')({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  const raw=Buffer.from(JSON.stringify({data:[{b64_json:bytes.toString('base64')}]}));
  const client=createImageClient(runtime,{proxyAgent:()=>socket(),normalizeResponse:async(...args)=>{assert.deepEqual(wire,raw);return normalizeResult(...args);},request:(settings,callback)=>{
    calls++;assert.equal(settings.path,'/v1/images/edits');assert.equal(settings.method,'POST');assert.equal(settings.hostname,'api.openai.com');assert.equal(settings.headers.Authorization,'Bearer synthetic');
    const req=socket();req.end=body=>{
      const payload=JSON.parse(body);assert.equal(payload.model,options.model);assert.deepEqual(payload.images,[{file_id:'file-base'}]);assert.deepEqual(payload.markup,{file_id:'file-overlay'});assert.equal(payload.complexity,'high');
      const res=socket();res.statusCode=200;res.headers={};res.complete=true;callback(res);res.emit('data',raw);res.emit('end');
    };return req;
  }});
  const result=await client.dispatch(token,{onWire:body=>{wire=Buffer.from(body);},mediaPolicy:{profile:'image26-result-v1',expectedFormat:'png'}});
  assert.equal(result.ok,true);assert.deepEqual(result.images[0].bytes,bytes);
  assert.equal((await client.dispatch(token)).code,'invalid_prepared_request');assert.equal(calls,1);
});
