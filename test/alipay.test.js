const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPayments } = require('../lib/alipay-payments');
const store = require('../lib/store');
const { parseNotification } = require('../routes/payments');
const { loadAlipayConfig } = require('../lib/alipay-config');
const { getStaticPath } = require('../routes/static');

test('payment mode fails closed; private files cannot be served', () => {
  for (const mode of [undefined, 'production', 'live', 'disabled']) assert.equal(loadAlipayConfig({ ALIPAY_MODE: mode }), null);
  for (const file of ['/.alipay-sandbox.json', '/runtime.env', '/lib/alipay-config.js']) assert.equal(getStaticPath(file), null);
  assert.throws(() => parseNotification(Buffer.from('app_id=a&app_id=b')));
});

test('durable sandbox isolation, ownership, replay, late payment and refund retry freeze', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alipay-test-'));
  const previous = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  try {
    require('./auth-fixture.cjs').saveFixture({ version: 1, users: { 'a@test': { email: 'a@test', active: true, isAdmin: true, balanceMicros: 789 }, 'b@test': { email: 'b@test', active: true } }, sessions: { a: { email: 'a@test', expiresAt: '2099-01-01' }, b: { email: 'b@test', expiresAt: '2099-01-01' } }, spendLogs: [] });
    const req = { headers: { authorization: 'Bearer a' } }, other = { headers: { authorization: 'Bearer b' } };
    let result, failRefund = true; const refundCalls = [];
    const client = { page: () => '<form></form>', verify: p => p.sign === 'valid', exec: async (method, biz) => {
      if (method === 'alipay.trade.query') return result;
      if (method === 'alipay.trade.close') return { code: '10000', out_trade_no: biz.out_trade_no, trade_no: 'trade1' };
      if (method === 'alipay.trade.refund') { refundCalls.push(biz); if (failRefund) throw new Error('timeout'); return { code: '10000' }; }
      return { ...result, refund_status: 'REFUND_SUCCESS', out_request_no: refundCalls[0].out_request_no, refund_amount: '0.01' };
    } };
    let now = Date.now();
    const payments = createPayments({ mode: 'sandbox', appId: 'app', sellerId: 'seller' }, client, () => now);
    const created = await payments.create(req, 'tiny', 'unique-idempotency-key');
    assert.equal((await payments.create(req, 'tiny', 'unique-idempotency-key')).order.id, created.order.id);
    const id = created.order.id;
    result = { code: '10000', app_id: 'app', seller_id: 'seller', out_trade_no: id, total_amount: '0.01', trade_no: 'trade1', trade_status: 'WAIT_BUYER_PAY', notify_id: 'n', sign_type: 'RSA2', sign: 'valid' };
    await assert.rejects(payments.query(other, id));
    await payments.close(req, id);
    result.trade_status = 'TRADE_SUCCESS';
    for (const patch of [{ total_amount: '1.00' }, { app_id: 'wrong' }, { seller_id: 'wrong' }, { sign: 'wrong' }]) await assert.rejects(payments.notify({ ...result, ...patch }));
    await payments.notify({ ...result, refund_fee: '0.01' });
    assert.equal(payments.list(req).balanceMicros, 0);
    await Promise.all([payments.notify(result), payments.notify(result), payments.query(req, id)]);
    assert.equal(payments.list(req).balanceMicros, 10000);
    assert.equal(store.loadDataStore().users['a@test'].balanceMicros, 789);
    await assert.rejects(payments.refund(req, id));
    assert.equal(payments.list(req).balanceMicros, 0);
    failRefund = false; await payments.refund(req, id);
    assert.deepEqual(refundCalls[0], refundCalls[1]);
    now += 10001;
    await payments.refund(req, id, true); await payments.notify(result);
    assert.equal(payments.list(req).balanceMicros, 0);
    const disk = JSON.parse(fs.readFileSync(store.getDataFilePath(), 'utf8'));
    assert.equal(disk.sandboxPayments.orders[id].refund.status, 'refunded');
    assert.equal(disk.sandboxPayments.events.length, 3);
    assert.equal(store.normalizeStore(disk).sandboxPayments.events.length, 3);
  } finally { if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; fs.rmSync(dir, { recursive: true, force: true }); }
});
