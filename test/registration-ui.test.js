const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../app/registration-ui.js'), 'utf8');
// Small local DOM fixture: no browser/provider/network dependencies.
function fixture({ hash = '', settled = false, session = null, integrated = false } = {}) {
  const nodes = [];
  function node() {
    const children = [], listeners = {};
    const result = { children, listeners, isConnected: true, value: '', textContent: '',
      append(...values) { children.push(...values); }, after() {}, replaceChildren(...values) { children.splice(0, children.length, ...values); },
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener(type, callback) { listeners[type] = callback; }, setAttribute() {}, focus() {}, close() {}, remove() { result.removed = true; }, reset() { for (const field of result.querySelectorAll('input')) field.value = ''; }, showModal() { result.modal = true; },
      querySelector(selector) { return result.selectors?.[selector] || result.querySelectorAll(selector)[0]; },
      querySelectorAll(selector) {
        if (result.collections?.[selector]) return result.collections[selector];
        return children.flatMap(child => typeof child === 'object' ? [...(selector === 'input' && child.tag === 'input' || selector === '[type=password]' && child.type === 'password' ? [child] : []), ...child.querySelectorAll(selector)] : []);
      }
    };
    Object.defineProperty(result, 'innerHTML', { set(value) {
      if (value.startsWith('<form>')) {
        const form = node(), fields = node(), status = node(), submit = node(), cancel = node();
        result.selectors = { form, '.password-dialog-fields': fields, '[role=status]': status, '[type=submit]': submit };
        result.collections = { '[type=button]': [cancel] }; form.append(fields); result.append(form);
      } else { result.selectors = { '.registration-invite-list': node(), '[role=status]': node() }; result.collections = { button: [node(), node()] }; }
    } });
    nodes.push(result); return result;
  }
  const body = node(), anchor = node(); anchor.parentElement = node();
  const ns = { state: { accountEpoch: 0, session, authIdentitySettled: settled }, els: { emailInput: node() }, resetPasswordUi() {}, resetAccountRuntime() { ns.resetPasswordUi(); ns.state.accountEpoch++; }, loadAdminData: async () => {}, isAccountContextCurrent: (epoch, token) => epoch === ns.state.accountEpoch && token === ns.state.session?.token, formatDate: x => x, setLoginStatus(message) { ns.loginStatus = message; }, setStatus(message) { ns.status = message; } };
  let replaced = false, deferred;
  const requests = [];
  const context = { window: { ImageGen: ns, confirm: () => true }, document: { body, activeElement: node(), getElementById: () => anchor, createElement(tag) { const result = node(); result.tag = tag; return result; } }, location: { hash, pathname: '/', search: '' }, history: { replaceState() { replaced = true; } }, fetch: (path, options) => new Promise(resolve => { deferred = resolve; requests.push({ path, options, resolve }); }), navigator: { clipboard: { writeText: async () => {} } } };
  if (integrated) {
    const ids = new Map();
    context.document.getElementById = id => {
      if (!ids.has(id)) { const entry = node(); entry.parentElement = node(); ids.set(id, entry); }
      return ids.get(id);
    };
    context.document.addEventListener = () => {};
    context.window.localStorage = { getItem() { return null; }, removeItem() {}, setItem() {} };
    for (const id of ['loginPanel', 'userBar', 'appShell', 'adminToggleBtn', 'adminPanel', 'currentUserEmail', 'currentUserBalance', 'adminUsersBody', 'adminLogsBody', 'adminRefreshBtn']) ns.els[id] = context.document.getElementById(id);
    ns.state.referenceImages = [];
    for (const file of ['auth.js', 'admin.js']) vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, '../app/', file), 'utf8'), context);
  }
  vm.runInNewContext(source, context);
  return { ns, body, nodes, requests, replaced: () => replaced, resolve: json => deferred({ ok: true, json: async () => json }) };
}
test('registration fragment removed immediately, waits for identity, logged-in account must logout', () => {
  const f = fixture({ hash: '#register=' + 'a'.repeat(64) });
  assert.equal(f.replaced(), true); assert.equal(f.body.children.length, 0);
  f.ns.state.authIdentitySettled = true; f.ns.openPendingActivation();
  assert.equal(f.body.children.length, 1); assert.equal(f.body.children[0].modal, true);
  f.ns.resetAccountRuntime(); assert.equal(f.body.children[0].removed, true);
  const logged = fixture({ hash: '#register=' + 'b'.repeat(64), settled: true, session: { token: 'fixture', user: { isAdmin: false } } });
  assert.equal(logged.body.children.length, 0); assert.match(logged.ns.status, /退出当前账号/);
});
test('public dialog clears password immediately, success prompts login without session, closed responses ignored', async () => {
  for (const close of [false, true]) {
    const f = fixture({ hash: '#register=' + 'c'.repeat(64), settled: true });
    const dialog = f.body.children[0], form = dialog.querySelector('form');
    const inputs = form.querySelectorAll('input');
    inputs[0].value = 'fixture@example.test'; inputs[1].value = inputs[2].value = 'fixture password phrase';
    const pending = form.listeners.submit({ preventDefault() {} });
    assert.equal(inputs[1].value, ''); assert.equal(inputs[2].value, '');
    if (close) f.ns.resetAccountRuntime();
    f.resolve({ ok: true }); await pending;
    assert.equal(f.ns.state.session, null);
    if (close) assert.equal(f.ns.loginStatus, undefined);
    else { assert.match(f.ns.loginStatus, /请使用新密码登录/); assert.equal(f.ns.els.emailInput.value, 'fixture@example.test'); }
  }
});

