const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
test('mobile controller safely loads in skeletal unit contexts and shares the 920 breakpoint',()=>{
 let query=''; const ns={};
 vm.runInNewContext(fs.readFileSync('app/mobile-layout.js','utf8'),{window:{ImageGen:ns,matchMedia:q=>{query=q;return {matches:true};}},document:{querySelector:()=>null}});
 ns.initMobileLayout();ns.initMobileLayout();assert.equal(ns.isMobileLayout(),true);assert.equal(query,'(max-width: 920px)');assert.equal(ns.syncMobileLayout,undefined);
});
test('controller asset is explicitly served and loaded before initialization',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.ok(html.indexOf('./app/mobile-layout.js')<html.indexOf('./app/main.js'));
 assert.ok(require('../routes/static').STATIC_ALLOWLIST.has('/app/mobile-layout.js'));
});
