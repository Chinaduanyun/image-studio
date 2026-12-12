const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');
function setup(changeRevision=false){
 const events=[];let revision=1;
 const ns={state:{session:{token:'test',user:{email:'test@example.invalid'}},accountEpoch:1,publicConfig:{officialImages:{models:[{id:'gpt-image-2.6-flare',features:{generation:{ready:true}}}]}}},els:{},setBusy(v){this.state.isBusy=v;},getWorkspaceDraftRevision:()=>revision,createIdempotencyKey:()=> 'request',requestJson:async(path,options)=>{events.push(path);if(changeRevision)revision++;return {ok:true,json:{mode:'fixed',isFixedPrice:true,totalMicros:5550000,pricingVersion:'v2'}};},formatMicros:v=>String(v),MAX_UPSTREAM_BODY_BYTES:24*1024*1024,workspaceSubmit:{ready:()=>true,capture:()=>events.push('capture'),save:async task=>events.push(['save',task.settings.acceptedPricingVersion]),remove:async()=>{},accepted:async()=>{}},loadMe:async()=>{},setStatus:()=>{},isDirectModel:()=>true};
 const context=vm.createContext({window:{ImageGen:ns,confirm:()=>{events.push('confirm');return true;}},console,URL,AbortSignal});
 for(const file of ['image-settings','generation'])vm.runInContext(fs.readFileSync(`app/${file}.js`,'utf8'),context);
 ns.setBusy=v=>{ns.state.isBusy=v;};
 ns.submitGeneration=async settings=>{events.push(['paid',settings.acceptedPriceMicros]);return {ok:true,json:{id:'task',status:'processing'}};};return {ns,events};
}
const settings=()=>({model:'gpt-image-2.6-flare',prompt:'actual editor prompt',n:1,size:'1:1',resolution:'1k',quality:'xhigh',complexity:'low',output_format:'png',background:'auto'});
test('actual runGeneration quotes passed settings, confirms then durably saves before single paid POST',async()=>{const {ns,events}=setup();await ns.runGeneration(settings());assert.deepEqual(events.slice(0,5),['/api/image-quotes','confirm','capture',['save','v2'],['paid',5550000]]);assert.equal(events.filter(x=>Array.isArray(x)&&x[0]==='paid').length,1);});
test('late quote after draft revision change cannot confirm or pay',async()=>{const {ns,events}=setup(true);await ns.runGeneration(settings());assert.deepEqual(events,['/api/image-quotes']);});
