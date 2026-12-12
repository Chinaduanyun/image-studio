const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const store=require('../lib/store');const {saveFixture}=require('./auth-fixture.cjs');const {createMomentPayments}=require('../lib/moment-payments');const {createProductionPayments}=require('../lib/production-payments');const {POLICY}=require('../lib/moment-payment-schema');const auth=require('../lib/payment-s2s-auth');
const intent=n=>({id:'mf'+String(n).padStart(32,'0'),intentId:String(n).padStart(64,'0'),orderId:String(n+10).padStart(64,'0'),...POLICY});
test('separate fixed-one-fen ledger: concurrent verified evidence, cold history, both-direction global trade collision, no credits',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'moment-finance-')),prev=process.env.DATA_DIR;process.env.DATA_DIR=dir;
 try{
  saveFixture({version:2,users:{'a@test.test':{email:'a@test.test',active:true,balanceMicros:10,sandboxBalanceMicros:88}},sessions:{token:{email:'a@test.test',expiresAt:'2099-01-01T00:00:00Z'}},spendLogs:[]});
  const binding=Object.freeze({mode:'production',appId:'fake-app',sellerId:'fake-seller'});let response;
  const client={binding,momentPage:o=>({action:'https://openapi.alipay.com/gateway.do',fields:{out_trade_no:o.id}}),verify:async p=>p.sign==='valid',exec:async()=>({verified:true,binding,response})};
  const service=createMomentPayments(binding,client),topup=createProductionPayments(binding,client),req={headers:{authorization:'Bearer token'}};
  const i=intent(1);await Promise.all([service.create(i),service.create(i)]);
  await assert.rejects(service.create({...i,amountFen:2}));await assert.rejects(service.create({...i,purpose:'buy-film'}));await assert.rejects(service.create({...intent(2),orderId:i.orderId}));
  response={code:'10000',out_trade_no:i.id,trade_status:'WAIT_BUYER_PAY'};assert.equal((await service.query(i)).status,'pending');
  response={code:'20000',sub_code:'SYSTEM_ERROR'};await assert.rejects(service.query(i));
  response={code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'};assert.equal((await service.query(i)).observation,'TRADE_NOT_FOUND');assert.equal(store.loadDataStore().momentPayments.orders[i.id].status,'pending');
  const notice=(i,trade)=>({app_id:binding.appId,seller_id:binding.sellerId,sign_type:'RSA2',notify_id:'synthetic',sign:'valid',out_trade_no:i.id,trade_no:trade,total_amount:'0.01',trade_status:'TRADE_SUCCESS'});
  const p=notice(i,'trade-1');
  for(const bad of [{sign:'bad'},{app_id:'bad'},{seller_id:'bad'},{total_amount:'0.02'},{currency:'USD'},{refund_fee:'0.01'},{trade_no:'\n'}])await assert.rejects(service.notify({...p,...bad}));
  response={...p,code:'10000'};await Promise.all([service.notify(p),service.query(i),service.notify(p)]);
  response={code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'};assert.equal((await service.query(i)).status,'paid');
  let d=store.loadDataStore();assert.equal(d.momentPayments.events.length,1);assert.equal(Object.keys(d.momentPayments.outbox).length,1);assert.equal(d.users['a@test.test'].balanceMicros,10);assert.equal(d.users['a@test.test'].sandboxBalanceMicros,88);assert.deepEqual(d.spendLogs,[]);
  const t=await topup.create(req,'custom','topup-key-123456789','0.01');await assert.rejects(topup.notify({...p,out_trade_no:t.id}));
  await topup.notify({...p,out_trade_no:t.id,trade_no:'topup-trade'});
  const i2=intent(2);await service.create(i2);await assert.rejects(service.notify(notice(i2,'topup-trade')));
  assert.throws(()=>{const d=store.loadDataStore();delete d.momentPayments;store.saveDataStore(d);},/financial authority/);
  assert.throws(()=>{const d=store.loadDataStore();d.momentPayments.events[0].tradeNo='rewritten';store.saveDataStore(d);});
  assert.throws(()=>{const d=store.loadDataStore();d.momentPayments.orders[i.id].amountFen=2;store.saveDataStore(d);});
  delete require.cache[require.resolve('../lib/store')];const cold=require('../lib/store');assert.equal(cold.loadDataStore().momentPayments.orders[i.id].status,'paid');
  const corrupt=cold.loadDataStore();corrupt.productionPayments.orders[t.id].tradeNo='trade-1';corrupt.productionPayments.events[0].tradeNo='trade-1';assert.throws(()=>cold.saveDataStore(corrupt),/trade already claimed/);
 }finally{await store.drainDataStoreMutations();if(prev===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=prev;fs.rmSync(dir,{recursive:true,force:true});}
});
test('raw-byte HMAC and response domain/request binding, strict metadata and time window',()=>{
 const key=Buffer.alloc(32,1),body=Buffer.from('{"a":1}'),ctx=auth.context('image','request-test','/api/internal/moment-payments/create');const signature=auth.sign(key,ctx,body),d=auth.verify(key,ctx,body,signature);
 assert.throws(()=>auth.verify(key,ctx,Buffer.from('{ "a":1}'),signature));
 for(const change of [{method:'GET'},{audience:'moment'},{path:'/api/internal/moment-payments/query'},{keyId:'other'},{nonce:'x'}])assert.throws(()=>auth.verify(key,{...ctx,...change},body,signature));
 assert.throws(()=>auth.verify(key,ctx,body,signature,Date.now()+130000));
 assert.throws(()=>auth.sign(key,ctx,Buffer.alloc(32769)));
 assert.notEqual(auth.responseMac(key,d,200,body),auth.responseMac(key,d,503,body));
 assert.notEqual(auth.responseMac(key,d,200,body),auth.responseMac(key,'x',200,body));
 assert.equal(auth.same('x',signature),false);
});
