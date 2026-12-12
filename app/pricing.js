(() => {
  const ns = window.ImageGen = window.ImageGen || {};

  ns.updatePromptStats = () => {
    ns.els.promptStats.textContent = `${ns.els.prompt.value.trim().length} 字`;
  };

  ns.isDirectModel = (model = ns.els.model.value) => ['gpt-image-2.5-flare','gpt-image-2.5-sunburst','gpt-image-2.6-flare','gpt-image-2.6-sunburst'].includes(model);
  ns.isOfficialModel = () => ns.els.model.value === 'gpt-image-2-official' || ns.isDirectModel();
  ns.isQuickBatchEnabled = () => ns.state.publicConfig?.features?.quickBatchEnabled === true;
  ns.getImageCount = () => {
    const count = Math.max(1, Math.min(4, Number(ns.els.imageCount?.value) || 1));
    return ns.isOfficialModel() || ns.isQuickBatchEnabled() || ns.isWorkspaceReadOnly?.() ? count : 1;
  };
  ns.getPricingConfig = () => ns.state.publicConfig?.pricing || {};
  ns.getPixelSize = (size = ns.els.aspectRatio.value, resolution = ns.els.resolution.value) =>
    ns.getPricingConfig().sizeResolutionMap?.[size]?.[resolution] || '';
  ns.normalizePricingModel = (model) => model === 'gpt-image-2-ext' ? 'gpt-image-2' : String(model || '').trim();
  ns.getPricingProfile = (selectedModel = ns.els.model.value) => {
    const model = ns.normalizePricingModel(selectedModel);
    const profile = ns.getPricingConfig().modelProfiles?.[model];
    if (!profile) return null;
    const totalMultiplier = Number(profile.totalMultiplier);
    const minimumPerImageMicros = Number(profile.minimumPerImageMicros);
    if (!Number.isFinite(totalMultiplier) || totalMultiplier <= 0 || !Number.isSafeInteger(minimumPerImageMicros) || minimumPerImageMicros <= 0) return null;
    const byResolution = profile.minimumPerImageMicrosByResolution;
    return {
      model,
      totalMultiplier,
      minimumPerImageMicros,
      minimumPerImageMicrosByResolution: byResolution && typeof byResolution === 'object' ? byResolution : undefined
    };
  };
  ns.maxPriceValue = (map) => {
    const values = Object.values(map || {}).flatMap((value) => typeof value === 'object' && value ? Object.values(value) : [value]).map(Number).filter(Number.isFinite);
    return values.length ? Math.max(...values) : 0;
  };
  ns.formatAdaptiveMicros = (micros) => {
    const value = Number(micros) || 0;
    const microsPerUnit = Number(ns.getPricingConfig().microsPerUnit) || 1000000;
    // <¥1 显示 3 位、≥¥1 显示 2 位；向零截断而非四舍五入，避免余额/费用显示虚高
    // （如 1999999 micros 显示 ¥1.99 而非 ¥2.00）。用整数运算避免浮点误差。
    const precision = Math.abs(value) < microsPerUnit ? 3 : 2;
    const scale = 10 ** precision;
    const sign = value < 0 ? '-' : '';
    const absValue = Math.abs(value);
    const integerPart = Math.floor(absValue / microsPerUnit);
    const remainderMicros = absValue - integerPart * microsPerUnit;
    const fraction = Math.floor((remainderMicros * scale) / microsPerUnit);
    return `¥${sign}${integerPart}.${String(fraction).padStart(precision, '0')}`;
  };
  ns.formatMicros = ns.formatAdaptiveMicros;
  ns.formatConfigPrice = micros => `¥${(Number(micros) / 1000000).toFixed(2)}`;

  // overrides 允许调用方（如编辑 Tab）用自己的参数计价而不读全局控件：{ model, quality, size, resolution, n }。
  ns.estimatePrice = (overrides = {}) => {
    const pricing = ns.getPricingConfig();
    const model = overrides.model ?? ns.els.model.value;
    if (ns.isImage26?.(model)) {
      const n = overrides.n ?? (overrides.editor === true ? 1 : ns.getImageCount());
      if (!Number.isSafeInteger(n) || n < 1 || n > 4 || (overrides.editor === true && n !== 1)) return {ok:false,error:'生成张数必须是 1–4 的整数；编辑仅支持 1 张。'};
      const resolution = overrides.resolution ?? ns.els.resolution.value;
      const format = overrides.output_format ?? ns.els.outputFormat.value;
      const policy = pricing.directFixedV2;
      const quality = overrides.quality ?? ns.els.quality.value;
      const size = overrides.size ?? ns.els.aspectRatio.value;
      const [width, height] = ns.getPixelSize(size, resolution).split('x').map(Number);
      const grid = {low:16,medium:24,high:48,xhigh:64,max:96}[quality];
      if (!policy || !grid || !width || !height) return {ok:false,error:'当前参数没有有效价格配置。'};
      const ratio = grid * Math.min(width,height) / Math.max(width,height);
      const whole = Math.floor(ratio);
      const short = ratio - whole === 0.5 ? whole + whole % 2 : Math.round(ratio);
      const base = Math.ceil(grid * short * (2000000 + width * height) / 4000000);
      const tokens = Math.floor((base * ({low:42,medium:33}[quality] || 10) + 5) / 10);
      const frames = Number(overrides.frame_count ?? ns.els.frameCount?.value ?? 9);
      if (format === 'gif' && (!Number.isInteger(frames) || frames < 2 || frames > 16)) return {ok:false,error:'请选择有效的 GIF 帧数。'};
      const output = format === 'gif' ? Math.ceil(tokens * 30 * frames * policy.gifMultiplier) : tokens * 30;
      const prompt = String(overrides.prompt ?? ns.els.prompt?.value ?? '').trim();
      const promptBytes = Array.from(prompt).reduce((sum, char) => sum + (char.codePointAt(0) <= 0x7f ? 1 : char.codePointAt(0) <= 0x7ff ? 2 : char.codePointAt(0) <= 0xffff ? 3 : 4), 0);
      const v5 = ['openai-direct-fixed-format-v5','openai-direct-fixed-format-v6'].includes(policy.version);
      const v4 = v5 || policy.version === 'openai-direct-fixed-format-v4';
      const editor = overrides.editor === true;
      const edit = ns.state.edit;
      const originals = overrides.pricingInputs ?? (editor
        ? [{width:edit?.naturalWidth,height:edit?.naturalHeight}, ...(edit?.referenceImages || [])]
        : (ns.state.referenceImages || []));
      const inputs = [...originals];
      if (editor && ['mask','markup'].includes(edit?.mode)) inputs.push({width:edit.naturalWidth,height:edit.naturalHeight});
      let pendingInputEstimate = false, inputReserve = 0;
      if (v4) for (const input of inputs) {
        const w = Number(input.width || input.naturalWidth), h = Number(input.height || input.naturalHeight);
        if (!(w > 0 && h > 0)) { pendingInputEstimate = true; continue; }
        const scale = Math.min(1, (policy.inputMaxEdge || 2048) / Math.max(w,h));
        const tileSize = policy.inputTileSize || 512;
        const tiles = Math.ceil(Math.ceil(w*scale)/tileSize)*Math.ceil(Math.ceil(h*scale)/tileSize);
        inputReserve += (policy.inputBaseTokens + policy.inputTokensPerTile*tiles)*policy.inputUsdMicrosPerToken;
      }
      const useResponses = overrides.use_responses ?? (ns.els[editor ? 'editUseResponses' : 'useResponses']?.checked === true);
      const outer = v5 ? (useResponses ? Math.ceil(((policy.responsesInputTokens + originals.length*policy.responsesOriginalInputTokens)*policy.responsesInputUsdMicrosPerMillion + policy.responsesOutputTokens*policy.responsesOutputUsdMicrosPerMillion)/1000000) : 0)
        : v4 ? (useResponses ? policy.responsesBaseUsdMicros + Math.ceil(promptBytes / policy.responsesPromptBytesPerUsdMicro) + originals.length*policy.responsesInputUsdMicrosPerFile : 0)
        : overrides.protocol === 'images-edits' ? 0 : ['gif','svg'].includes(format) ? policy.outerUsdMicros : (policy.staticOuterUsdMicros ?? policy.outerUsdMicros);
      const svgEffort = overrides.svg?.reasoning?.effort ?? (overrides.svg === undefined ? (ns.els.svgAuthor?.value ? ns.els.svgEffort?.value : 'none') : 'none');
      const author = format === 'svg' ? policy.svgAuthorUsdMicros + (v5 && svgEffort === 'low' ? policy.svgAuthorReasoningLowTokens*policy.svgAuthorOutputUsdMicrosPerToken : 0) : 0;
      const reserve = output + (v5 ? policy.promptUsdMicros : promptBytes * policy.promptUsdMicrosPerByte) + policy.requestUsdMicros + outer + inputReserve + author;
      const floor = policy.floors[format] ?? policy.floors[resolution];
      const unitMicros = Math.ceil(Math.max(floor, reserve * policy.fx / (1 - policy.margin)) / 10000) * 10000;
      const totalMicros = unitMicros * n;
      if (!Number.isSafeInteger(totalMicros) || totalMicros <= 0) return {ok:false,error:'当前参数没有有效报价。'};
      return {ok:true,model,totalMicros,unitMicros,n,pendingInputEstimate,inputReserve,outerReserve:outer,isConfigPrice:v5,isStartingFloor:!v4 || (!v5 && pendingInputEstimate),isFixedPrice:v5 && !pendingInputEstimate,detail:pendingInputEstimate ? (v5 ? '读取图片后显示价格' : '输入尺寸待确认，预估不完整；以服务端固定报价为准') : (v5 ? '' : '固定销售策略预估（非官方 tokenizer）；含输入与所选 Luna 预留，实际上游费用可能变化；以服务端固定报价为准')};
    }
    if (ns.isDirectModel(model)) {
      if (!ns.state.publicConfig?.officialImages?.ready) return {ok:false,unavailable:true,error:'官方后台异步通道待完成访问验证，暂不可用。'};
      const policy=pricing.directFixed,quality=overrides.quality ?? ns.els.quality.value;
      const resolution=overrides.resolution ?? ns.els.resolution.value,size=overrides.size ?? ns.els.aspectRatio.value;
      const n=overrides.n ?? ns.getImageCount();
      const pixels=ns.getPixelSize(size,resolution).split('x').map(Number),[width,height]=pixels;
      const grid=policy?.grid?.[quality],coefficient=policy?.qualityCoefficients?.[quality],floor=policy?.floors?.[resolution];
      if(n!==1 || !grid || !coefficient || !floor || !width || !height) return {ok:false,error:'官方异步当前每次1张，请选择支持的质量与尺寸。'};
      const ratio=grid*Math.min(width,height)/Math.max(width,height),integer=Math.floor(ratio),fraction=ratio-integer;
      const short=fraction===0.5 ? integer+(integer%2) : Math.round(ratio);
      const tokens=Math.ceil(grid*short*(2000000+width*height)/4000000);
      const convertedUnitMicros=Math.round(tokens*policy.outputUsdMicrosPerToken*coefficient);
      const totalMicros=Math.max(convertedUnitMicros,floor);
      if(!Number.isSafeInteger(totalMicros))return {ok:false,error:'官方报价无效。'};
      return {ok:true,model,totalMicros,unitMicros:totalMicros,minimumPerImageMicros:floor,totalMultiplier:coefficient,convertedUnitMicros,pixelSize:`${width}x${height}`,isFixedPrice:true,isMaximum:false,detail:`${width}×${height} · ${quality} · 1张 · 一口价`};
    }
    if (model === 'gpt-image-2-official' && !ns.isWorkspaceReadOnly?.()) return {ok:false,unavailable:true,error:'旧模型仅供查看历史记录，请明确选择当前模型后再生成。'};
    const profile = ns.getPricingProfile(model);
    if (!profile) return { ok: false, error: `模型 ${model || '未知'} 缺少有效计价策略，暂时无法生成。` };

    const official = profile.model === 'gpt-image-2-official';
    const quality = overrides.quality ?? ns.els.quality.value;
    const size = overrides.size ?? ns.els.aspectRatio.value;
    const resolution = overrides.resolution ?? ns.els.resolution.value;
    const n = overrides.n ?? ns.getImageCount();
    const priceMap = official ? pricing.officialPriceMap : pricing.simplePriceMap;
    const pixelSize = official ? ns.getPixelSize(size, resolution) : '';
    const exact = official ? priceMap?.[pixelSize]?.[quality] : priceMap?.[resolution];
    const fallback = ns.maxPriceValue(priceMap);
    const providerUnitUsd = Number(exact ?? fallback);
    const microsPerUnit = Number(pricing.microsPerUnit) || 1000000;
    const convertedUnitMicros = Math.round(providerUnitUsd * profile.totalMultiplier * microsPerUnit);
    // 单张下限与后端同口径：优先按清晰度取阶梯下限（官方渠道），否则用平价下限。
    const minimumPerImageMicros = profile.minimumPerImageMicrosByResolution?.[resolution] ?? profile.minimumPerImageMicros;
    const unitMicros = Math.max(convertedUnitMicros, minimumPerImageMicros);
    const totalMicros = unitMicros * n;
    const isMaximum = exact === undefined;
    if (![convertedUnitMicros, unitMicros, totalMicros].every(Number.isSafeInteger)) {
      return { ok: false, error: '计价结果超出安全整数范围，暂时无法生成。' };
    }
    return {
      ok: true,
      model: profile.model,
      totalMultiplier: profile.totalMultiplier,
      minimumPerImageMicros,
      convertedUnitMicros,
      unitMicros,
      totalMicros,
      pixelSize,
      precise: !isMaximum,
      isMaximum,
      detail: official
        ? `${isMaximum ? (pixelSize || size) : pixelSize} · ${quality} · ${n} 张`
        : `快速低价版 · ${isMaximum ? '最高预扣' : resolution} · ${n} 张`
    };
  };

  ns.updateAdvancedSummary = () => {
    if (!ns.els.advancedSummary) return;
    const modelText = ns.isDirectModel() ? ns.els.model.value.replace('gpt-image-2.5-','') : ns.isOfficialModel() ? '旧版官方渠道' : '快速低价版';
    const parts = [modelText, ns.els.aspectRatio.value, ns.els.resolution.value, `${ns.getImageCount()} 张`];
    if (ns.isOfficialModel()) parts.splice(3, 0, ns.els.quality.value, ns.els.outputFormat.value);
    ns.els.advancedSummary.textContent = parts.filter(Boolean).join(' · ');
  };

  ns.updatePriceEstimate = () => {
    const estimate = ns.estimatePrice();
    const warnings = [];
    ns.els.priceHelp?.classList.toggle('hidden', !estimate.ok || !(estimate.isStartingFloor || ns.isImage26?.(ns.els.model.value)));
    if (estimate.pendingInputEstimate) warnings.push(estimate.isConfigPrice ? '读取图片后显示价格。' : '部分输入尺寸尚未确认，当前预估不完整；以提交前固定报价为准。');

    if (!estimate.ok) {
      ns.els.priceTotal.textContent = '--';
      ns.els.priceWarning.textContent = estimate.unavailable ? estimate.error : `价格配置异常：${estimate.error}`;
      ns.els.priceWarning.classList.remove('hidden');
      ns.els.runBtn.disabled = true;
      ns.updateAdvancedSummary();
      ns.applyWorkspaceLocks?.();
      return;
    }

    if (ns.isImage26?.(ns.els.model.value)) warnings.push(estimate.detail);
    const n = ns.getImageCount();
    ns.els.runBtn.disabled = ns.state.isBusy;
    if (estimate.isConfigPrice) {
      ns.els.priceTotal.textContent = estimate.pendingInputEstimate ? '--' : ns.formatConfigPrice(estimate.totalMicros);
    } else if (estimate.isMaximum) {
      ns.els.priceTotal.textContent = `最高 ${ns.formatMicros(estimate.totalMicros)}`;
      warnings.push(`本次任务最高可达 ${ns.formatMicros(estimate.totalMicros)}。`);
    } else {
      ns.els.priceTotal.textContent = `${ns.formatMicros(estimate.totalMicros)}${estimate.isStartingFloor ? ' 起' : ''}`;
    }

    const balanceMicros = ns.state.session?.user?.balanceMicros;
    if (balanceMicros !== undefined && balanceMicros !== null && Number(balanceMicros) < estimate.totalMicros) {
      warnings.push('当前余额可能不足，请联系管理员充值。');
    }

    if (ns.isOfficialModel() && ns.els.quality.value === 'high') warnings.push('当前为高清 high，价格明显高于 low。建议先用 low 试图。');
    if (n > 1 && ns.isOfficialModel() && !ns.isImage26?.(ns.els.model.value)) warnings.push(`官方模式将一次生成 ${n} 张，费用按张数累加。`);
    if (n > 1 && !ns.isOfficialModel()) warnings.push(`${n} 张会拆成 ${n} 个单图任务同时提交；每个子任务最低收费 ${ns.formatMicros(estimate.minimumPerImageMicros)}。`);

    ns.els.priceWarning.textContent = warnings.join(' ');
    ns.els.priceWarning.classList.toggle('hidden', !warnings.length);
    ns.updateAdvancedSummary();
    ns.applyWorkspaceLocks?.();
  };

  ns.updateModelUi = () => {
    const official = ns.isOfficialModel();
    const quickBatchEnabled = ns.isQuickBatchEnabled();
    if (!official && !quickBatchEnabled && !ns.isWorkspaceReadOnly?.()) ns.els.imageCount.value = '1';
    ns.els.imageCount.disabled = ns.state.isBusy || (!official && !quickBatchEnabled);
    const direct = ns.isDirectModel();
    if (ns.els.backgroundField) ns.els.backgroundField.classList.toggle('hidden', !direct || (!['png','webp'].includes(ns.els.outputFormat.value) && ns.els.background.value === 'auto'));
    // Keep incompatible selections intact; validation asks the user to resolve them.
    const image26 = ns.isImage26?.(ns.els.model.value);
    for (const option of ns.els.outputFormat.options || []) {
      if (['gif', 'svg'].includes(option.value)) option.disabled = !image26;
    }
    for (const option of ns.els.quality.options || []) {
      if (['xhigh', 'max'].includes(option.value)) option.disabled = !image26;
    }
    if (typeof document !== 'undefined') {
      const show = (id, visible) => document.getElementById(id)?.classList.toggle('hidden', !visible);
      show('imageComplexityField', image26);
      show('responsesSettingsField', image26);
      show('gifSettingsField', image26 && ns.els.outputFormat.value === 'gif');
      show('svgSettingsField', image26 && ns.els.outputFormat.value === 'svg');
      const note = document.getElementById('gifDurationNote');
      if (note) {
        const frames = Number(ns.els.frameCount?.value), duration = Number(ns.els.frameDurationMs?.value);
        note.textContent = `${frames} 帧 × ${duration} ms ≈ ${Number((frames * duration / 1000).toFixed(2))} 秒。仅支持生成，总像素不超过 40Mi。`;
      }
    }
    if (ns.els.svgAuthor) {
      const enabled = Boolean(ns.state.publicConfig?.officialImages?.authorSelectionEnabled);
      for (const option of ns.els.svgAuthor.options || []) if (option.value) option.disabled = !enabled;
    }
    // Model differences live in the title's compact help popover, not an
    // implementation/billing note below the selector. Unavailability stays in pricing.
    ns.els.modelNote.textContent = '';
    ns.els.modelNote.classList.add('hidden');
    ns.els.officialSettings.classList.toggle('hidden', !official);
    if (ns.els.officialSettings.closest?.('#studioPro')) ns.els.officialSettings.closest('#studioPro').hidden = !official;
    ns.els.compressionField.classList.toggle('hidden', !official || !['jpeg', 'webp'].includes(ns.els.outputFormat.value));
    ns.els.compressionValue.textContent = ns.els.outputCompression.value;
    ns.updatePriceEstimate();
    // 计价配置载入或模型/质量变化后，编辑 Tab 的参数说明行同步刷新（脚本载入顺序无关）。
    ns.updateEditParamsNote?.();
    if (typeof document !== 'undefined') for (const id of ['editComplexity','editOutputFormat']) {
      const control = document.getElementById(id);
      control?.parentElement?.classList.toggle('hidden', !image26);
    }
    if (typeof document !== 'undefined') document.getElementById('editUseResponses')?.closest('.preview-model-field')?.classList.toggle('hidden', !image26);
    ns.syncMobileLayout?.();
  };
})();
