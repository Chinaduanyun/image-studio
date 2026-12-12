(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  // ---- 标注式编辑：常量 ----
  // 6 个预设标注色（默认绿），颜色只用于画笔/线框描边，不落 DOM 直传，安全。
  ns.EDIT_COLORS = [
    { name: '绿', value: '#22c55e' },
    { name: '红', value: '#ef4444' },
    { name: '蓝', value: '#3b82f6' },
    { name: '黄', value: '#eab308' },
    { name: '白', value: '#ffffff' },
    { name: '黑', value: '#111827' }
  ];
  // 粗细三档：相对原图短边的比例（0.8% / 1.6% / 3%），换算成原图绝对像素后存入笔画，
  // 保证 4K 大图上也看得见，缩放显示与合成导出都从同一绝对值等比换算。
  ns.EDIT_WIDTH_TIERS = [
    { label: '细', ratio: 0.008 },
    { label: '中', ratio: 0.016 },
    { label: '粗', ratio: 0.03 }
  ];
  ns.EDIT_DEFAULT_WIDTH_TIER = 1;
  ns.EDIT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
  // 合成图解码后字节上限：后端单张参考图硬限 5MB，留安全余量取 4.8MB。
  // 上游入口 api.apib.ai 2026-07-17 实测 32MB 请求体放行，不再是瓶颈
  // （旧裸域名 apib.ai 的 1MB 限制已绕开，680KB 压缩预算随之废止）。
  ns.EDIT_MAX_COMPOSED_BYTES = Math.round(4.8 * 1024 * 1024);
  // 有损编码质量阶梯：先降质量、再缩尺寸。照片型合成图 WebP/JPEG 一两百 KB 即可达标，
  // 通常第一档就能通过。
  ns.EDIT_QUALITY_LADDER = [0.9, 0.8, 0.7];
  ns.EDIT_MIN_DOWNSCALE_LONG_SIDE = 1024;
  ns.EDIT_DOWNSCALE_FACTOR = 0.8;
  ns.EDIT_DEFAULT_ANNOTATION = '请严格按照图中标注进行修改；最终成图不得保留任何标注笔迹、线框或圈选痕迹；未标注区域尽量与原图保持一致。';
  // 编辑可选的显式画面比例（与创作页一致，但不含 auto——"跟随原图"会解析成其中之一，
  // 显式传给上游比 auto 更确定，计价也能查到精确价而非最高预扣）。
  ns.EDIT_RATIO_CHOICES = ['1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '3:1', '1:3', '21:9', '9:21'];

  // ---- 纯函数（可单测，无 DOM 依赖）----

  // 给定原图宽高，从 EDIT_RATIO_CHOICES 里选最接近的比例（按对数距离，横竖对称）。
  // 尺寸缺失/非法时退 1:1。
  ns.nearestAspectRatio = (width, height) => {
    const w = Number(width);
    const h = Number(height);
    if (!(w > 0) || !(h > 0)) return '1:1';
    const target = Math.log(w / h);
    let best = '1:1';
    let bestDiff = Infinity;
    for (const choice of ns.EDIT_RATIO_CHOICES) {
      const [rw, rh] = choice.split(':').map(Number);
      const diff = Math.abs(Math.log(rw / rh) - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = choice;
      }
    }
    return best;
  };

  // 图片可编辑性：仅同源已归档 /api/stored-images/ 或本地上传的 data:image/ 允许（不会污染
  // canvas，能读回像素）；跨域远程图、javascript: 等一律不可编辑。
  ns.isEditableImageUrl = (url) => {
    const text = String(url ?? '').trim();
    if (!text) return false;
    if (/^data:image\//i.test(text)) return true;
    if (text.startsWith('/api/stored-images/')) return true;
    if(/^\/api\/image-inputs\/upload_[a-f0-9]{48}$/.test(text))return true;
    try {
      const origin = (typeof window !== 'undefined' && window.location && window.location.origin) || '';
      const parsed = new URL(text, (typeof window !== 'undefined' && window.location && window.location.href) || 'http://localhost/');
      return Boolean(origin) && parsed.origin === origin && parsed.pathname.startsWith('/api/stored-images/');
    } catch {
      return false;
    }
  };

  // 坐标缩放：等比换算一个点（笔画一律存原图像素坐标系，显示层临时换算）。
  ns.scaleEditPoint = (point, from, to) => ({
    x: from && from.width ? (Number(point?.x) || 0) * (to.width / from.width) : 0,
    y: from && from.height ? (Number(point?.y) || 0) * (to.height / from.height) : 0
  });
  ns.toNaturalPoint = (point, display, natural) => ns.scaleEditPoint(point, display, natural);
  ns.toDisplayPoint = (point, natural, display) => ns.scaleEditPoint(point, natural, display);

  // 某粗细档在给定原图短边下的绝对像素宽度（至少 1px）。
  ns.strokeWidthForTier = (tier, naturalShortSide) => {
    const spec = ns.EDIT_WIDTH_TIERS[tier] || ns.EDIT_WIDTH_TIERS[ns.EDIT_DEFAULT_WIDTH_TIER];
    return Math.max(1, Math.round((Number(naturalShortSide) || 0) * spec.ratio));
  };

  // 估算 dataURL 解码后的字节数：base64 主体长度 × 3/4，再减去 padding。够安全用于卡上限。
  ns.estimateDataUrlBytes = (dataUrl) => {
    const text = String(dataUrl || '');
    const comma = text.indexOf(',');
    const base64 = comma >= 0 ? text.slice(comma + 1) : text;
    const len = base64.length;
    if (!len) return 0;
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((len * 3) / 4) - padding);
  };

  // 导出降级决策链的"一步"（纯函数）：给定当前质量档、尺寸与估算字节，返回下一步动作。
  //   qualityIndex: EDIT_QUALITY_LADDER 的下标
  //   返回 { action:'accept' } | { action:'encode', qualityIndex, width, height } | { action:'fail' }
  // 链路：超限先降质量档（尺寸不变），质量档用尽后长边 ×factor 逐级缩放（保持最低质量档），
  //       缩到长边 minLongSide 仍超限则 fail。
  ns.planComposeStep = ({
    qualityIndex,
    width,
    height,
    bytes,
    limit = ns.EDIT_MAX_COMPOSED_BYTES,
    minLongSide = ns.EDIT_MIN_DOWNSCALE_LONG_SIDE,
    factor = ns.EDIT_DOWNSCALE_FACTOR,
    ladder = ns.EDIT_QUALITY_LADDER
  }) => {
    if (bytes <= limit) return { action: 'accept', qualityIndex, width, height };
    if (qualityIndex < ladder.length - 1) {
      return { action: 'encode', qualityIndex: qualityIndex + 1, width, height };
    }
    // 质量档已到底仍超限：尝试缩小长边（不低于 minLongSide）。
    const longSide = Math.max(width, height);
    if (longSide <= minLongSide) return { action: 'fail' };
    const nextLong = Math.max(minLongSide, Math.round(longSide * factor));
    const scale = nextLong / longSide;
    return {
      action: 'encode',
      qualityIndex,
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    };
  };

  // 图序说明独立于标注话术开关；没有参考图时保持原有提示词。
  ns.buildEditPrompt = (userPrompt, annotation, appendEnabled, referenceCount = 0) => {
    const parts = [String(userPrompt || '').trim()];
    if (appendEnabled) parts.push(String(annotation || '').trim());
    if (referenceCount > 0) {
      parts.push('图片用途：图 1 是待修改的底图（如有标注，标注已叠加在图上）；图 2 起是额外参考图，仅用于修改说明指定的内容或样式参考，不是待修改底图。请输出修改后的图 1，不要将多张输入图拼成拼贴图。');
    }
    return parts.filter(Boolean).join('\n');
  };
  // prompt 校验：非空 + 不超过 8000 字符（前端先拦截，避免提交后端再被拒）。
  ns.validateEditPrompt = (prompt) => {
    const text = String(prompt || '');
    if (!text.trim()) return { ok: false, error: '请先输入修改说明。' };
    if (text.length > 8000) return { ok: false, error: `提示词过长（${text.length}/8000 字符），请精简后再提交。` };
    return { ok: true, prompt: text };
  };

  // ---- 状态 ----
  ns.createEditState = () => ({
    sourceUrl: '',
    sourceKind: '',
    naturalWidth: 0,
    naturalHeight: 0,
    displayWidth: 0,
    displayHeight: 0,
    image: null,
    strokes: [],
    maskStrokes: [],
    markupStrokes: [], markupSourceUrl: '', markupImage: null,
    mode: 'annotation',
    maskErase: false,
    referenceImages: [],
    referencesLoading: false,
    imageLoading: false,
    tool: 'brush',
    color: ns.EDIT_COLORS[0].value,
    widthTier: ns.EDIT_DEFAULT_WIDTH_TIER
  });
  ns.resetEditState = () => {
    ns.state.edit = ns.createEditState();
    if (ns.els?.editReferenceFileInput) ns.els.editReferenceFileInput.value = '';
    if (ns.els?.editPrompt) ns.els.editPrompt.value = '';
    ns.setEditReferenceStatus?.('');
  };
  ns.resetAccountEditor = () => {
    ns.resetEditState();
    for (const [key, value] of Object.entries({ editModel: ns.els?.model?.value || 'gpt-image-2', editAspectRatio: 'follow', editResolution: '1k', editAnnotationText: ns.EDIT_DEFAULT_ANNOTATION })) {
      if (ns.els?.[key]) ns.els[key].value = value;
    }
    if (ns.els?.editAppendToggle) ns.els.editAppendToggle.checked = true;
    for (const key of ['editBaseCanvas', 'editAnnotationCanvas']) {
      const canvas = ns.els?.[key];
      if (canvas) canvas.width = canvas.width;
    }
  };
  ns.editHasImage = () => Boolean(ns.state.edit && ns.state.edit.image && ns.state.edit.naturalWidth);
  ns.isEditLocked = () => Boolean(ns.state.isBusy || (ns.isWorkspaceEditLocked ? ns.isWorkspaceEditLocked() : ns.hasPendingGeneration?.())
    || ns.state.edit?.referencesLoading || ns.state.edit?.imageLoading);
  ns.captureEditContext = () => ({ edit: ns.state.edit, epoch: ns.state.accountEpoch, token: ns.state.session?.token });
  ns.isEditContextCurrent = (context) => context.edit === ns.state.edit
    && context.epoch === ns.state.accountEpoch && context.token === ns.state.session?.token;

  ns.setEditStatus = (message, type = '') => {
    if (ns.els?.editStatus) ns.setStatusClass(ns.els.editStatus, 'status', message, type);
  };
  ns.setEditEmptyStatus = (message, type = '') => {
    if (ns.els?.editEmptyStatus) ns.setStatusClass(ns.els.editEmptyStatus, 'status', message, type);
  };

  ns.editAnnotationStorageKey = () => ns.userStorageKey?.('imageGenEditAnnotation') || '';
  ns.loadEditAnnotation = () => {
    const key = ns.editAnnotationStorageKey();
    let saved = '';
    try { saved = (key && window.localStorage.getItem(key)) || ''; } catch { saved = ''; }
    if (ns.els?.editAnnotationText) ns.els.editAnnotationText.value = saved || ns.EDIT_DEFAULT_ANNOTATION;
  };
  ns.saveEditAnnotation = () => {
    const key = ns.editAnnotationStorageKey();
    if (!key || !ns.els?.editAnnotationText) return;
    try { window.localStorage.setItem(key, ns.els.editAnnotationText.value); } catch {}
  };

  ns.getComposedEditPrompt = () => ns.buildEditPrompt(ns.els.editPrompt?.value || '', ns.els.editAnnotationText?.value || '',
    !['mask','markup'].includes(ns.state.edit?.mode) && ns.els.editAppendToggle?.checked === true,
    ns.state.edit?.referenceImages?.length || 0);

  ns.updateEditPromptStats = () => {
    ns.updateEditParamsNote?.();
    if (!ns.els?.editPromptStats) return;
    const composed = ns.getComposedEditPrompt();
    const length = composed.length;
    ns.els.editPromptStats.textContent = length > 8000 ? `${length} 字（超出 8000）` : `${length} 字`;
  };

  // 编辑面板的模型下拉与全局模型保持一致（模型渠道跟随全局当前选择）。
  ns.syncEditModelFromGlobal = () => {
    if (ns.els?.editModel && ns.els?.model) ns.setSelectValue(ns.els.editModel, ns.els.model.value);
  };
  ns.syncGlobalModelFromEdit = () => {
    if (!ns.els?.editModel || !ns.els?.model) return;
    ns.setSelectValue(ns.els.model, ns.els.editModel.value);
    ns.updateModelUi?.();
  };

  // 编辑参数说明行：实时显示"跟随原图"解析出的比例、清晰度与预计单价，
  // 让提交确认框弹出前用户就能看到实际生效的参数。
  ns.updateEditParamsNote = () => {
    if (!ns.els?.editParamsNote) return;
    const raw = ns.els?.editAspectRatio?.value || 'follow';
    const resolution = ns.getEditResolution?.() || '1k';
    const hasImage = ns.editHasImage();
    let ratioText;
    let size = raw;
    if (raw === 'follow') {
      if (hasImage) {
        size = ns.resolveEditAspectRatio();
        ratioText = `跟随原图 → ${size}`;
      } else {
        ratioText = '跟随原图（载入图片后按原图就近取比例）';
        size = '';
      }
    } else {
      ratioText = raw;
    }
    const priceElement = typeof document !== 'undefined' ? document.getElementById('editPriceTotal') : null;
    if (priceElement) priceElement.textContent = '--';
    const parts = [ratioText, resolution];
    if (size && typeof ns.estimatePrice === 'function') {
      const estimate = ns.estimatePrice({ editor:true, model: ns.els.editModel?.value || ns.els.model.value, output_format: ns.els.editOutputFormat?.value || 'png', prompt: ns.getComposedEditPrompt(), size, resolution, n: 1 });
      if (estimate.ok) {
        if (!priceElement) {
          parts.push(estimate.detail || '');
          parts.push(estimate.isStartingFloor ? `起价 ${ns.formatMicros(estimate.unitMicros)} · 上传后精确报价` : ns.formatMicros(estimate.unitMicros));
        }
        if (priceElement && hasImage && !estimate.pendingInputEstimate) priceElement.textContent = estimate.isConfigPrice ? ns.formatConfigPrice(estimate.totalMicros) : `${estimate.isMaximum ? '最高 ' : ''}${ns.formatMicros(estimate.totalMicros)}${estimate.isStartingFloor ? ' 起' : ''}`;
      }
    }
    ns.els.editParamsNote.textContent = parts.filter(Boolean).join(' · ');
  };

  // 读取/提交和草稿切换期间锁定控件；后台任务不阻止继续编辑草稿。
  ns.updateEditControls = () => {
    const locked = ns.isEditLocked();
    const hasImage = ns.editHasImage();
    if (ns.els?.editSubmitBtn) {
      ns.els.editSubmitBtn.disabled = locked || !hasImage;
      ns.els.editSubmitBtn.textContent = ns.state.edit?.referencesLoading || ns.state.edit?.imageLoading
        ? '正在读取图片...' : (locked ? '生成任务进行中...' : '生成修改图');
    }
    for (const key of [...(ns.image26EditorFields || []), 'editUploadBtn', 'editUploadInput', 'editChangeImageBtn', 'editModel', 'editAspectRatio', 'editResolution', 'editPrompt', 'editAnnotationText', 'editAppendToggle']) {
      if (ns.els?.[key]) ns.els[key].disabled = locked;
    }
    const strokeCount=ns.editStrokeList?.().length ?? ns.state.edit?.strokes?.length;
    if (ns.els?.editUndoBtn) ns.els.editUndoBtn.disabled = locked || !strokeCount;
    if (ns.els?.editClearBtn) {
      const auxiliary = ns.state.edit?.mode;
      const retained = ['mask', 'markup'].includes(auxiliary) && (ns.state.edit[`${auxiliary}Image`] || ns.state.edit[`${auxiliary}SourceUrl`]);
      ns.els.editClearBtn.disabled = locked || (!strokeCount && !retained);
    }
    ns.updateEditMode?.();
    ns.updateEditReferenceControls?.();
    ns.syncMobileLayout?.();
  };

  // ---- 载入图片 ----
  // 从一个可编辑 URL（同源 /api/stored-images/ 或 data:image/）载入编辑器并切到编辑 Tab。
  ns.startEditFromUrl = (url, kind = 'stored') => {
    if (!ns.isEditableImageUrl(url)) {
      ns.setStatus('该图未归档或跨域，暂不可编辑。', 'error');
      return;
    }
    ns.gotoEditView();
    return ns.loadEditImage(url, kind);
  };
  ns.gotoEditView = () => {
    try { window.location.hash = '#edit'; } catch {}
  };

  // Keep legacy standalone editor contexts synchronous; integrated entries await the
  // workspace transition and reject callbacks belonging to a previous account.
  ns.withEditableWorkspace = (action) => {
    if (!ns.prepareWorkspaceEdit) return action();
    const epoch = ns.state.accountEpoch, token = ns.state.session?.token;
    return ns.prepareWorkspaceEdit().then(ready => {
      if (ready && epoch === ns.state.accountEpoch && token === ns.state.session?.token) return action();
    });
  };
  ns.loadEditImage = (url, kind) => ns.withEditableWorkspace(() => ns.loadPreparedEditImage(url, kind));
  function hasEditContent(edit) {
    return edit && (edit.referenceImages?.length || edit.strokes?.length || edit.maskStrokes?.length
      || edit.markupStrokes?.length || edit.maskSourceUrl || edit.markupSourceUrl || edit.maskImage || edit.markupImage);
  }
  ns.loadPreparedEditImage = (url, kind, staged, confirmedEdit) => {
    if (!ns.els?.editBaseCanvas || ns.isEditLocked()) return;
    if (confirmedEdit !== ns.state.edit && hasEditContent(ns.state.edit)
      && !window.confirm('更换底图会清空当前标注和编辑参考图，继续吗？')) return;
    const context = ns.captureEditContext();
    if(ns.isDirectModel?.(ns.els?.editModel?.value) && !staged && !/^\/api\/image-inputs\/upload_[a-f0-9]{48}$/.test(url)){
      context.edit.imageLoading=true;ns.updateEditControls();
      return (async()=>{
        try{
          if(!ns.isEditableImageUrl(url))throw new Error('底图地址无效。');
          const response=await fetch(url,{credentials:'same-origin',headers:ns.state.session?.token?{Authorization:`Bearer ${ns.state.session.token}`}:{},signal:AbortSignal.timeout(30000)});
          if(!ns.isEditContextCurrent(context))return;
          if(!response.ok)throw new Error('原图读取失败或无权限。');
          const blob=await response.blob();
          if(!ns.isEditContextCurrent(context))return;
          const item=await ns.uploadDirectInput(blob,{epoch:context.epoch,token:context.token,email:ns.state.session?.user?.email});
          if(!ns.isEditContextCurrent(context))return;
          context.edit.imageLoading=false;ns.loadPreparedEditImage(item.value,kind,{...item,studioOriginal:url},context.edit);
        }catch(error){if(ns.isEditContextCurrent(context)){context.edit.imageLoading=false;ns.updateEditControls();ns.setEditEmptyStatus(error.message,'error');}}
      })();
    }
    const hadReferences = Boolean(context.edit.referenceImages?.length);
    context.edit.imageLoading = true;
    ns.updateEditControls();
    ns.setEditStatus('正在载入图片...', 'loading');
    ns.setEditEmptyStatus('正在载入图片...', 'loading');
    const image = new Image();
    // 同源归档图与 data URL 都不需要 crossOrigin；设置反而可能触发 CORS 失败。
    image.onload = () => {
      if (!ns.isEditContextCurrent(context)) return;
      context.edit.imageLoading = false;
      ns.updateEditControls();
      const edit = ns.createEditState();
      edit.sourceUrl = url;
      edit.sourceKind = kind;
      if (kind === 'stored') edit.studioParent = ns.studio?.sourceFor?.(staged?.studioOriginal || url);
      edit.normalizationNotice=staged?.resized?`原图${staged.originalWidth}×${staged.originalHeight}已等比缩至${staged.width}×${staged.height}`:'';
      edit.naturalWidth = image.naturalWidth || image.width;
      edit.naturalHeight = image.naturalHeight || image.height;
      edit.image = image;
      if (!edit.naturalWidth || !edit.naturalHeight) {
        ns.setEditEmptyStatus('图片尺寸异常，无法编辑。', 'error');
        return;
      }
      ns.invalidateWorkspaceDraftOperation?.();
      ns.state.edit = edit;
      if (ns.els?.editReferenceFileInput) ns.els.editReferenceFileInput.value = '';
      ns.setEditReferenceStatus?.(hadReferences ? '已更换底图，旧参考图已清空，请重新添加。' : '');
      ns.renderEditor();
      ns.updateEditParamsNote();
      ns.setEditStatus('已载入图片，选好工具即可在图上标注。', 'ok');
      ns.setEditEmptyStatus('');
    };
    image.onerror = () => {
      if (!ns.isEditContextCurrent(context)) return;
      context.edit.imageLoading = false;
      ns.updateEditControls();
      ns.setEditEmptyStatus('图片载入失败，可能未归档或网络中断。', 'error');
      ns.setEditStatus('图片载入失败。', 'error');
    };
    image.src = url;
  };

  // 本地上传：限 image/*、≤20MB，经 FileReader 转 dataURL 载入（无污染）。
  ns.handleEditUpload = () => {
    const input = ns.els?.editUploadInput;
    const file = input?.files?.[0];
    if (!file) return;
    return ns.withEditableWorkspace(() => ns.readPreparedEditUpload(input, file));
  };
  ns.readPreparedEditUpload = (input, file) => {
    if (ns.isEditLocked()) return;
    if (!/^image\//.test(file.type)) {
      ns.setEditEmptyStatus('仅支持图片文件（image/*）。', 'error');
      input.value = '';
      return;
    }
    if (file.size > ns.EDIT_MAX_UPLOAD_BYTES) {
      ns.setEditEmptyStatus(`图片过大，单张不能超过 ${Math.round(ns.EDIT_MAX_UPLOAD_BYTES / 1024 / 1024)}MB。`, 'error');
      input.value = '';
      return;
    }
    const context = ns.captureEditContext();
    context.edit.imageLoading = true;
    ns.updateEditControls();
    if(ns.isDirectModel?.(ns.els?.editModel?.value)){
      return ns.uploadDirectInput(file).then(item=>{
        if(!ns.isEditContextCurrent(context))return;
        context.edit.imageLoading=false;input.value='';ns.updateEditControls();
        ns.loadPreparedEditImage(item.value,'upload',item);
        if(item.resized)ns.setEditEmptyStatus(`已等比缩小至${item.width}×${item.height}，以处理后的图片为准。`,'ok');
      }).catch(error=>{if(ns.isEditContextCurrent(context)){context.edit.imageLoading=false;ns.updateEditControls();ns.setEditEmptyStatus(error.message,'error');}});
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (!ns.isEditContextCurrent(context)) return;
      context.edit.imageLoading = false;
      input.value = '';
      ns.updateEditControls();
      ns.loadPreparedEditImage(String(reader.result || ''), 'upload');
    };
    reader.onerror = () => {
      if (!ns.isEditContextCurrent(context)) return;
      context.edit.imageLoading = false;
      input.value = '';
      ns.updateEditControls();
      ns.setEditEmptyStatus('图片读取失败，请重试。', 'error');
      ns.setEditStatus('图片读取失败，请重试。', 'error');
    };
    reader.readAsDataURL(file);
  };

  // ---- 面板渲染 ----
  ns.renderEditor = () => {
    const hasImage = ns.editHasImage();
    ns.els?.editEmptyState?.classList.toggle('hidden', hasImage);
    ns.els?.editWorkspace?.classList.toggle('hidden', !hasImage);
    ns.els?.editChangeImageBtn?.classList.toggle('hidden', !hasImage);
    if (hasImage) {
      if (ns.els?.editSourceNote) {
        ns.els.editSourceNote.textContent = `图 1 · 编辑底图 ${ns.state.edit.naturalWidth}×${ns.state.edit.naturalHeight} · ${ns.state.edit.sourceKind === 'upload' ? '本地上传' : '归档作品'}${ns.state.edit.normalizationNotice?' · '+ns.state.edit.normalizationNotice:''}`;
      }
      ns.renderEditToolbarState?.();
      ns.sizeEditCanvases?.();
    }
    ns.renderEditReferences?.();
    ns.updateEditPromptStats();
    ns.updateEditControls();
  };

  // ---- 合成导出 ----
  // 按原图分辨率合成"原图 + 标注笔迹"，一律走有损编码（WebP，编码不支持时退 JPEG），
  // 套用"降质量→缩尺寸"决策链（纯函数 planComposeStep），返回 { dataUrl, width, height }；
  // 到 1024 长边、最低质量档仍超限则抛错。上限对齐后端单张参考图 5MB 硬限，见 EDIT_MAX_COMPOSED_BYTES。
  ns.composeEditedImage = () => {
    const edit = ns.state.edit;
    if (!edit?.image || !edit.naturalWidth || !edit.naturalHeight) throw new Error('当前没有可导出的编辑图像。');
    const format = ns.detectLossyExportFormat?.() || 'image/jpeg';
    let qualityIndex = 0;
    let width = edit.naturalWidth;
    let height = edit.naturalHeight;
    let dataUrl = ns.renderCompositeDataUrl(width, height, format, ns.EDIT_QUALITY_LADDER[qualityIndex]);
    let plan = ns.planComposeStep({ qualityIndex, width, height, bytes: ns.estimateDataUrlBytes(dataUrl) });
    let guard = 0;
    while (plan.action === 'encode' && guard++ < 64) {
      qualityIndex = plan.qualityIndex;
      width = plan.width;
      height = plan.height;
      dataUrl = ns.renderCompositeDataUrl(width, height, format, ns.EDIT_QUALITY_LADDER[qualityIndex]);
      plan = ns.planComposeStep({ qualityIndex, width, height, bytes: ns.estimateDataUrlBytes(dataUrl) });
    }
    if (plan.action !== 'accept') {
      throw new Error('标注图压缩到最小分辨率后仍超过单张 5MB 限制，请缩小原图分辨率后重试。');
    }
    return { dataUrl, width, height };
  };

  // ---- 提交 ----
  // 编辑 Tab 的比例/清晰度独立于创作页（不再隐式继承全局下拉框，防止"复用"回填等
  // 路径悄悄改掉编辑输出比例）："跟随原图"按原图宽高解析成最接近的显式比例。
  ns.resolveEditAspectRatio = () => {
    const raw = ns.els?.editAspectRatio?.value || 'follow';
    if (raw !== 'follow') return raw;
    return ns.nearestAspectRatio(ns.state.edit?.naturalWidth, ns.state.edit?.naturalHeight);
  };
  ns.getEditResolution = () => ns.els?.editResolution?.value || '1k';

  // 图 1 为合成底图，后续为编辑页参考图，复用 runGeneration 提交/轮询/结果链路。
  // n 固定 1；比例/清晰度用编辑 Tab 自己的控件；不使用/不清空生成 Tab 的参考图列表。
  ns.getEditSettings = (dataUrl, prompt) => {
    const settings = {
      model: ns.els.model.value,
      prompt,
      n: 1,
      size: ns.resolveEditAspectRatio(),
      resolution: ns.getEditResolution()
    };
    if (ns.isOfficialModel()) {
      settings.quality = ns.els.quality.value;
      settings.output_format = ns.els.outputFormat.value;
      if (ns.isDirectModel?.()) settings.background = ns.els.background?.value || 'auto';
      if (ns.els.outputFormat.value !== 'png') settings.output_compression = Number(ns.els.outputCompression.value);
    }
    settings.image_urls = [dataUrl, ...(ns.state.edit?.referenceImages || []).map((item) => item.value)];
    return ns.extendImageSettings?.(settings, true) || settings;
  };

  ns.resolveDirectEditOriginal = async () => {
    const edit=ns.state.edit,source=edit?.sourceUrl;
    const epoch=ns.state.accountEpoch,token=ns.state.session?.token,email=ns.state.session?.user?.email;
    const current=()=>edit===ns.state.edit && source===edit?.sourceUrl && epoch===ns.state.accountEpoch && token===ns.state.session?.token && email===ns.state.session?.user?.email && !ns.isWorkspaceReadOnly?.();
    if(!current())throw new Error('编辑上下文已变化，请重试。');
    if(typeof source==='string' && source.startsWith('data:image/'))return source;
    if(typeof source==='string' && /^\/api\/image-inputs\/upload_[a-f0-9]{48}$/.test(source))return source;
    if(typeof source!=='string' || !/^\/api\/stored-images\/[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(source))throw new Error('底图地址无效，只允许当前账号的已保存作品。');
    const response=await fetch(source,{cache:'no-store',credentials:'same-origin',headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(20000)});
    if(!current())throw new Error('账号或编辑草稿已变化，已取消读取。');
    if(!response.ok)throw new Error('原图读取失败或已无访问权限。');
    const blob=await response.blob();
    if(!current())throw new Error('账号或编辑草稿已变化，已取消读取。');
    if(!/^image\/(png|jpeg|webp)$/.test(blob.type) || blob.size>(ns.getReferenceLimits?.().fileBytes ?? ns.constants.MAX_REFERENCE_IMAGE_BYTES))throw new Error(`原图超过${ns.getReferenceLimits?.().fileLabel || '5MB'}或格式不支持；不会静默压缩或改写原图。`);
    const dataUrl=await ns.referenceFileToDataUrl(blob);
    if(!current())throw new Error('账号或编辑草稿已变化，已取消读取。');
    return dataUrl;
  };

  ns.handleEditSubmit = async () => {
    if (!ns.state.session?.token) return ns.setEditStatus('请先登录。', 'error');
    if (ns.state.isBusy) return ns.setEditStatus('已有请求正在提交，请稍候再提交。', 'error');
    if (ns.prepareWorkspaceEdit) {
      const epoch = ns.state.accountEpoch, token = ns.state.session.token;
      if (!await ns.prepareWorkspaceEdit() || epoch !== ns.state.accountEpoch || token !== ns.state.session?.token) return;
    } else if (ns.hasPendingGeneration()) return ns.setEditStatus('已有生成任务在进行，请等它安全结束后再提交。', 'error');
    if (ns.state.isBusy) return ns.setEditStatus('已有请求正在提交，请稍候再提交。', 'error');
    if (ns.workspaceSubmit && !ns.workspaceSubmit.ready()) return ns.setEditStatus(ns.workspaceSubmit.blockedReason?.() || '工作区尚未准备好，请稍候再提交。', 'error');
    if (ns.isEditLocked()) return ns.setEditStatus('图片还在读取中，请稍候再提交。', 'error');
    if (!ns.editHasImage()) return ns.setEditStatus('请先上传或选择一张图片。', 'error');
    ns.syncGlobalModelFromEdit();
    const markupMode=ns.state.edit?.mode==='markup';
    if(markupMode && ns.els.editUseResponses?.checked) return ns.setEditStatus('原生标注不能使用 Responses API（Luna），请取消勾选；图层已保留。','error');
    const maskMode=ns.state.edit?.mode==='mask';
    if (markupMode && !ns.isImage26?.(ns.els.model.value)) return ns.setEditStatus('原生标注仅支持 2.6。','error');
    if (!markupMode && (ns.state.edit.markupStrokes?.length || ns.state.edit.markupSourceUrl)) return ns.setEditStatus('原生标注仍有内容，请切回或显式清除；不会丢弃图层。','error');
    if (markupMode && (ns.state.edit.strokes?.length || ns.state.edit.maskStrokes?.length || ns.state.edit.maskSourceUrl)) return ns.setEditStatus('普通标注或蒙版仍有内容，请先明确处理；不会自动替换。','error');
    if(maskMode && !ns.isDirectModel?.())return ns.setEditStatus('局部重绘目前仅支持官方模型，请选择Flare或Sunburst。','error');
    if(maskMode && ns.state.edit?.strokes?.length)return ns.setEditStatus('底图仍有标注笔迹，请先切回标注修改并清除；不会忽略标注或把它合入底图。','error');
    if(!maskMode && (ns.state.edit?.maskStrokes?.length||ns.state.edit?.maskSourceUrl))return ns.setEditStatus('当前有局部重绘选区，请切回局部重绘提交，或先清除选区；不会忽略蒙版。','error');

    const appendAnnotation=!maskMode && !markupMode && ns.els.editAppendToggle.checked;
    const userPrompt = ns.buildEditPrompt(ns.els.editPrompt.value, ns.els.editAnnotationText.value, appendAnnotation);
    if (!userPrompt) return ns.setEditStatus('请先输入修改说明。', 'error');
    const composedPrompt = ns.getComposedEditPrompt();
    const check = ns.validateEditPrompt(composedPrompt);
    if (!check.ok) return ns.setEditStatus(check.error, 'error');

    const size = ns.resolveEditAspectRatio();
    const resolution = ns.getEditResolution();
    const estimate = ns.estimatePrice({ editor:true, model: ns.els.editModel?.value || ns.els.model.value, output_format: ns.els.editOutputFormat?.value || 'png', prompt: ns.getComposedEditPrompt(), size, resolution, n: 1 });
    if (!estimate.ok) return ns.setEditStatus(`无法生成：${estimate.error || '价格配置异常。'}`, 'error');

    let composed;
    const submitEpoch=ns.state.accountEpoch,submitToken=ns.state.session?.token,submitEdit=ns.state.edit;
    const submitRevision=ns.getWorkspaceDraftRevision?.(),submitModel=ns.els.model.value;
    try {
      ns.setEditStatus(maskMode?'正在准备局部重绘…':submitEdit.strokes?.length?'正在合成标注图…':'正在读取原始底图…','loading');
      if(ns.isDirectModel?.()){submitEdit.imageLoading=true;ns.updateEditControls();}
      if(markupMode){
        const blobs=await ns.exportMarkupBlobs();
        const account={epoch:submitEpoch,token:submitToken,email:ns.state.session?.user?.email};
        const base=await ns.uploadDirectInput(blobs.base,account);
        if(!ns.isEditContextCurrent({edit:submitEdit,epoch:submitEpoch,token:submitToken}))return;
        const markup=await ns.uploadDirectInput(blobs.markup,account,'markup');
        composed={dataUrl:base.value,markupToken:markup.token};
      }else if(maskMode){
        submitEdit.imageLoading=true;ns.updateEditControls();
        const blobs=await ns.exportMaskBlobs();
        const context={edit:submitEdit,epoch:submitEpoch,token:submitToken};
        if(!ns.isEditContextCurrent(context))return;
        const account={epoch:submitEpoch,token:submitToken,email:ns.state.session?.user?.email};
        const base=await ns.uploadDirectInput(blobs.base,account);
        if(!ns.isEditContextCurrent({edit:submitEdit,epoch:submitEpoch,token:submitToken}))return;
        const mask=await ns.uploadDirectInput(blobs.mask,account);
        composed={dataUrl:base.value,maskToken:mask.token};
      }else if(ns.isDirectModel?.() && submitEdit.strokes?.length){
        submitEdit.imageLoading=true;ns.updateEditControls();
        const blob=await ns.exportAnnotationBlob();
        if(!ns.isEditContextCurrent({edit:submitEdit,epoch:submitEpoch,token:submitToken}))return;
        const input=await ns.uploadDirectInput(blob,{epoch:submitEpoch,token:submitToken,email:ns.state.session?.user?.email});
        composed={dataUrl:input.value};
      }else composed=ns.isDirectModel?.() ? {dataUrl:await ns.resolveDirectEditOriginal()} : ns.composeEditedImage();
    } catch (error) {
      if(submitEdit===ns.state.edit && submitEpoch===ns.state.accountEpoch)return ns.setEditStatus(error?.message || '标注图合成失败。', 'error');
      return;
    }finally{if(submitEdit===ns.state.edit && submitEpoch===ns.state.accountEpoch){submitEdit.imageLoading=false;ns.updateEditControls();}}
    if(submitEpoch!==ns.state.accountEpoch || submitToken!==ns.state.session?.token || submitEdit!==ns.state.edit || submitRevision!==ns.getWorkspaceDraftRevision?.() || submitModel!==ns.els.model.value || ns.isWorkspaceReadOnly?.() || ns.state.isBusy)return;
    const settings = ns.getEditSettings(composed.dataUrl, check.prompt);
    if(composed.maskToken)settings.mask_input=composed.maskToken;
    if(composed.markupToken)settings.markup_input=composed.markupToken;
    const imageError = ns.validateEditImagePayload(settings.image_urls);
    if (imageError) return ns.setEditStatus(imageError, 'error');
    if (ns.estimateRequestBodyBytes(settings) > ns.MAX_UPSTREAM_BODY_BYTES) {
      return ns.setEditStatus('请求体超过 24MB 上限，请减少参考图或先压缩图片。', 'error');
    }
    const costLabel = estimate.isMaximum ? `最高预扣 ${ns.formatMicros(estimate.unitMicros)}` : `预计 ${ns.formatMicros(estimate.unitMicros)}`;
    if (!ns.isImage26?.(settings.model) && !ns.state.publicConfig?.features?.hybridImages && !window.confirm(`修改 1 张（${size} · ${resolution}），${costLabel}。继续？`)) {
      ns.setEditStatus('已取消提交。');
      return;
    }
    // 结果与进度显示在创作页，切过去让用户看到进度。
    ns.gotoWorkspaceView();
    ns.setStatus('正在提交标注修改任务...', 'loading');
    ns.setEditStatus('正在提交，请在「创作」页查看提交状态与结果。', 'loading');
    await ns.runGeneration(settings, 'editor');
  };
  ns.gotoWorkspaceView = () => {
    try { window.location.hash = '#workspace'; } catch {}
  };

  // ---- 初始化与事件绑定 ----
  ns.initEditPanel = () => {
    // Reveal optional references when asynchronous paste/upload feedback arrives.
    const setReferenceStatus = ns.setEditReferenceStatus;
    ns.setEditReferenceStatus = (message, type = '') => {
      if (message) {
        const disclosure = ns.els?.editReferenceStatus?.closest('details');
        if (disclosure) disclosure.open = true;
      }
      return setReferenceStatus?.(message, type);
    };
    ns.resetEditState();
    // 编辑面板模型下拉与全局模型同选项、同当前值。
    if (ns.els?.editModel && ns.els?.model) {
      const options = Array.from(ns.els.model.options || []).map((option) => {
        const clone = document.createElement('option');
        clone.value = option.value;
        clone.textContent = option.textContent;
        clone.disabled = option.disabled;
        clone.hidden = option.hidden;
        return clone;
      });
      ns.els.editModel.replaceChildren(...options);
      ns.syncEditModelFromGlobal();
    }
    ns.buildEditColorButtons?.();
    ns.buildEditWidthButtons?.();
    ns.renderEditToolbarState?.();
    ns.loadEditAnnotation();
    if (ns.els?.editAppendToggle) ns.els.editAppendToggle.checked = true;
    ns.updateEditPromptStats();
    ns.updateEditParamsNote();
    ns.renderEditor();
  };

  ns.bindEditEvents = () => {
    ns.bindEditReferenceEvents?.();
    document.getElementById('editMode')?.addEventListener('change',event=>{
      if(ns.isEditLocked())return ns.updateEditMode?.();
      ns.state.edit.mode=event.target.value;ns.updateEditControls();ns.updateEditPromptStats();ns.redrawEditAnnotations?.();ns.saveWorkspaceDraft?.();
    });
    document.getElementById('editMaskEraseBtn')?.addEventListener('click',()=>{
      if(ns.isEditLocked())return;
      ns.state.edit.maskErase=!ns.state.edit.maskErase;ns.updateEditMode?.();ns.saveWorkspaceDraft?.();
    });
    ns.els?.editUploadBtn?.addEventListener('click', () => ns.els.editUploadInput?.click());
    ns.els?.editChangeImageBtn?.addEventListener('click', () => ns.els.editUploadInput?.click());
    ns.els?.editUploadInput?.addEventListener('change', ns.handleEditUpload);
    ns.els?.editUndoBtn?.addEventListener('click', () => ns.undoEditStroke?.());
    ns.els?.editClearBtn?.addEventListener('click', () => ns.clearEditStrokes?.());
    ns.els?.editSubmitBtn?.addEventListener('click', ns.handleEditSubmit);
    ns.els?.editToolGroup?.addEventListener('click', (event) => {
      const tool = event.target?.closest('[data-edit-tool]')?.dataset?.editTool;
      if (tool) ns.setEditTool?.(tool);
    });
    ns.els?.editColorGroup?.addEventListener('click', (event) => {
      const color = event.target?.closest('[data-edit-color]')?.dataset?.editColor;
      if (color) ns.setEditColor?.(color);
    });
    ns.els?.editWidthGroup?.addEventListener('click', (event) => {
      const tier = event.target?.closest('[data-edit-width-tier]')?.dataset?.editWidthTier;
      if (tier !== undefined) ns.setEditWidthTier?.(Number(tier));
    });
    ns.els?.editPrompt?.addEventListener('input', ns.updateEditPromptStats);
    ns.els?.editAnnotationText?.addEventListener('input', () => {
      ns.saveEditAnnotation();
      ns.updateEditPromptStats();
    });
    ns.els?.editAppendToggle?.addEventListener('change', ns.updateEditPromptStats);
    ns.els?.editModel?.addEventListener('change', () => {
      ns.syncGlobalModelFromEdit();
      ns.updateEditControls();
      ns.updateEditParamsNote();
    });
    ns.els?.model?.addEventListener('change', () => {
      ns.syncEditModelFromGlobal();
      ns.updateEditControls();
      ns.updateEditParamsNote();
    });
    ns.els?.editAspectRatio?.addEventListener('change', ns.updateEditParamsNote);
    ns.els?.editResolution?.addEventListener('change', ns.updateEditParamsNote);
    ns.bindEditCanvasEvents?.();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      let resizeTimer = null;
      window.addEventListener('resize', () => {
        if (resizeTimer) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          resizeTimer = null;
          if (ns.editHasImage()) ns.sizeEditCanvases?.();
        }, 150);
      });
    }
  };
})();
