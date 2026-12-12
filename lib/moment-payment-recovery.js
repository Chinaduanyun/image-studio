const {loadDataStore,withDataStoreMutation,getDataStoreReadiness}=require('./store');
const auth=require('./payment-s2s-auth');
function startMomentPaymentRecovery(runtime,{transport=fetch,intervalMs=10000}={}){
 let stopped=false,active;const {moment:service,momentConfig:cfg}=runtime;
 async function deliver(id){
  const snapshot=loadDataStore().momentPayments,delivery=snapshot?.outbox[id];if(!delivery||delivery.deliveredAt||delivery.nextAttemptAt>Date.now())return;
  // Persist scheduling before network, including failures and process termination.
  await withDataStoreMutation(d=>{const item=d.momentPayments.outbox[id];if(item.deliveredAt)return;item.attempts++;item.nextAttemptAt=Date.now()+Math.min(3600000,10000*2**Math.min(item.attempts,8));});
  const event=snapshot.events.find(e=>e.id===id),result=service.receipt(event.paymentId);
  const body=Buffer.from(JSON.stringify(result)),url=new URL(cfg.callbackUrl),ctx=auth.context('moment',cfg.eventKeyId,url.pathname);
  const signature=auth.sign(cfg.eventKey,ctx,body),requestDigest=auth.verify(cfg.eventKey,ctx,body,signature);
  const res=await transport(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','X-Payment-Key-Id':ctx.keyId,'X-Payment-Timestamp':ctx.timestamp,'X-Payment-Nonce':ctx.nonce,'X-Payment-Mac':signature},body});
  const reader=res.body?.getReader();if(!reader)throw Error('Missing acknowledgement');const chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096)throw Error('Oversized acknowledgement');chunks.push(value);}}finally{await reader.cancel();}
  const raw=Buffer.concat(chunks);
  if(!res.ok||!auth.same(res.headers.get('x-payment-response-mac'),auth.responseMac(cfg.eventKey,requestDigest,res.status,raw)))throw Error('Unverified acknowledgement');
  const ack=JSON.parse(raw.toString('utf8'));if(ack.eventId!==id||ack.paymentId!==event.paymentId||ack.accepted!==true)throw Error('Acknowledgement binding rejected');
  await withDataStoreMutation(d=>{const item=d.momentPayments.outbox[id];if(!item.deliveredAt)item.deliveredAt=new Date().toISOString();});
 }
 async function cycle(){
  if(!service||!cfg||!getDataStoreReadiness().ready)return;
  const b=loadDataStore().momentPayments;if(!b)return;
  // Independent budgets: delivery cannot be starved by pending provider queries.
  for(const item of Object.values(b.outbox).filter(d=>!d.deliveredAt&&d.nextAttemptAt<=Date.now()).sort((a,b)=>a.nextAttemptAt-b.nextAttemptAt).slice(0,3)){
   if(stopped||!getDataStoreReadiness().ready)return;try{await deliver(item.eventId);}catch{/* Durable retry remains scheduled. */}
  }
  // Rotate through pending identities; queries do not expire collectible intents.
  const pending=Object.values(b.orders).filter(o=>o.status==='pending').sort((a,b)=>a.id.localeCompare(b.id));
  for(let n=0;n<Math.min(3,pending.length);n++){
   if(stopped||!getDataStoreReadiness().ready)return;const o=pending[(cursor+n)%pending.length];
   try{await service.query(Object.fromEntries(['id','intentId','orderId',...Object.keys(require('./moment-payment-schema').POLICY)].map(k=>[k,o[k]])));}catch{}
  }
  cursor+=3;
 }
 let cursor=0;
 function tick(){if(stopped||active)return;active=cycle().finally(()=>{active=null;});}
 const timer=service&&cfg?setInterval(tick,intervalMs):null;timer?.unref?.();
 return {tick,stop(){stopped=true;clearInterval(timer);},async drain(){await active;}};
}
module.exports={startMomentPaymentRecovery};
