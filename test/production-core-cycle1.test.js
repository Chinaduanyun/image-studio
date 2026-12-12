const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const store = require('../lib/store');
const {saveFixture, credential} = require('./auth-fixture.cjs');
const {createProductionPayments} = require('../lib/production-payments');
const {validateSnapshot} = require('../lib/production-payment-schema');
const binding = Object.freeze({mode:'production',appId:'test-app',sellerId:'test-seller'});
const req = {headers:{authorization:'Bearer t'}};
async function fixture(fn) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c1-cycle-')), old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  try {
    saveFixture({version:2,users:{a:{email:'a',isAdmin:true,active:true,balanceMicros:0}},sessions:{t:{email:'a',expiresAt:'2099-01-01T00:00:00Z'}},spendLogs:[]});
    let response={code:'40004'}, closeCalls=0, closeWait;
    const client={binding,verify:async p=>p.sign==='valid',exec:async method=>{
      if(method==='alipay.trade.close'){closeCalls++;if(closeWait)await closeWait;return {verified:true,binding,response:{code:'10000',out_trade_no:id,trade_no:'trade1'}};}
      return {verified:true,binding,response};
    }};
    const service=createProductionPayments(binding,client);
    const id=(await service.create(req,'custom','intent-1234567890','0.01')).id;
    const paid={code:'10000',out_trade_no:id,trade_no:'trade1',total_amount:'0.01',trade_status:'TRADE_SUCCESS'};
    const notify={...paid,app_id:binding.appId,seller_id:binding.sellerId,sign_type:'RSA2',notify_id:'notice',sign:'valid'};
    await fn({dir,id,service,client,paid,notify,set:r=>{response=r;},closeCount:()=>closeCalls,pause:p=>{closeWait=p;}});
  } finally {await store.drainDataStoreMutations();if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});}
}
test('non-success query rejects each context mismatch before close; absent notfound echoes allowed',()=>fixture(async f=>{
  for(const field of ['app_id','seller_id','out_trade_no']) {
    f.set({code:'40004',[field]:'wrong'});
    await assert.rejects(f.service.query(req,f.id));
    await assert.rejects(f.service.close(req,f.id,{confirmedOrderId:f.id,confirmedAmountFen:1}));
  }
  for(const r of [null,1,'bad',[]]){f.set(r);await assert.rejects(f.service.query(req,f.id));}
  assert.equal(f.closeCount(),0);f.set({code:'40004'});
  assert.equal((await f.service.query(req,f.id)).status,'pending');
}));
test('cold snapshot schema rejects malformed records, numeric keys and non-string/backward dates',()=>fixture(async f=>{
  const good=store.loadDataStore();validateSnapshot(good);
  const mutations=[d=>{d.productionPayments.orders=1;},d=>{d.productionPayments=[];},d=>{d.productionPayments.orders[f.id]=[];},d=>{d.productionPayments.orders[f.id].key=1234567890123456;},d=>{d.productionPayments.orders[f.id].createdAt=2020;},d=>{d.productionPayments.orders[f.id].expiresAt='2000-01-01';},d=>{d.productionPayments.events=[1];}];
  for(const change of mutations){const d=structuredClone(good);change(d);assert.throws(()=>store.saveDataStore(d),/financial authority/);
    const coldDir=fs.mkdtempSync(path.join(os.tmpdir(),'c1-cold-schema-'));
    try {
      fs.writeFileSync(path.join(coldDir,'app-data.json'),JSON.stringify(d));
      const p=spawnSync(process.execPath,['-e',`require('./lib/store').loadDataStore()`],{cwd:process.cwd(),env:{...process.env,DATA_DIR:coldDir},encoding:'utf8',timeout:10000});assert.notEqual(p.status,0);assert.match(p.stderr,/financial authority/);
    } finally {fs.rmSync(coldDir,{recursive:true,force:true});}
  }
  store.saveDataStore(good);assert.deepEqual(store.loadDataStore().productionPayments,good.productionPayments);
  const valid=spawnSync(process.execPath,['-e',`const s=require('./lib/store');const d=s.loadDataStore();s.saveDataStore(d);require('node:assert/strict').deepEqual(s.loadDataStore().productionPayments,d.productionPayments);`],{env:process.env,encoding:'utf8',timeout:10000});assert.equal(valid.status,0,valid.stderr);
}));
test('oldest-first multi-debt partial allocation and additional admin collections preserve generation fields',()=>fixture(async f=>{
  await store.withDataStoreMutation(d=>{d.spendLogs=[{id:'new',email:'a',createdAt:'2022-01-01',balanceUnderpaidMicros:9000,custom:'keep'},{id:'old',email:'a',createdAt:'2020-01-01',balanceUnderpaidMicros:6000}];});
  await f.service.notify(f.notify);
  let d=store.loadDataStore();assert.deepEqual(d.productionPayments.events[0].allocations,[{logId:'new',amountMicros:4000},{logId:'old',amountMicros:6000}]);
  await store.withDataStoreMutation(d=>{d.users.a.balanceMicros+=5000;assert.equal(require('../lib/ledger').collectUnderpaidDebt(d,'a','2026-01-01'),5000);d.spendLogs[0].status='completed';});
  d=store.loadDataStore();assert.equal(d.spendLogs[0].debtCollectedMicros,9000);assert.equal(d.spendLogs[0].custom,'keep');assert.equal(d.spendLogs[0].status,'completed');validateSnapshot(d);
}));
test('all existing allocations reject missing ambiguous reassigned or underreported records on queue and cold save',()=>fixture(async f=>{
  await store.withDataStoreMutation(d=>{d.spendLogs=[{id:'debt',email:'a',createdAt:'2020-01-01',balanceUnderpaidMicros:5000}];});await f.service.notify(f.notify);
  const good=store.loadDataStore();
  const changes=[d=>{d.spendLogs=[];},d=>{d.spendLogs.push({...d.spendLogs[0]});},d=>{d.spendLogs[0].email='other';},d=>{d.spendLogs[0].debtCollectedMicros=4999;},d=>{d.spendLogs[0].balanceUnderpaidMicros='0';}];
  for(const change of changes){await assert.rejects(store.withDataStoreMutation(change),/financial authority/);const d=structuredClone(good);change(d);assert.throws(()=>validateSnapshot(d),/financial authority/);
    const p=spawnSync(process.execPath,['-e',`require('./lib/store').saveDataStore(JSON.parse(process.env.SNAPSHOT))`],{env:{...process.env,SNAPSHOT:JSON.stringify(d)},encoding:'utf8',timeout:10000});assert.notEqual(p.status,0);assert.match(p.stderr,/financial authority/);
  }
}));
test('owner recovery preserves populated production authority and terminal intent binding',()=>fixture(async f=>{
  await f.service.notify(f.notify);const d=store.loadDataStore();
  const recovered=require('../lib/auth-migration').migrateForOwner(d,'a',credential);
  assert.deepEqual(recovered.productionPayments,d.productionPayments);
  assert.equal((await f.service.create(req,'custom','intent-1234567890','0.01')).id,f.id);
  assert.notEqual((await f.service.create(req,'custom','intent-2234567890','0.01')).id,f.id);
}));
test('paused close success cannot downgrade concurrently notified paid order',()=>fixture(async f=>{
  let release;f.pause(new Promise(r=>{release=r;}));
  const pending=f.service.close(req,f.id,{confirmedOrderId:f.id,confirmedAmountFen:1});
  for(let i=0;!f.closeCount() && i<1000;i++)await new Promise(r=>setTimeout(r,1));
  assert.equal(f.closeCount(),1);
  await f.service.notify(f.notify);release();assert.equal((await pending).status,'paid');
  assert.equal(store.loadDataStore().productionPayments.events.length,1);
}));
test('mode binding signature unknown-order refund and nonpaid isolation; disabled buyer credits',()=>fixture(async f=>{
  assert.throws(()=>createProductionPayments({...binding,mode:'sandbox'},f.client));
  assert.throws(()=>createProductionPayments(binding,{...f.client,binding:Object.freeze({...binding,appId:'wrong'})}));
  await assert.rejects(f.service.notify({...f.notify,sign:'bad'}));
  await assert.rejects(f.service.notify({...f.notify,out_trade_no:'unknown'}));
  await f.service.notify({...f.notify,refund_fee:'0.01'});await f.service.notify({...f.notify,trade_status:'WAIT_BUYER_PAY'});
  assert.equal(store.loadDataStore().users.a.balanceMicros,0);
  await store.withDataStoreMutation(d=>{d.users.a.active=false;});await f.service.notify(f.notify);
  assert.equal(store.loadDataStore().users.a.balanceMicros,10000);assert.equal(store.loadDataStore().users.a.active,false);
}));
test('post-main-rename directory-sync failure fail-stops; fresh-process replay keeps single debt allocation',()=>fixture(async f=>{
  await store.withDataStoreMutation(d=>{d.spendLogs=[{id:'debt',email:'a',createdAt:'2020-01-01',balanceUnderpaidMicros:5000}];});
  const script=`const fs=require('node:fs');const store=require('./lib/store');const {createProductionPayments}=require('./lib/production-payments');const binding=Object.freeze(${JSON.stringify(binding)});const params=${JSON.stringify(f.notify)};let renamed=false;const rename=fs.promises.rename,open=fs.promises.open;fs.promises.rename=async function(a,b){const r=await rename(a,b);if(b===store.getDataFilePath())renamed=true;return r;};fs.promises.open=async function(p,...args){const h=await open(p,...args);if(p===process.env.DATA_DIR && renamed)h.sync=async()=>{throw new Error('injected postrename');};return h;};const s=createProductionPayments(binding,{binding,verify:async()=>true,exec:async()=>{throw new Error('unused');}});s.notify(params).then(()=>process.exit(9),e=>{if(e.code!=='STORE_COMMIT_UNCERTAIN')throw e;try{store.loadDataStore();process.exit(8);}catch(e){if(e.code!=='STORE_COMMIT_UNCERTAIN')throw e;}});`;
  let p=spawnSync(process.execPath,['-e',script],{env:process.env,encoding:'utf8',timeout:10000});assert.equal(p.status,0,p.stderr);
  const replay=`const assert=require('node:assert/strict');const store=require('./lib/store');const {createProductionPayments}=require('./lib/production-payments');const binding=Object.freeze(${JSON.stringify(binding)});const s=createProductionPayments(binding,{binding,verify:async()=>true,exec:async()=>{throw new Error('unused');}});s.notify(${JSON.stringify(f.notify)}).then(()=>{const d=store.loadDataStore();assert.equal(d.productionPayments.events.length,1);assert.deepEqual(d.productionPayments.events[0].allocations,[{logId:'debt',amountMicros:5000}]);assert.equal(d.users.a.balanceMicros,5000);assert.equal(d.spendLogs[0].debtCollectedMicros,5000);});`;
  p=spawnSync(process.execPath,['-e',replay],{env:process.env,encoding:'utf8',timeout:10000});assert.equal(p.status,0,p.stderr);
}));
