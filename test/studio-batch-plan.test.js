const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');
const window = {};
const source = require('node:fs').readFileSync(require.resolve('../app/batch-plan.js'), 'utf8');
new Function('window', source)(window);
const { create } = window.StudioBatchPlan;

function confirm(q) {
  const { revision, pendingMicros } = q.snapshot();
  return q.start(revision, pendingMicros);
}

test('reloaded intent becomes unknown, manual retry preserves history across reload',async()=>{
  const calls=[];
  const submit=async item=>{calls.push(item.id);return {status:'success'};};
  const q=create({submit,restored:[{id:'a',costMicros:10,status:'running'},{id:'b',costMicros:7,status:'failed'},{id:'c',costMicros:4,status:'queued'}]});
  assert.equal(q.snapshot().paused,true);assert.equal(q.snapshot().pendingMicros,4);
  assert.equal(q.snapshot().items[0].status,'unknown');assert.equal(q.retry('a','x'),false);
  assert.equal(q.retry('b','new'),true);
  const next=create({submit,restored:q.snapshot().items});
  assert.equal(next.retry('b','other'),false);assert.deepEqual(calls,[]);
  assert.equal(confirm(next),true);await flush();assert.deepEqual(calls,['c','new']);
  assert.throws(()=>create({submit,restored:[{id:'x',status:'invalid',costMicros:1}]}));
});

test('reorder never shifts sent items when queued slots are separated',()=>{
  const q=create({submit:async()=>({status:'success'}),restored:['queued','success','queued'].map((status,i)=>({id:String(i),status,costMicros:1}))});
  assert.equal(q.move('0',2),true);assert.deepEqual(q.snapshot().items.map(i=>i.id),['2','1','0']);
});

function controlled(limit) {
  const calls = [];
  const q = create({ limit, submit: item => new Promise(resolve => {
    calls.push({ id: item.id, end: (status = 'success') => resolve({ status }) });
  }) });
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(q.add({ id, costMicros: 5 }), true);
  return { q, calls };
}

test('limit 2, pause drains in-flight work, reorder and reconfirm only queued cost', async () => {
  const { q, calls } = controlled(2);
  const before = q.snapshot();
  assert.equal(q.start(before.revision, 19), false);
  assert.equal(confirm(q), true);
  assert.equal(confirm(q), false);
  assert.equal(q.snapshot().running, 2);
  assert.equal(q.remove('d'), false);
  assert.equal(q.move('d', 2), false);
  assert.equal(q.add({ id: 'e', costMicros: 1 }), false);
  assert.equal(q.pause(), true);
  assert.equal(q.remove('a'), false);
  assert.equal(q.move('d', 0), false);
  assert.equal(q.move('d', 2), true);
  calls[1].end();
  calls[0].end();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(q.snapshot().running, 0);
  assert.equal(q.snapshot().pendingMicros, 10);
  assert.equal(q.start(before.revision, 10), false);
  assert.equal(q.start(q.snapshot().revision, 20), false);
  assert.equal(confirm(q), true);
  assert.deepEqual(calls.map(call => call.id), ['a', 'b', 'd', 'c']);
  calls[2].end();
  calls[3].end();
  await flush();
  assert.equal(q.snapshot().paused, true);
  assert.equal(confirm(q), false);
});

test('default serial dispatch, immutable failure history and new retry confirmation', async () => {
  const { q, calls } = controlled();
  confirm(q);
  assert.equal(calls.length, 1);
  calls[0].end('failed');
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(q.retry('a', 'e'), false);
  q.pause();
  const before = q.snapshot();
  assert.equal(q.retry('b', 'e'), false);
  assert.equal(q.retry('a', 'a'), false);
  assert.equal(q.remove('a'), false);
  assert.equal(q.remove('c'), true);
  assert.equal(q.retry('a', 'c'), false);
  assert.equal(q.retry('a', 'e'), true);
  assert.equal(q.snapshot().totalMicros, 20);
  assert.equal(q.snapshot().pendingMicros, 10);
  assert.equal(q.snapshot().items[0].status, 'failed');
  assert.equal(q.start(before.revision, 10), false);
  calls[1].end();
  await flush();
  assert.equal(q.retry('b', 'f'), false);
  assert.equal(calls.length, 2);
  confirm(q);
  calls[2].end();
  await flush();
  assert.equal(calls[3].id, 'e');
  calls[3].end();
  await flush();
  assert.equal(q.snapshot().pendingMicros, 0);
});

