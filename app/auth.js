(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  ns.getStoredSession = () => ({ email: window.localStorage.getItem('imageGenEmail') || '', token: window.localStorage.getItem('imageGenToken') || '' });
  ns.storeSession = (token, user) => {
    window.localStorage.setItem('imageGenEmail', user.email);
    window.localStorage.setItem('imageGenToken', token);
  };
  ns.clearStoredSession = (expectedToken = '') => {
    if (expectedToken && window.localStorage.getItem('imageGenToken') !== expectedToken) return false;
    window.localStorage.removeItem('imageGenToken');
    return true;
  };
  ns.clearAllStoredSession = () => {
    window.localStorage.removeItem('imageGenEmail');
    window.localStorage.removeItem('imageGenToken');
  };
  ns.userStorageKey = (name, emailOverride = '') => {
    const email = emailOverride || ns.state.session?.user?.email || ns.getStoredSession().email;
    return email ? `${name}:${email}` : '';
  };
  ns.resultStorageKey = () => ns.userStorageKey('imageGenLastResult');
  ns.pendingStorageKey = (ownerEmail = '') => ns.userStorageKey('imageGenPendingRequest', ownerEmail);

  function settingsWithoutReferencePayload(settings = {}) {
    const { image_urls, ...safeSettings } = settings;
    return { ...safeSettings, referenceImageCount: Array.isArray(image_urls) ? image_urls.length : 0 };
  }
  function openPendingDatabase() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) return reject(new Error('当前浏览器不支持安全的任务恢复存储。'));
      const request = globalThis.indexedDB.open('imageGenRecovery', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('pending')) request.result.createObjectStore('pending');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('任务恢复存储不可用。'));
    });
  }
  async function writePendingDatabase(key, value) {
    const database = await openPendingDatabase();
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('pending', 'readwrite');
        const request = value ? transaction.objectStore('pending').put(value, key) : transaction.objectStore('pending').delete(key);
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () => reject(transaction.error || request.error || new Error('任务恢复状态保存失败。'));
      });
    } finally {
      database.close();
    }
  }
  async function readPendingDatabase(key) {
    const database = await openPendingDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const request = database.transaction('pending', 'readonly').objectStore('pending').get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error('任务恢复状态读取失败。'));
      });
    } finally {
      database.close();
    }
  }

  let lastStoredResultKey = '';
  let lastStoredResultPayload = '';
  ns.saveStoredResult = () => {
    const key = ns.resultStorageKey();
    if (!key || !ns.state.result) return;
    const { debug, ...serializable } = ns.state.result;
    const compact = { ...serializable, settings: settingsWithoutReferencePayload(serializable.settings) };
    // 只在内容（不含易变的 savedAt）与上次写入不同时才落盘：轮询每 4s 触发一次
    // saveStoredResult，内容未变时跳过整段 localStorage 重写。
    const payload = JSON.stringify(compact);
    if (key === lastStoredResultKey && payload === lastStoredResultPayload) return;
    try {
      window.localStorage.setItem(key, JSON.stringify({ ...compact, savedAt: new Date().toISOString() }));
      lastStoredResultKey = key;
      lastStoredResultPayload = payload;
    } catch {
      window.localStorage.removeItem(key);
      lastStoredResultKey = '';
      lastStoredResultPayload = '';
    }
  };
  ns.clearStoredResult = () => {
    const key = ns.resultStorageKey();
    if (key) window.localStorage.removeItem(key);
    lastStoredResultKey = '';
    lastStoredResultPayload = '';
  };
  ns.savePendingRequest = async (pending, ownerEmail) => {
    const owner = String(ownerEmail || '').trim();
    if (!owner) throw new Error('任务恢复记录缺少账号标识。');
    if (pending?.ownerEmail && pending.ownerEmail !== owner) throw new Error('任务恢复记录与账号不匹配。');
    const value = pending ? { ...pending, ownerEmail: owner } : null;
    const key = ns.pendingStorageKey(owner);
    if (ns.state.session?.user?.email === owner) {
      ns.state.pendingRequest = value;
      ns.updatePendingUi?.();
    }
    await writePendingDatabase(key, value);
    if (value) {
      const compact = {
        ...value,
        settings: settingsWithoutReferencePayload(value.settings),
        hasReferencePayload: Array.isArray(value.settings?.image_urls) && value.settings.image_urls.length > 0
      };
      try { window.localStorage.setItem(key, JSON.stringify(compact)); } catch { window.localStorage.removeItem(key); }
    } else {
      window.localStorage.removeItem(key);
    }
  };
  ns.consumeLegacyPendingRequest = async (email) => {
    const key = ns.pendingStorageKey(email);
    await writePendingDatabase(key, null);
    window.localStorage.removeItem(key);
  };
  ns.restorePendingRequest = async () => {
    const ownerEmail = ns.state.session?.user?.email || '';
    const key = ns.pendingStorageKey(ownerEmail);
    const epoch = ns.state.accountEpoch;
    ns.state.pendingRequest = null;
    ns.updatePendingUi?.();
    if (!key) return null;
    try {
      let pending = await readPendingDatabase(key);
      let complete = true;
      if (!pending) {
        const fallback = JSON.parse(window.localStorage.getItem(key) || 'null');
        pending = fallback;
        complete = !fallback?.hasReferencePayload;
      }
      if (!pending?.idempotencyKey || !pending?.settings || (pending.ownerEmail && pending.ownerEmail !== ownerEmail)) return null;
      if (epoch !== ns.state.accountEpoch || ownerEmail !== ns.state.session?.user?.email || key !== ns.pendingStorageKey(ownerEmail)) return null;
      pending = { ...pending, ownerEmail, legacySourceReadComplete: true, legacyRecoveryComplete: complete };
      ns.state.pendingRequest = pending;
      ns.updatePendingUi?.();
      return pending;
    } catch {
      try {
        const fallback = JSON.parse(window.localStorage.getItem(key) || 'null');
        if (!fallback?.idempotencyKey || !fallback?.settings || (fallback.ownerEmail && fallback.ownerEmail !== ownerEmail)) return null;
        if (epoch !== ns.state.accountEpoch || ownerEmail !== ns.state.session?.user?.email || key !== ns.pendingStorageKey(ownerEmail)) return null;
        const pending = { ...fallback, ownerEmail, legacySourceReadComplete: false, legacyRecoveryComplete: !fallback.hasReferencePayload };
        ns.state.pendingRequest = pending;
        ns.updatePendingUi?.();
        return pending;
      } catch {
        window.localStorage.removeItem(key);
        return null;
      }
    }
  };
  ns.restoreStoredResult = () => {
    const key = ns.resultStorageKey();
    if (!key) return;
    try {
      const result = JSON.parse(window.localStorage.getItem(key) || 'null');
      if (!result?.settings || (!Array.isArray(result.imageUrls) && !Array.isArray(result.children))) return;
      ns.state.result = { ...result, imageUrls: Array.isArray(result.imageUrls) ? result.imageUrls : [], debug: null };
      if (result.prompt && !ns.els.prompt.value.trim()) {
        ns.els.prompt.value = result.prompt;
        ns.updatePromptStats();
      }
      ns.renderResult();
      ns.setStatus('已恢复上次生成状态。', result.status === 'completed' ? 'ok' : 'loading');
    } catch {
      window.localStorage.removeItem(key);
    }
  };
  ns.resetAccountRuntime = () => {
    ns.resetMobileLayout?.();
    ns.resetAdminUi?.();
    ns.resetPasswordUi?.();
    if (!ns.state.authRestoring) ns.discardPendingActivation?.();
    ns.state.accountEpoch += 1;
    ns.invalidateReferenceReads?.();
    ns.resetNotifyDedup?.();
    ns.state.pollController?.abort();
    ns.state.submitController?.abort();
    ns.state.pollController = null;
    ns.state.submitController = null;
    ns.stopProgress?.();
    ns.state.isBusy = false;
    ns.state.pendingRequest = null;
    ns.state.activeOperationToken = '';
    ns.state.result = null;
    ns.state.lastLiveAnnouncement = '';
    ns.state.lastResultFocusId = '';
    ns.state.myLogs = [];
    ns.state.adminLogs = [];
    ns.state.adminVisible = false;
    ns.state.historySearch = '';
    ns.state.historyFilter = 'all';
    ns.resetHistorySearch?.();
    ns.resetHistoryLibrary?.();
    for (const key of ['myLogsList', 'adminUsersBody', 'adminLogsBody', 'adminStatus', 'currentUserEmail', 'currentUserBalance', 'editSourceNote', 'editStatus', 'editEmptyStatus', 'referenceStatus', 'status', 'resultLive', 'progressHint']) ns.els?.[key]?.replaceChildren();
    for (const key of ['historySearchInput', 'adminAddEmail', 'adminAddName']) if (ns.els?.[key]) ns.els[key].value = '';
    if (ns.els?.historyFilterSelect) ns.els.historyFilterSelect.value = 'all';
    if (ns.els?.adminAddBalance) ns.els.adminAddBalance.value = '0';
    for (const [field, fallback] of Object.entries({ complexity:'low', frameCount:'9', frameDurationMs:'200', svgAuthor:'', svgEffort:'none', editComplexity:'low', editOutputFormat:'png', model: 'gpt-image-2', aspectRatio: 'auto', resolution: '1k', quality: 'low', imageCount: '1', outputFormat: 'png', outputCompression: '90', background: 'auto' })) {
      if (ns.els?.[field]) ns.els[field].value = String(ns.defaults?.[field] ?? fallback);
    }
    ns.resetResult?.();
    ns.resetAccountEditor?.();
    ns.state.referenceImages = [];
    if (ns.els?.prompt) ns.els.prompt.value = '';
    if (ns.els?.referenceFileInput) ns.els.referenceFileInput.value = '';
    ns.updatePromptStats?.();
    ns.renderReferences?.();
    for (const key of ['useResponses', 'editUseResponses']) if (ns.els[key]) ns.els[key].checked = false;
    // Reset account-owned controls before the next account's preferences/workspace hydrate.
    ns.resetEditState?.();
    if (ns.els?.editUploadInput) ns.els.editUploadInput.value = '';
    ns.renderEditor?.();
    for (const key of ['refreshMyLogsBtn', 'adminRefreshBtn']) if (ns.els?.[key]) ns.els[key].disabled = false;
    ns.updatePendingUi?.();
  };
  ns.renderAuthState = () => {
    const restoring = Boolean(ns.state.authRestoring || ns.state.authRestoreError);
    const loggedIn = !restoring && Boolean(ns.state.session?.token && ns.state.session?.user);
    if (!loggedIn || !ns.state.session?.user?.isAdmin) ns.resetAdminUi?.();
    if (typeof document !== 'undefined') {
      document.getElementById('authRestorePanel')?.classList.toggle('hidden', !restoring);
      const status = document.getElementById('authRestoreStatus');
      if (status) status.textContent = ns.state.authRestoreError || '正在恢复登录…';
      document.getElementById('authRestoreRetry')?.classList.toggle('hidden', !ns.state.authRestoreError);
    }
    ns.els.loginPanel.classList.toggle('hidden', loggedIn || restoring);
    ns.els.userBar.classList.toggle('hidden', !loggedIn);
    ns.els.appShell.classList.toggle('hidden', !loggedIn);
    ns.els.adminToggleBtn.classList.toggle('hidden', !ns.state.session?.user?.isAdmin);
    ns.els.adminPanel.classList.toggle('hidden', !loggedIn || !ns.state.session?.user?.isAdmin || !ns.state.adminVisible);
    if (typeof document !== 'undefined') document.getElementById('sandboxRechargeLink')?.remove();
    if (loggedIn && (ns.state.session.user.paymentsAvailable || ns.state.session.user.sandboxPaymentsAvailable)) {
      const link = document.createElement('a');
      link.id = 'sandboxRechargeLink'; link.href = '/payments'; link.className = 'secondary compact button-link'; link.textContent = '充值'; link.setAttribute('aria-label', '充值');
      document.getElementById('changePasswordBtn').before(link);
    }
    if (loggedIn) {
      ns.els.currentUserEmail.textContent = ns.state.session.user.email;
      ns.els.currentUserBalance.textContent = `余额 ${ns.formatMicros(ns.state.session.user.balanceMicros)}`;
      ns.updatePriceEstimate?.();
    }
    // 完成通知开关的偏好按账号隔离，登录/切换/恢复会话后按当前账号回显。
    ns.renderNotifyToggle?.();
    ns.syncMobileLayout?.();
  };
  ns.isAccountContextCurrent = (epoch, token, ownerEmail = '') => Boolean(
    epoch === ns.state.accountEpoch &&
    token && token === ns.state.session?.token &&
    (!ownerEmail || ownerEmail === ns.state.session?.user?.email)
  );
  ns.loadMe = async () => {
    const epoch = ns.state.accountEpoch;
    const token = ns.state.session?.token;
    const result = await ns.requestJson('/api/me');
    // 网关偶发返回非 JSON 的 200 时 result.json 为 null，取 .user 会抛异常并把
    // 已成功的生成误报为失败。缺 user 一律按加载失败处理。
    if (!result.ok || !result.json?.user || !ns.isAccountContextCurrent(epoch, token)) return false;
    ns.state.session.user = result.json.user;
    ns.renderAuthState();
    return true;
  };
  ns.handleLogin = async () => {
    const official = ns.state.publicConfig?.appOrigin;
    if (official && official !== window.location.origin) return ns.setLoginStatus('请从正式地址登录。', 'error');
    const email = ns.els.emailInput.value.trim();
    const password = ns.els.passwordInput.value;
    ns.els.passwordInput.value = '';
    if (!email || !password) return ns.setLoginStatus('请输入邮箱和密码。', 'error');
    const attemptId = (Number(ns.state.loginAttemptId) || 0) + 1;
    ns.state.loginAttemptId = attemptId;
    ns.els.loginBtn.disabled = true;
    ns.els.emailInput.disabled = true;
    ns.setLoginStatus('正在验证账号...', 'loading');
    try {
      const result = await ns.requestJson('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email, password }) });
      if (attemptId !== ns.state.loginAttemptId) return;
      if (!result.ok) {
        const message = result.status === 429 ? '尝试过于频繁，请稍后再试。'
          : result.status >= 500 ? '登录服务暂时不可用，请稍后再试。'
          : result.status === 403 && ns.getErrorMessage(result,'').includes('来源') ? '登录地址不匹配，请刷新并核对正式地址。'
          : ns.getErrorMessage(result, '登录失败，请检查邮箱和密码。');
        return ns.setLoginStatus(message, 'error');
      }
      if (!result.json?.token || !result.json?.user) return ns.setLoginStatus('登录响应无效（网关未返回有效数据），请稍后重试。', 'error');
      ns.discardPendingActivation?.();
      ns.resetAccountRuntime();
      ns.state.session = { token: result.json.token, user: result.json.user };
      ns.storeSession(result.json.token, result.json.user);
      ns.state.adminVisible = false;
      ns.loadEditAnnotation?.();
      ns.renderAuthState();
      ns.setStatus('登录成功，可以开始生成图片。', 'ok');
      ns.restoreStoredResult();
      const epoch = ns.state.accountEpoch;
      const token = ns.state.session.token;
      const ownerEmail = ns.state.session.user.email;
      await ns.restorePendingRequest();
      if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
      if (ns.state.pendingRequest) await ns.recoverPendingGeneration({ automatic: true });
      if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
      await ns.ensureHistoryLibrary?.();
      if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
      if (ns.state.session.user.isAdmin) await ns.loadAdminData();
      if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
    } catch (error) {
      if (attemptId === ns.state.loginAttemptId) ns.setLoginStatus('未能完成登录，请检查网络后重试。原草稿不会被清空。', 'error');
    } finally {
      if (attemptId === ns.state.loginAttemptId) {
        ns.els.loginBtn.disabled = false;
        ns.els.emailInput.disabled = false;
      }
    }
  };
  ns.handleLogout = async () => {
    ns.discardPendingActivation?.();
    ns.state.pollController?.abort();
    try { await ns.requestJson('/api/auth/logout', { method: 'POST' }); } catch {}
    ns.resetAccountRuntime();
    ns.clearAllStoredSession();
    ns.state.session = null;
    ns.state.adminVisible = false;
    ns.clearReferences();
    ns.resetResult();
    ns.resetProgress();
    ns.renderAuthState();
    ns.setLoginStatus('已退出登录。');
    ns.els.emailInput.value = '';
  };
  ns.settleBootstrapAuth = () => {
    ns.state.authRestoring = false;
    ns.state.authIdentitySettled = true;
    ns.renderAuthState();
    ns.openPendingActivation?.();
  };
  ns.restoreSession = async () => {
    const stored = ns.getStoredSession();
    if (stored.email) ns.els.emailInput.value = stored.email;
    if (!stored.token) return ns.settleBootstrapAuth();
    ns.state.session = { token: stored.token, user: null };
    const loadEpoch = ns.state.accountEpoch;
    const result = await ns.requestJson('/api/me');
    // requestJson already invalidates a current 401; never revive a changed account.
    if (!ns.isAccountContextCurrent(loadEpoch, stored.token) || ns.getStoredSession().token !== stored.token) {
      if (result.status === 401 && !ns.state.session && !ns.getStoredSession().token) ns.settleBootstrapAuth();
      else ns.discardPendingActivation?.();
      return;
    }
    if (result.status === 403) {
      ns.clearStoredSession(stored.token);
      ns.state.session = null;
      ns.setLoginStatus('登录已失效，请重新输入邮箱。');
      ns.settleBootstrapAuth();
      return;
    }
    if (!result.ok || !result.json?.user) throw new Error('登录恢复暂不可用，请重试。');
    ns.state.session.user = result.json.user;
    ns.settleBootstrapAuth();
    const epoch = ns.state.accountEpoch;
    const token = ns.state.session.token;
    const ownerEmail = ns.state.session.user.email;
    ns.loadEditAnnotation?.();
    ns.restoreStoredResult();
    await ns.restorePendingRequest();
    if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
    if (ns.state.pendingRequest) await ns.recoverPendingGeneration({ automatic: true });
    if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
    await ns.ensureHistoryLibrary?.();
    if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
    if (ns.state.session.user.isAdmin) await ns.loadAdminData();
    if (!ns.isAccountContextCurrent(epoch, token, ownerEmail)) return;
  };
})();
