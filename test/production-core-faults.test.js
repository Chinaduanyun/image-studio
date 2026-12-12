const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const store = require('../lib/store');
const {saveFixture} = require('./auth-fixture.cjs');
const {createProductionPayments} = require('../lib/production-payments');
test('production pre-rename rollback, close confirmation, late-paid replay, overflow and corrupt debt', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'production-fault-')), old=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  const rename=fs.promises.rename;
  try {
    saveFixture({version:2,users:{a:{email:'a',balanceMicros:0}},sessions:{t:{email:'a',expiresAt:'2099-01-01T00:00:00Z'}},spendLogs:[]});
    const binding=Object.freeze({mode:'production',appId:'test',sellerId:'test'});
    let paid=false, id, calls=0;
    const service=createProductionPayments(binding,{binding,verify:async()=>true,exec:async method=>{calls++;return {verified:true,binding,response:{code:'10000',out_trade_no:id,trade_no:'321',total_amount:'0.01',trade_status:paid?'TRADE_SUCCESS':'WAIT_BUYER_PAY'}};}});
    const req={headers:{authorization:'Bearer t'}};
    id=(await service.create(req,'custom','intent-1234567890','0.01')).id;
    await assert.rejects(service.close(req,id,{confirmedOrderId:id,confirmedAmountFen:2}));assert.equal(calls,0);
    await service.close(req,id,{confirmedOrderId:id,confirmedAmountFen:1});
    assert.equal(store.loadDataStore().productionPayments.orders[id].status,'closed');
    paid=true;
    fs.promises.rename=async (from,to)=>{if(to===store.getDataFilePath())throw new Error('injected pre-rename');return rename(from,to);};
    await assert.rejects(service.reconcile(id),/injected/);
    assert.equal(store.loadDataStore().users.a.balanceMicros,0);
    assert.equal(store.loadDataStore().productionPayments.events.length,1);
    fs.promises.rename=rename;
    await service.reconcile(id);await service.reconcile(id);
    assert.equal(store.loadDataStore().users.a.balanceMicros,10000);
    assert.equal(store.loadDataStore().productionPayments.events.length,2);
    await store.withDataStoreMutation(d=>{d.users.a.balanceMicros=Number.MAX_SAFE_INTEGER;});
    id=(await service.create(req,'custom','intent-2234567890','0.01')).id;
    await assert.rejects(service.reconcile(id));
    assert.equal(store.loadDataStore().productionPayments.events.length,2);
    await store.withDataStoreMutation(d=>{d.users.a.balanceMicros=0;d.spendLogs.push({id:'bad',email:'a',balanceUnderpaidMicros:'bad'});});
    await assert.rejects(service.reconcile(id));assert.equal(store.loadDataStore().users.a.balanceMicros,0);
  } finally {fs.promises.rename=rename;await store.drainDataStoreMutations();if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});}
});
