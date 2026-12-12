const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
function harness(fetch){const original=Buffer.from('original-not-reencoded');const ns={state:{accountEpoch:1,session:{token:'synthetic',user:{email:'test@example.invalid'}},edit:{sourceUrl:'/api/stored-images/source.png'}},constants:{MAX_REFERENCE_IMAGE_BYTES:5*1024*1024},async referenceFileToDataUrl(blob){return `data:image/png;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;}};vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit.js'),'utf8'),{window:{ImageGen:ns},fetch,AbortSignal});return{ns,original};}
test('direct editor fetches authenticated original bytes without canvas conversion',async()=>{
 let call;const h=harness(async(url,options)=>{call={url,options};return{ok:true,async blob(){return new Blob([h.original],{type:'image/png'});}};});
 assert.equal(await h.ns.resolveDirectEditOriginal(),`data:image/png;base64,${h.original.toString('base64')}`);assert.equal(call.url,'/api/stored-images/source.png');assert.equal(call.options.headers.Authorization,'Bearer synthetic');
 h.ns.state.edit.sourceUrl='data:image/png;base64,b3JpZ2luYWw=';assert.equal(await h.ns.resolveDirectEditOriginal(),'data:image/png;base64,b3JpZ2luYWw=');
});
test('direct editor rejects oversized originals and stale account after asynchronous reads',async()=>{
 const large=harness(async()=>({ok:true,async blob(){return {type:'image/png',size:6*1024*1024};}}));await assert.rejects(large.ns.resolveDirectEditOriginal(),/5MB/);
 let release;const gate=new Promise(r=>release=r),stale=harness(async()=>{await gate;return{ok:true,async blob(){return new Blob(['image'],{type:'image/png'});}};});const pending=stale.ns.resolveDirectEditOriginal();stale.ns.state.accountEpoch++;release();await assert.rejects(pending,/变化/);
 const unsafe=harness(()=>assert.fail('no remote fetch'));unsafe.ns.state.edit.sourceUrl='https://untrusted.invalid/picture.png';await assert.rejects(unsafe.ns.resolveDirectEditOriginal(),/地址无效/);
});
