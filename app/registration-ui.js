(() => {
  const ns = window.ImageGen;
  let pendingToken = '', closeDialog, closeAdminDialog;
  const oldReset = ns.resetPasswordUi;
  ns.resetPasswordUi = () => { oldReset?.(); closeDialog?.(); };
  const oldDiscard = ns.discardPendingActivation;
  ns.discardPendingActivation = () => { oldDiscard?.(); pendingToken = ''; };
  async function request(path, body) {
    // Credential capabilities never pass through workspace persistence helpers.
    const response = await fetch(`/api/auth/${path}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(ns.state.session?.token ? { Authorization: `Bearer ${ns.state.session.token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = await response.json();
    if (!response.ok) throw new Error('请求失败');
    return json;
  }
  function dialog(admin, token = '') {
    closeDialog?.();
    const epoch = ns.state.accountEpoch, session = ns.state.session?.token, opener = document.activeElement;
    const element = document.createElement('dialog'); element.className = 'password-dialog';
    element.innerHTML = `<form><header><h2>${admin ? '创建注册邀请' : '受邀注册'}</h2><button type="button" class="secondary" aria-label="关闭">×</button></header><p>${admin ? '7天有效，仅可创建一个普通账号，初始余额为0。链接可转发，请私下发送。请输入管理员当前密码。' : '邀请允许创建一个普通账号，初始余额为0。邮箱仅为账号标识，不代表已验证邮箱所有权。'}</p><div class="password-dialog-fields"></div><p role="status" aria-live="polite"></p><footer><button type="button" class="secondary">取消</button><button type="submit">${admin ? '创建邀请' : '注册'}</button></footer></form>`;
    const form = element.querySelector('form'), fields = element.querySelector('.password-dialog-fields'), status = element.querySelector('[role=status]'), submit = element.querySelector('[type=submit]');
    const input = (name, label, type, autocomplete) => {
      const wrapper = document.createElement('label'); wrapper.textContent = label;
      const field = document.createElement('input'); Object.assign(field, { name, type, autocomplete, required: true });
      if (type === 'password') { field.minLength = 12; field.maxLength = 128; }
      wrapper.append(field); fields.append(wrapper); return field;
    };
    const email = !admin && input('email', '邮箱', 'email', 'username'); if (email) email.maxLength = 254;
    const password = input('password', admin ? '管理员当前密码' : '新密码（12–128字符）', 'password', admin ? 'current-password' : 'new-password');
    const repeat = !admin && input('repeat', '重复新密码', 'password', 'new-password');
    let closed = false, busy = false, complete = false, link = '';
    const current = () => !closed && epoch === ns.state.accountEpoch && session === ns.state.session?.token && (!admin || ns.state.session?.user?.isAdmin);
    const cleanup = () => { if (closed) return; closed = true; token = ''; link = ''; form.reset(); element.close(); element.remove(); if (closeDialog === cleanup) closeDialog = undefined; if (closeAdminDialog === cleanup) closeAdminDialog = undefined; if (opener?.isConnected) opener.focus(); };
    closeDialog = cleanup;
    if (admin) closeAdminDialog = cleanup;
    element.addEventListener('cancel', event => { event.preventDefault(); cleanup(); }); element.addEventListener('close', cleanup);
    element.querySelectorAll('[type=button]').forEach(button => button.addEventListener('click', cleanup));
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || complete || !current()) return;
      if (!admin && ns.state.session?.token) { status.textContent = '请先退出当前账号，再重新打开邀请链接。'; return; }
      if (repeat && repeat.value !== password.value) { status.textContent = '两次密码不一致。'; return; }
      const body = admin ? { password: password.value } : { token, email: email.value.trim(), password: password.value };
      form.querySelectorAll('[type=password]').forEach(field => { field.value = ''; }); busy = true; submit.disabled = true;
      try {
        const result = await request(admin ? 'registration-invites' : 'register', body);
        if (!current()) return;
        complete = true;
        if (admin) {
          link = result.link; form.reset(); fields.replaceChildren();
          const output = document.createElement('input'); output.readOnly = true; output.value = link; output.setAttribute('aria-label', '一次性注册链接'); fields.append(output);
          const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = '复制链接'; fields.append(copy);
          copy.addEventListener('click', async () => { if (!current() || !link) return; try { await navigator.clipboard.writeText(link); if (current()) status.textContent = '已复制，请私下发送。'; } catch { if (current()) status.textContent = '无法复制，请手动选择链接。'; } });
          status.textContent = '仅本次显示链接。关闭或退出后无法再次查看。'; refresh();
        } else { const account = body.email; cleanup(); ns.els.emailInput.value = account; ns.setLoginStatus('注册成功，请使用新密码登录。', 'ok'); }
      } catch { if (current()) status.textContent = admin ? '未能确认创建结果。请检查邀请列表；必要时撤销后创建新邀请，不会自动重试。' : '邀请无效、账号不可用或结果未确认。如已注册成功请尝试登录；不会自动重试。'; }
      finally { body.password = ''; if (current()) { busy = false; submit.disabled = complete; } }
    });
    document.body.append(element); element.showModal(); fields.querySelector('input').focus();
  }
  const card = document.createElement('section'); card.className = 'admin-card';
  card.innerHTML = '<button type="button">创建注册邀请</button><button type="button" class="secondary">刷新邀请</button><div role="status" aria-live="polite"></div><div class="registration-invite-list"></div>';
  const host = document.getElementById('adminInvitationsHost');
  const anchor = document.getElementById('adminAddUserBtn');
  if (host) host.append(card); else anchor?.parentElement.after(card);
  const buttons = card.querySelectorAll('button'), list = card.querySelector('.registration-invite-list'), status = card.querySelector('[role=status]');
  let refreshId = 0;
  async function refresh() {
    if (!ns.state.session?.user?.isAdmin) return;
    const epoch = ns.state.accountEpoch, session = ns.state.session.token, id = ++refreshId;
    list.replaceChildren(); status.textContent = '';
    try {
      const result = await request('registration-invites');
      if (id !== refreshId || !ns.isAccountContextCurrent(epoch, session) || !ns.state.session?.user?.isAdmin) return;
      list.replaceChildren(); status.textContent = '';
      list.setAttribute('role', 'table'); list.setAttribute('aria-label', '待使用注册邀请');
      const heading = document.createElement('div'); heading.className = 'admin-invite-row admin-invite-heading'; heading.setAttribute('role', 'row');
      for (const label of ['邀请', '创建时间', '到期时间', '创建者', '操作']) { const cell = document.createElement('span'); cell.setAttribute('role', 'columnheader'); cell.textContent = label; heading.append(cell); }
      list.append(heading);
      for (const invite of result.invitations) {
        const row = document.createElement('div'); row.className = 'admin-invite-row'; row.setAttribute('role', 'row');
        for (const [label, value] of [['邀请', invite.id], ['创建时间', ns.formatDate(invite.createdAt)], ['到期时间', ns.formatDate(invite.expiresAt)], ['创建者', invite.creator]]) {
          const cell = document.createElement('span'); cell.setAttribute('data-label', label); cell.setAttribute('role', 'cell'); cell.textContent = value; row.append(cell);
        }
        const revoke = document.createElement('button'); revoke.className = 'secondary compact'; revoke.textContent = '撤销';
        const action = document.createElement('span'); action.setAttribute('role', 'cell'); action.append(revoke); row.append(action); list.append(row);
        revoke.addEventListener('click', async () => {
          if (revoke.disabled || id !== refreshId || !ns.isAccountContextCurrent(epoch, session) || !ns.state.session?.user?.isAdmin) return;
          if (!window.confirm('确认撤销此注册邀请吗？')) return;
          revoke.disabled = true;
          try { await request('registration-invites/revoke', { id: invite.id }); if (id === refreshId && ns.isAccountContextCurrent(epoch, session) && ns.state.session?.user?.isAdmin) refresh(); }
          catch { if (id === refreshId && ns.isAccountContextCurrent(epoch, session) && ns.state.session?.user?.isAdmin) { status.textContent = '撤销结果未确认，请刷新列表。'; revoke.disabled = false; } }
        });
      }
      if (!result.invitations.length) { list.replaceChildren(); status.textContent = '暂无待使用邀请。'; }
    } catch { if (id === refreshId && ns.isAccountContextCurrent(epoch, session) && ns.state.session?.user?.isAdmin) { list.replaceChildren(); status.textContent = '邀请列表加载失败。'; } }
  }
  buttons[0].addEventListener('click', () => { if (ns.state.session?.user?.isAdmin) dialog(true); }); buttons[1].addEventListener('click', refresh);
  const oldLoad = ns.loadAdminData;
  ns.loadAdminData = async () => { await Promise.all([oldLoad(), refresh()]); };
  ns.resetAdminInvitations = () => { ++refreshId; list.replaceChildren(); status.textContent = ''; closeAdminDialog?.(); };
  const oldAccountReset = ns.resetAccountRuntime;
  ns.resetAccountRuntime = () => { ++refreshId; list.replaceChildren(); status.textContent = ''; oldAccountReset(); };
  const oldOpen = ns.openPendingActivation;
  ns.openPendingActivation = () => {
    oldOpen?.();
    if (!pendingToken || !ns.state.authIdentitySettled || ns.state.authRestoring || ns.state.authRestoreError) return;
    const token = pendingToken; pendingToken = '';
    if (ns.state.session?.token) { ns.setStatus('注册邀请已移除地址栏。请先退出当前账号，再重新打开原邀请链接。', 'error'); return; }
    dialog(false, token);
  };
  if (location.hash.startsWith('#register=')) { pendingToken = location.hash.slice(10); history.replaceState(null, '', location.pathname + location.search); ns.openPendingActivation(); }
})();
