const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {Readable}=require('node:stream');
const store=require('../lib/store');const {POLICY}=require('../lib/moment-payment-schema');const {createMomentPayments}=require('../lib/moment-payments');const {startMomentPaymentRecovery}=require('../lib/moment-payment-recovery');const auth=require('../lib/payment-s2s-auth');
test('machine raw-body route persists nonce, signs response errors and retries intent; durable outbox offline/restart/lost ack drains',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'moment-transport-')),prev=process.env.DATA_DIR;process.env.DATA_DIR=dir;let recovery;
 const cfg={callbackUrl:'https://moment.example.test/api/internal/image-payments/paid',requestKeyId:'request-test',eventKeyId:'event-test',requestKey:Buffer.alloc(32,1),eventKey:Buffer.alloc(32,2)};
 const binding=Object.freeze({mode:'production',appId:'test-app',sellerId:'test-seller'});
 const service=createMomentPayments(binding,{binding,momentPage:()=>({action:'https://openapi.alipay.com/gateway.do',fields:{}}),verify:async()=>true,exec:async()=>({verified:true,binding,response:{code:'40004'}})});
 const runtime={moment:service,momentConfig:cfg};const runtimeModule=require('../lib/payment-runtime'),originalRuntime=runtimeModule.getPaymentRuntime;runtimeModule.getPaymentRuntime=()=>runtime;
 const i={id:'mf'+'a'.repeat(32),intentId:'1'.repeat(64),orderId:'2'.repeat(64),...POLICY};
 async function call(raw,ctx){const req=Readable.from([raw]);req.method='POST';req.headers={'content-type':'application/json','x-payment-key-id':ctx.keyId,'x-payment-timestamp':ctx.timestamp,'x-payment-nonce':ctx.nonce,'x-payment-mac':auth.sign(cfg.requestKey,ctx,raw)};let status,headers,body;const res={writeHead(s,h){status=s;headers=h;},end(b){body=Buffer.from(b);}};await require('../routes/moment-payments').handleMomentPayments(req,res,new URL('https://image.example.test'+ctx.path));return {status,headers,body};}
 try{
  await store.initializeDataStore();const raw=Buffer.from(JSON.stringify(i)),ctx=auth.context('image',cfg.requestKeyId,'/api/internal/moment-payments/create');const first=await call(raw,ctx);assert.equal(first.status,200);const requestDigest=auth.verify(cfg.requestKey,ctx,raw,auth.sign(cfg.requestKey,ctx,raw));assert.equal(first.headers['X-Payment-Response-Mac'],auth.responseMac(cfg.requestKey,requestDigest,200,first.body));
  assert.equal((await call(raw,ctx)).status,503);assert.equal((await call(raw,auth.context('image',cfg.requestKeyId,ctx.path))).status,200);assert.equal(Object.keys(store.loadDataStore().momentPayments.orders).length,1);
  const bad=await call(Buffer.from(JSON.stringify({...i,amountFen:2})),auth.context('image',cfg.requestKeyId,ctx.path));assert.equal(bad.status,503);assert.ok(bad.headers['X-Payment-Response-Mac']);
  await service.notify({out_trade_no:i.id,app_id:binding.appId,seller_id:binding.sellerId,sign_type:'RSA2',notify_id:'fixture',total_amount:'0.01',trade_no:'fixture-trade',trade_status:'TRADE_SUCCESS'});
  let mode='offline',deliveries=0,accepted=0;
  const transport=async(url,init)=>{deliveries++;assert.equal(String(url),cfg.callbackUrl);assert.equal(init.redirect,'error');if(mode==='offline')throw Error('offline');
   const h=init.headers,ctx={audience:'moment',keyId:h['X-Payment-Key-Id'],timestamp:h['X-Payment-Timestamp'],nonce:h['X-Payment-Nonce'],method:'POST',path:new URL(url).pathname};const d=auth.verify(cfg.eventKey,ctx,init.body,h['X-Payment-Mac']);const result=JSON.parse(init.body.toString());assert.equal(result.intent.id,i.id);accepted++;
   if(mode==='lost-ack')throw Error('ack lost after durable receiver commit');
   const body=Buffer.from(JSON.stringify({eventId:'paid:'+i.id,paymentId:i.id,accepted:true}));return new Response(body,{status:200,headers:{'x-payment-response-mac':auth.responseMac(cfg.eventKey,d,200,body)}});
  };
  recovery=startMomentPaymentRecovery(runtime,{transport,intervalMs:100000});recovery.tick();await recovery.drain();recovery.stop();let item=store.loadDataStore().momentPayments.outbox['paid:'+i.id];assert.equal(item.attempts,1);assert.equal(item.deliveredAt,null);assert.ok(item.nextAttemptAt>Date.now());
  // Restart uses persisted delivery state. Advance only a synthetic clock, never financial fields.
  const originalNow=Date.now;let now=item.nextAttemptAt+1;Date.now=()=>now;
  try{
   mode='lost-ack';recovery=startMomentPaymentRecovery(runtime,{transport,intervalMs:100000});recovery.tick();await recovery.drain();recovery.stop();item=store.loadDataStore().momentPayments.outbox['paid:'+i.id];assert.equal(item.deliveredAt,null);assert.equal(accepted,1);
   now=item.nextAttemptAt+1;mode='ok';recovery=startMomentPaymentRecovery(runtime,{transport,intervalMs:100000});recovery.tick();await recovery.drain();recovery.stop();item=store.loadDataStore().momentPayments.outbox['paid:'+i.id];assert.ok(item.deliveredAt);assert.equal(accepted,2);assert.equal(deliveries,3);assert.equal(store.loadDataStore().momentPayments.events.length,1);
  }finally{Date.now=originalNow;}
 }finally{recovery?.stop();await recovery?.drain();runtimeModule.getPaymentRuntime=originalRuntime;await store.drainDataStoreMutations();if(prev===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=prev;fs.rmSync(dir,{recursive:true,force:true});}
});
