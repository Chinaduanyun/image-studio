const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Readable } = require('node:stream');
// Fail closed before loading any SDK consumer. No actual provider transport permitted.
require('node:http').request = require('node:https').request = () => { throw new Error('Network forbidden'); };
require('node:net').connect = require('node:tls').connect = () => { throw new Error('Network forbidden'); };
global.fetch = () => { throw new Error('Network forbidden'); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'production-integration-'));
process.env.DATA_DIR = dir;
const config = Object.freeze({ mode:'production', appId:'2021000000000000', sellerId:'2088000000000000', siteOrigin:'https://fixture.test', returnUrl:'https://old.test/payments/return' });
const calls = [];
const client = { binding:Object.freeze({mode:config.mode,appId:config.appId,sellerId:config.sellerId}),
  verify:async () => true,
  exec:async (method,biz) => { calls.push(method); return {verified:true,binding:client.binding,response:{code:'10000',out_trade_no:biz.out_trade_no,trade_no:'fixturetrade001',total_amount:'10.00',trade_status:'TRADE_SUCCESS'}}; },
  page:o => { assert.ok(Object.isFrozen(o)); return '<form method="post" action="https://openapi.alipay.com/gateway.do"><input type="hidden" name="fixture" value="yes"></form>'; }
};
const service = require('../lib/production-payments').createProductionPayments(config,client);
const runtime = {config,client,service,capability:{available:true,mode:config.mode,appId:config.appId}};
require.cache[require.resolve('../lib/payment-runtime')] = {id:require.resolve('../lib/payment-runtime'),filename:require.resolve('../lib/payment-runtime'),loaded:true,exports:{getPaymentRuntime:()=>runtime}};
const store = require('../lib/store');
const { handlePayments } = require('../routes/payments');
function response() { return {destroyed:false,writableEnded:false,writeHead(code,headers){this.code=code;this.headers=headers;},end(body){this.body=body;this.writableEnded=true;}}; }
async function request(method,url,body,authenticated=true,origin=config.siteOrigin) {
 const req=Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
 req.method=method; req.headers={origin,...(authenticated ? {authorization:'Bearer fixture-token'} : {}),'content-type':url.endsWith('notify') ? 'application/x-www-form-urlencoded' : 'application/json'};
 const res=response();await handlePayments(req,res,url);return res;
}
test('production HTTP seam uses real durable core: local form, replay, credit once, refund denial, neutral return',async () => {
 try {
  await require('./auth-fixture.cjs').saveFixture({version:2,users:{'owner@example.test':{email:'owner@example.test',active:true,balanceMicros:0,isAdmin:true}},sessions:{'fixture-token':{email:'owner@example.test',expiresAt:'2099-01-01T00:00:00.000Z'}},spendLogs:[]});
  const rejected=await request('POST','/api/payments',{tier:'small',key:'fixture-intent-00000'},true,'https://old.test');
  assert.equal(rejected.code,400);
  const created=await request('POST','/api/payments',{tier:'small',key:'fixture-intent-00001'});assert.equal(created.code,200);
  const data=JSON.parse(created.body);assert.match(data.html,/openapi.alipay.com/);assert.equal(data.order.amountFen,1000);assert.equal(data.order.account,undefined);
  const replay=JSON.parse((await request('POST','/api/payments',{tier:'small',key:'fixture-intent-00001'})).body);assert.equal(replay.order.id,data.order.id);
  assert.equal((await request('POST','/api/payments',{tier:'custom',key:'fixture-intent-00002',amount:'１.00'})).code,400);
  assert.equal((await request('POST',`/api/payments/${data.order.id}/refund`,{})).code,403);assert.deepEqual(calls,[]);
  assert.equal((await request('POST',`/api/payments/${data.order.id}/close`,{})).code,400);assert.deepEqual(calls,[]);
  const notify=new URLSearchParams({app_id:config.appId,seller_id:config.sellerId,sign_type:'RSA2',sign:'fixture',notify_id:'notifyfixture001',out_trade_no:data.order.id,trade_no:'fixturetrade001',total_amount:'10.00',trade_status:'TRADE_SUCCESS'}).toString();
  assert.equal((await request('POST','/api/payments/notify',notify,false)).body,'success');
  assert.equal((await request('POST','/api/payments/notify',notify,false)).body,'success');
  await request('POST',`/api/payments/${data.order.id}/query`,{});
  const listed=JSON.parse((await request('GET','/api/payments')).body);assert.equal(listed.balanceMicros,10000000);assert.equal(listed.orders[0].credited,true);assert.equal(listed.mode,'production');assert.equal(store.loadDataStore().productionPayments.events.length,1);
  const terminal=await request('POST','/api/payments',{tier:'small',key:'fixture-intent-00001'});assert.equal(terminal.code,400);assert.equal(JSON.parse(terminal.body).error.code,'PAYMENT_INTENT_TERMINAL');
  const page=await request('GET','/payments');assert.match(page.body,/data-payment-mode="production"/);assert.doesNotMatch(page.body,/沙箱|测试|退款/);assert.equal((page.body.match(/data-tier=/g)||[]).length,4);
  assert.doesNotMatch(page.body,/支付宝支付|充值真实账户余额|付款确认后充值到账|余额可用于图片生成|付款状态由服务端确认/);
  const beforeReturn=fs.readFileSync(path.join(dir,'app-data.json'),'utf8'),callsBeforeReturn=calls.length;
  const returned=await request('GET','/payments/return',undefined,false);
  assert.equal(returned.code,303);assert.equal(returned.headers.Location,`${config.siteOrigin}/`);assert.equal(returned.body,'');
  assert.equal(calls.length,callsBeforeReturn);assert.equal(fs.readFileSync(path.join(dir,'app-data.json'),'utf8'),beforeReturn);
  assert.equal((await request('GET','/api/payments',undefined,false)).code,401);
  const originalPage=client.page;
  client.page=async o=>{await store.withDataStoreMutation(d=>{delete d.sessions['fixture-token'];});return originalPage(o);};
  assert.equal((await request('POST','/api/payments',{tier:'small',key:'fixture-revoke-00001'})).code,401);
  client.page=originalPage;
  await store.withDataStoreMutation(d=>{d.sessions['fixture-token']={email:'owner@example.test',authMethod:'password',passwordVersion:1,createdAt:new Date().toISOString(),expiresAt:'2099-01-01T00:00:00.000Z'};});
  const restore=()=>store.withDataStoreMutation(d=>{d.users['owner@example.test'].active=true;d.sessions['fixture-token']={email:'owner@example.test',authMethod:'password',passwordVersion:1,createdAt:new Date().toISOString(),expiresAt:'2099-01-01T00:00:00.000Z'};});
  const assertAuth=(res,status)=>{assert.equal(res.code,status);assert.doesNotMatch(res.body,/"order"|"html"|fixturetrade/);};
  // Revoke while the request body is gated, before the core can create.
  let releaseBody;const bodyGate=new Promise(r=>{releaseBody=r;});
  const gated=Readable.from((async function*(){await bodyGate;yield Buffer.from(JSON.stringify({tier:'small',key:'fixture-body-revoke-001'}));})());
  gated.method='POST';gated.headers={origin:'https://fixture.test',authorization:'Bearer fixture-token','content-type':'application/json'};
  const bodyResponse=response(),bodyWork=handlePayments(gated,bodyResponse,'/api/payments');
  await store.withDataStoreMutation(d=>{delete d.sessions['fixture-token'];});releaseBody();await bodyWork;assertAuth(bodyResponse,401);await restore();
  // Queue a revocation ahead of create's durable mutation.
  let releaseQueue;const queueGate=new Promise(r=>{releaseQueue=r;});let queueStarted;
  const started=new Promise(r=>{queueStarted=r;});
  const queued=store.withDataStoreMutation(async d=>{queueStarted();await queueGate;delete d.sessions['fixture-token'];});await started;
  const queueRequest=request('POST','/api/payments',{tier:'small',key:'fixture-queue-revoke-001'});releaseQueue();await queued;assertAuth(await queueRequest,401);await restore();
  const originalExec=client.exec;
  for(const disable of [false,true]){
    let entered,release;const enter=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
    client.exec=async(...args)=>{entered();await gate;return originalExec(...args);};
    const work=request('POST',`/api/payments/${data.order.id}/query`,{});await enter;
    await store.withDataStoreMutation(d=>{if(disable)d.users['owner@example.test'].active=false;else delete d.sessions['fixture-token'];});release();assertAuth(await work,disable?403:401);await restore();
  }
  // A valid payment found during a revoked query still credits durably, without leaking its DTO.
  const creditPending=JSON.parse((await request('POST','/api/payments',{tier:'small',key:'fixture-credit-revoke-001'})).body).order;
  let enterCredit,releaseCredit;const creditEnter=new Promise(r=>{enterCredit=r;}),creditGate=new Promise(r=>{releaseCredit=r;});
  client.exec=async()=>{enterCredit();await creditGate;return {verified:true,binding:client.binding,response:{code:'10000',out_trade_no:creditPending.id,trade_no:'fixturetrade002',total_amount:'10.00',trade_status:'TRADE_SUCCESS'}};};
  const creditWork=request('POST',`/api/payments/${creditPending.id}/query`,{});await creditEnter;
  await store.withDataStoreMutation(d=>{delete d.sessions['fixture-token'];});releaseCredit();assertAuth(await creditWork,401);assert.equal(store.loadDataStore().users['owner@example.test'].balanceMicros,20000000);await restore();
  // Close's query-first await must reauthenticate before sending a close.
  const pending=JSON.parse((await request('POST','/api/payments',{tier:'small',key:'fixture-close-revoke-001'})).body).order;
  let enteredClose,releaseClose;const closeEnter=new Promise(r=>{enteredClose=r;}),closeGate=new Promise(r=>{releaseClose=r;});
  client.exec=async(method)=>{calls.push(method);enteredClose();await closeGate;return {verified:true,binding:client.binding,response:{code:'40004'}};};
  const closeWork=request('POST',`/api/payments/${pending.id}/close`,{confirmedOrderId:pending.id,confirmedAmountFen:pending.amountFen});await closeEnter;
  await store.withDataStoreMutation(d=>{delete d.sessions['fixture-token'];});releaseClose();assertAuth(await closeWork,401);assert.equal(calls.includes('alipay.trade.close'),false);await restore();client.exec=originalExec;
  assert.equal(store.loadDataStore().users['owner@example.test'].balanceMicros,20000000);
  // A fatal durable-store uncertainty must escape notify's ordinary fail response.
  // The accepted core is immutable: inject the fatal store seam at the route service boundary.
  const fatal=new Error('fixture fatal');fatal.code='STORE_COMMIT_UNCERTAIN';
  runtime.service={...service,notify:async()=>{throw fatal;}};
  await assert.rejects(request('POST','/api/payments/notify',notify,false),{code:'STORE_COMMIT_UNCERTAIN'});
  runtime.service=service;
 } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
