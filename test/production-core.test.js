const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../lib/store');
const { saveFixture } = require('./auth-fixture.cjs');
const { createProductionPayments } = require('../lib/production-payments');
test('production financial authority: race, debt, cold history, late payment and auth isolation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'production-core-'));
  const previous = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  try {
    saveFixture({ version:2, users:{ 'test@example.test':{ email:'test@example.test',active:true,balanceMicros:10,sandboxBalanceMicros:55 } },sessions:{ token:{email:'test@example.test',expiresAt:'2099-01-01T00:00:00.000Z'} },spendLogs:[{id:'debt',email:'test@example.test',createdAt:'2020-01-01T00:00:00Z',balanceUnderpaidMicros:5000}] });
    const binding = Object.freeze({mode:'production',appId:'fake-app',sellerId:'fake-seller'});
    let response, wait;
    const client = {binding, verify:async p => p.sign === 'fake-valid', exec:async () => { if (wait) await wait; return {verified:true,binding,response}; }};
    const service = createProductionPayments(binding,client);
    const req = {headers:{authorization:'Bearer token'}};
    const o = await service.create(req,'custom','key-1234567890123','0.01');
    response = {code:'10000',out_trade_no:o.id,trade_no:'123',total_amount:'0.01',trade_status:'TRADE_SUCCESS'};
    const notify = {...response,app_id:binding.appId,seller_id:binding.sellerId,sign_type:'RSA2',notify_id:'notice',sign:'fake-valid'};
    await Promise.all([service.query(req,o.id),service.notify(notify),service.notify(notify)]);
    let data = store.loadDataStore();
    assert.equal(data.users['test@example.test'].balanceMicros,5010);
    assert.equal(data.users['test@example.test'].sandboxBalanceMicros,55);
    assert.equal(data.productionPayments.events.length,1);
    assert.deepEqual(data.productionPayments.events[0].allocations,[{logId:'debt',amountMicros:5000}]);
    assert.equal(data.spendLogs.length,1);
    assert.equal(o.key,undefined);
    assert.throws(() => { const d = store.loadDataStore(); d.productionPayments.events=[]; store.saveDataStore(d); });
    await assert.rejects(service.notify({...notify,sign:'bad'}));
    await assert.rejects(service.notify({...notify,seller_id:'wrong'}));
    await assert.rejects(service.notify({...notify,total_amount:'0.02'}));
    const second = await service.create(req,'custom','key-2234567890123','0.01');
    response = {...response,out_trade_no:second.id,trade_no:'124'};
    let release; wait = new Promise(r => { release=r; });
    const pending = service.query(req,second.id);
    await store.withDataStoreMutation(d => { d.users['test@example.test'].active=false; });
    release(); await assert.rejects(pending); wait=null;
    data = store.loadDataStore(); assert.equal(data.productionPayments.orders[second.id].status,'paid'); assert.equal(data.users['test@example.test'].active,false);
    // Fresh module instance must enforce disk history without constructing a service.
    delete require.cache[require.resolve('../lib/store')];
    const cold = require('../lib/store'); const d = cold.loadDataStore(); delete d.productionPayments;
    assert.throws(() => cold.saveDataStore(d), /financial authority/);
  } finally { await store.drainDataStoreMutations(); if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR=previous; fs.rmSync(dir,{recursive:true,force:true}); }
});

test('strict debt rejects corruption before publication while default helper preserves compatibility', () => {
  const {collectUnderpaidDebt,collectUnderpaidDebtDetailed} = require('../lib/ledger');
  const d={users:{a:{balanceMicros:10}},spendLogs:[{id:'x',email:'a',balanceUnderpaidMicros:'5',createdAt:'2020-01-01'}]};
  assert.throws(() => collectUnderpaidDebtDetailed(d,'a','now'));
  assert.equal(d.users.a.balanceMicros,10);
  assert.equal(collectUnderpaidDebt(d,'a','now'),5);
});
