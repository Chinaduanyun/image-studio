(() => {
  const ns = window.ImageGen = window.ImageGen || {};
  ns.image26Models = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'];
  ns.isImage26 = model => ns.image26Models.includes(model);
  ns.image26Fields = ['useResponses', 'complexity', 'frameCount', 'frameDurationMs', 'svgAuthor', 'svgEffort'];
  ns.image26EditorFields = ['editUseResponses', 'editComplexity', 'editOutputFormat'];
  ns.imageCapability = (model, operation = 'generation') => {
    const models = ns.state.publicConfig?.officialImages?.models;
    const entry = Array.isArray(models) ? models.find(item => item.id === model) : models?.[model];
    return entry?.features?.[operation] || { ready: false, reasonCodes: ['feature_not_authorized'] };
  };
  ns.imageOperation = settings => settings.markup_input ? 'markup' : settings.mask_input ? 'mask' : ['gif','svg'].includes(settings.output_format) ? settings.output_format : (settings.image_inputs?.length || settings.image_urls?.length) ? 'edit' : 'generation';
  ns.extendImageSettings = (settings, editor = false) => {
    if (!ns.isImage26(settings.model)) return settings;
    settings.use_responses = ns.els[editor ? 'editUseResponses' : 'useResponses']?.checked === true;
    const value = (key, fallback) => ns.els[key]?.value || fallback;
    settings.complexity = value(editor ? 'editComplexity' : 'complexity', 'low');
    if (editor) settings.output_format = value('editOutputFormat', 'png');
    if (!['jpeg','webp'].includes(settings.output_format)) delete settings.output_compression;
    if (settings.output_format === 'gif') {
      settings.frame_count = Number(value('frameCount', '9'));
      settings.frame_duration_ms = Number(value('frameDurationMs', '200'));
    }
    if (settings.output_format === 'svg' && value('svgAuthor', '') === 'gpt-6.1-terra') settings.svg = { model: 'gpt-6.1-terra', reasoning: { effort: value('svgEffort','none') } };
    return settings;
  };
  ns.validateImage26 = settings => {
    if (!ns.isImage26(settings.model)) return '';
    const format = settings.output_format;
    if (settings.use_responses === true && (settings.markup_input || settings.native_edit_mode === 'markup')) return '原生标注不能使用 Responses API（Luna）；请取消勾选或明确处理标注图层。';
    if (!['low','medium','high','xhigh','max'].includes(settings.quality) || !['low','medium','high'].includes(settings.complexity)) return '请选择有效质量和复杂度。';
    const editor = Boolean(settings.native_edit_mode || settings.mask_input || settings.markup_input);
    if (!['png','jpeg','webp','gif','svg'].includes(format) || !Number.isSafeInteger(settings.n) || settings.n < 1 || settings.n > 4 || (editor && settings.n !== 1)) return '生成张数必须是 1–4 的整数；编辑仅支持 1 张。';
    if (settings.mask_input && settings.markup_input) return '蒙版与原生标注不能同时提交。';
    if (['gif','svg'].includes(format) && (settings.image_urls?.length || settings.image_inputs?.length || settings.mask_input || settings.markup_input)) return 'GIF / SVG 仅支持生成；参考图与编辑内容已保留，请明确移除或改用静态格式。';
    if (['gif','svg'].includes(format) && settings.background && settings.background !== 'auto') return 'GIF / SVG 背景必须为自动；原选择已保留，请在背景选项中明确改为自动。';
    if (settings.background === 'transparent' && !['png','webp'].includes(format)) return '透明背景仅支持 PNG / WebP。';
    if (format === 'gif') {
      const count = settings.frame_count, duration = settings.frame_duration_ms;
      if (!Number.isInteger(count) || count < 2 || count > 16 || !Number.isInteger(duration) || duration < 20 || duration > 2000 || duration % 10) return 'GIF 要求 2–16 帧，每帧 20–2000ms，步长 10ms。';
      const [w,h] = (ns.getPixelSize(settings.size, settings.resolution) || '').split('x').map(Number);
      if (!w || !h || w*h*count > 40*1024*1024) return '此 GIF 帧数与尺寸超过平台总像素限制，请降低尺寸或帧数。';
    }
    if (settings.svg && !(ns.state.publicConfig?.officialImages?.authorSelectionEnabled || ns.state.publicConfig?.officialImages?.runtime?.authorSelectionEnabled || ns.state.publicConfig?.officialImages?.runtime?.svgAuthorSelectionEnabled)) return '服务端未开启 SVG 作者选择，请使用默认策略。';
    if (settings.svg && (settings.svg.model !== 'gpt-6.1-terra' || !['none','low'].includes(settings.svg.reasoning?.effort))) return 'SVG 作者参数无效。';
    const capability = ns.imageCapability(settings.model, ns.imageOperation(settings));
    if (!capability.ready) return `此功能尚未授权或验证：${(capability.reasonCodes || ['not_ready']).join(' / ')}。`;
    return '';
  };
  ns.quoteImage26 = async settings => {
    const error = ns.validateImage26(settings);
    if (error) throw new Error(error);
    const response = await ns.requestJson('/api/image-quotes', {method:'POST', headers:{Accept:'application/json','Content-Type':'application/json'}, body:JSON.stringify(settings)});
    if (!response.ok) throw new Error(ns.getErrorMessage(response, '报价失败；未提交付费任务。'));
    const quote = response.json;
    if (quote?.mode !== 'fixed' || quote.isFixedPrice !== true || !Number.isSafeInteger(quote.totalMicros) || quote.totalMicros <= 0 || typeof quote.pricingVersion !== 'string') throw new Error('服务端固定报价无效；未提交付费任务。');
    if (settings.n > 1 && (quote.requestedCount !== settings.n || !Number.isSafeInteger(quote.unitMicros) || quote.unitMicros <= 0 || quote.unitMicros * settings.n !== quote.totalMicros)) throw new Error('服务端批次报价与张数不一致；未提交付费任务。');
    return quote;
  };
  // Typed media must never become an implicit first-frame raster input.
  ns.isEditableMedia = file => file?.editable !== false && !['gif','svg'].includes(file?.format) && !/\.(gif|svg)(?:[?#]|$)/i.test(file?.url || file?.fileName || file || '');
  ns.mediaPreview = file => file?.previewUrl || (ns.isEditableMedia(file) ? file?.url : '') || '';
})();
