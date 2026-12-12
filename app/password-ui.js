(() => {
  const ns = window.ImageGen;
  let activeCleanup;
  function openPasswordDialog(mode, invitation = '', email = '') {
    activeCleanup?.();
    const opener = document.activeElement;
    const epoch = ns.state.accountEpoch, sessionToken = ns.state.session?.token;
    const dialog = document.createElement('dialog');
    dialog.className = 'password-dialog';
    const title = mode === 'change' ? '修改密码' : mode === 'issue' ? '签发激活 / 重置令牌' : '设置密码';
    dialog.setAttribute('aria-labelledby', 'passwordDialogTitle');
    dialog.innerHTML = `<form><header><h2 id="passwordDialogTitle"></h2><button type="button" class="secondary password-dialog-close" aria-label="关闭">×</button></header><p class="password-dialog-help"></p><div class="password-dialog-fields"></div><p class="password-dialog-status" role="status" aria-live="polite"></p><footer><button type="button" class="secondary">取消</button><button type="submit">${mode === 'issue' ? '签发令牌' : '保存密码'}</button></footer></form>`;
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('.password-dialog-help').textContent = mode === 'issue' ? `目标账号：${email}。请输入管理员当前密码。` : mode === 'change' ? '验证当前密码后设置新密码。' : '使用收到的激活令牌设置初始密码，然后登录。';
    const form = dialog.querySelector('form'), fields = dialog.querySelector('.password-dialog-fields');
    function field(name, label, type, autocomplete) {
      const wrapper = document.createElement('label'); wrapper.textContent = label;
      const input = document.createElement('input');
      Object.assign(input, { name, type, autocomplete, required: true });
      if (name === 'password') { input.minLength = 12; input.maxLength = 128; }
      wrapper.append(input); fields.append(wrapper);
      return input;
    }
    if (mode === 'manual') field('token', '激活令牌', 'text', 'off');
    if (mode === 'change' || mode === 'issue') field('currentPassword', mode === 'issue' ? '管理员当前密码' : '当前密码', 'password', 'current-password');
    if (mode !== 'issue') field('password', '新密码（12–128 字符）', 'password', 'new-password');
    const status = dialog.querySelector('[role=status]'), submit = dialog.querySelector('[type=submit]');
    let closed = false, pending = false, complete = false;
    const current = () => !closed && epoch === ns.state.accountEpoch && sessionToken === ns.state.session?.token;
    const cleanup = () => {
      if (closed) return;
      closed = true; invitation = ''; form.reset(); status.textContent = '';
      dialog.close(); dialog.remove();
      if (activeCleanup === cleanup) activeCleanup = undefined;
      const target = opener?.isConnected && opener.getClientRects().length ? opener : ns.state.session?.token ? document.getElementById('changePasswordBtn') : ns.els.emailInput;
      if (target?.getClientRects().length) target.focus();
    };
    activeCleanup = cleanup;
    dialog.addEventListener('cancel', event => { event.preventDefault(); cleanup(); });
    dialog.addEventListener('close', cleanup);
    dialog.querySelectorAll('[type=button]').forEach(button => button.addEventListener('click', cleanup));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (pending || complete || !current()) return;
      const token = invitation || form.elements.token?.value || '';
      const password = form.elements.password?.value || '';
      const currentPassword = form.elements.currentPassword?.value || '';
      // Keep a manually entered invitation for retry, but erase passwords immediately.
      form.querySelectorAll('[type=password]').forEach(input => { input.value = ''; });
      pending = true; submit.disabled = true; status.textContent = '正在提交…';
      const endpoint = mode === 'issue' ? 'issue' : mode === 'change' ? 'change' : 'redeem';
      const payload = mode === 'issue' ? { email, password: currentPassword } : mode === 'change' ? { currentPassword, password } : { token, password };
      try {
        const result = await ns.requestJson(`/api/auth/${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (!current()) return;
        if (!result.ok) { status.textContent = '验证失败或暂不可用，请重试。'; return; }
        if (mode === 'issue') {
          complete = true; form.reset(); fields.querySelectorAll('input').forEach(input => { input.disabled = true; });
          status.textContent = `仅显示一次，有效期24小时。请核验收件人并私下传递：${result.json.invitation}`;
        } else if (mode === 'change') {
          if (!result.json?.token || !result.json?.user) { status.textContent = '响应无效，请重试。'; return; }
          ns.state.session = { token: result.json.token, user: result.json.user };
          ns.storeSession(result.json.token, result.json.user); ns.renderAuthState();
          cleanup(); ns.setStatus('密码已更新。', 'ok');
        } else {
          cleanup(); ns.setLoginStatus('密码已设置，请登录。', 'ok');
        }
      } catch { if (current()) status.textContent = '提交失败或暂不可用，请重试。'; }
      finally { if (current()) { pending = false; submit.disabled = complete; } }
    });
    fields.querySelector('input').autofocus = true;
    document.body.append(dialog); dialog.showModal();
  }
  ns.resetPasswordUi = () => { activeCleanup?.(); if (ns.els.passwordInput) ns.els.passwordInput.value = ''; };
  ns.issuePasswordInvitation = email => openPasswordDialog('issue', '', email);
  document.getElementById('changePasswordBtn').addEventListener('click', () => { if (ns.state.session?.token) openPasswordDialog('change'); });
  document.getElementById('activatePasswordBtn').addEventListener('click', () => openPasswordDialog('manual'));
  let pendingInvitation = '';
  ns.discardPendingActivation = () => { pendingInvitation = ''; };
  ns.openPendingActivation = () => {
    if (!pendingInvitation || !ns.state.authIdentitySettled || ns.state.authRestoring || ns.state.authRestoreError) return;
    const token = pendingInvitation;
    pendingInvitation = '';
    openPasswordDialog('activate', token);
  };
  if (location.hash.startsWith('#activate=')) {
    pendingInvitation = location.hash.slice(10);
    history.replaceState(null, '', location.pathname + location.search);
    ns.openPendingActivation();
  }
})();