test('unknown pauses even with an outstanding sibling and never retries', async () => {
  const { q, calls } = controlled(2);
  confirm(q);
  calls[0].end('unknown');
  await flush();
  assert.equal(q.snapshot().paused, true);
  assert.equal(q.snapshot().running, 1);
  calls[1].end();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(q.retry('a', 'e'), false);
  assert.equal(q.remove('a'), false);
  assert.equal(confirm(q), true);
  assert.deepEqual(calls.map(call => call.id), ['a', 'b', 'c', 'd']);
  calls[2].end();
  calls[3].end();
  await flush();
});

test('throw, rejection, invalid result and throwing status all fail closed', async () => {
  for (const submit of [() => { throw Error(); }, async () => { throw Error(); }, () => null,
    () => ({ status: 'ok' }), () => ({ get status() { throw Error(); } })]) {
    const q = create({ submit });
    q.add({ id: 'a', costMicros: 0 });
    q.add({ id: 'b', costMicros: 0 });
    confirm(q);
    await flush();
    assert.equal(q.snapshot().paused, true);
    assert.deepEqual(q.snapshot().items.map(item => item.status), ['unknown', 'queued']);
  }
});

test('budget overflow, stale revisions, invalid limits and ID reuse are rejected atomically', () => {
  const submit = async () => ({ status: 'success' });
  for (const limit of [0, 3, 1.5, '2', null]) assert.throws(() => create({ limit, submit }), RangeError);
  const q = create({ submit });
  for (const costMicros of [-1, 0.5, NaN, Infinity, '1', 2 ** 53]) assert.equal(q.add({ id: 'a', costMicros }), false);
  assert.equal(q.add({ id: ' ', costMicros: 2 }), false);
  assert.equal(q.add({ id: 'a', costMicros: Number.MAX_SAFE_INTEGER }), true);
  const before = q.snapshot();
  assert.equal(q.add({ id: 'b', costMicros: 1 }), false);
  assert.equal(q.add({ id: 'a', costMicros: 0 }), false);
  assert.deepEqual(q.snapshot(), before);
  assert.equal(q.remove('a'), true);
  assert.equal(q.add({ id: 'a', costMicros: 1 }), false);
  assert.equal(q.add({ id: 'b', costMicros: Number.MAX_SAFE_INTEGER }), true);
  assert.equal(q.start(before.revision, before.pendingMicros), false);
});

test('inputs, observers, snapshots and submit are isolated; callbacks cannot reenter', async () => {
  const attempts = [];
  let sends = 0;
  const q = create({
    onChange(s) {
      s.items[0].data[0] = 11;
      attempts.push(confirm(q), q.remove('a'), q.dispose());
      throw Error('observer');
    },
    async submit(item) {
      sends++;
      attempts.push(q.pause(), confirm(q));
      item.data[0] = 12;
      return { status: 'success' };
    }
  });
  const input = { id: 'a', costMicros: 9, status: 'success', data: new Uint8Array([1]) };
  assert.equal(q.add(input), true);
  input.data[0] = 10;
  q.snapshot().items[0].data[0] = 13;
  assert.equal(q.add({ id: 'b', costMicros: 1, fn() {} }), false);
  assert.equal(q.add({ id: 'b', costMicros: 1, data: new Uint8Array(new SharedArrayBuffer(1)) }), false);
  assert.equal(confirm(q), true);
  await flush();
  assert.equal(sends, 1);
  assert.equal(attempts.every(value => value === false), true);
  assert.equal(q.snapshot().items[0].data[0], 1);
  assert.equal(q.snapshot().items[0].status, 'success');
});

test('dispose suppresses subsequent notifications and dispatch', async () => {
  let changes = 0;
  let end;
  const q = create({ submit: () => new Promise(resolve => { end = resolve; }), onChange: () => changes++ });
  q.add({ id: 'a', costMicros: 3 });
  q.add({ id: 'b', costMicros: 4 });
  confirm(q);
  assert.equal(q.dispose(), true);
  const count = changes;
  end({ status: 'success' });
  await flush();
  assert.equal(changes, count);
  assert.equal(q.snapshot().running, 0);
  assert.equal(q.snapshot().pendingMicros, 4);
  assert.equal(confirm(q), false);
  assert.equal(q.remove('b'), false);
});

test('a failure has only one retry successor unless removed before dispatch', async () => {
  const q = create({ submit: async () => ({ status: 'failed' }) });
  q.add({ id: 'a', costMicros: 1 });
  confirm(q);
  await flush();
  assert.equal(q.retry('a', 'b'), true);
  assert.equal(q.retry('a', 'c'), false);
  assert.equal(q.remove('b'), true);
  assert.equal(q.retry('a', 'b'), false);
  assert.equal(q.retry('a', 'c'), true);
  confirm(q);
  await flush();
  assert.equal(q.retry('a', 'd'), false);
  assert.equal(q.retry('c', 'd'), true);
  assert.deepEqual(q.snapshot().items.map(item => item.id), ['a', 'c', 'd']);
});
