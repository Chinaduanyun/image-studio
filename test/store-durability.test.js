const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const store = require('../lib/store');
async function fixture(fn) {
  const previous = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'durability-'));
  process.env.DATA_DIR = dir;
  try { store.saveDataStore(store.emptyStore()); await fn(dir); }
  finally { if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; fs.rmSync(dir, { recursive: true, force: true }); }
}
test('committed reads and DTOs never expose or retain tentative draft authority; drain waits', async () => fixture(async () => {
  let release, entered;
  const gate = new Promise(r => { release = r; });
  const started = new Promise(r => { entered = r; });
  let retained;
  const mutation = store.withDataStoreMutation(async data => {
    retained = data;
    data.spendLogs.push({ id: 'credit', amountMicros: 100 });
    entered(); await gate; return data.spendLogs[0];
  });
  await started;
  assert.deepEqual(store.loadDataStore().spendLogs, []);
  let drained = false;
  const drain = store.drainDataStoreMutations().then(() => { drained = true; });
  await new Promise(r => setImmediate(r)); assert.equal(drained, false);
  release(); const dto = await mutation; await drain;
  retained.spendLogs[0].amountMicros = 999; dto.amountMicros = 888;
  const read = store.loadDataStore(); read.spendLogs[0].amountMicros = 777;
  assert.equal(store.loadDataStore().spendLogs[0].amountMicros, 100);
  await store.withDataStoreMutation(data => { data.spendLogs[0].amountMicros = 200; });
  assert.equal(dto.amountMicros, 888);
}));
for (const point of ['backup-write', 'backup-sync', 'backup-rename', 'backup-dirsync', 'data-write', 'data-sync', 'data-rename', 'data-dirsync']) {
  test(`durability fault ${point}: correct authority and queued recovery`, async () => fixture(async dir => {
    const file = store.getDataFilePath();
    const before = fs.readFileSync(file, 'utf8');
    const open = fs.promises.open, rename = fs.promises.rename;
    let fired = false, dirSyncs = 0;
    function fail(at) { if (!fired && at === point) { fired = true; throw new Error(`fault:${point}`); } }
    fs.promises.open = async (...args) => {
      const handle = await open(...args);
      const name = String(args[0]);
      const kind = name === dir ? 'directory' : name.includes('.bak.') ? 'backup' : 'data';
      const write = handle.writeFile.bind(handle), sync = handle.sync.bind(handle);
      handle.writeFile = async (...values) => { fail(`${kind}-write`); return write(...values); };
      handle.sync = async () => { fail(kind === 'directory' ? (++dirSyncs === 1 ? 'backup-dirsync' : 'data-dirsync') : `${kind}-sync`); return sync(); };
      return handle;
    };
    fs.promises.rename = async (from, to) => { fail(to === file ? 'data-rename' : 'backup-rename'); return rename(from, to); };
    try {
      const first = store.withDataStoreMutation(data => { data.spendLogs.push({ id: 'credit', amountMicros: 100 }); });
      const follow = store.withDataStoreMutation(data => { data.spendLogs.push({ id: 'follow' }); });
      // Attach both rejection handlers immediately.
      const outcomes = await Promise.allSettled([first, follow]);
      assert.equal(outcomes[0].status, 'rejected'); assert.equal(fired, true);
      if (point === 'data-dirsync') {
        assert.equal(outcomes[1].status, 'rejected');
        assert.equal(store.getDataStoreReadiness().ready, false);
        assert.throws(() => store.loadDataStore(), /uncertain/);
        await assert.rejects(store.drainDataStoreMutations(), /uncertain/);
        const cold = cp.spawnSync(process.execPath, ['-e', `const s=require('./lib/store'); const d=s.loadDataStore(); if(d.spendLogs.length!==1||d.spendLogs[0].id!=='credit')process.exit(2); s.withDataStoreMutation(d=>{if(!d.spendLogs.some(x=>x.id==='credit'))d.spendLogs.push({id:'credit'});}).catch(()=>process.exitCode=3);`], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, timeout: 10000 });
        assert.equal(cold.status, 0, cold.stderr.toString());
        assert.equal(JSON.parse(fs.readFileSync(file)).spendLogs.length, 1);
      } else {
        assert.equal(outcomes[1].status, 'fulfilled');
        assert.deepEqual(store.loadDataStore().spendLogs.map(x => x.id), ['follow']);
        assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`)), JSON.parse(before));
      }
      assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.tmp')), []);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    } finally { fs.promises.open = open; fs.promises.rename = rename; }
  }));
}
test('cold load preserves v2 auth, sandbox, balances and exact three unknown records plus future root', async () => fixture(async dir => {
  const data = store.emptyStore();
  data.futureRoot = { preserve: [1, 2, 3] };
  data.sandboxPayments = { orders: {}, events: [] };
  data.spendLogs = [1, 2, 3].map(n => ({ id: `unknown-${n}`, status: 'submission_unknown', amountMicros: n, future: { untouched: true } }));
  data.users['fixture@example.invalid'] = { email: 'fixture@example.invalid', balanceMicros: 12345, sandboxBalanceMicros: 6789, active: true };
  require('./auth-fixture.cjs').prepare(data);
  store.saveDataStore(data);
  await store.withDataStoreMutation(() => {});
  const child = cp.spawnSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify(require('./lib/store').loadDataStore()))"], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, timeout: 10000 });
  assert.equal(child.status, 0, child.stderr.toString());
  assert.deepEqual(JSON.parse(child.stdout), JSON.parse(JSON.stringify(data)));
}));
test('store refuses symlink authority and synchronous save overlap', async () => fixture(async dir => {
  let release; const gate = new Promise(r => { release = r; });
  const pending = store.withDataStoreMutation(async () => gate);
  assert.throws(() => store.saveDataStore(store.emptyStore()), /pending/);
  release(); await pending;
  const file = store.getDataFilePath(); fs.renameSync(file, `${file}.real`); fs.symlinkSync(`${file}.real`, file);
  await assert.rejects(store.withDataStoreMutation(() => {}), /Regular store/);
}));

test('history validators reject edits, receive detached inputs and enforce cold synchronous history', async () => fixture(async dir => {
  await store.withDataStoreMutation(data => { data.spendLogs.push({ id: 'immutable' }); });
  const unregister = store.registerDataStoreHistoryValidator((previous, candidate) => {
    if (candidate.spendLogs[0]?.id !== previous.spendLogs[0]?.id) throw new Error('history changed');
    previous.spendLogs.length = 0; candidate.spendLogs.length = 0;
  });
  try {
    await store.withDataStoreMutation(() => {});
    assert.equal(store.loadDataStore().spendLogs.length, 1);
    await assert.rejects(store.withDataStoreMutation(data => { data.spendLogs[0].id = 'changed'; }), /history changed/);
    assert.equal(store.loadDataStore().spendLogs[0].id, 'immutable');
  } finally { unregister(); }
  const result = cp.spawnSync(process.execPath, ['-e', `const s=require('./lib/store');s.registerDataStoreHistoryValidator((p,n)=>{if(p.spendLogs[0]?.id!==n.spendLogs[0]?.id)throw Error('history changed')});try{s.saveDataStore(s.emptyStore());process.exitCode=2}catch(e){if(!e.message.includes('history changed'))throw e}`], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(JSON.parse(fs.readFileSync(store.getDataFilePath())).spendLogs[0].id, 'immutable');
}));
for (const point of ['data-write', 'data-rename', 'data-dirsync']) test(`synchronous save fault ${point} preserves correct authority`, async () => fixture(async () => {
  const file = store.getDataFilePath(); const data = store.emptyStore(); data.spendLogs.push({ id: 'sync-credit' });
  const write = fs.writeFileSync, rename = fs.renameSync, sync = fs.fsyncSync, open = fs.openSync;
  let renamed = false, dataFd;
  fs.openSync = (...args) => { const fd = open(...args); if (String(args[0]).startsWith(`${file}.`) && !String(args[0]).startsWith(`${file}.bak.`) && args[1] === 'wx') dataFd = fd; return fd; };
  fs.writeFileSync = (...args) => { if (point === 'data-write' && args[0] === dataFd) throw new Error('sync fault'); return write(...args); };
  fs.renameSync = (from, to) => { if (to === file && point === 'data-rename') throw new Error('sync fault'); const result = rename(from, to); if (to === file) renamed = true; return result; };
  fs.fsyncSync = (...args) => { if (renamed && point === 'data-dirsync') throw new Error('sync fault'); return sync(...args); };
  try { assert.throws(() => store.saveDataStore(data), point === 'data-dirsync' ? /uncertain/ : /sync fault/); }
  finally { fs.writeFileSync = write; fs.renameSync = rename; fs.fsyncSync = sync; fs.openSync = open; }
  const disk = JSON.parse(fs.readFileSync(file));
  if (point === 'data-dirsync') { assert.equal(disk.spendLogs[0].id, 'sync-credit'); assert.throws(() => store.loadDataStore(), /uncertain/); }
  else { assert.deepEqual(disk.spendLogs, []); assert.deepEqual(store.loadDataStore().spendLogs, []); await store.withDataStoreMutation(() => {}); }
}));
