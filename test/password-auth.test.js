const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const passwords = require('../lib/passwords');
const auth = require('../lib/auth');
const service = require('../lib/auth-service');
const { initializeUserAuth } = require('../lib/auth-schema');
const { migrateForOwner } = require('../lib/auth-migration');
const phrase = 'test-only password phrase';
function request(token) { return { headers: { authorization: `Bearer ${token}` }, socket: { remoteAddress: '127.0.0.1' } }; }
async function fixture(run) {
  const previous = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'password-auth-'));
  process.env.DATA_DIR = dir;
  try {
    const data = store.emptyStore();
    for (const email of ['admin@test', 'user@test']) {
      const user = initializeUserAuth({ email, active: true, isAdmin: email === 'admin@test', balanceMicros: 123 });
      user.passwordCredential = await passwords.hashPassword(phrase); user.passwordVersion = 1;
      data.users[email] = user;
    }
    data.spendLogs = [1, 2, 3].map(id => ({ id, status: 'submission_unknown', taskId: `untouched-${id}` }));
    store.saveDataStore(data);
    await run(data, dir);
  } finally { if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; fs.rmSync(dir, { recursive: true, force: true }); }
}
test('fixed scrypt records, Unicode policy and bounded concurrency reject overload', async () => {
  assert.equal(passwords.validPassword('😀'.repeat(12)), true);
  assert.equal(passwords.validPassword('a'.repeat(129)), false);
  assert.equal(passwords.validCredential({ algorithm: 'scrypt-v1', salt: '00'.repeat(32), hash: '00'.repeat(64), N: 1 }), false);
  const credential = await passwords.hashPassword(phrase);
  assert.equal(await passwords.verifyPassword(phrase, credential), true);
  assert.equal(await passwords.verifyPassword('wrong password phrase', credential), false);
  const results = await Promise.allSettled(Array.from({ length: 11 }, () => passwords.verifyPassword(phrase, credential)));
  assert.equal(results.filter(x => x.status === 'rejected').length, 1);
});
test('password-only generic failures, session expiry/version binding, DTO secrecy and no admin resurrection', async () => fixture(async data => {
  assert.equal((await service.login({ email: 'user@test' })).status, 401);
  const unknown = await service.login({ email: 'unknown@test', password: phrase });
  await store.withDataStoreMutation(d => { d.users['user@test'].active = false; });
  assert.deepEqual(await service.login({ email: 'user@test', password: phrase }), unknown);
  await store.withDataStoreMutation(d => { d.users['user@test'].active = true; d.users['user@test'].authFailures = { count: 0, until: 0 }; });
  const result = await service.login({ email: 'user@test', password: phrase });
  assert.equal(result.status, 200);
  assert.equal(JSON.stringify(result.user).includes('Credential'), false);
  const token = result.token;
  assert.equal(auth.requireSession(request(token), store.loadDataStore()).ok, true);
  data = store.loadDataStore();
  data.sessions.legacy = { email: 'user@test', createdAt: new Date().toISOString(), expiresAt: '2099-01-01' };
  assert.equal(auth.requireSession(request('legacy'), data).ok, false);
  data.sessions[token].expiresAt = 'bad';
  assert.equal(auth.requireSession(request(token), data).ok, false);
  process.env.ADMIN_EMAIL = 'admin@test';
  await store.withDataStoreMutation(d => { d.users['admin@test'].active = false; d.users['admin@test'].isAdmin = false; });
  assert.equal(store.loadDataStore().users['admin@test'].active, false);
  delete process.env.ADMIN_EMAIL;
}));
test('issue/reset races, double redemption, change rotation and persistence rollback preserve financial state', async () => fixture(async data => {
  const beforeLogs = structuredClone(data.spendLogs);
  const admin = await service.login({ email: 'admin@test', password: phrase });
  const req = request(admin.token);
  assert.equal((await service.issue(req, { email: 'admin@test', password: phrase })).status, 401);
  const slowLogin = service.login({ email: 'user@test', password: phrase });
  await store.withDataStoreMutation(d => { d.users['user@test'].authGeneration++; d.users['user@test'].passwordCredential = null; });
  assert.equal((await slowLogin).status, 401);
  const first = await service.issue(req, { email: 'user@test', password: phrase });
  const second = await service.issue(req, { email: 'user@test', password: phrase });
  assert.equal((await service.redeem({ token: first.invitation, password: phrase })).status, 401);
  const outcomes = await Promise.all([service.redeem({ token: second.invitation, password: phrase }), service.redeem({ token: second.invitation, password: phrase })]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 401]);
  const login = await service.login({ email: 'user@test', password: phrase });
  const changed = await service.change(request(login.token), { currentPassword: phrase, password: 'replacement test passphrase' });
  assert.equal(changed.status, 200);
  assert.equal(auth.requireSession(request(login.token), store.loadDataStore()).ok, false);
  assert.equal(auth.requireSession(request(changed.token), store.loadDataStore()).ok, true);
  const racingChange = service.change(request(changed.token), { currentPassword: 'replacement test passphrase', password: 'must not overwrite reset' });
  await store.withDataStoreMutation(d => { d.users['user@test'].authGeneration++; service.revoke(d, 'user@test'); d.users['user@test'].passwordCredential = null; });
  assert.equal((await racingChange).status, 401);
  const failedToken = await service.issue(req, { email: 'user@test', password: phrase });
  const diskBefore = fs.readFileSync(store.getDataFilePath(), 'utf8');
  const rename = fs.promises.rename;
  fs.promises.rename = async (a, b) => { if (b === store.getDataFilePath()) throw new Error('injected persistence failure'); return rename(a, b); };
  try { await assert.rejects(service.redeem({ token: failedToken.invitation, password: phrase }), /injected/); }
  finally { fs.promises.rename = rename; }
  assert.equal(fs.readFileSync(store.getDataFilePath(), 'utf8'), diskBefore);
  assert.equal((await service.redeem({ token: failedToken.invitation, password: phrase })).status, 200);
  assert.equal((await service.redeem({ token: failedToken.invitation, password: phrase })).status, 401);
  assert.equal((await service.redeem({ token: 'ff'.repeat(32), password: phrase })).status, 401);
  assert.equal((await service.issue(req, { email: 'nonexistent@test', password: phrase })).status, 401);
  assert.equal(store.loadDataStore().users['nonexistent@test'], undefined);
  const expired = await service.issue(req, { email: 'user@test', password: phrase });
  await store.withDataStoreMutation(d => { for (const invite of Object.values(d.authSecurity.invitations)) invite.expiresAt = '2000-01-01T00:00:00.000Z'; });
  assert.equal((await service.redeem({ token: expired.invitation, password: phrase })).status, 401);
  const delayedIssue = service.issue(req, { email: 'user@test', password: phrase });
  await store.withDataStoreMutation(d => { delete d.sessions[admin.token]; });
  assert.equal((await delayedIssue).status, 401);
  assert.deepEqual(store.loadDataStore().spendLogs, beforeLogs);
  assert.equal(store.loadDataStore().users['user@test'].balanceMicros, 123);
}));
test('offline migration preserves ownership/unknowns, clears sessions, refuses malformed authority and lock conflicts', async () => {
  const credential = await passwords.hashPassword(phrase);
  const source = { version: 1, users: { 'admin@test': { email: 'admin@test', active: true, isAdmin: true, balanceMicros: 123, sandboxBalanceMicros: 999 } }, sessions: { legacy: { email: 'admin@test' } }, spendLogs: [1, 2, 3].map(id => ({ id, status: 'submission_unknown', arbitrary: { unchanged: true } })) };
  const { confirmLegacyStopped } = require('../lib/auth-migration');
  const original = JSON.stringify(source);
  assert.throws(() => confirmLegacyStopped(source));
  assert.throws(() => confirmLegacyStopped(source, 'yes'));
  assert.equal(JSON.stringify(source), original);
  confirmLegacyStopped(source, 'OLD SERVICE STOPPED');
  const migrated = migrateForOwner(source, 'admin@test', credential);
  assert.equal(migrated.version, 2); assert.deepEqual(migrated.sessions, {});
  assert.deepEqual(migrated.spendLogs, source.spendLogs);
  assert.equal(migrated.users['admin@test'].sandboxBalanceMicros, 999);
  assert.equal(source.version, 1);
  assert.throws(() => migrateForOwner({ ...source, authSecurity: {} }, 'admin@test', credential));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-migration-'));
  const sourceFile = path.join(dir, 'app-data.json');
  fs.writeFileSync(sourceFile, original);
  const identity = fs.lstatSync(sourceFile);
  const { assertSourceUnchanged } = require('../lib/auth-migration');
  assertSourceUnchanged(sourceFile, original, identity);
  const changedSource = original + '\n';
  fs.writeFileSync(sourceFile, changedSource);
  assert.throws(() => assertSourceUnchanged(sourceFile, original, identity), /Source changed/);
  assert.equal(fs.readFileSync(sourceFile, 'utf8'), changedSource);
  const release = require('../lib/store-lock').acquireStoreLock(dir);
  try {
    assert.throws(() => require('../lib/store-lock').acquireStoreLock(dir), /EEXIST/);
    const cli = spawnSync(process.execPath, ['deploy/bootstrap-admin.js', dir, 'admin@test'], { encoding: 'utf8', timeout: 3000 });
    assert.equal(cli.status, 1);
    assert.equal(fs.readFileSync(sourceFile, 'utf8'), changedSource);
  } finally { release(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('canonical origin and socket-only bounded limiter reject spoofed forwarding', () => {
  process.env.APP_ORIGIN = 'https://studio.example.com:5578';
  const { allowedMutation } = require('../lib/auth-origin');
  assert.equal(allowedMutation({ method: 'POST', url: '/api/auth/login', headers: {} }), false);
  assert.equal(allowedMutation({ method: 'POST', url: '/api/auth/login', headers: { origin: 'https://evil.test' } }), false);
  assert.equal(allowedMutation({ method: 'POST', url: '/api/auth/login', headers: { origin: process.env.APP_ORIGIN } }), true);
  for (let i = 0; i < 20; i++) assert.equal(service.rateLimit({ socket: { remoteAddress: 'fixture-address' }, headers: { 'x-forwarded-for': String(i) } }, 1000), true);
  assert.equal(service.rateLimit({ socket: { remoteAddress: 'fixture-address' }, headers: { 'x-forwarded-for': 'fresh' } }, 1000), false);
  assert.equal(service.rateLimit({ socket: { remoteAddress: 'fixture-address' }, headers: {} }, 62000), true);
});

test('HTTP auth handler denies absent/cross origin and registration before password work', async () => {
  process.env.APP_ORIGIN = 'https://studio.example.com:5578';
  const { Readable } = require('node:stream');
  const { handleAuth } = require('../routes/auth');
  for (const origin of [undefined, 'https://evil.test', 'null']) {
    const req = Readable.from([Buffer.from(JSON.stringify({ email: 'any@test', password: phrase }))]);
    req.method = 'POST'; req.url = '/api/auth/login'; req.headers = origin ? { origin } : {};
    const res = { writeHead(code) { this.status = code; }, end() {} };
    await handleAuth(req, res, req.url);
    assert.equal(res.status, 403);
  }
  const res = { writeHead(code) { this.status = code; }, end() {} };
  const registration = Readable.from([Buffer.from(JSON.stringify({ email: 'any@test', password: phrase }))]);
  registration.method = 'POST'; registration.headers = { origin: process.env.APP_ORIGIN };
  await handleAuth(registration, res, '/api/auth/register');
  assert.equal(res.status, 400); // No valid invitation: registration remains closed.
});

test('actor backoff shared across login issue change; cooldown nonextension and stale results', async () => fixture(async () => {
  const admin = await service.login({ email: 'admin@test', password: phrase });
  const req = request(admin.token);
  const wrong = await service.issue(req, { email: 'user@test', password: 'incorrect test password' });
  assert.equal(wrong.code, 'REAUTH_FAILED');
  const blocked = structuredClone(store.loadDataStore().users['admin@test'].authFailures);
  assert.equal(blocked.count, 1);
  assert.equal(store.loadDataStore().users['user@test'].authFailures.count, 0);
  assert.equal((await service.change(req, { currentPassword: phrase, password: phrase })).code, 'REAUTH_FAILED');
  assert.equal((await service.login({ email: 'admin@test', password: phrase })).status, 401);
  assert.deepEqual(store.loadDataStore().users['admin@test'].authFailures, blocked);
  const reload = spawnSync(process.execPath, ['-e', "const s=require('./lib/store');if(s.loadDataStore().users['admin@test'].authFailures.count!==1)process.exit(1)"], { env: process.env, timeout: 5000 });
  assert.equal(reload.status, 0);
  await store.withDataStoreMutation(d => { d.users['admin@test'].authFailures.until = 0; });
  const staleSuccess = service.login({ email: 'admin@test', password: phrase });
  const staleFailure = service.issue(req, { email: 'user@test', password: 'incorrect test password' });
  await store.withDataStoreMutation(d => { d.users['admin@test'].authFailures = { count: 4, until: Date.now() + 60000 }; });
  const newer = structuredClone(store.loadDataStore().users['admin@test'].authFailures);
  assert.equal((await staleSuccess).status, 401);
  assert.equal((await staleFailure).code, 'REAUTH_FAILED');
  assert.deepEqual(store.loadDataStore().users['admin@test'].authFailures, newer);
  await store.withDataStoreMutation(d => { d.users['admin@test'].authFailures.until = 0; });
  assert.equal((await service.change(req, { currentPassword: 'incorrect test password', password: phrase })).code, 'REAUTH_FAILED');
  assert.equal(store.loadDataStore().users['admin@test'].authFailures.count, 5);
  assert.equal(auth.requireSession(req, store.loadDataStore()).ok, true);
  await store.withDataStoreMutation(d => { delete d.sessions[admin.token]; });
  assert.equal((await service.change(req, { currentPassword: phrase, password: phrase })).code, undefined);
}));
test('malformed credential types fail schema/session and verification never throws', async () => fixture(async data => {
  for (const field of ['salt', 'hash']) for (const value of [['00'.repeat(field === 'salt' ? 32 : 64)], {}, 123]) {
    const user = structuredClone(data.users['admin@test']); user.passwordCredential[field] = value;
    assert.equal(passwords.validCredential(user.passwordCredential), false);
    assert.equal(await passwords.verifyPassword(phrase, user.passwordCredential), false);
    const corrupt = structuredClone(data); corrupt.users['admin@test'] = user;
    assert.throws(() => store.saveDataStore(corrupt), /credential/);
    corrupt.sessions.test = { email: 'admin@test', authMethod: 'password', passwordVersion: 1, createdAt: '2020-01-01', expiresAt: '2099-01-01' };
    assert.equal(auth.requireSession(request('test'), corrupt).ok, false);
  }
}));

test('migrated fixture coldloads auth audit sandbox balances and three unknowns in fresh process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-coldload-'));
  try {
    const source = { version: 1, users: { 'owner@test': { email: 'owner@test', active: true, isAdmin: true, balanceMicros: 123, sandboxBalanceMicros: 456 } }, sessions: { legacy: { email: 'owner@test' } }, spendLogs: [1,2,3].map(id => ({ id, status: 'submission_unknown' })), sandboxPayments: { orders: {}, events: [] } };
    const migrated = migrateForOwner(source, 'owner@test', await passwords.hashPassword(phrase));
    fs.writeFileSync(path.join(dir, 'app-data.json'), JSON.stringify(migrated));
    const result = spawnSync(process.execPath, ['-e', `const a=require('node:assert/strict'),s=require('./lib/store'),auth=require('./lib/auth');const d=s.loadDataStore();a.equal(d.version,2);a.deepEqual(d.sessions,{});a.equal(d.authSecurity.audit[0].type,'owner-bootstrap');a.equal(d.users['owner@test'].balanceMicros,123);a.equal(d.users['owner@test'].sandboxBalanceMicros,456);a.equal(d.spendLogs.length,3);a.ok(d.spendLogs.every(x=>x.status==='submission_unknown'));a.deepEqual(d.sandboxPayments,{orders:{},events:[]});const t=auth.createSession(d,'owner@test');a.ok(auth.requireSession({headers:{authorization:'Bearer '+t}},d).ok);`], { env: { ...process.env, DATA_DIR: dir, ADMIN_EMAIL: '' }, timeout: 5000, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
