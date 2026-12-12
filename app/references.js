(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  const makeId = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  ns.getReferenceLimits = (model=ns.els?.model?.value) => ns.isDirectModel?.(model)
    ? {fileBytes:10*1024*1024,totalBytes:100*1024*1024,fileLabel:'10MB',totalLabel:'100MB'}
    : {fileBytes:ns.constants.MAX_REFERENCE_IMAGE_BYTES,totalBytes:ns.constants.MAX_REFERENCE_TOTAL_BYTES,fileLabel:'5MB',totalLabel:'18MB'};
  ns.uploadDirectInput = async (blob,account={epoch:ns.state.accountEpoch,token:ns.state.session?.token,email:ns.state.session?.user?.email}, role = '') => {
    const current=()=>account.epoch===ns.state.accountEpoch && account.token===ns.state.session?.token && account.email===ns.state.session?.user?.email;
    if(!current())throw new Error('账号已变化，已取消图片上传。');
    if(!/^image\/(png|jpeg|webp)$/.test(blob.type)||!blob.size||blob.size>10*1024*1024)throw new Error('仅支持静态PNG、JPEG、WebP，单张不超过10MB。');
    const result=await ns.requestJson(`/api/image-inputs${role ? `?role=${encodeURIComponent(role)}` : ''}`,{method:'POST',headers:{'Content-Type':blob.type,...(role === 'markup' ? {'X-Image-Input-Mode':'native-markup'} : {}),...(account.token?{Authorization:`Bearer ${account.token}`}:{})},body:blob});
    if(!current())throw new Error('账号已变化，未使用上传结果。');
    if(!result.ok || !result.json?.input?.token)throw new Error(ns.getErrorMessage(result,'图片上传或处理失败。'));
    const input=result.json.input;
    return {id:makeId(),type:'file',inputToken:input.token,value:`/api/image-inputs/${input.token}`,bytes:input.size,...input};
  };
  const remainingSlots = () => ns.constants.MAX_REFERENCE_IMAGES - ns.state.referenceImages.length;
  const totalReferenceBytes = () => ns.state.referenceImages.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
  let referenceGeneration = 0;
  let pendingReads = 0;
  ns.referencesLoading = () => pendingReads > 0;
  ns.invalidateReferenceReads = () => {
    ns.invalidateWorkspaceDraftOperation?.();
    referenceGeneration++;
    if (pendingReads) { pendingReads = 0; ns.applyWorkspaceLocks?.(); }
    return referenceGeneration;
  };
  // Count whole batches, not individual files: there must be no unlocked gap between reads.
  const trackReads = read => async (...args) => {
    const generation = referenceGeneration;
    pendingReads++;
    try {
      ns.applyWorkspaceLocks?.();
      return await read(...args);
    } finally {
      if (generation === referenceGeneration && --pendingReads === 0) ns.applyWorkspaceLocks?.();
    }
  };
  ns.isReferenceGenerationCurrent = generation => generation === referenceGeneration;
  const captureAccountContext = () => ({ generation: referenceGeneration, epoch: ns.state.accountEpoch, token:ns.state.session?.token, ownerEmail: ns.state.session?.user?.email || '' });
  const isAccountContextCurrent = (context) => context.generation === referenceGeneration && context.epoch === ns.state.accountEpoch && context.token===ns.state.session?.token
    && context.ownerEmail === (ns.state.session?.user?.email || '');

  ns.validateReferenceFile = (file) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return '仅支持 PNG、JPEG、WebP';
    if (!file.size || file.size > ns.getReferenceLimits().fileBytes) return `图片不能为空，单张不超过 ${ns.getReferenceLimits().fileLabel}`;
    return '';
  };

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reader.onabort = () => reject(reader.error || new Error('图片读取已取消。'));
      reader.readAsDataURL(file);
    });
  }

  ns.referenceFileToDataUrl = fileToDataUrl;

  ns.addReferenceImage = (item) => {
    if (ns.isWorkspaceReadOnly?.()) return false;
    if (remainingSlots() <= 0 || totalReferenceBytes() + (Number(item.bytes) || 0) > ns.getReferenceLimits().totalBytes) return false;
    ns.invalidateWorkspaceDraftOperation?.();
    ns.state.referenceImages.push({ ...item,id:item.id||makeId(),type:item.type,value:item.value,name:item.name||'',bytes:item.bytes||0 });
    return true;
  };

  async function urlToDataUrl(url,accountContext) {
    const current=()=>isAccountContextCurrent(accountContext);
    if(!current())throw new Error('账号或草稿已变化。');
    const response = await fetch(url,{credentials:'same-origin',headers:accountContext.token?{Authorization:`Bearer ${accountContext.token}`}:{}});
    if(!current())throw new Error('账号或草稿已变化。');
    if (!response.ok) throw new Error(`图片读取失败：HTTP ${response.status}`);
    const blob = await response.blob();
    if(!current())throw new Error('账号或草稿已变化。');
    if (!/^image\/(png|jpeg|webp)$/.test(blob.type) || blob.size > ns.getReferenceLimits().fileBytes) {
      throw new Error('图片格式或大小不符合参考图限制。');
    }
    return ns.isDirectModel?.() ? ns.uploadDirectInput(blob,{epoch:accountContext.epoch,token:accountContext.token,email:accountContext.ownerEmail}) : {value:await fileToDataUrl(blob),bytes:blob.size};
  }

  ns.addReferenceFromUrl = trackReads(async (url, name = '参考图', accountContext = captureAccountContext()) => {
    if (ns.isWorkspaceReadOnly?.()) return false;
    if (!isAccountContextCurrent(accountContext)) return false;
    if (remainingSlots() <= 0) {
      ns.setReferenceStatus('参考图数量已达上限。', 'error');
      return false;
    }

    const text = String(url || '').trim();
    if (!text) return false;

    try {
      const parsed = new URL(text, window.location.href);
      if (parsed.origin === window.location.origin) {
        const dataUrl = await urlToDataUrl(parsed.toString(),accountContext);
        if (!isAccountContextCurrent(accountContext)) return false;
        // 同源图片会被拉成本地 data URL 计入字节，前置对照 18MB 总量上限（与
        // addReferenceFiles 同一口径、同一常量），超限即时中文报错而非等后端拒绝。
        if (totalReferenceBytes() + dataUrl.bytes > ns.getReferenceLimits().totalBytes) {
          ns.setReferenceStatus(`本地参考图合计将超过 ${ns.getReferenceLimits().totalLabel} 上限，未加入。`, 'error');
          return false;
        }
        return ns.addReferenceImage({...dataUrl,type:'file',name:dataUrl.resized?`${name}（已缩至${dataUrl.width}×${dataUrl.height}）`:name});
      }
    } catch {
    }

    if(!isAccountContextCurrent(accountContext))return false;
    if(ns.isDirectModel?.()){ns.setReferenceStatus('官方参考图只允许本地上传或自己的已保存图片，读取失败时不会转成远程地址。','error');return false;}
    return isAccountContextCurrent(accountContext)
      ? ns.addReferenceImage({ type: 'url', value: text, name, bytes: 0 })
      : false;
  });

  ns.addReferenceUrls = trackReads(async (urls, sourceLabel = '图片') => {
    ns.invalidateWorkspaceDraftOperation?.();
    const accountContext = captureAccountContext();
    let added = 0;
    let skipped = 0;
    for (const [index, url] of Array.from(new Set(urls || [])).entries()) {
      if (!isAccountContextCurrent(accountContext)) return added;
      if (remainingSlots() <= 0) {
        skipped += 1;
        continue;
      }
      try {
        if (await ns.addReferenceFromUrl(url, `${sourceLabel} ${index + 1}`, accountContext)) added += 1;
        else skipped += 1;
      } catch {
        skipped += 1;
      }
    }
    if (!isAccountContextCurrent(accountContext)) return added;
    ns.renderReferences();
    const message = [`已添加 ${added} 张为参考图`];
    if (skipped) message.push(`${skipped} 张因数量、格式或大小限制被跳过`);
    ns.setReferenceStatus(`${message.join('，')}。`, added ? 'ok' : 'error');
    return added;
  });

  ns.renderReferences = () => {
    ns.updatePriceEstimate?.();
    const count = ns.state.referenceImages.length;
    ns.els.referenceCount.textContent = `${count}/${ns.constants.MAX_REFERENCE_IMAGES} 张`;
    ns.els.referenceUploadBtn.disabled = ns.state.isBusy || ns.isWorkspaceReadOnly?.();
    ns.els.clearReferencesBtn.disabled = count === 0 || ns.state.isBusy || ns.isWorkspaceReadOnly?.();
    ns.els.referencePreviewGrid.classList.toggle('hidden', count === 0);
    ns.els.referencePreviewGrid.replaceChildren(...ns.state.referenceImages.map((item, index) => {
      const figure = document.createElement('figure');
      figure.className = 'input-preview-card reference-preview-card';
      const img = document.createElement('img');
      img.src = item.value;
      img.alt = `参考图 ${index + 1}`;
      const caption = document.createElement('figcaption');
      caption.textContent = item.name || (item.type === 'url' ? 'URL 参考图' : '本地参考图');
      const removeBtn = document.createElement('button');
      removeBtn.className = 'secondary compact';
      removeBtn.type = 'button';
      removeBtn.dataset.referenceId = item.id;
      removeBtn.textContent = '删除';
      removeBtn.disabled = ns.state.isBusy || ns.isWorkspaceReadOnly?.();
      figure.append(img, caption, removeBtn);
      return figure;
    }));
  };

  // 校验+入库一批 File（本地选择或剪贴板粘贴共用），逐张套用格式/单张5MB/合计18MB/张数上限。
  // 返回 { added, rejected, aborted }；aborted=true 表示中途账号切换，调用方应放弃后续渲染。
  ns.addReferenceFileList = trackReads(async (fileList) => {
    if (ns.isWorkspaceReadOnly?.()) return false;
    ns.invalidateWorkspaceDraftOperation?.();
    const accountContext = captureAccountContext();
    const files = Array.from(fileList || []);
    let added = 0;
    const rejected = [];
    for (const file of files) {
      if (!isAccountContextCurrent(accountContext)) return { added, rejected, aborted: true };
      const label = file.name || '剪贴板图片';
      if (remainingSlots() <= 0) {
        rejected.push(`${label}：超过 16 张数量上限`);
        continue;
      }
      const error = ns.validateReferenceFile(file);
      if (error) {
        rejected.push(`${label}：${error}`);
        continue;
      }
      if (totalReferenceBytes() + file.size > ns.getReferenceLimits().totalBytes) {
        rejected.push(`${label}：本地文件合计将超过 ${ns.getReferenceLimits().totalLabel}`);
        continue;
      }
      try {
        const item=ns.isDirectModel?.() ? await ns.uploadDirectInput(file) : {type:'file',value:await fileToDataUrl(file),bytes:file.size};
        if (!isAccountContextCurrent(accountContext)) return { added, rejected, aborted: true };
        if (totalReferenceBytes() + item.bytes > ns.getReferenceLimits().totalBytes) {
          rejected.push(`${label}：本地文件合计将超过 ${ns.getReferenceLimits().totalLabel}`);
          continue;
        }
        const name=item.resized ? `${label}（已等比缩至${item.width}×${item.height}）` : label;
        if (ns.addReferenceImage({...item,name})) added += 1;
      } catch {
        if (!isAccountContextCurrent(accountContext)) return { added, rejected, aborted: true };
        rejected.push(`${label}：文件读取失败`);
      }
    }
    return { added, rejected, aborted: false };
  });

  function showReferenceRejections(summary, rejected, added) {
    ns.els.referenceStatus.className = `status reference-status ${added ? '' : 'error'}`.trim();
    ns.els.referenceStatus.setAttribute('role', 'alert');
    ns.els.referenceStatus.replaceChildren(document.createTextNode(`${summary} 以下文件被拒绝：`), Object.assign(document.createElement('ul'), {
      innerHTML: rejected.map((message) => `<li>${ns.escapeHtml(message)}</li>`).join('')
    }));
  }

  ns.addReferenceFiles = async () => {
    const files = Array.from(ns.els.referenceFileInput.files || []);
    if (!files.length) {
      ns.setReferenceStatus('请选择本地参考图。', 'error');
      return;
    }
    const { added, rejected, aborted } = await ns.addReferenceFileList(files);
    if (aborted) return;
    ns.els.referenceFileInput.value = '';
    ns.renderReferences();
    const summary = added ? `已添加 ${added} 张本地参考图。` : '未添加参考图。';
    if (!rejected.length) return ns.setReferenceStatus(summary, added ? 'ok' : 'error');
    showReferenceRejections(summary, rejected, added);
  };

  // 从剪贴板事件里挑出图片文件（优先 files，回退 items[kind=file]），仅取 image/*。
  function clipboardImageFiles(clipboard) {
    if (!clipboard) return [];
    const files = [];
    for (const file of Array.from(clipboard.files || [])) {
      if (file && /^image\//.test(file.type)) files.push(file);
    }
    if (!files.length && clipboard.items) {
      for (const item of Array.from(clipboard.items)) {
        if (item.kind === 'file' && /^image\//.test(item.type)) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    return files;
  }

  // 全局粘贴：剪贴板含图片就走参考图管线；纯文本粘贴不拦截（不 preventDefault），
  // 因此“文本框内既有文本又有图片”时文本照常粘贴、图片另入参考图。登录前忽略；
  // 生成中/待恢复（参考图上传被锁）时忽略。
  ns.handleReferencePaste = async (event) => {
    if (!ns.state.session?.token) return;
    const files = clipboardImageFiles(event.clipboardData || window.clipboardData);
    if (!files.length) return;
    if (window.location.hash?.toLowerCase() === '#edit') {
      await ns.addEditReferenceFiles?.(files);
      return;
    }
    if (ns.els.referenceFileInput?.disabled) return;
    const { added, rejected, aborted } = await ns.addReferenceFileList(files);
    if (aborted) return;
    ns.renderReferences();
    if (added) ns.setStatus(`已从剪贴板添加 ${added} 张参考图。`, 'ok');
    if (rejected.length) {
      showReferenceRejections(added ? `已从剪贴板添加 ${added} 张参考图。` : '剪贴板图片未能添加。', rejected, added);
    } else if (!added) {
      ns.setReferenceStatus('剪贴板图片未能添加。', 'error');
    }
  };

  ns.removeReference = (id) => {
    if (ns.isWorkspaceReadOnly?.()) return false;
    ns.invalidateReferenceReads();
    ns.state.referenceImages = ns.state.referenceImages.filter((item) => item.id !== id);
    ns.renderReferences();
    ns.setReferenceStatus('已删除参考图。', 'ok');
  };

  ns.clearReferences = () => {
    if (ns.isWorkspaceReadOnly?.()) return false;
    ns.invalidateReferenceReads();
    ns.state.referenceImages = [];
    if (ns.els.referenceFileInput) ns.els.referenceFileInput.value = '';
    ns.renderReferences();
  };
})();
