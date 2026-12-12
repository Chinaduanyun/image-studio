const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../lib/store');
const { createPayments } = require('../lib/alipay-payments');
const { validateSandbox } = require('../lib/alipay-schema');
const req = { headers: { authorization: 'Bearer a' } };
async function fixture(fn) {
  const old = process.env.DATA_DIR, dir = fs.mkdtempSync(path.join(os.tmpdir(),'payment-safety-'));
  process.env.DATA_DIR = dir;
  let now = Date.now(), response, calls = [];
  const client = { page: () => '<form></form>', verify: () => true, exec: async (method,biz) => { calls.push({method,biz}); return typeof response === 'function' ? response(method,biz) : response; } };
  try {
    require('./auth-fixture.cjs').saveFixture({version:1,users:{'a@test':{email:'a@test',active:true,isAdmin:true,balanceMicros:777}},sessions:{a:{email:'a@test',expiresAt:'2099-01-01'}},spendLogs:[{id:'real-log'}]});
    const p = createPayments({mode:'sandbox',appId:'app',sellerId:'seller'},client,()=>now);
    const {order} = await p.create(req,'tiny','safety-idempotency-key');
    const event = {app_id:'app',seller_id:'seller',out_trade_no:order.id,total_amount:'0.01',trade_no:'trade',trade_status:'TRADE_SUCCESS',notify_id:'n',sign_type:'RSA2'};
    await fn({p,order,event,dir,client,calls,setResponse:v=>response=v,advance:()=>now+=10001,
      reload:()=>{ const temp=fs.mkdtempSync(path.join(os.tmpdir(),'payment-cold-'));process.env.DATA_DIR=temp;store.loadDataStore();process.env.DATA_DIR=dir;store.loadDataStore();fs.rmSync(temp,{recursive:true,force:true}); }});
  } finally { if(old === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR=old; fs.rmSync(dir,{recursive:true,force:true}); }
}
async function failPersist(dir, fn) {
  const rename=fs.promises.rename;
  fs.promises.rename=async(a,b)=>{if(b===path.join(dir,'app-data.json'))throw new Error('injected write failure');return rename(a,b);};
  try { await assert.rejects(fn()); } finally { fs.promises.rename=rename; }
}
test('credit persistence failure rolls back, cold replay credits exactly once',()=>fixture(async({p,event,dir,reload})=>{
  await failPersist(dir,()=>p.notify(event));assert.equal(p.list(req).balanceMicros,0);
  await p.notify(event);reload();await p.notify(event);
  assert.equal(p.list(req).balanceMicros,10000);assert.equal(store.loadDataStore().users['a@test'].balanceMicros,777);
  assert.deepEqual(store.loadDataStore().spendLogs,[{id:'real-log'}]);
}));
for(const revoke of ['delete','expiry','disable']) for(const paid of [true,false]) test(`query revocation ${revoke}, paid=${paid}`,()=>fixture(async({p,order,event,setResponse})=>{
  let release,entered;const started=new Promise(r=>entered=r);setResponse(()=>{entered();return new Promise(r=>release=r);});
  const query=p.query(req,order.id);await started;
  await store.withDataStoreMutation(d=>{if(revoke==='delete')delete d.sessions.a;else if(revoke==='expiry')d.sessions.a.expiresAt='2000-01-01';else d.users['a@test'].active=false;});
  release(paid?{...event,code:'10000'}:{code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'});
  await assert.rejects(query);assert.equal(store.loadDataStore().users['a@test'].sandboxBalanceMicros||0,paid?10000:0);
}));
test('refund persistence failures, cooldown, reload retry and duplicate confirmation',()=>fixture(async({p,order,event,dir,reload,calls,setResponse,advance})=>{
  await p.notify(event);setResponse({code:'10000'});
  await failPersist(dir,()=>p.refund(req,order.id));assert.equal(calls.length,0);assert.equal(p.list(req).balanceMicros,10000);
  await Promise.all([p.refund(req,order.id),p.refund(req,order.id),p.notify(event)]);
  assert.equal(p.list(req).balanceMicros,0);const id=calls[0].biz.out_request_no;assert.equal(calls[1].biz.out_request_no,id);
  await p.refund(req,order.id,true);assert.equal(calls.length,2);reload();
  await p.refund(req,order.id);assert.equal(calls[2].biz.out_request_no,id);
  advance();setResponse({...event,code:'10000',refund_status:'REFUND_SUCCESS',out_request_no:id,refund_amount:'0.01'});
  // Fail the confirmation commit, not the durable attempt reservation.
  const rename=fs.promises.rename;let count=0;
  fs.promises.rename=async(a,b)=>{if(b===path.join(dir,'app-data.json')&&++count===2)throw new Error('confirmation failure');return rename(a,b);};
  try {await assert.rejects(p.refund(req,order.id,true));}finally{fs.promises.rename=rename;}
  assert.equal(p.list(req).balanceMicros,0);reload();advance();await p.refund(req,order.id,true);await p.refund(req,order.id,true);await p.notify(event);
  assert.equal(store.loadDataStore().sandboxPayments.events.filter(e=>e.type==='refund-confirmed').length,1);
}));
test('introduced schema rejects malformed authority before serialization and rolls back',()=>fixture(async({p,event})=>{
  const base=structuredClone(store.loadDataStore());
  const id=Object.keys(base.sandboxPayments.orders)[0];
  for(const mutate of [d=>delete d.sandboxPayments.orders[id].creditMicros,d=>d.sandboxPayments.orders[id].creditMicros=NaN,d=>d.users['a@test'].sandboxBalanceMicros=-1,d=>d.sandboxPayments.orders[id].account='missing',d=>d.sandboxPayments.orders[id].timeExpire='bad']) {
    const bad=structuredClone(base);mutate(bad);assert.throws(()=>validateSandbox(bad));assert.throws(()=>require('./auth-fixture.cjs').saveFixture(bad));
    await assert.rejects(store.withDataStoreMutation(mutate));validateSandbox(store.loadDataStore());
  }
  await store.withDataStoreMutation(d=>d.users['a@test'].sandboxBalanceMicros=Number.MAX_SAFE_INTEGER);
  await assert.rejects(p.notify(event));assert.equal(store.loadDataStore().users['a@test'].sandboxBalanceMicros,Number.MAX_SAFE_INTEGER);
}));
test('query response matrix and cross-account operations',()=>fixture(async({p,order,event,setResponse})=>{
  for(const response of [null,{}, {code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'}, {...event,code:'10000',trade_status:'WAIT_BUYER_PAY'}]) {setResponse(response);await p.query(req,order.id);assert.equal(p.list(req).balanceMicros,0);}
  setResponse({...event,code:'10000',seller_id:'wrong'});await assert.rejects(p.query(req,order.id));
  const {seller_id,...missingSeller}=event;setResponse({...missingSeller,code:'10000'});await p.query(req,order.id);assert.equal(p.list(req).balanceMicros,10000);
  const other={headers:{authorization:'Bearer other'}};
  for(const action of ['query','close','refund'])await assert.rejects(p[action](other,order.id));
  assert.throws(()=>p.list(other));await assert.rejects(p.create(other,'tiny','other-idempotency-key'));
}));
test('SDK adapter uses POST page, verified exec and SDK notify verifier',async()=>{
  const sdk=require('alipay-sdk').AlipaySdk, proto=sdk.prototype;
  const old={pageExec:proto.pageExec,exec:proto.exec,checkNotifySignV2:proto.checkNotifySignV2};
  const calls=[];
  try {
    // No credentials or key generation: stub constructor module only inside this test.
    const modulePath=require.resolve('alipay-sdk'), original=require.cache[modulePath].exports;
    class Fake { pageExec(...args){calls.push(args);return 'form';} exec(...args){calls.push(args);return Promise.resolve({});} checkNotifySignV2(p){calls.push(p);return true;} }
    require.cache[modulePath].exports={...original,AlipaySdk:Fake};delete require.cache[require.resolve('../lib/alipay-client')];
    try {const c=require('../lib/alipay-client').createAlipayClient({});c.page({id:'o',amountFen:1});await c.exec('alipay.trade.query',{out_trade_no:'o'});assert.equal(c.verify({sign:'test'}),true);assert.equal(calls[0][1],'POST');assert.deepEqual(calls[1][2],{validateSign:true});assert.deepEqual(calls[2],{sign:'test'});} finally {require.cache[modulePath].exports=original;delete require.cache[require.resolve('../lib/alipay-client')];}
  } finally {Object.assign(proto,old);}
});
