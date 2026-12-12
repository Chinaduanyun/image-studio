const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const store = require('../lib/store');
const passwords = require('../lib/passwords');
const realHash = passwords.hashPassword;
let gate;
passwords.hashPassword = async password => { if (gate) await gate; return realHash(password); };
const service = require('../lib/registration-invitations');
const auth = require('../lib/auth');
const phrase = 'fixture registration password';
const req = token => ({ headers: { authorization: `Bearer ${token}` } });
const tokenOf = result => result.link.split('#register=')[1];
async function fixture(run) {
  const previous = process.env.DATA_DIR, origin = process.env.APP_ORIGIN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registration-invites-'));
  process.env.DATA_DIR = dir; process.env.APP_ORIGIN = 'http://127.0.0.1';
  try {
    const data = store.emptyStore();
    const user = require('../lib/auth-schema').initializeUserAuth({ email: 'admin@example.test', active: true, isAdmin: true, balanceMicros: 123 });
    user.passwordCredential = await realHash(phrase); user.passwordVersion = 1; data.users[user.email] = user;
    const token = auth.createSession(data, user.email); store.saveDataStore(data);
    await run(req(token), dir);
  } finally { gate = undefined; if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; if (origin === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = origin; fs.rmSync(dir, { recursive: true, force: true }); }
}
const issue = request => service.create(request, { password: phrase });
const register = (invite, email) => service.register({ token: tokenOf(invite), email, password: phrase });
async function blocked(action, mutate) {
  let release; gate = new Promise(resolve => { release = resolve; });
  const pending = action();
  try { await mutate(); } finally { release(); gate = undefined; }
  return pending;
}
test('optional strict schema, private digest-only metadata, 7 days, zero balance and no session', async () => fixture(async request => {
  assert.equal(Object.hasOwn(store.loadDataStore().authSecurity, 'registrationInvitations'), false);
  const invite = await issue(request); assert.equal(invite.status, 201);
  assert.equal(Date.parse(invite.expiresAt) - Date.parse(invite.createdAt), 7 * 86400000);
  const serialized = JSON.stringify(store.loadDataStore());
  assert.equal(serialized.includes(tokenOf(invite)), false); assert.equal(serialized.includes(phrase), false); assert.equal(serialized.includes('#register='), false);
  const listed = JSON.stringify(service.list(request)); assert.equal(listed.includes(tokenOf(invite)), false); assert.equal(listed.includes(crypto.createHash('sha256').update(tokenOf(invite)).digest('hex')), false);
  const beforeSessions = store.loadDataStore().sessions;
  assert.equal((await register(invite, ' Recipient@Example.Test ')).status, 201);
  const data = store.loadDataStore(), user = data.users['recipient@example.test'];
  assert.equal(user.balanceMicros, 0); assert.equal(user.isAdmin, false); assert.equal(user.active, true); assert.equal(await passwords.verifyPassword(phrase, user.passwordCredential), true);
  assert.deepEqual(data.sessions, beforeSessions); assert.equal((await register(invite, 'again@example.test')).status, 400);
  const invalid = store.loadDataStore(); invalid.authSecurity.registrationInvitations.bad = {}; assert.throws(() => store.saveDataStore(invalid), /registration/);
}));
test('one invite/two emails and two invites/one email races preserve unused capability and balances', async () => fixture(async request => {
  const first = await issue(request);
  const outcomes = await Promise.all([register(first, 'one@example.test'), register(first, 'two@example.test')]);
  assert.deepEqual(outcomes.map(r => r.status).sort(), [201, 400]);
  const a = await issue(request), b = await issue(request);
  const results = await Promise.all([register(a, 'same@example.test'), register(b, 'same@example.test')]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 400]);
  assert.equal(service.list(request).invitations.length, 1);
  const remaining = results[0].status === 400 ? a : b;
  assert.equal((await register(remaining, 'other@example.test')).status, 201);
  const invite = await issue(request);
  assert.equal((await blocked(() => register(invite, 'balance@example.test'), () => store.withDataStoreMutation(d => { d.users['admin@example.test'].balanceMicros += 500; }))).status, 201);
  assert.equal(store.loadDataStore().users['admin@example.test'].balanceMicros, 623);
}));
test('revoke, expiry, issuer disable/rotation/deletion and identity changes during hashing fail closed', async () => fixture(async request => {
  for (const mode of ['revoke', 'expiry', 'rotation', 'disable', 'deleted', 'identity']) {
    const invite = await issue(request); assert.equal(invite.status, 201);
    const before = store.loadDataStore().users['admin@example.test'];
    const result = await blocked(() => register(invite, `${mode}@example.test`), async () => {
      if (mode === 'revoke') return service.revoke(request, { id: invite.id });
      return store.withDataStoreMutation(d => {
        const record = Object.values(d.authSecurity.registrationInvitations)[0];
        if (mode === 'expiry') { record.createdAt = '2000-01-01T00:00:00.000Z'; record.expiresAt = '2000-01-08T00:00:00.000Z'; }
        if (mode === 'rotation') d.users[before.email].authGeneration++;
        if (mode === 'disable') d.users[before.email].active = false;
        if (mode === 'deleted') delete d.users[before.email];
        if (mode === 'identity') record.id = crypto.randomUUID();
      });
    });
    assert.equal(result.status, 400, mode);
    assert.equal(Object.hasOwn(store.loadDataStore().users, `${mode}@example.test`), false);
    await store.withDataStoreMutation(d => { d.users[before.email] = before; d.authSecurity.registrationInvitations = {}; });
  }
}));
test('reauth capture, backoff, unauthorized, existing disabled/password-null accounts and email policy', async () => fixture(async request => {
  assert.equal((await issue(req('missing'))).status, 401);
  assert.equal((await service.create(request, { password: 'wrong fixture password' })).code, 'REAUTH_FAILED');
  assert.equal((await issue(request)).code, 'REAUTH_FAILED');
  await store.withDataStoreMutation(d => { d.users['admin@example.test'].authFailures = { count: 0, until: 0 }; });
  const pending = issue(request);
  await store.withDataStoreMutation(d => { delete d.sessions[auth.getBearerToken(request)]; });
  assert.equal((await pending).status, 401);
  await store.withDataStoreMutation(d => { const token = auth.createSession(d, 'admin@example.test'); request.headers.authorization = `Bearer ${token}`; });
  const invite = await issue(request);
  for (const email of ['admin@example.test', '__proto__@example.test', 'constructor@example.test', 'a b@example.test', 'a@-example.test', 'a@example', '.a@example.test', 'a..b@example.test', 'a@' + 'x'.repeat(64) + '.test']) assert.equal((await register(invite, email)).status, 400, email);
  await store.withDataStoreMutation(d => { d.users['disabled@example.test'] = require('../lib/auth-schema').initializeUserAuth({ email: 'disabled@example.test', active: false, balanceMicros: 456 }); });
  assert.equal((await register(invite, 'disabled@example.test')).status, 400);
  assert.equal(store.loadDataStore().users['disabled@example.test'].balanceMicros, 456);
  assert.equal((await service.register({ token: 'bad', email: 'valid@example.test', password: phrase })).status, 400);
  assert.equal((await register(invite, 'valid@example.test')).status, 201);
}));
test('bounded pending invitations and nonadmin denied', async () => fixture(async request => {
  const invite = await issue(request);
  await store.withDataStoreMutation(d => {
    const original = Object.values(d.authSecurity.registrationInvitations)[0];
    for (let i = 1; i < 20; i++) d.authSecurity.registrationInvitations[crypto.randomBytes(32).toString('hex')] = { ...original, id: crypto.randomUUID() };
  });
  assert.equal((await issue(request)).status, 429);
  assert.equal((await service.revoke(request, { id: invite.id })).status, 200);
  assert.equal((await issue(request)).status, 201);
  await store.withDataStoreMutation(d => { d.users['admin@example.test'].isAdmin = false; });
  assert.equal(service.list(request).status, 401); assert.equal((await issue(request)).status, 401); assert.equal((await register(invite, 'denied@example.test')).status, 400);
}));
test('real loopback HTTP: strict Origin, methods, body, metadata secrecy and registration creates no cookie', async () => fixture(async request => {
  const { handleAuth } = require('../routes/auth');
  const server = http.createServer((req, res) => { handleAuth(req, res, new URL(req.url, 'http://127.0.0.1').pathname).catch(() => { res.writeHead(500); res.end(); }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`; process.env.APP_ORIGIN = origin;
  async function call(endpoint, body, headers = {}, method = 'POST') {
    return fetch(origin + '/api/auth/' + endpoint, { method, headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
  }
  try {
    assert.equal((await call('registration-invites', { password: phrase })).status, 401);
    const headers = { Authorization: request.headers.authorization };
    assert.equal((await call('registration-invites', { password: phrase }, { ...headers, Origin: 'http://evil.test' })).status, 403);
    assert.equal((await call('registration-invites', { password: phrase }, { ...headers, Origin: '' })).status, 403);
    const created = await call('registration-invites', { password: phrase }, headers); assert.equal(created.status, 201); assert.equal(created.headers.get('cache-control'), 'no-store');
    const invite = await created.json(); assert.ok(invite.link.startsWith(origin + '/#register='));
    const list = await call('registration-invites', undefined, headers, 'GET'); assert.equal(list.status, 200); assert.equal((await list.text()).includes(tokenOf(invite)), false);
    assert.equal((await call('register', undefined, {}, 'GET')).status, 405);
    assert.equal((await call('register', { token: tokenOf(invite), email: 'http@example.test', password: phrase, constructor: {} })).status, 400);
    const registration = await call('register', { token: tokenOf(invite), email: 'http@example.test', password: phrase });
    assert.equal(registration.status, 201); assert.equal(registration.headers.get('set-cookie'), null);
    assert.equal((await call('register', { token: tokenOf(invite), email: 'next@example.test', password: phrase })).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); server.closeAllConnections(); }
}));
