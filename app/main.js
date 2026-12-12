(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  ns.initDefaults = () => {
    document.querySelectorAll?.('.workspace-region-tabs').forEach(tabs => {
      const view = tabs.closest('[data-preview-view]');
      view.dataset.region = 'settings';
      tabs.querySelectorAll('button').forEach(button => button.addEventListener('click', () => {
        view.dataset.region = button.dataset.region;
        tabs.querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
        window.dispatchEvent(new Event('resize'));
      }));
    });
    const side = document.querySelector?.('.preview-edit-side');
    if (side) {
      const field = (id) => {
        const control = document.getElementById(id);
        if (!control) return null;
        const wrapper = document.createElement('div'); wrapper.className = 'field';
        const label = document.querySelector(`label[for="${id}"]`);
        if (label) wrapper.append(label);
        wrapper.append(control); return wrapper;
      };
      const model = field('editModel'), mode = field('editMode');
      if (mode) side.prepend(mode);
      if (model) side.prepend(model);
      const scroll = document.createElement('div'); scroll.className = 'edit-settings-scroll';
      const footer = side.querySelector('.edit-price-footer');
      while (side.firstChild && side.firstChild !== footer) scroll.append(side.firstChild);
      side.prepend(scroll);
      for (const id of ['editComplexity','editOutputFormat']) {
        const wrapper = field(id); if (wrapper) side.querySelector('.preview-edit-params').append(wrapper);
      }
    }
    ns.setSelectValue(ns.els.model, ns.defaults.model || 'gpt-image-2');
    ns.setSelectValue(ns.els.aspectRatio, ns.defaults.aspectRatio || 'auto');
    ns.setSelectValue(ns.els.resolution, ns.defaults.resolution || '1k');
    ns.setSelectValue(ns.els.quality, ns.defaults.quality || 'low');
    ns.setSelectValue(ns.els.outputFormat, ns.defaults.outputFormat || 'png');
    ns.setSelectValue(ns.els.background, ns.defaults.background || 'auto');
    ns.setSelectValue(ns.els.complexity, ns.defaults.complexity || 'low');
    ns.setSelectValue(ns.els.editComplexity, ns.defaults.complexity || 'low');
    ns.setSelectValue(ns.els.imageCount, ns.defaults.imageCount || '1');
    if (ns.defaults.outputCompression !== undefined) ns.els.outputCompression.value = String(ns.defaults.outputCompression);
    ns.updatePromptStats();
    ns.updateModelUi();
    ns.updateAdvancedSummary();
    ns.resetProgress();
    ns.renderReferences();
    ns.renderNotifyToggle();
    ns.initEditPanel?.();
    ns.initMobileLayout?.();
  };

  ns.bindEvents = () => {
    ns.els.emailInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !ns.els.loginBtn.disabled) ns.handleLogin();
    });
    ns.els.passwordInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !ns.els.loginBtn.disabled) ns.handleLogin(); });
    ns.els.loginBtn.addEventListener('click', ns.handleLogin);
    ns.els.logoutBtn.addEventListener('click', ns.handleLogout);
    ns.els.adminToggleBtn.addEventListener('click', ns.toggleAdminPanel);
    ns.els.adminRefreshBtn.addEventListener('click', ns.loadAdminData);
    ns.els.adminAddUserBtn.addEventListener('click', ns.handleAdminAddUser);
    ns.els.adminUsersBody.addEventListener('click', ns.handleAdminUsersClick);
    ns.els.adminLogsBody.addEventListener('click', ns.handleAdminLogsClick);
    ns.els.refreshMyLogsBtn.addEventListener('click', ns.loadMyLogs);
    ns.els.historySearchInput.addEventListener('input', ns.handleHistorySearch);
    ns.els.historyFilterSelect.addEventListener('change', ns.handleHistoryFilter);
    ns.els.prompt.addEventListener('input', () => { ns.updatePromptStats(); ns.updatePriceEstimate(); });
    ns.els.model.addEventListener('change', ns.updateModelUi);
    ns.els.aspectRatio.addEventListener('change', ns.updatePriceEstimate);
    ns.els.resolution.addEventListener('change', ns.updatePriceEstimate);
    ns.els.imageCount.addEventListener('change', ns.updatePriceEstimate);
    ns.els.quality.addEventListener('change', ns.updatePriceEstimate);
    ns.els.background?.addEventListener('change', ns.updateModelUi);
    ns.els.outputFormat.addEventListener('change', ns.updateModelUi);
    for (const key of [...(ns.image26Fields || []), ...(ns.image26EditorFields || [])]) ns.els[key]?.addEventListener('change', () => {ns.updateModelUi(); ns.saveWorkspaceDraft?.();});
    ns.els.outputCompression.addEventListener('input', ns.updateModelUi);
    ns.els.runBtn.addEventListener('click', ns.handleRun);
    ns.els.clearBtn.addEventListener('click', ns.handleClear);
    ns.els.resultGrid.addEventListener('click', ns.handleResultAction);
    ns.els.refreshCurrentTaskBtn?.addEventListener('click', () => ns.recoverPendingGeneration());
    ns.els.reuseResultPromptBtn.addEventListener('click', ns.reuseCurrentResult);
    ns.els.regenerateResultBtn.addEventListener('click', ns.regenerateCurrentResult);
    ns.els.useAllResultsAsReferenceBtn.addEventListener('click', ns.useAllCurrentResultsAsReference);
    ns.els.downloadResultZipBtn?.addEventListener('click', ns.downloadCurrentResultZip);
    ns.els.myLogsList.addEventListener('click', ns.handleHistoryClick);
    ns.els.referenceUploadBtn.addEventListener('click', () => ns.els.referenceFileInput.click());
    ns.els.referenceFileInput.addEventListener('change', ns.addReferenceFiles);
    ns.els.clearReferencesBtn.addEventListener('click', () => {
      ns.clearReferences();
      ns.setReferenceStatus('已清空参考图。', 'ok');
    });
    ns.els.referencePreviewGrid.addEventListener('click', (event) => {
      const id = event.target?.dataset?.referenceId;
      if (id) ns.removeReference(id);
    });
    document.addEventListener('paste', ns.handleReferencePaste);
    ns.els.notifyToggle?.addEventListener('change', ns.handleNotifyToggle);
    ns.bindEditEvents?.();
  };

  ns.loadPublicConfig = async () => {
    const result = await ns.requestJson('/api/public-config');
    if (!result.ok || !result.json?.pricing || !result.json?.progress) throw new Error(ns.getErrorMessage(result, '公开配置加载失败。'));
    ns.state.publicConfig = result.json;
  };

  let eventsBound = false;
  let defaultsInitialized = false;
  let starting = false;
  ns.startApp = async () => {
    if (starting) return;
    starting = true;
    ns.state.authRestoring = true;
    ns.state.authRestoreError = '';
    ns.renderAuthState();
    ns.els.runBtn.disabled = true;
    ns.els.priceTotal.textContent = '--';
    try {
      await ns.loadPublicConfig();
      const address = ns.state.publicConfig?.appOrigin;
      if (address) {
        const official = new URL(address);
        const local = official.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(official.hostname);
        if (address !== official.origin || (official.protocol !== 'https:' && !local)) throw new Error('站点地址配置不正确');
        const link = document.getElementById('studioOriginLink');
        const wrongOrigin = official.origin !== window.location.origin;
        link?.classList.toggle('hidden', !wrongOrigin);
        if (wrongOrigin) {
          ns.state.authRestoreError = '当前不是正式登录地址。请在新标签页打开工作台。此处的登录和本地草稿会保留，不会跨域传送。';
          link.href = official.origin + '/';
          link.textContent = `打开正式地址 ${official.origin}`;
          return;
        }
        const label = document.getElementById('studioAddress');
        if (label) label.textContent = `正式登录地址 · ${official.origin}`;
      }
      if (!defaultsInitialized) { ns.initDefaults(); defaultsInitialized = true; }
      if (!eventsBound) { ns.bindEvents(); eventsBound = true; }
      ns.setBusy(false);
      await ns.restoreSession();
    } catch (error) {
      ns.state.authRestoreError = '登录恢复暂不可用，请重试。';
      ns.els.priceTotal.textContent = '--';
    } finally {
      starting = false;
      ns.state.authRestoring = false;
      ns.renderAuthState();
    }
  };

  document.getElementById('authRestoreRetry')?.addEventListener('click', () => ns.startApp());
  ns.startApp();
})();
