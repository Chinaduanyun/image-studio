const test=require('node:test'), assert=require('node:assert/strict');
let orders={}, ready=true;
require.cache[require.resolve('../lib/store')]={loaded:true,exports:{loadDataStore:()=>({productionPayments:{orders}}),getDataStoreReadiness:()=>({ready})}};
const {startPaymentReconciler}=require('../lib/payment-reconciler');
test('reconciler batches five with two workers, fair rotation beyond twenty, backoff and stop/drain',async()=>{
 let now=100000, active=0, peak=0;const calls=[];let release;
 const config={mode:'production',appId:'app',sellerId:'seller'};
 orders=Object.fromEntries(Array.from({length:26},(_,i)=>[String(i),{...config,id:String(i),status:'pending',credited:false,createdAt:new Date(i).toISOString()}]));
 orders.other={...orders['0'],id:'other',appId:'foreign'};
 const runtime={config,capability:{mode:'production'},service:{async reconcile(id){calls.push(id);active++;peak=Math.max(peak,active);await new Promise(r=>setImmediate(r));active--;}}};
 const controller=startPaymentReconciler(runtime,{clock:()=>now,intervalMs:999999});
 try {
  await controller.drain();assert.equal(calls.length,5);assert.equal(peak,2);
  for(let i=0;i<5;i++)await controller.tick();assert.equal(new Set(calls).size,26);assert.equal(calls.length,26);
  await controller.tick();assert.equal(calls.length,26);
  now+=60000;await controller.tick();assert.equal(calls.length,31);
  const gate=new Promise(r=>{release=r;});
  runtime.service.reconcile=async()=>{await gate;};
  const work=controller.tick();await new Promise(r=>setImmediate(r));controller.stop();let drained=false;const drain=controller.drain().then(()=>{drained=true;});
  assert.equal(drained,false);release();await work;await drain;assert.equal(drained,true);
  const count=calls.length;await controller.tick();assert.equal(calls.length,count);
 } finally {controller.stop();}
});