test('real auth/admin bootstrap final render preserves anonymous registration, full reset invalidates it', async () => {
  for (const reset of [false, true]) {
    const f = fixture({ hash: '#register=' + 'd'.repeat(64), integrated: true });
    f.ns.settleBootstrapAuth();
    const dialog = f.body.children.find(n => n.modal);
    assert.ok(dialog); assert.notEqual(dialog.removed, true);
    f.ns.renderAuthState();
    assert.notEqual(dialog.removed, true, 'main.js final anonymous render must not consume the registration dialog');
    const inputs = dialog.querySelector('form').querySelectorAll('input');
    inputs[0].value = 'fixture@example.test'; inputs[1].value = inputs[2].value = 'fixture password phrase';
    const submitted = dialog.querySelector('form').listeners.submit({ preventDefault() {} });
    assert.equal(JSON.parse(f.requests[0].options.body).token, 'd'.repeat(64));
    if (reset) { f.ns.resetAccountRuntime(); assert.equal(dialog.removed, true); }
    f.resolve({ ok: true }); await submitted;
    if (reset) assert.equal(f.ns.loginStatus, undefined);
    else assert.match(f.ns.loginStatus, /注册成功/);
  }
});

test('admin invitation refresh renders actual metadata, revoke is pending-safe and reset invalidates response', async () => {
  const f = fixture({ session: { token: 'fixture', user: { isAdmin: true } } });
  const loading = f.ns.loadAdminData();
  f.resolve({ invitations: [{ id: 'fixture-id', createdAt: 'created', expiresAt: 'expires', creator: 'fixture-creator' }] }); await loading;
  const list = f.nodes.find(n => n.selectors?.['.registration-invite-list'])?.selectors['.registration-invite-list'];
  assert.equal(list.children.length, 2);
  const row = list.children[1]; assert.deepEqual(row.children.slice(0,4).map(n => n.textContent), ['fixture-id','created','expires','fixture-creator']);
  const revoke = row.children[4].children[0], pending = revoke.listeners.click(); await revoke.listeners.click();
  assert.equal(f.requests.length, 2); assert.equal(revoke.disabled, true);
  assert.deepEqual(JSON.parse(f.requests[1].options.body), { id: 'fixture-id' });
  f.ns.resetAdminInvitations(); f.resolve({ ok: true }); await pending;
  assert.equal(list.children.length, 0); assert.equal(f.requests.length, 2);
  const stale = f.ns.loadAdminData(); f.ns.state.session.user.isAdmin = false; f.ns.resetAdminInvitations();
  f.resolve({ invitations: [{ id: 'stale' }] }); await stale; assert.equal(list.children.length, 0);
});
