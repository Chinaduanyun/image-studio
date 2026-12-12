(() => {
  const ns = window.ImageGen = window.ImageGen || {};
  const compact = () => Boolean(window.matchMedia?.('(max-width: 920px)').matches);
  ns.isMobileLayout = compact;
  ns.initMobileLayout = () => {
    if (ns.syncMobileLayout || !document.querySelector?.('.preview-account')) return;
    const $ = id => document.getElementById(id);
    const account = document.querySelector('.preview-account');
    const moves = new Map();
    function move(node, destination) {
      if (!node || !destination || node.parentNode === destination) return;
      if (!moves.has(node)) {
        const marker = document.createComment('mobile layout return');
        node.before(marker); moves.set(node, marker);
      }
      const focused = node.contains(document.activeElement) ? document.activeElement : null;
      destination.append(node); focused?.focus({preventScroll:true});
    }
    function restore(node) {
      const marker = moves.get(node);
      if (!marker) return;
      if (!node.isConnected) { marker.remove(); moves.delete(node); return; }
      const focused = node.contains(document.activeElement) ? document.activeElement : null;
      marker.before(node); marker.remove(); moves.delete(node);
      focused?.focus({preventScroll:true});
    }
    function dialog(id, title) {
      const node = document.createElement('dialog'); node.id = id; node.className = 'mobile-layout-dialog';
      const head = document.createElement('header'), heading = document.createElement('h2'), close = document.createElement('button');
      heading.id = `${id}Title`; heading.textContent = title; node.setAttribute('aria-labelledby', heading.id);
      close.type = 'button'; close.className = 'secondary'; close.textContent = '关闭'; close.onclick = () => node.close();
      head.append(heading, close); node.append(head); document.body.append(node); return node;
    }
    function trigger(id, text, parent, target) {
      const button = document.createElement('button'); button.type = 'button'; button.id = id; button.className = 'secondary mobile-layout-trigger'; button.textContent = text;
      button.setAttribute('aria-haspopup','dialog'); button.setAttribute('aria-controls',target.id); button.setAttribute('aria-expanded','false'); parent.append(button);
      button.onclick = () => {
        if (!compact() || !ns.state.session?.user || (target === options && ns.isEditLocked?.())) return;
        closeOwned(); target.showModal(); button.setAttribute('aria-expanded','true');
      };
      target.addEventListener('close', () => { button.setAttribute('aria-expanded','false'); if (compact() && !document.getElementById('userBar')?.classList.contains('hidden') && ns.state.session?.user) button.focus({preventScroll:true}); });
      return button;
    }
    const desktopMenu = dialog('desktopAccountDialog','账户');
    const desktopActions = document.createElement('div'); desktopActions.className = 'desktop-account-actions'; desktopMenu.append(desktopActions);
    const desktopTrigger = document.createElement('button'); desktopTrigger.type = 'button'; desktopTrigger.id = 'desktopAccountTrigger'; desktopTrigger.className = 'secondary compact'; desktopTrigger.textContent = '账户';
    desktopTrigger.setAttribute('aria-haspopup','dialog'); desktopTrigger.setAttribute('aria-controls',desktopMenu.id); desktopTrigger.setAttribute('aria-expanded','false'); account.append(desktopTrigger);
    const desktopMoves = new Map();
    function desktopMove(node, destination, before = null) {
      if (!node || !destination || node.parentNode === destination) return;
      if (!desktopMoves.has(node)) { const marker = document.createComment('desktop layout return'); node.before(marker); desktopMoves.set(node,marker); }
      const focused = node.contains(document.activeElement) ? document.activeElement : null;
      destination.insertBefore(node,before); focused?.focus({preventScroll:true});
    }
    function closeDesktop(restoreFocus = true) {
      if (!desktopMenu.open) return;
      desktopMenu.close();
      if (restoreFocus && !compact() && ns.state.session?.user) desktopTrigger.focus({preventScroll:true});
    }
    desktopMenu.addEventListener('close', () => desktopTrigger.setAttribute('aria-expanded','false'));
    desktopMenu.addEventListener('click', event => { if (event.target.closest?.('#changePasswordBtn, #logoutBtn, #sandboxRechargeLink, #adminToggleBtn')) closeDesktop(); },true);
    desktopTrigger.onclick = () => { if (!compact() && ns.state.session?.user && !ns.state.authRestoring && !ns.state.authRestoreError) { desktopMenu.showModal(); desktopTrigger.setAttribute('aria-expanded','true'); } };
    function restoreDesktop() {
      const wasOpen = desktopMenu.open;
      closeDesktop(false);
      const link = $('sandboxRechargeLink');
      if (link && desktopActions.contains(link)) $('changePasswordBtn').before(link);
      for (const [node,marker] of desktopMoves) {
        if (node.isConnected) marker.before(node);
        marker.remove();
      }
      desktopMoves.clear();
      if (link) $('changePasswordBtn').before(link);
      if (wasOpen) document.querySelector('[data-preview-nav][aria-current=page]')?.focus({preventScroll:true});
    }
    function syncDesktop() {
      desktopTrigger.hidden = compact();
      if (compact()) return;
      for (const id of ['currentUserEmail','adminToggleBtn','changePasswordBtn','logoutBtn']) desktopMove($(id),desktopActions);
      const link = $('sandboxRechargeLink'); if (link && !desktopActions.contains(link)) desktopActions.insertBefore(link,$('changePasswordBtn'));
      desktopMove($('taskCapsule'),account,desktopTrigger);
      const scroll = document.querySelector('.edit-settings-scroll');
      const model = $('editModel');
      if (scroll && model) {
        let modelField = scroll.querySelector('.desktop-edit-model');
        if (!modelField) { modelField = document.createElement('div'); modelField.className = 'field desktop-edit-model'; scroll.prepend(modelField); }
        desktopMove(document.querySelector('label[for="editModel"]'),modelField); desktopMove(model,modelField);
        let modeField = scroll.querySelector('.desktop-edit-mode');
        if (!modeField) { modeField = document.createElement('div'); modeField.className = 'field desktop-edit-mode'; modelField.after(modeField); }
        desktopMove($('editMode')?.closest('.field'),modeField); desktopMove($('editModeNote'),modeField);
      }
    }
    const menu = dialog('mobileAccountDialog','账户');
    const actions = document.createElement('div'); actions.className = 'mobile-account-actions'; menu.append(actions);
    const options = dialog('mobileEditOptionsDialog','画笔选项');
    const accountTrigger = trigger('mobileAccountTrigger','账户',account,menu);
    const toolbar = document.querySelector('.preview-edit-toolbar');
    const optionsTrigger = toolbar ? trigger('mobileEditOptionsTrigger','选项',toolbar,options) : null;
    for (const host of [toolbar, options].filter(Boolean)) host.addEventListener('click', event => {
      if (ns.isEditLocked?.() && event.target.closest?.('[data-edit-tool], [data-edit-color], [data-edit-width-tier], #editClearBtn')) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
    function closeOwned() { for (const node of [menu, options]) if (node?.open) node.close(); }
    // Capture closes the owning menu before existing password/logout listeners run.
    menu.addEventListener('click', event => { if (event.target.closest?.('#changePasswordBtn, #logoutBtn, #sandboxRechargeLink, #adminToggleBtn')) closeOwned(); }, true);
    const promptBox = document.createElement('div'); promptBox.className = 'mobile-prompt-box';
    const promptActions = document.createElement('div'); promptActions.className = 'mobile-prompt-actions';
    const parameterGrid = document.createElement('div'); parameterGrid.className = 'mobile-parameter-grid';
    document.querySelector('.preview-composer-scroll')?.append(promptBox,parameterGrid); promptBox.append(promptActions);
    const field = id => $(id)?.closest('.field');
    const parameterNodes = [field('aspectRatio'),field('resolution'),$('officialSettings'),field('imageCount')].filter(Boolean);
    const empty = $('editEmptyState');
    const library = document.createElement('button'); library.type = 'button'; library.className = 'mobile-library-choice'; library.textContent = '从作品选择'; library.onclick = () => ns.activateShellView?.('library', {focus:true});
    empty?.querySelector('#editUploadBtn')?.after(library);
    const help = document.createElement('details'); help.className = 'mobile-image-help';
    const helpTitle = document.createElement('summary'); helpTitle.textContent = '支持哪些图片？'; help.append(helpTitle);
    const staticGuidance = empty?.querySelector('p');
    if (staticGuidance) { const text = document.createElement('p'); text.textContent = staticGuidance.textContent; help.append(text); empty.append(help); }
    // Only mobile capture confirms; original listener retains clearing and lock policy.
    options.addEventListener('click', event => {
      if (!compact() || !event.target.closest?.('#editClearBtn')) return;
      if (ns.isEditLocked?.() || !window.confirm('清空当前图层？此操作也会移除当前保留的蒙版或标注图层。')) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    const waiting = () => {
      for (const [id,text] of [['status','等待输入提示词。'],['editStatus','上传或选择图片后开始标注。']]) {
        const node = $(id); node?.classList.toggle('mobile-idle-status', node.textContent.trim() === text);
      }
    };
    if (typeof MutationObserver === 'function') for (const id of ['status','editStatus']) if ($(id)) new MutationObserver(waiting).observe($(id),{childList:true,characterData:true,subtree:true});
    waiting();
    const referenceClear = $('clearReferencesBtn');
    const syncReferenceClear = () => { if (referenceClear) referenceClear.classList.toggle('mobile-empty-reference-clear', !ns.state.referenceImages?.length); };
    if (typeof MutationObserver === 'function' && $('referenceCount')) new MutationObserver(syncReferenceClear).observe($('referenceCount'),{childList:true,characterData:true,subtree:true});
    let mobile = false, identity = '', editContext, frame = false;
    const optionNodes = ['editColorGroup','editWidthGroup','editClearBtn'].map($).filter(Boolean);
    function measure() {
      frame = false;
      if (!compact()) return;
      const view = document.querySelector('[data-preview-view]:not([hidden])');
      const viewport = window.visualViewport;
      const bottom = (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight);
      document.documentElement.style.setProperty('--mobile-keyboard-offset', `${Math.max(0, window.innerHeight - bottom)}px`);
      document.documentElement.style.setProperty('--mobile-visible-height', `${viewport?.height || window.innerHeight}px`);
      document.documentElement.style.setProperty('--mobile-stage-height', `${Math.min(410, Math.max(180, (viewport?.height || window.innerHeight) * .43))}px`);
      if (!view || !document.body.classList.contains('mobile-workspace')) return;
      const footer = view.querySelector('.preview-composer-footer, .edit-price-footer');
      view.style.setProperty('--mobile-footer-height', `${footer?.getBoundingClientRect().height || 0}px`);
      const height = Math.max(0, bottom - view.getBoundingClientRect().top);
      const value = `${height}px`;
      if (view.style.getPropertyValue('--mobile-view-height') !== value) view.style.setProperty('--mobile-view-height',value);
      ns.sizeEditCanvases?.();
    }
    const schedule = () => { if (!frame) { frame = true; window.requestAnimationFrame(measure); } };
    ns.showMobileRegion = (name, region) => {
      if (!compact()) return;
      const view = document.querySelector(`[data-preview-view="${name}"]`);
      const epoch = ns.state.accountEpoch;
      if (!ns.state.session?.user) return;
      ns.activateShellView?.(name);
      window.requestAnimationFrame(() => {
        if (epoch !== ns.state.accountEpoch || !ns.state.session?.user) return;
        if (!view || view.hidden || $('appShell')?.classList.contains('hidden')) return;
        const target = view.querySelector(region === 'settings' ? '.preview-composer, .preview-edit-side' : '.preview-canvas, .preview-edit-canvas-col');
        if (target) window.scrollTo({top:Math.max(0, window.scrollY + target.getBoundingClientRect().top - 18), behavior:'auto'});
      });
    };
    const closeTasks = () => { const task = $('taskDrawer'); if (task?.open) task.close(); };
    ns.resetMobileLayout = () => { closeDesktop(false); closeOwned(); closeTasks(); identity = ''; };
    ns.syncMobileLayout = () => {
      const user = ns.state.session?.user;
      const nextIdentity = user && !ns.state.authRestoring && !ns.state.authRestoreError ? `${ns.state.accountEpoch}:${user.email}` : '';
      if (identity !== nextIdentity || !nextIdentity) closeDesktop(false);
      if (compact() && desktopMoves.size) restoreDesktop();
      if (identity !== nextIdentity) closeTasks();
      if (identity !== nextIdentity || editContext !== ns.state.edit || ns.isEditLocked?.()) closeOwned();
      identity = nextIdentity; editContext = ns.state.edit;
      const next = compact();
      let restoreAccountFocus = false;
      if (next !== mobile) {
        const closingDialog = menu.open ? menu : options.open ? options : null;
        const previousFocus = document.activeElement;
        closeOwned(); closeTasks(); mobile = next;
        if (mobile) {
          move($('adminToggleBtn'),actions); move($('currentUserEmail'),actions); move($('changePasswordBtn'),actions); move($('logoutBtn'),actions);
          for (const node of optionNodes) move(node,options);
          for (const node of parameterNodes) move(node,parameterGrid);
          move(parameterGrid,document.querySelector('.preview-composer-scroll'));
          move(document.querySelector('.preview-reference-card'),promptBox);
          move($('clearBtn'),promptActions);
          const capsule = $('taskCapsule'); if (capsule) move(capsule,document.querySelector('.preview-nav'));
          move(document.querySelector('.preview-composer-footer'), document.querySelector('.preview-workspace'));
          move(document.querySelector('.edit-price-footer'), document.querySelector('.preview-edit'));
          move(promptActions,promptBox);
          move(promptBox,document.querySelector('.preview-composer-scroll'));
          move(document.querySelector('.preview-prompt-field'),promptBox);
          const tabs = document.querySelector('.preview-edit .workspace-region-tabs');
          const head = document.querySelector('.preview-edit .preview-page-head'); if (tabs && head) move(tabs,head);
        } else {
          // The recharge anchor is regenerated by auth inside the moved action group.
          const link = $('sandboxRechargeLink'); if (link && actions.contains(link)) $('changePasswordBtn').before(link);
          for (const node of [...moves.keys()]) restore(node);
          if (link) $('changePasswordBtn').before(link);
          restoreAccountFocus = closingDialog === menu;
          if (closingDialog && !restoreAccountFocus) {
            const visible = node => node?.isConnected && !node.disabled && node.getClientRects().length > 0;
            const preferred = previousFocus;
            const fallback = closingDialog === menu ? $('changePasswordBtn') : document.querySelector('[data-edit-tool][aria-pressed=true]');
            if (visible(preferred) && !closingDialog.contains(preferred) && !preferred.classList?.contains('mobile-layout-trigger')) preferred.focus({preventScroll:true});
            else (visible(fallback) ? fallback : document.querySelector('[data-preview-nav][aria-current=page]'))?.focus({preventScroll:true});
          }
        }
      }
      if (mobile) {
        const link = $('sandboxRechargeLink'); if (link && !actions.contains(link)) actions.insertBefore(link,$('changePasswordBtn'));
      }
      const view = document.querySelector('[data-preview-view]:not([hidden])');
      const workspace = mobile && Boolean(identity) && ! $('appShell')?.classList.contains('hidden') && ['workspace','edit'].includes(view?.dataset.previewView);
      document.body.classList.toggle('mobile-workspace',workspace);
      accountTrigger.hidden = !mobile; if (optionsTrigger) optionsTrigger.hidden = !mobile;
      if (!workspace || view?.dataset.previewView !== 'edit') { if (options.open) options.close(); }
      if (!identity) closeOwned();
      syncDesktop();
      // Account actions now live in a closed desktop dialog; choose focus only
      // after both responsive owners have finished moving the original nodes.
      if (restoreAccountFocus && identity) desktopTrigger.focus({preventScroll:true});
      syncControls();
      syncReferenceClear();
      document.body.classList.toggle('mobile-edit-empty',workspace && view?.dataset.previewView === 'edit' && !ns.editHasImage?.());
      schedule();
    };
    const count = $('imageCount');
    const numbers = document.createElement('div'); numbers.className = 'mobile-count-control'; numbers.setAttribute('role','group'); numbers.setAttribute('aria-label','生成张数');
    for (const value of ['1','2','3','4']) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = value;
      button.onclick = () => {
        const option = [...count.options].find(option => option.value === value);
        if (!compact() || count.disabled || ns.isWorkspaceReadOnly?.() || !option || option.disabled) return;
        count.value = value; count.dispatchEvent(new Event('change', {bubbles:true}));
      }; numbers.append(button);
    }
    count?.after(numbers);
    const retained = new Map();
    const modelOptionLabels = new Map();
    function syncControls() {
      for (const option of $('model')?.options || []) {
        if (!modelOptionLabels.has(option)) modelOptionLabels.set(option, option.textContent);
        const label = compact() && option.value === 'gpt-image-2' ? 'GPT Image 2' : modelOptionLabels.get(option);
        if (option.textContent !== label) option.textContent = label;
      }
      if (count) [...numbers.children].forEach(button => {
        const option = [...count.options].find(option => option.value === button.textContent);
        button.disabled = count.disabled || Boolean(ns.isWorkspaceReadOnly?.()) || !option || option.disabled;
        button.setAttribute('aria-pressed', String(count.value === button.textContent));
      });
      for (const prefix of ['', 'edit']) {
        const model = $(prefix ? 'editModel' : 'model'), resolution = $(prefix ? 'editResolution' : 'resolution');
        if (!model || !resolution) continue;
        const quick = compact() && model.value === 'gpt-image-2';
        resolution.closest('.field')?.classList.toggle('mobile-hidden-resolution', quick);
        let note = retained.get(resolution);
        if (!note) { note = document.createElement('p'); note.className = 'mobile-retained-resolution'; resolution.closest('.field').after(note); retained.set(resolution,note); }
        note.hidden = !quick || resolution.value === '1k'; note.textContent = `当前清晰度：${resolution.value.toUpperCase()}（保留设置，影响价格）`;
      }
    }
    if (typeof MutationObserver === 'function' && count) new MutationObserver(syncControls).observe(count,{attributes:true,childList:true,subtree:true});
    window.addEventListener('resize', ns.syncMobileLayout);
    window.visualViewport?.addEventListener('resize',schedule);
    window.visualViewport?.addEventListener('scroll',schedule);
    document.addEventListener('change',ns.syncMobileLayout);
    document.querySelectorAll('.workspace-region-tabs button').forEach(button => button.addEventListener('click',ns.syncMobileLayout));
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(schedule);
      for (const node of [$('userBar'), toolbar, document.querySelector('.preview-composer-footer'), document.querySelector('.edit-price-footer')]) if (node) observer.observe(node);
    }
    ns.syncMobileLayout();
  };
})();
