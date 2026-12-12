(() => {
  const ns = window.ImageGen = window.ImageGen || {};
  const el = id => document.getElementById(id);
  const admin = () => Boolean(ns.state.session?.token && ns.state.session?.user?.isAdmin);
  const escape = value => ns.escapeHtml(String(value ?? ''));
  let users = [], revision = 0, dialog, pending = new Set();
  const uncertain = new Map();
  const current = (epoch, token, rev = revision) => admin() && ns.isAccountContextCurrent(epoch, token) && rev === revision;
  function status(message, kind) {
    ns.setAdminStatus(message, kind);
    const node = dialog || (el('adminCreateDialog')?.open ? el('adminCreateDialog') : null);
    const output = node?.querySelector('[data-admin-dialog-status]');
    if (output) output.textContent = message;
  }
  function closeDialog() { if (dialog) { const old = dialog; dialog = undefined; old.close(); old.remove(); } }
  function openDialog(title, content) {
    if (!admin()) return;
    closeDialog();
    const node = document.createElement('dialog'), opener = document.activeElement;
    node.className = 'admin-dialog'; node.setAttribute('aria-labelledby', 'adminDialogTitle');
    node.innerHTML = `<header><h2 id="adminDialogTitle">${escape(title)}</h2><button type="button" class="secondary" data-admin-close>关闭</button></header>${content}<p data-admin-dialog-status role="status" aria-live="polite"></p>`;
    dialog = node;
    node.addEventListener('close', () => { node.remove(); if (dialog === node) dialog = undefined; if (admin() && opener?.isConnected) opener.focus(); });
    document.body.append(node); node.showModal(); return node;
  }
  function selectTab(name) {
    for (const key of ['users', 'logs', 'invites']) {
      const tab = el(`adminTab-${key}`), panel = el({ users: 'adminUsersPanel', logs: 'adminLogsPanel', invites: 'adminInvitesPanel' }[key]);
      if (tab) { tab.setAttribute('aria-selected', String(key === name)); tab.tabIndex = key === name ? 0 : -1; }
      if (panel) panel.hidden = key !== name;
    }
  }
  ns.resetAdminUi = () => {
    ++revision; users = []; ns.state.adminLogs = []; pending = new Set(); uncertain.clear(); closeDialog();
    el('adminCreateDialog')?.close();
    if (el('adminAddUserBtn')) el('adminAddUserBtn').disabled = false;
    if (el('adminAddBalance')) el('adminAddBalance').value = '0';
    if (ns.els.adminRefreshBtn) ns.els.adminRefreshBtn.disabled = false;
    for (const id of ['adminUsersSearch', 'adminLogsSearch', 'adminAddEmail', 'adminAddName']) if (el(id)) el(id).value = '';
    if (el('adminUsersFilter')) el('adminUsersFilter').value = 'all';
    for (const id of ['adminUsersBody', 'adminLogsBody', 'adminUsersCount', 'adminLogsCount', 'adminStatus']) el(id)?.replaceChildren();
    selectTab('users'); ns.resetAdminInvitations?.();
  };
  ns.renderAdminUsers = entries => {
    if (!admin()) return;
    users = entries;
    const query = (el('adminUsersSearch')?.value || '').trim().toLowerCase(), filter = el('adminUsersFilter')?.value || 'all';
    const visible = users.filter(user => `${user.email} ${user.name || ''}`.toLowerCase().includes(query) && (filter === 'all' || filter === 'active' && user.active || filter === 'inactive' && !user.active || filter === 'setup' && user.passwordSetupRequired || filter === 'admin' && user.isAdmin));
    if (el('adminUsersCount')) el('adminUsersCount').textContent = `${visible.length} / ${users.length} 位用户`;
    ns.els.adminUsersBody.innerHTML = visible.map(user => `<tr data-email="${escape(user.email)}"><td data-label="用户"><span><strong>${escape(user.email)}</strong><small>${escape(user.name || '未填写名称')}${user.isAdmin ? ' · 管理员' : ''}</small></span></td><td data-label="余额" class="admin-money">${escape(ns.formatMicros(user.balanceMicros))}</td><td data-label="状态"><span><span class="admin-badge ${user.active ? 'is-active' : ''}">${user.active ? '启用' : '禁用'}</span><small>${user.passwordSetupRequired ? '待设置密码' : '密码已设置'}</small></span></td><td data-label="操作"><button type="button" class="secondary compact admin-manage-user">管理</button></td></tr>`).join('') || '<tr><td colspan="4">无匹配用户</td></tr>';
  };
  ns.canAdminRefundAndClose = (log) => {
    const status = String(log.status || '').toLowerCase();
    const hasRootTask = Boolean(log.taskId || log.task_id || log.batchId || log.batch_id);
    const children = Array.isArray(log.children) ? log.children : [];
    const hasChildTask = children.some((child) => child.taskId || child.task_id || child.batchId || child.batch_id);
    return log.type === 'generation' && status === 'submission_unknown' && (log.billingVersion === 'fixed-quote-v2' || (!hasRootTask && !hasChildTask)) && log.settled !== true;
  };
  ns.renderAdminLogs = logs => {
    if (!admin()) return;
    const query = (el('adminLogsSearch')?.value || '').trim().toLowerCase();
    const visible = logs.filter(log => [log.email, ns.settingsText(log), log.taskId, log.task_id, log.batchId, ns.promptText(log)].join(' ').toLowerCase().includes(query));
    if (el('adminLogsCount')) el('adminLogsCount').textContent = `最近 100 条 · 显示 ${visible.length} / ${logs.length} 条`;
    ns.els.adminLogsBody.innerHTML = visible.map(log => `<tr><td data-label="时间">${escape(ns.formatDate(log.createdAt))}</td><td data-label="用户">${escape(log.email || '-')}</td><td data-label="状态">${escape(ns.logStatusText(log))}</td><td data-label="模型">${escape(log.model || (log.type === 'balance_adjustment' ? '余额调整' : '-'))}</td><td data-label="费用" class="admin-money">${escape(ns.costText(log))}</td><td data-label="操作"><button type="button" class="secondary compact" data-admin-log-detail="${escape(log.id)}">详情</button></td></tr>`).join('') || '<tr><td colspan="6">无匹配记录</td></tr>';
  };
  async function mutate(key, button, path, method, body, confirmation) {
    if (!admin() || pending.has(key) || button.disabled) return;
    if (uncertain.has(key)) return status('此前操作结果未确认，请刷新核对后再操作；不会重复提交。', 'error');
    if (confirmation && !window.confirm(confirmation)) return;
    const epoch = ns.state.accountEpoch, token = ns.state.session.token, rev = revision, locks = pending;
    locks.add(key); button.disabled = true;
    try {
      const result = await ns.requestJson(path, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
      // Mutation bookkeeping belongs to the account, not the GET render revision.
      if (locks !== pending || !admin() || !ns.isAccountContextCurrent(epoch, token)) return;
      if (!result.ok && (!result.status || result.status >= 500)) uncertain.set(key, Symbol());
      if (!current(epoch, token, rev)) return;
      if (!result.ok) {
        status(ns.getErrorMessage(result, '操作结果未确认，请刷新检查；不会自动重试。'), 'error'); return;
      }
      closeDialog(); el('adminCreateDialog')?.close();
      if (key === 'create') { ns.els.adminAddEmail.value = ''; ns.els.adminAddName.value = ''; }
      ns.setAdminStatus('操作已完成。', 'ok'); await ns.loadAdminData();
    } catch {
      if (locks === pending && admin() && ns.isAccountContextCurrent(epoch, token)) {
        uncertain.set(key, Symbol());
        if (current(epoch, token, rev)) status('操作结果未确认，请刷新检查；不会自动重试。', 'error');
      }
    }
    finally { locks.delete(key); if (admin() && ns.isAccountContextCurrent(epoch, token) && locks === pending) button.disabled = false; }
  }
  ns.handleAdminLogsClick = async event => {
    if (!admin()) return;
    const detail = event.target.closest?.('[data-admin-log-detail]');
    if (detail) {
      const log = (ns.state.adminLogs || []).find(entry => entry.id === detail.dataset.adminLogDetail); if (!log) return;
      const fields = [['时间', ns.formatDate(log.createdAt)], ['用户', log.email], ['状态', ns.logStatusText(log)], ['模型与参数', ns.settingsText(log)], ['参考图', ns.referenceText(log)], ['Prompt / 原因', ns.promptText(log)], ['费用', ns.costText(log)], ['余额变化', ns.balanceText(log)], ['Task ID', log.taskId || log.task_id || log.batchId || log.batch_id || '-']];
      const node = openDialog('消费记录详情', `<dl>${fields.map(([label, value]) => `<dt>${label}</dt><dd>${escape(value)}</dd>`).join('')}</dl>${ns.canAdminRefundAndClose(log) ? `<button class="secondary danger-button" type="button" data-admin-log-action="refund-and-close" data-log-id="${escape(log.id)}">退款并关闭</button>` : ''}`);
      node?.addEventListener('click', event => { if (event.target.closest?.('[data-admin-log-action]')) ns.handleAdminLogsClick(event); }); return;
    }
    const button = event.target.closest?.('[data-admin-log-action]');
    if (!button || button.dataset.adminLogAction !== 'refund-and-close') return;
    const logId = button.dataset.logId, log = (ns.state.adminLogs || []).find(entry => entry.id === logId);
    if (!log || !ns.canAdminRefundAndClose(log)) return ns.setAdminStatus('该记录不符合退款并关闭条件，请刷新后重试。', 'error');
    await mutate(`refund:${logId}`, button, `/api/admin/spend-logs/${encodeURIComponent(logId)}/refund-and-close`, 'POST', { reason: '管理员确认：无任务编号的提交状态未知记录退款并关闭' }, '确认退款并关闭这条“提交状态未知”记录吗？\n\n将退还该请求已扣余额，并永久关闭此记录；不会删除记录、不会重试或创建任务。');
  };
  ns.loadAdminData = async () => {
    if (!admin()) return;
    const epoch = ns.state.accountEpoch, token = ns.state.session.token, rev = ++revision;
    // Only outcomes already uncertain before these reads can be reconciled by them.
    const reconcile = new Map(uncertain);
    users = []; ns.state.adminLogs = []; closeDialog();
    ns.els.adminUsersBody.replaceChildren(); ns.els.adminLogsBody.replaceChildren();
    el('adminUsersCount')?.replaceChildren(); el('adminLogsCount')?.replaceChildren();
    ns.els.adminRefreshBtn.disabled = true; ns.setAdminStatus('正在加载管理数据...', 'loading');
    try {
      const [u, l] = await Promise.all([ns.requestJson('/api/admin/users'), ns.requestJson('/api/admin/spend-logs?limit=100')]);
      if (!current(epoch, token, rev)) return;
      if (u.status === 403 || l.status === 403) { ns.resetAdminUi(); ns.setAdminStatus('无管理权限。', 'error'); return; }
      if (u.ok && l.ok) for (const [key, marker] of reconcile) {
        if (uncertain.get(key) === marker) uncertain.delete(key);
      }
      ns.renderAdminUsers(u.ok ? u.json?.users || [] : []);
      ns.state.adminLogs = l.ok ? l.json?.logs || [] : []; ns.renderAdminLogs(ns.state.adminLogs);
      ns.setAdminStatus(u.ok && l.ok ? '' : '部分管理数据加载失败，请刷新重试。', u.ok && l.ok ? 'ok' : 'error');
    } catch { if (current(epoch, token, rev)) { users = []; ns.state.adminLogs = []; ns.els.adminUsersBody.replaceChildren(); ns.els.adminLogsBody.replaceChildren(); ns.setAdminStatus('管理数据加载失败，请刷新重试。', 'error'); } }
    finally { if (current(epoch, token, rev)) ns.els.adminRefreshBtn.disabled = false; }
  };
  ns.handleAdminAddUser = async event => {
    event?.preventDefault?.();
    if (!admin()) return;
    const form = el('adminCreateForm');
    if (form?.reportValidity && !form.reportValidity()) return;
    const email = ns.els.adminAddEmail.value.trim();
    if (!email) return status('请输入用户邮箱。', 'error');
    const balance = ns.els.adminAddBalance.value.trim(), balanceMicros = ns.parseUsdInput(balance);
    if (!balance || !Number.isSafeInteger(balanceMicros) || balanceMicros < 0) return status('请输入有效的非负初始余额。', 'error');
    await mutate('create', el('adminAddUserBtn'), '/api/admin/users', 'POST', { email, name: ns.els.adminAddName.value.trim(), balanceMicros, active: true }, `确认创建 ${email}，初始余额 ${balance} RMB 吗？`);
  };
  ns.handleAdminUsersClick = event => {
    if (!admin() || !event.target.closest?.('.admin-manage-user')) return;
    const row = event.target.closest('tr[data-email]'), user = users.find(entry => entry.email === row?.dataset.email); if (!user) return;
    const node = openDialog('管理用户', `<p>${escape(user.email)}</p><label>名称<input class="admin-name-input" type="text" value="${escape(user.name || '')}" /></label><button type="button" class="secondary" data-user-action="name">保存名称</button><label>调额 RMB<input class="admin-delta-input" type="number" step="0.000001" /></label><label>原因<input class="admin-reason-input" type="text" /></label><button type="button" class="secondary" data-user-action="balance">调额</button><button type="button" class="secondary" data-user-action="active">${user.active ? '禁用' : '启用'}</button><button type="button" class="secondary" data-user-action="password">激活 / 重置密码</button>`);
    node.addEventListener('click', async event => {
      const button = event.target.closest?.('[data-user-action]'); if (!button || !admin() || dialog !== node) return;
      const action = button.dataset.userAction, path = `/api/admin/users/${encodeURIComponent(user.email)}`;
      if (action === 'password') { closeDialog(); ns.issuePasswordInvitation?.(user.email); return; }
      if (action === 'name') await mutate(`user:${user.email}`, button, path, 'PATCH', { name: node.querySelector('.admin-name-input').value });
      if (action === 'active') await mutate(`user:${user.email}`, button, path, 'PATCH', { active: !user.active }, `确认${user.active ? '禁用' : '启用'}此用户吗？`);
      if (action === 'balance') {
        const value = node.querySelector('.admin-delta-input').value;
        if (!value.trim()) return status('请输入调额金额。', 'error');
        const deltaMicros = ns.parseUsdInput(value);
        if (!Number.isSafeInteger(deltaMicros) || deltaMicros === 0) return status('请输入有效的非零调额金额。', 'error');
        await mutate(`user:${user.email}`, button, `${path}/balance`, 'POST', { deltaMicros, reason: node.querySelector('.admin-reason-input').value.trim() || '手动调额' }, `确认对 ${user.email} 调额 ${value} RMB 吗？`);
      }
    });
  };
  document.addEventListener('click', event => {
    const close = event.target.closest?.('[data-admin-close]'); if (close) close.closest('dialog')?.close();
    const tab = event.target.closest?.('[data-admin-tab]'); if (tab && admin()) selectTab(tab.dataset.adminTab);
    if (event.target.closest?.('#adminCreateOpen') && admin()) el('adminCreateDialog')?.showModal();
  });
  document.addEventListener('keydown', event => {
    const tab = event.target.closest?.('[data-admin-tab]'); if (!tab || !admin()) return;
    const keys = ['users', 'logs', 'invites'], i = keys.indexOf(tab.dataset.adminTab);
    const next = { ArrowRight: (i + 1) % 3, ArrowLeft: (i + 2) % 3, Home: 0, End: 2 }[event.key];
    if (next !== undefined) { event.preventDefault(); selectTab(keys[next]); el(`adminTab-${keys[next]}`)?.focus(); }
  });
  for (const id of ['adminUsersSearch', 'adminUsersFilter', 'adminLogsSearch']) el(id)?.addEventListener(id === 'adminUsersFilter' ? 'change' : 'input', () => { if (!admin()) return; if (id === 'adminLogsSearch') ns.renderAdminLogs(ns.state.adminLogs || []); else ns.renderAdminUsers(users); });
  el('adminCreateForm')?.addEventListener('submit', event => { event.preventDefault(); ns.handleAdminAddUser(); });
  ns.toggleAdminPanel = async () => { if (!admin()) return; ns.state.adminVisible = !ns.state.adminVisible; ns.renderAuthState(); if (ns.state.adminVisible) await ns.loadAdminData(); };
})();
