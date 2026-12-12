const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
for (const address of ['https://studio.example:8443','https://studio.example/?next=evil','javascript:bad','https://user@studio.example']) {
  test(`bootstrap checks configured origin before restoring: ${address}`,async()=>{
    const link={classList:{toggle(){}}}, calls=[];
    const ns={state:{},els:{runBtn:{},priceTotal:{}},getStoredSession:()=>({token:'fixture'}),renderAuthState(){},
      requestJson:async path=>{calls.push(path);return {ok:true,json:{pricing:{},progress:{},appOrigin:address}};}};
    vm.runInNewContext(fs.readFileSync('app/main.js','utf8').replace('  ns.startApp();',''),{URL,window:{ImageGen:ns,location:{origin:'https://old.example'}},document:{getElementById:id=>id==='studioOriginLink'?link:null}});
    await ns.startApp(); assert.deepEqual(calls,['/api/public-config']);assert.ok(ns.state.authRestoreError);
    assert.equal(link.href,address.endsWith('8443') ? `${address}/` : undefined);
  });
}
