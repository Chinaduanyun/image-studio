(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  // 画布层：底层原图 canvas + 上层标注 canvas 叠放；显示尺寸 fit 容器，笔画坐标一律存原图
  // 像素坐标系，显示与合成时按当前目标尺寸等比换算。所有 DOM/canvas 操作集中在本文件，
  // 纯计算（缩放/降级决策）在 app/edit.js。

  let drawing = false;
  let activeStroke = null;
  let activePointerId = null;

  const MAX_DISPLAY_HEIGHT = 620;
  ns.editStrokeList = () => ns.state.edit?.mode==='markup' ? (ns.state.edit.markupStrokes ||= []) : ns.state.edit?.mode==='mask' ? (ns.state.edit.maskStrokes ||= []) : (ns.state.edit?.strokes || []);
  ns.updateEditMode = () => {
    const edit=ns.state.edit;if(!edit)return;
    const mode=document.getElementById('editMode'),erase=document.getElementById('editMaskEraseBtn'),note=document.getElementById('editModeNote');
    if(mode){mode.value=edit.mode||'annotation';mode.disabled=ns.isEditLocked();}
    if(erase){erase.classList.toggle('hidden',edit.mode!=='mask');erase.disabled=ns.isEditLocked();erase.setAttribute('aria-pressed',edit.maskErase?'true':'false');erase.classList.toggle('is-active',Boolean(edit.maskErase));}
    const maskMode=edit.mode==='mask';
    for(const option of Array.from(ns.els?.editModel?.options||[])){
      if(option.value==='gpt-image-2')option.disabled=maskMode;
    }
    if(ns.els?.editSubmitBtn && maskMode && !ns.isDirectModel?.(ns.els?.editModel?.value))ns.els.editSubmitBtn.disabled=true;
    ns.els?.editColorGroup?.classList.toggle('hidden',maskMode);
    if(note)note.textContent=edit.mode==='mask'
      ? '紫色区域是要修改的部分，可用画笔、矩形或椭圆涂选；擦除选区可恢复保留区域。蒙版仅作引导，输出不保证严格贴合边界。底图与蒙版会以相同尺寸的PNG提交。'
      : edit.mode==='markup' ? '透明标注图层与原图分别提交，不会合并进底图。' : '';
    if(note && maskMode && !ns.isDirectModel?.(ns.els?.editModel?.value))note.textContent='局部重绘仅支持Flare和Sunburst，请在生成模式中选择其中一个；不会自动切换模型或清除已画内容。';
  };

  function annotationCtx() {
    return ns.els?.editAnnotationCanvas?.getContext?.('2d') || null;
  }
  function baseCtx() {
    return ns.els?.editBaseCanvas?.getContext?.('2d') || null;
  }
  function displayScale() {
    const edit = ns.state.edit;
    if (!edit?.naturalWidth || !edit?.displayWidth) return 1;
    return edit.displayWidth / edit.naturalWidth;
  }

  // ---- 工具栏按钮构建 / 选中态 ----
  ns.buildEditColorButtons = () => {
    const group = ns.els?.editColorGroup;
    if (!group) return;
    group.replaceChildren(...ns.EDIT_COLORS.map((color) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'edit-color-btn';
      button.dataset.editColor = color.value;
      button.title = color.name;
      button.setAttribute('aria-label', `标注颜色：${color.name}`);
      button.style.setProperty('--edit-color', color.value);
      return button;
    }));
  };
  ns.buildEditWidthButtons = () => {
    const group = ns.els?.editWidthGroup;
    if (!group) return;
    // 三档粗细用实心圆点直观表达（5/9/14px），文字说明留在 title/aria-label。
    const dotSizes = [5, 9, 14];
    group.replaceChildren(...ns.EDIT_WIDTH_TIERS.map((tier, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'edit-seg-btn edit-width-btn';
      button.dataset.editWidthTier = String(index);
      button.title = `粗细：${tier.label}`;
      button.setAttribute('aria-label', `粗细：${tier.label}`);
      const dot = document.createElement('span');
      dot.className = 'edit-width-dot';
      const size = dotSizes[index] || dotSizes[1];
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      button.append(dot);
      return button;
    }));
  };
  ns.renderEditToolbarState = () => {
    const edit = ns.state.edit || {};
    ns.els?.editToolGroup?.querySelectorAll?.('[data-edit-tool]')?.forEach((button) => {
      const active = button.dataset.editTool === edit.tool;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    ns.els?.editColorGroup?.querySelectorAll?.('[data-edit-color]')?.forEach((button) => {
      const active = button.dataset.editColor === edit.color;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    ns.els?.editWidthGroup?.querySelectorAll?.('[data-edit-width-tier]')?.forEach((button) => {
      const active = Number(button.dataset.editWidthTier) === edit.widthTier;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  ns.setEditTool = (tool) => {
    if (!ns.state.edit) return;
    ns.state.edit.tool = tool;
    ns.renderEditToolbarState();
    ns.saveWorkspaceDraft?.();
  };
  ns.setEditColor = (color) => {
    if (!ns.state.edit) return;
    ns.state.edit.color = color;
    ns.renderEditToolbarState();
    ns.saveWorkspaceDraft?.();
  };
  ns.setEditWidthTier = (tier) => {
    if (!ns.state.edit) return;
    ns.state.edit.widthTier = tier;
    ns.renderEditToolbarState();
    ns.saveWorkspaceDraft?.();
  };

  // ---- 画布尺寸与重绘 ----
  ns.sizeEditCanvases = () => {
    const edit = ns.state.edit;
    const base = ns.els?.editBaseCanvas;
    const annotation = ns.els?.editAnnotationCanvas;
    const stage = ns.els?.editCanvasStage;
    if (!edit?.image || !base || !annotation) return;
    const compact = ns.isMobileLayout?.() === true;
    if (compact && (!(stage?.clientWidth > 0) || !(stage?.clientHeight > 0))) return;
    let maxHeight = MAX_DISPLAY_HEIGHT;
    // Desktop uses a viewport-bounded flex stage; its content height is stable
    // independently of the canvas, so both layers fit without resize feedback.
    if (compact || (stage?.clientHeight > 0 && window.matchMedia?.('(min-width: 921px)').matches)) {
      const style = window.getComputedStyle?.(stage);
      const padding = value => Number.parseFloat(value) || 0;
      maxHeight = stage.clientHeight - padding(style?.paddingTop) - padding(style?.paddingBottom);
      if (!(maxHeight > 0)) return;
    }
    let availableWidth = edit.naturalWidth;
    if (stage?.clientWidth > 0) {
      const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(stage) : null;
      const padding = value => { const parsed = Number.parseFloat(value); return Number.isFinite(parsed) ? parsed : 0; };
      availableWidth = stage.clientWidth - padding(style?.paddingLeft) - padding(style?.paddingRight);
    }
    const available = Math.max(1, Math.floor(availableWidth));
    const scale = Math.min(available / edit.naturalWidth, maxHeight / edit.naturalHeight);
    const displayWidth = Math.max(1, Math.round(edit.naturalWidth * scale));
    const displayHeight = Math.max(1, Math.round(edit.naturalHeight * scale));
    edit.displayWidth = displayWidth;
    edit.displayHeight = displayHeight;
    for (const canvas of [base, annotation]) {
      canvas.width = displayWidth;
      canvas.height = displayHeight;
      canvas.style.width = `${displayWidth}px`;
      canvas.style.height = `${displayHeight}px`;
    }
    ns.drawEditBase();
    ns.redrawEditAnnotations();
  };
  ns.drawEditBase = () => {
    const edit = ns.state.edit;
    const ctx = baseCtx();
    if (!ctx || !edit?.image) return;
    ctx.clearRect(0, 0, edit.displayWidth, edit.displayHeight);
    ctx.drawImage(edit.image, 0, 0, edit.displayWidth, edit.displayHeight);
  };

  // 在给定 ctx 上按 scale（目标宽/原图宽）绘制一条笔画；坐标与线宽都从原图坐标系换算。
  function drawStroke(ctx, stroke, scale, mask=false, exporting=false) {
    if (!stroke || !stroke.points?.length) return;
    ctx.save();
    ctx.globalCompositeOperation=mask ? (exporting ? (stroke.erase?'source-over':'destination-out') : (stroke.erase?'destination-out':'source-over')) : 'source-over';
    ctx.strokeStyle = mask ? (exporting?'#ffffff':'#6557e8') : stroke.color;
    ctx.fillStyle=ctx.strokeStyle;
    ctx.lineWidth = Math.max(1, stroke.width * scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const pts = stroke.points;
    if (stroke.tool === 'brush') {
      ctx.beginPath();
      ctx.moveTo(pts[0].x * scale, pts[0].y * scale);
      if (pts.length === 1) ctx.lineTo(pts[0].x * scale + 0.01, pts[0].y * scale + 0.01);
      else for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x * scale, pts[i].y * scale);
      ctx.stroke();
    } else if (stroke.tool === 'rect') {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      ctx[mask?'fillRect':'strokeRect'](a.x * scale, a.y * scale, (b.x - a.x) * scale, (b.y - a.y) * scale);
    } else if (stroke.tool === 'ellipse') {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const cx = ((a.x + b.x) / 2) * scale;
      const cy = ((a.y + b.y) / 2) * scale;
      const rx = Math.abs(b.x - a.x) / 2 * scale;
      const ry = Math.abs(b.y - a.y) / 2 * scale;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(0.01, rx), Math.max(0.01, ry), 0, 0, Math.PI * 2);
      if(mask)ctx.fill();else ctx.stroke();
    }
    ctx.restore();
  }

  ns.redrawEditAnnotations = (preview = null) => {
    const edit = ns.state.edit;
    const ctx = annotationCtx();
    if (!ctx || !edit) return;
    const scale = displayScale();
    ctx.clearRect(0, 0, edit.displayWidth, edit.displayHeight);
    const mask=edit.mode==='mask';
    if (edit.mode==='markup' && edit.markupImage) ctx.drawImage(edit.markupImage,0,0,edit.displayWidth,edit.displayHeight);
    if(mask && edit.maskImage){
      ctx.drawImage(edit.maskImage,0,0,edit.displayWidth,edit.displayHeight);
      ctx.globalCompositeOperation='source-out';ctx.fillStyle='#6557e8';ctx.fillRect(0,0,edit.displayWidth,edit.displayHeight);ctx.globalCompositeOperation='source-over';
    }
    ctx.globalAlpha=1;
    if(ns.els?.editAnnotationCanvas)ns.els.editAnnotationCanvas.style.opacity=mask?'0.45':'1';
    for (const stroke of ns.editStrokeList()) drawStroke(ctx, stroke, scale,mask);
    if (preview) drawStroke(ctx, preview, scale,mask);
    ctx.globalAlpha=1;
  };

  // ---- 指针事件（统一 Pointer Events，支持触屏）----
  function naturalPointFromEvent(event) {
    const canvas = ns.els?.editAnnotationCanvas;
    const edit = ns.state.edit;
    if (!canvas || !edit) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const displayPoint = {
      x: rect.width ? (event.clientX - rect.left) * (canvas.width / rect.width) : 0,
      y: rect.height ? (event.clientY - rect.top) * (canvas.height / rect.height) : 0
    };
    const natural = ns.toNaturalPoint(
      displayPoint,
      { width: edit.displayWidth, height: edit.displayHeight },
      { width: edit.naturalWidth, height: edit.naturalHeight }
    );
    return {
      x: Math.max(0, Math.min(edit.naturalWidth, natural.x)),
      y: Math.max(0, Math.min(edit.naturalHeight, natural.y))
    };
  }

  ns.handleEditPointerDown = (event) => {
    const edit = ns.state.edit;
    if (!edit?.image) return;
    if (ns.isEditLocked()) return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault?.();
    drawing = true;
    activePointerId = event.pointerId;
    ns.els?.editAnnotationCanvas?.setPointerCapture?.(event.pointerId);
    const point = naturalPointFromEvent(event);
    activeStroke = {
      tool: edit.tool,
      color: edit.color,
      erase:edit.mode==='mask' && edit.maskErase===true,
      width: ns.strokeWidthForTier(edit.widthTier, Math.min(edit.naturalWidth, edit.naturalHeight)),
      points: [point]
    };
    ns.redrawEditAnnotations(activeStroke);
  };
  ns.handleEditPointerMove = (event) => {
    if (!drawing || !activeStroke) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    event.preventDefault?.();
    const point = naturalPointFromEvent(event);
    if (activeStroke.tool === 'brush') activeStroke.points.push(point);
    else activeStroke.points[1] = point;
    ns.redrawEditAnnotations(activeStroke);
  };
  ns.handleEditPointerUp = (event) => {
    if (!drawing || !activeStroke) return;
    if (activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId) return;
    event.preventDefault?.();
    const stroke = activeStroke;
    drawing = false;
    activeStroke = null;
    try { ns.els?.editAnnotationCanvas?.releasePointerCapture?.(activePointerId); } catch {}
    activePointerId = null;
    // 形状类需要至少两个不同的点才算有效标注；单击（无拖拽）的矩形/椭圆丢弃。
    const meaningful = stroke.tool === 'brush'
      ? stroke.points.length >= 1
      : stroke.points.length >= 2 && (stroke.points[0].x !== stroke.points[1].x || stroke.points[0].y !== stroke.points[1].y);
    if (meaningful) ns.editStrokeList().push(stroke);
    ns.redrawEditAnnotations();
    ns.updateEditControls();
    ns.saveWorkspaceDraft?.();
  };

  ns.bindEditCanvasEvents = () => {
    const canvas = ns.els?.editAnnotationCanvas;
    if (!canvas?.addEventListener) return;
    canvas.addEventListener('pointerdown', ns.handleEditPointerDown);
    canvas.addEventListener('pointermove', ns.handleEditPointerMove);
    canvas.addEventListener('pointerup', ns.handleEditPointerUp);
    canvas.addEventListener('pointercancel', ns.handleEditPointerUp);
    canvas.addEventListener('pointerleave', ns.handleEditPointerUp);
  };

  ns.undoEditStroke = () => {
    if(ns.isEditLocked()||!ns.editStrokeList().length)return;
    ns.editStrokeList().pop();
    ns.redrawEditAnnotations();
    ns.updateEditControls();
    ns.saveWorkspaceDraft?.();
  };
  ns.clearEditStrokes = () => {
    if(ns.isEditLocked()||(!ns.editStrokeList().length && !ns.state.edit?.maskImage && !ns.state.edit?.maskSourceUrl && !ns.state.edit?.markupImage && !ns.state.edit?.markupSourceUrl))return;
    ns.editStrokeList().splice(0);
    if(ns.state.edit?.mode==='mask'){ns.state.edit.maskImage=null;ns.state.edit.maskSourceUrl='';}
    if(ns.state.edit?.mode==='markup'){ns.state.edit.markupImage=null;ns.state.edit.markupSourceUrl='';}
    ns.redrawEditAnnotations();
    ns.updateEditControls();
    ns.saveWorkspaceDraft?.();
  };

  ns.exportAnnotationBlob = async () => {
    const edit=ns.state.edit;
    if(!edit?.image||!edit.naturalWidth||!edit.naturalHeight)throw new Error('当前没有可导出的编辑图像。');
    if(edit.naturalWidth*edit.naturalHeight>40000000)throw new Error('底图超过4000万像素，请重新上传缩小后再标注。');
    const canvas=document.createElement('canvas');canvas.width=edit.naturalWidth;canvas.height=edit.naturalHeight;
    try{
      const ctx=canvas.getContext('2d');if(!ctx)throw new Error('浏览器无法导出标注图片。');
      ctx.drawImage(edit.image,0,0,canvas.width,canvas.height);
      for(const stroke of edit.strokes||[])drawStroke(ctx,stroke,1);
      const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('标注图片PNG编码失败。')),'image/png'));
      if(blob.size>10*1024*1024)throw new Error('标注后的PNG超过10MB，请缩小底图后重试；不会静默降低画质。');
      return blob;
    }finally{canvas.width=canvas.height=1;}
  };

  ns.exportMarkupBlobs = async () => {
    const edit = ns.state.edit;
    if (edit?.markupSourceUrl && !edit.markupImage) throw new Error('已保存的原生标注尚未恢复，请重试；不会忽略原图层。');
    if (!edit?.image || (!edit.markupImage && !edit.markupStrokes?.length)) throw new Error('请绘制原生透明标注。');
    if (!edit.naturalWidth || !edit.naturalHeight || edit.naturalWidth * edit.naturalHeight > 16777216) throw new Error('原生标注底图最多 16777216 像素；不会单独缩放图层。');
    const canvas = document.createElement('canvas'); canvas.width = edit.naturalWidth; canvas.height = edit.naturalHeight;
    try {
      const ctx = canvas.getContext('2d');
      const encode = () => new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败。')), 'image/png'));
      ctx.drawImage(edit.image,0,0); const base = await encode();
      ctx.clearRect(0,0,canvas.width,canvas.height);
      if (edit.markupImage) ctx.drawImage(edit.markupImage,0,0);
      for (const stroke of edit.markupStrokes || []) drawStroke(ctx,stroke,1);
      const markup = await encode();
      if (base.size > 10*1024*1024 || markup.size > 10*1024*1024) throw new Error('底图或透明图层超过 10MiB。');
      return {base, markup};
    } finally {canvas.width = canvas.height = 1;}
  };

  ns.exportMaskBlobs = async () => {
    const edit=ns.state.edit;
    if(edit?.maskSourceUrl&&!edit.maskImage)throw new Error('已保存的蒙版尚未恢复，请重试；不会忽略原选区。');
    if(!edit?.image||(!edit.maskImage&&!edit.maskStrokes?.some(s=>!s.erase)))throw new Error('请先涂选要修改的区域。');
    if(edit.naturalWidth*edit.naturalHeight>40000000)throw new Error('底图超过4000万像素，请重新上传，等比缩小后再涂选。');
    const canvas=document.createElement('canvas');canvas.width=edit.naturalWidth;canvas.height=edit.naturalHeight;
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('浏览器无法导出蒙版。');
    const encode=()=>new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG编码失败。')),'image/png'));
    ctx.drawImage(edit.image,0,0);const base=await encode();
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if(edit.maskImage)ctx.drawImage(edit.maskImage,0,0);else{ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);}
    for(const stroke of edit.maskStrokes)drawStroke(ctx,stroke,1,true,true);
    const mask=await encode();canvas.width=canvas.height=1;
    if(base.size>10*1024*1024||mask.size>10*1024*1024)throw new Error('底图或蒙版的PNG超过10MB，请缩小底图后重试；不会静默降低画质。');
    return {base,mask};
  };

  // ---- 合成到离屏 canvas 并导出 dataURL（按目标尺寸重放原图 + 笔画）----
  // 探测浏览器 canvas 能否编码 WebP（Safari 不支持编码，会静默返回 PNG），不行则退 JPEG。
  let lossyExportFormat = '';
  ns.detectLossyExportFormat = () => {
    if (lossyExportFormat) return lossyExportFormat;
    try {
      const probe = document.createElement('canvas');
      probe.width = 2;
      probe.height = 2;
      lossyExportFormat = probe.toDataURL('image/webp').startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
    } catch {
      lossyExportFormat = 'image/jpeg';
    }
    return lossyExportFormat;
  };
  ns.renderCompositeDataUrl = (width, height, format = 'image/png', quality) => {
    const edit = ns.state.edit;
    if (!edit?.image) throw new Error('当前没有可导出的编辑图像。');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 canvas 导出。');
    if (format === 'image/jpeg') {
      // JPEG 无透明通道，缺省会把透明区压成黑色；先铺白底。
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(edit.image, 0, 0, width, height);
    const scale = width / edit.naturalWidth;
    for (const stroke of edit.strokes) drawStroke(ctx, stroke, scale);
    return quality === undefined ? canvas.toDataURL(format) : canvas.toDataURL(format, quality);
  };
})();
