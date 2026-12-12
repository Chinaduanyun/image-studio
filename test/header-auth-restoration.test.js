const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function fixture(response){
 let stored='saved',bindings=0,settlements=0;
 const element=()=>({value:'',textContent:'',disabled:false,classList:{toggle(){}},addEventListener(){},replaceChildren(){}});
 const els=new Proxy({}, {get:(t,k)=>t[k]||=element()});
 const ns={state:{accountEpoch:0},els,formatMicros:()=>'',requestJson:async()=>response,loadEditAnnotation(){},restoreStoredResult(){},restorePendingRequest:async()=>{},setLoginStatus(){},renderNotifyToggle(){},openPendingActivation(){settlements++;}};
 const document={getElementById:()=>null};vm.runInNewContext(fs.readFileSync('app/auth.js','utf8'),{window:{ImageGen:ns,localStorage:{getItem:k=>k==='imageGenToken'?stored:'',removeItem(){stored='';}}},document});
 ns.renderAuthState=()=>{};
 ns.initDefaults=()=>{};
 return {ns,get stored(){return stored;},set stored(v){stored=v;},get settlements(){return settlements;},async bootstrap(){ns.setBusy=()=>{};ns.loadPublicConfig=async()=>{};vm.runInNewContext(fs.readFileSync('app/main.js','utf8').replace('  ns.startApp();',''),{window:{ImageGen:ns},document});ns.loadPublicConfig=async()=>{};ns.initDefaults=()=>{};ns.bindEvents=()=>{bindings++;};await ns.startApp();},get bindings(){return bindings;}};
}
test('bootstrap 503/network preserve token and repeated retries bind only once',async()=>{for(const network of [false,true]){const f=fixture({ok:false,status:503});if(network)f.ns.requestJson=async()=>{throw Error('network');};await f.bootstrap();assert.equal(f.stored,'saved');assert.ok(f.ns.state.authRestoreError);assert.equal(f.bindings,1);f.ns.requestJson=async()=>({ok:true,status:200,json:{user:{email:'fixture@test'}}});await Promise.all([f.ns.startApp(),f.ns.startApp()]);assert.equal(f.bindings,1);assert.equal(f.ns.state.session.user.email,'fixture@test');assert.equal(f.settlements,1);}});
test('bootstrap current 401/403 settle anonymous without retaining token',async()=>{for(const status of [401,403]){const f=fixture({ok:false,status});if(status===401)f.ns.requestJson=async()=>{f.stored='';f.ns.state.session=null;f.ns.state.accountEpoch++;return {ok:false,status};};await f.bootstrap();assert.equal(f.stored,'');assert.equal(f.ns.state.session,null);assert.equal(f.ns.state.authIdentitySettled,true);assert.equal(f.settlements,1);}});
test('bootstrap changed context never attaches stale user and discards invitation',async()=>{const f=fixture();let discarded=0;f.ns.discardPendingActivation=()=>discarded++;f.ns.requestJson=async()=>{f.ns.state.accountEpoch++;f.ns.state.session={token:'other',user:{email:'other@test'}};f.stored='other';return {ok:true,status:200,json:{user:{email:'stale@test'}}};};await f.bootstrap();assert.equal(f.ns.state.session.user.email,'other@test');assert.equal(discarded,1);});
