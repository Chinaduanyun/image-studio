const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function fixture() {
  const nodes = {}, listeners = {}, calls = [], queue = [];
  function node() {
    return { value: '', innerHTML: '', dataset: {}, disabled: false, isConnected: true, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; }, setAttribute(key, value) { this[key] = value; },
      replaceChildren() { this.innerHTML = ''; this.textContent = ''; }, close() { this.closed = true; this.listeners.close?.(); }, remove() { this.removed = true; }, showModal() { this.open = true; }, focus() { this.focused = true; },
      querySelector(selector) { return this.fields[selector]; }, fields: {} };
  }
  const ids = ['adminUsersBody','adminLogsBody','adminRefreshBtn','adminAddEmail','adminAddName','adminAddBalance','adminAddUserBtn','adminUsersSearch','adminUsersFilter','adminLogsSearch','adminUsersCount','adminLogsCount','adminStatus','adminCreateDialog','adminCreateForm'];
  for (const id of [...ids, ...['users','logs','invites'].map(x => `adminTab-${x}`), 'adminUsersPanel','adminLogsPanel','adminInvitesPanel']) nodes[id] = node();
  nodes.adminUsersFilter.value = 'all';
  const body = { children: [], append(n) { this.children.push(n); } };
  const ns = { state: { accountEpoch: 1, session: { token: 'fixture-session', user: { isAdmin: true } }, adminLogs: [] }, els: nodes,
    escapeHtml: x => String(x).replaceAll('<','&lt;').replaceAll('"','&quot;'), formatMicros: String, formatDate: String,
    settingsText: x => x.model || '', referenceText: () => 'reference', promptText: x => x.prompt || '', costText: () => 'fee', balanceText: () => 'balance', logStatusText: x => x.status,
    parseUsdInput: x => Math.round(Number(x) * 1000000), isAccountContextCurrent: (epoch, token) => epoch === ns.state.accountEpoch && token === ns.state.session?.token,
    getErrorMessage: (result, fallback) => fallback,
    setAdminStatus: text => { ns.status = text; }, requestJson: (path, options) => { calls.push({ path, options }); return new Promise(resolve => queue.push(resolve)); } };
  const window = { ImageGen: ns, confirm: () => true };
  vm.runInNewContext(fs.readFileSync('app/admin.js','utf8'), { window, document: { body, getElementById: id => nodes[id], createElement: node, addEventListener: (type, fn) => { listeners[type] = fn; } } });
  return { ns, nodes, calls, queue, window, body, listeners, node };
}
const target = (selector, button, row) => ({ closest: s => s === selector ? button : s === 'tr[data-email]' ? row : null });
test('admin create form dispatch preserves precision, prevents duplicate pending POST and ignores reset response', async () => {
  const f = fixture(); f.nodes.adminAddEmail.value = 'fixture@example.test'; f.nodes.adminAddName.value = 'Fixture'; f.nodes.adminAddBalance.value = '1.234567';
  let prevented = false;
  f.nodes.adminCreateForm.listeners.submit({ preventDefault() { prevented = true; } });
  await f.ns.handleAdminAddUser();
  assert.equal(prevented, true); assert.equal(f.calls.length, 1); assert.equal(f.nodes.adminAddUserBtn.disabled, true);
  assert.deepEqual(JSON.parse(f.calls[0].options.body), { email: 'fixture@example.test', name: 'Fixture', balanceMicros: 1234567, active: true });
  f.ns.resetAdminUi(); f.ns.state.accountEpoch++;
  f.queue.shift()({ ok: true }); await new Promise(setImmediate);
  assert.equal(f.calls.length, 1); assert.equal(f.nodes.adminAddEmail.value, ''); assert.equal(f.nodes.adminUsersBody.innerHTML, '');
});
test('latest GET wins, search event filters actual users, failed GET clears actions, revoked admin cannot render', async () => {
  const f = fixture(), a = f.ns.loadAdminData(), b = f.ns.loadAdminData();
  f.queue[2]({ ok: true, json: { users: [{ email: 'new@example.test', name: 'New', active: true }] } }); f.queue[3]({ ok: true, json: { logs: [] } }); await b;
  f.queue[0]({ ok: true, json: { users: [{ email: 'old@example.test' }] } }); f.queue[1]({ ok: true, json: { logs: [] } }); await a;
  assert.match(f.nodes.adminUsersBody.innerHTML, /new@example/); assert.doesNotMatch(f.nodes.adminUsersBody.innerHTML, /old@example/);
  f.nodes.adminUsersSearch.value = 'absent'; f.nodes.adminUsersSearch.listeners.input(); assert.match(f.nodes.adminUsersBody.innerHTML, /无匹配/);
  const c = f.ns.loadAdminData(); f.queue[4]({ ok: false }); f.queue[5]({ ok: false }); await c; assert.doesNotMatch(f.nodes.adminUsersBody.innerHTML, /admin-manage-user/);
  f.ns.state.session.user.isAdmin = false; f.ns.resetAdminUi(); f.ns.renderAdminUsers([{ email: 'hidden' }]); assert.equal(f.nodes.adminUsersBody.innerHTML, '');
});
test('manage dispatch uses saved active boolean, full precision balance, confirmation and pending guard', async () => {
  const f = fixture(), row = { dataset: { email: 'fixture@example.test' } };
  f.ns.renderAdminUsers([{ email: row.dataset.email, active: true }]);
  f.ns.handleAdminUsersClick({ target: target('.admin-manage-user', {}, row) });
  const dialog = f.body.children[0], button = f.node(); button.dataset.userAction = 'balance';
  dialog.fields['.admin-delta-input'] = { value: '-0.123456' }; dialog.fields['.admin-reason-input'] = { value: '' };
  f.window.confirm = () => false; await dialog.listeners.click({ target: target('[data-user-action]', button) }); assert.equal(f.calls.length, 0);
  f.window.confirm = () => true;
  const pending = dialog.listeners.click({ target: target('[data-user-action]', button) }); await dialog.listeners.click({ target: target('[data-user-action]', button) });
  assert.equal(f.calls.length, 1); assert.deepEqual(JSON.parse(f.calls[0].options.body), { deltaMicros: -123456, reason: '手动调额' });
  f.queue.shift()({ ok: false, status: 400 }); await pending; assert.match(f.ns.status, /未确认/); assert.equal(f.calls.length, 1);
  button.dataset.userAction = 'active'; const toggle = dialog.listeners.click({ target: target('[data-user-action]', button) }); assert.deepEqual(JSON.parse(f.calls[1].options.body), { active: false }); f.queue.shift()({ ok: false }); await toggle;
});
test('unconfirmed financial mutation stays blocked until a successful authoritative refresh', async () => {
  const f = fixture(), row = { dataset: { email: 'fixture@example.test' } };
  f.ns.renderAdminUsers([{ email: row.dataset.email, active: true }]);
  f.ns.handleAdminUsersClick({ target: target('.admin-manage-user', {}, row) });
  const dialog = f.body.children[0], button = f.node(); button.dataset.userAction = 'balance';
  dialog.fields['.admin-delta-input'] = { value: '0.123456' }; dialog.fields['.admin-reason-input'] = { value: '' };
  const event = { target: target('[data-user-action]', button) };
  const submit = dialog.listeners.click(event); f.queue.shift()({ ok: false, status: 500 }); await submit;
  await dialog.listeners.click(event); assert.equal(f.calls.length, 1); assert.match(f.ns.status, /不会重复提交/);
  const load = f.ns.loadAdminData(); f.queue.shift()({ ok: true, json: { users: [] } }); f.queue.shift()({ ok: true, json: { logs: [] } }); await load;
  assert.equal(f.calls.length, 3);
});
test('a refresh completed before an uncertain POST cannot authorize another balance POST', async () => {
  const f = fixture(), user = { email: 'fixture@example.test', active: true };
  const row = { dataset: { email: user.email } };
  function openBalance() {
    f.ns.handleAdminUsersClick({ target: target('.admin-manage-user', {}, row) });
    const dialog = f.body.children.at(-1), button = f.node(); button.dataset.userAction = 'balance';
    dialog.fields['.admin-delta-input'] = { value: '1.234567' }; dialog.fields['.admin-reason-input'] = { value: '' };
    return () => dialog.listeners.click({ target: target('[data-user-action]', button) });
  }
  f.ns.renderAdminUsers([user]);
  const first = openBalance()();
  const post = f.queue.shift();
  const refresh = f.ns.loadAdminData();
  f.queue.shift()({ ok: true, json: { users: [user] } });
  f.queue.shift()({ ok: true, json: { logs: [] } }); await refresh;
  post({ ok: false, status: 500 }); await first;
  const retry = openBalance(); await retry();
  assert.equal(f.calls.length, 3); assert.match(f.ns.status, /不会重复提交/);
  const reconcile = f.ns.loadAdminData();
  f.queue.shift()({ ok: true, json: { users: [user] } });
  f.queue.shift()({ ok: true, json: { logs: [] } }); await reconcile;
  const permitted = openBalance()(); assert.equal(f.calls.length, 6);
  f.queue.shift()({ ok: false, status: 400 }); await permitted;
});
test('a refresh begun before an uncertain outcome does not reconcile it even when GET finishes later', async () => {
  const f = fixture(), user = { email: 'fixture@example.test', active: true }, row = { dataset: { email: 'fixture@example.test' } };
  f.ns.renderAdminUsers([user]); f.ns.handleAdminUsersClick({ target: target('.admin-manage-user', {}, row) });
  const dialog = f.body.children[0], button = f.node(); button.dataset.userAction = 'balance';
  dialog.fields['.admin-delta-input'] = { value: '1' }; dialog.fields['.admin-reason-input'] = { value: '' };
  const post = dialog.listeners.click({ target: target('[data-user-action]', button) }), complete = f.queue.shift();
  const refresh = f.ns.loadAdminData(); complete({ ok: false, status: 500 }); await post;
  f.queue.shift()({ ok: true, json: { users: [user] } }); f.queue.shift()({ ok: true, json: { logs: [] } }); await refresh;
  f.ns.handleAdminUsersClick({ target: target('.admin-manage-user', {}, row) });
  const reopened = f.body.children.at(-1), retryButton = f.node(); retryButton.dataset.userAction = 'balance';
  reopened.fields['.admin-delta-input'] = { value: '1' }; reopened.fields['.admin-reason-input'] = { value: '' };
  await reopened.listeners.click({ target: target('[data-user-action]', retryButton) });
  assert.equal(f.calls.length, 3); assert.match(f.ns.status, /不会重复提交/);
});
test('blank initial balance cannot silently create an account and click handler prevents native resubmit', async () => {
  const f = fixture(); let prevented = false;
  f.nodes.adminAddEmail.value = 'fixture@example.test'; f.nodes.adminAddBalance.value = '';
  await f.ns.handleAdminAddUser({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(f.calls.length, 0); assert.match(f.ns.status, /初始余额/);
});
test('tabs keyboard and log detail dispatch retain exceptional refund predicate and no automatic retry', async () => {
  const f = fixture(); let prevented = false;
  f.listeners.keydown({ target: target('[data-admin-tab]', { dataset: { adminTab: 'users' } }), key: 'End', preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(f.nodes['adminTab-invites']['aria-selected'], 'true'); assert.equal(f.nodes.adminInvitesPanel.hidden, false);
  const log = { id: 'fixture-log', type: 'generation', status: 'submission_unknown', billingVersion: 'fixed-quote-v2', taskId: 'task', prompt: 'fixture prompt' }; f.ns.state.adminLogs = [log];
  assert.equal(f.ns.canAdminRefundAndClose(log), true); assert.equal(f.ns.canAdminRefundAndClose({ ...log, settled: true }), false);
  await f.ns.handleAdminLogsClick({ target: target('[data-admin-log-detail]', { dataset: { adminLogDetail: log.id } }) });
  assert.match(f.body.children[0].innerHTML, /fixture prompt/); assert.match(f.body.children[0].innerHTML, /reference/); assert.match(f.body.children[0].innerHTML, /refund-and-close/);
  const button = f.node(); button.dataset = { adminLogAction: 'refund-and-close', logId: log.id };
  const p = f.ns.handleAdminLogsClick({ target: target('[data-admin-log-action]', button) }); await f.ns.handleAdminLogsClick({ target: target('[data-admin-log-action]', button) }); assert.equal(f.calls.length, 1);
  f.ns.resetAdminUi(); f.queue.shift()({ ok: true }); await p; assert.equal(f.calls.length, 1); assert.equal(f.body.children[0].removed, true);
});
