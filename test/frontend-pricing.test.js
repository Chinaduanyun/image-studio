const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { estimateGenerationCostMicros } = require('../lib/pricing');
const { handlePublicConfig } = require('../routes/public-config');

const root = path.join(__dirname, '..');

function responseCapture() {
  return {
    writeHead(statusCode) { this.statusCode = statusCode; },
    end(body) { this.body = body; }
  };
}

function element(value = '') {
  const classes = new Set();
  return {
    value,
    textContent: '',
    disabled: false,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      toggle(name, force) {
        if (force === undefined ? !classes.has(name) : force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); }
    }
  };
}

function createPricingHarness(model = 'gpt-image-2') {
  const res = responseCapture();
  handlePublicConfig({ method: 'GET' }, res);
  const publicConfig = JSON.parse(res.body);
  const ns = {
    state: { publicConfig, session: { user: { balanceMicros: 50000000 } }, isBusy: false },
    constants: { MODEL_NOTES: { 'gpt-image-2': '', 'gpt-image-2-official': '' } },
    els: {
      model: element(model), imageCount: element('1'), aspectRatio: element('1:1'), resolution: element('1k'),
      quality: element('low'), outputFormat: element('png'), outputCompression: element('90'),
      prompt: element('test'), promptStats: element(), advancedSummary: element(), modelNote: element(),
      officialSettings: element(), compressionField: element(), compressionValue: element(),
      priceTotal: element(), priceHelp: element(), priceWarning: element(),
      runBtn: element()
    }
  };
  const context = vm.createContext({ window: { ImageGen: ns }, Object, Number, Math, String });
  vm.runInContext(fs.readFileSync(path.join(root, 'app/pricing.js'), 'utf8'), context, { filename: 'app/pricing.js' });
  return ns;
}

test('live 2.6 config price follows selected quality/size/format and matches no-input server quotes', () => {
  const {quoteDirectImages} = require('../lib/openai-images-pricing');
  const ns = createPricingHarness('gpt-image-2.6-flare');
  ns.isImage26 = model => model.startsWith('gpt-image-2.6-');
  ns.els.frameCount = element('9');
  for (const model of ['gpt-image-2.6-flare','gpt-image-2.6-sunburst'])
    for (const [size, resolutions] of Object.entries(ns.getPricingConfig().sizeResolutionMap))
      for (const [resolution, pixels] of Object.entries(resolutions))
        for (const quality of ['low','medium','high','xhigh','max'])
          for (const output_format of ['png','gif','svg']) {
            const [width,height] = pixels.split('x').map(Number);
            const prompt = '测试 a😀';
            const settings = {model,size,resolution,quality,output_format,prompt};
            const front = ns.estimatePrice(settings);
            const back = quoteDirectImages({model,width,height,resolution,quality,prompt,n:1,complexity:'low',background:'auto',outputFormat:output_format,priceInputs:[],...(output_format==='gif'?{frameCount:9,frameDurationMs:200}:{})});
            if (back.ok) assert.equal(front.totalMicros,back.totalMicros,JSON.stringify(settings));
          }
  const low = ns.estimatePrice({quality:'low'}).totalMicros;
  const high = ns.estimatePrice({quality:'high'}).totalMicros;
  assert.equal(low,400000); assert.ok(high > low);
  assert.equal(ns.estimatePrice({prompt:'a'}).totalMicros,ns.estimatePrice({prompt:'长提示词'.repeat(1000)}).totalMicros);
  assert.equal(ns.estimatePrice({complexity:'low'}).totalMicros,ns.estimatePrice({complexity:'high'}).totalMicros);
  ns.els.resolution.value='4k';ns.updatePriceEstimate();assert.doesNotMatch(ns.els.priceWarning.textContent,/4K 生成更慢/);
});

test('nested info summaries do not inherit disclosure header geometry', () => {
  const css=fs.readFileSync(path.join(root,'workspace.css'),'utf8');
  const base=fs.readFileSync(path.join(root,'styles.css'),'utf8');
  assert.match(css,/\.preview-page \.advanced-settings\.preview-advanced-settings > summary\s*\{/);
  assert.doesNotMatch(css,/\.preview-page \.advanced-settings\.preview-advanced-settings summary\s*\{/);
  assert.doesNotMatch(base,/\.advanced-settings summary\s*\{/);
  assert.match(css,/min-width: 17px; min-height: 17px; flex: 0 0 17px/);
});

test('starting-floor explanation stays in a compact help without hiding real warnings', () => {
  const ns = createPricingHarness('gpt-image-2.6-flare');
  ns.estimatePrice = () => ({ok:true, totalMicros:800000, isStartingFloor:true});
  ns.updatePriceEstimate();
  assert.equal(ns.els.priceHelp.classList.contains('hidden'), false);
  assert.equal(ns.els.priceWarning.textContent, '');
  ns.state.session.user.balanceMicros = 0;
  ns.updatePriceEstimate();
  assert.match(ns.els.priceWarning.textContent, /余额/);
  ns.estimatePrice = () => ({ok:false, error:'unavailable'});
  ns.updatePriceEstimate();
  assert.equal(ns.els.priceHelp.classList.contains('hidden'), true);
  assert.match(ns.els.priceWarning.textContent, /unavailable/);
});

test('frontend estimates match backend model policies and per-image floor', () => {
  const cases = [
    { model: 'gpt-image-2', resolution: '1k', n: 1 },
    { model: 'gpt-image-2', resolution: '2k', n: 1 },
    { model: 'gpt-image-2', resolution: '4k', n: 1 },
    { model: 'gpt-image-2-official', size: '1:1', resolution: '4k', quality: 'high', n: 4 },
    { model: 'gpt-image-2-official', size: '3:1', resolution: '1k', quality: 'low', n: 4 }
  ];

  for (const settings of cases) {
    const ns = createPricingHarness(settings.model);
    // Historical snapshots stay price-readable; new retired-model work is blocked.
    if (settings.model === 'gpt-image-2-official') ns.isWorkspaceReadOnly = () => true;
    ns.els.aspectRatio.value = settings.size || '1:1';
    ns.els.resolution.value = settings.resolution;
    ns.els.quality.value = settings.quality || 'low';
    ns.els.imageCount.value = String(settings.n);
    const frontend = ns.estimatePrice();
    const backend = estimateGenerationCostMicros(settings);
    assert.equal(frontend.ok, true, JSON.stringify(settings));
    assert.equal(frontend.unitMicros, backend.unitMicros, JSON.stringify(settings));
    assert.equal(frontend.totalMicros, backend.totalMicros, JSON.stringify(settings));
    assert.equal(frontend.totalMultiplier, backend.totalMultiplier, JSON.stringify(settings));
    assert.equal(frontend.minimumPerImageMicros, backend.minimumPerImageMicros, JSON.stringify(settings));
  }
});

test('direct fixed quote frontend matches backend across both models and all supported quality sizes',()=>{
  const direct=require('../lib/openai-images-pricing');
  for(const model of ['gpt-image-2.5-flare','gpt-image-2.5-sunburst']) {
    const ns=createPricingHarness(model);ns.state.publicConfig.officialImages.ready=true;
    for(const [size,resolutions] of Object.entries(ns.state.publicConfig.pricing.sizeResolutionMap))for(const [resolution,dimensions]of Object.entries(resolutions))for(const quality of ['low','medium','high']) {
      const [width,height]=dimensions.split('x').map(Number),front=ns.estimatePrice({model,size,resolution,quality,n:1});const back=direct.quoteDirectImages({model,width,height,resolution,quality,n:1});assert.equal(front.ok,back.ok);assert.equal(front.totalMicros,back.totalMicros,JSON.stringify({model,size,resolution,quality}));
    }
  }
});

test('retired draft or copied historical model cannot submit until explicitly reselected', () => {
  const ns=createPricingHarness('gpt-image-2-official');
  assert.equal(ns.estimatePrice().ok,false);ns.updatePriceEstimate();
  assert.equal(ns.els.runBtn.disabled,true);assert.match(ns.els.priceWarning.textContent,/明确选择/);
  ns.els.model.value='gpt-image-2';assert.equal(ns.estimatePrice().ok,true);
});

test('adaptive display changes precision without changing micros', () => {
  const ns = createPricingHarness();
  assert.equal(ns.formatAdaptiveMicros(300000), '¥0.300');
  assert.equal(ns.formatAdaptiveMicros(306000), '¥0.306');
  // 向零截断而非四舍五入：5978280 -> ¥5.97（旧四舍五入版本为 ¥5.98），避免显示虚高。
  assert.equal(ns.formatAdaptiveMicros(5978280), '¥5.97');
  assert.equal(ns.estimatePrice().totalMicros, 306000);
});

test('adaptive display truncates toward zero instead of rounding up', () => {
  const ns = createPricingHarness();
  // ≥¥1 保留 2 位、截断
  assert.equal(ns.formatAdaptiveMicros(1999999), '¥1.99');
  assert.equal(ns.formatAdaptiveMicros(2000000), '¥2.00');
  assert.equal(ns.formatAdaptiveMicros(1000000), '¥1.00');
  // <¥1 保留 3 位、截断（不进位到 0.307）
  assert.equal(ns.formatAdaptiveMicros(306999), '¥0.306');
  assert.equal(ns.formatAdaptiveMicros(999999), '¥0.999');
  assert.equal(ns.formatAdaptiveMicros(0), '¥0.000');
  // 负数向零截断（余额调整为负时不夸大绝对值）
  assert.equal(ns.formatAdaptiveMicros(-1999999), '¥-1.99');
  assert.equal(ns.formatAdaptiveMicros(-500000), '¥-0.500');
});

test('missing selected model profile disables generation and reports configuration error', () => {
  const ns = createPricingHarness();
  delete ns.state.publicConfig.pricing.modelProfiles['gpt-image-2'];
  const estimate = ns.estimatePrice();
  assert.equal(estimate.ok, false);
  ns.updatePriceEstimate();
  assert.equal(ns.els.runBtn.disabled, true);
  assert.match(ns.els.priceWarning.textContent, /价格配置异常/);
});

test('removed price breakdown DOM and styles do not remain referenced', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const dom = fs.readFileSync(path.join(root, 'app/dom.js'), 'utf8');
  const pricing = fs.readFileSync(path.join(root, 'app/pricing.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  for (const removed of ['priceUnitText', 'priceCountText', 'priceBillingText']) {
    assert.equal(html.includes(removed), false, removed);
    assert.equal(dom.includes(removed), false, removed);
    assert.equal(pricing.includes(removed), false, removed);
  }
  assert.equal(html.includes('price-breakdown'), false);
  assert.equal(styles.includes('.price-breakdown'), false);
});

function createRerunHarness(script, estimate) {
  const confirmations = [];
  const statuses = [];
  let runCount = 0;
  const ns = {
    state: {
      result: { prompt: 'test', settings: { model: 'gpt-image-2', resolution: '1k' } },
      myLogs: [{ id: 'log-1', type: 'generation', prompt: 'test', model: 'gpt-image-2', settings: { resolution: '1k' } }],
      historySearch: '',
      historyFilter: 'all'
    },
    els: {
      prompt: { value: '', focus() {} }, model: element(), aspectRatio: element(), resolution: element(), imageCount: element(),
      quality: element(), outputFormat: element(), outputCompression: element(), background: element('transparent'), myLogsList: element()
    },
    setSelectValue(select, value) { if (value !== undefined) select.value = String(value); },
    updatePromptStats() {},
    updateModelUi() {},
    estimatePrice() { return estimate; },
    formatMicros(micros) { return `micros:${micros}`; },
    escapeHtml(value) { return String(value ?? ''); },
    isSafeLinkUrl(url) { const t = String(url ?? '').trim(); return t ? ((t.startsWith('/') && !t.startsWith('//')) || /^https?:/i.test(t)) : false; },
    formatDate() { return date; },
    setStatus(message, type) { statuses.push({ message, type }); },
    hasPendingGeneration() { return false; },
    isAccountContextCurrent() { return true; },
    async handleRun() { runCount += 1; }
  };
  const context = vm.createContext({
    window: {
      ImageGen: ns,
      confirm(message) {
        confirmations.push(message);
        return true;
      }
    },
    document: { createElement() { return {}; } },
    navigator: { clipboard: { async writeText() {} } },
    JSON,
    String,
    Array
  });
  vm.runInContext(fs.readFileSync(path.join(root, script), 'utf8'), context, { filename: script });
  return { ns, confirmations, statuses, getRunCount: () => runCount };
}

test('history and result reuse restore explicit background and default older records to auto', async () => {
  const h=createRerunHarness('app/history.js',{ok:true});
  h.ns.state.myLogs[0].settings.background='opaque';
  const event={target:{closest:()=>({dataset:{logId:'log-1',historyAction:'reuse'}})}};
  await h.ns.handleHistoryClick(event);assert.equal(h.ns.els.background.value,'opaque');
  delete h.ns.state.myLogs[0].settings.background;await h.ns.handleHistoryClick(event);assert.equal(h.ns.els.background.value,'auto');
  const r=createRerunHarness('app/results.js',{ok:true});
  r.ns.applyResultToForm({settings:{background:'opaque'}});assert.equal(r.ns.els.background.value,'opaque');
  r.ns.applyResultToForm({settings:{}});assert.equal(r.ns.els.background.value,'auto');
});

test('account reset clears prior account background selection',()=>{
  const ns={state:{accountEpoch:0},els:{background:element('transparent')}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'app/auth.js'),'utf8'),{window:{ImageGen:ns}});
  ns.resetAccountRuntime();assert.equal(ns.els.background.value,'auto');
});

test('result rerun confirms exact micros and blocks unavailable pricing', async () => {
  const available = createRerunHarness('app/results.js', { ok: true, totalMicros: 5978280 });
  await available.ns.regenerateCurrentResult();
  assert.equal(available.confirmations.length, 1);
  assert.match(available.confirmations[0], /micros:5978280/);
  assert.equal(available.getRunCount(), 1);

  const unavailable = createRerunHarness('app/results.js', { ok: false, error: 'missing profile' });
  await unavailable.ns.regenerateCurrentResult();
  assert.equal(unavailable.confirmations.length, 0);
  assert.equal(unavailable.getRunCount(), 0);
  assert.deepEqual(unavailable.statuses.at(-1), { message: '无法再次生成：missing profile', type: 'error' });
});

test('history rerun delegates to the shared generation confirmation and blocks unavailable pricing', async () => {
  const event = { target: { closest: () => ({ dataset: { logId: 'log-1', historyAction: 'regenerate' } }) } };
  const available = createRerunHarness('app/history.js', { ok: true, totalMicros: 1200000 });
  await available.ns.handleHistoryClick(event);
  assert.equal(available.confirmations.length, 0);
  assert.equal(available.getRunCount(), 1);

  const unavailable = createRerunHarness('app/history.js', { ok: false, error: 'invalid profile' });
  await unavailable.ns.handleHistoryClick(event);
  assert.equal(unavailable.confirmations.length, 0);
  assert.equal(unavailable.getRunCount(), 0);
  assert.deepEqual(unavailable.statuses.at(-1), { message: '无法再次生成：invalid profile', type: 'error' });
});

test('history cost text shows actual cost only for settled valid micros', () => {
  const { ns } = createRerunHarness('app/history.js', { ok: true, totalMicros: 1200000 });
  const base = { estimatedCostMicros: 100, chargedMicros: 90 };

  assert.equal(ns.costText({ ...base, settled: false, actualCostMicros: 80 }), '预估 micros:100 / 预扣/扣费 micros:90');
  assert.equal(ns.costText({ ...base, settled: true, actualCostMicros: 80 }), '预估 micros:100 / 预扣/扣费 micros:90 / 最终实际 micros:80');
  assert.equal(ns.costText({ ...base, settled: true, actualCostMicros: -1 }), '预估 micros:100 / 预扣/扣费 micros:90');
  assert.equal(ns.costText({ ...base, settled: true, actualCostMicros: Number.MAX_SAFE_INTEGER + 1 }), '预估 micros:100 / 预扣/扣费 micros:90');
});

test('handleRun fails closed before submission when pricing is unavailable', async () => {
  const statuses = [];
  const steps = [];
  let submitCount = 0;
  let priceUpdateCount = 0;
  const ns = {
    state: { session: { token: 'token' }, currentGenerationStep: '', referenceImages: [] },
    generationStepOrder: ['validate', 'submit'],
    els: {
      generationSteps: { querySelectorAll: () => [] },
      prompt: { value: 'test', focus() {} },
      imageCount: { value: '1', focus() {} }
    },
    estimatePrice: () => ({ ok: false, error: 'missing profile' }),
    updatePriceEstimate() { priceUpdateCount += 1; },
    setStatus(message, type) { statuses.push({ message, type }); },
    async submitGeneration() { submitCount += 1; }
  };
  const context = vm.createContext({ window: { ImageGen: ns }, Math, Number, String, Array, Date, AbortController });
  vm.runInContext(fs.readFileSync(path.join(root, 'app/generation.js'), 'utf8'), context, { filename: 'app/generation.js' });
  const originalSetGenerationStep = ns.setGenerationStep;
  ns.setGenerationStep = (step, type) => {
    steps.push({ step, type });
    originalSetGenerationStep(step, type);
  };
  await ns.handleRun();
  assert.equal(submitCount, 0);
  assert.equal(priceUpdateCount, 1);
  assert.deepEqual(statuses.at(-1), { message: '无法生成：missing profile', type: 'error' });
  assert.deepEqual(steps.at(-1), { step: 'validate', type: 'error' });
});



test('history renders admin-refunded closed submissions as a terminal refunded failure', () => {
  const { ns } = createRerunHarness('app/history.js', { ok: true, totalMicros: 1200000 });
  const status = ns.classifyLogStatus('submission_refunded_closed');
  assert.equal(status.label, '提交未确认，已退款并关闭');
  assert.equal(status.className, 'error');
  assert.equal(status.group, 'failed');
  ns.escapeHtml = (value) => String(value ?? '');
  ns.formatDate = () => 'date';

  ns.renderMyLogs([{

    id: 'refunded_closed', type: 'generation', status: 'submission_refunded_closed', settled: true,
    model: 'gpt-image-2', settings: { n: 1 }, estimatedCostMicros: 300000, chargedMicros: 0, actualCostMicros: 0
  }]);
  assert.match(ns.els.myLogsList.innerHTML, /提交未确认，已退款并关闭/);

  assert.match(ns.els.myLogsList.innerHTML, /删除图片/);
});



test('delayed history regeneration runs only while its applied draft revision remains current', async () => {
  const event = { target: { closest: () => ({ dataset: { logId: 'log-1', historyAction: 'regenerate' } }) } };
  for (const changed of [false, true]) {
    const { ns, getRunCount } = createRerunHarness('app/history.js', { ok: true, totalMicros: 1200000 });
    let revision = 0, finish;
    ns.getWorkspaceDraftRevision = () => revision;
    ns.saveWorkspaceDraft = () => { revision++; return new Promise(resolve => { finish = resolve; }); };
    const pending = ns.handleHistoryClick(event);
    if (changed) { revision++; ns.els.prompt.value = 'superseding draft'; }
    finish(); await pending;
    assert.equal(getRunCount(), changed ? 0 : 1);
    assert.equal(ns.els.prompt.value, changed ? 'superseding draft' : 'test');
  }
});

test('history reuse and regeneration handle rejected saves without losing the applied form', async () => {
  for (const action of ['reuse', 'regenerate']) {
    const { ns, getRunCount } = createRerunHarness('app/history.js', { ok: true, totalMicros: 1200000 });
    ns.saveWorkspaceDraft = () => Promise.reject(new Error('storage unavailable'));
    const event = { target: { closest: () => ({ dataset: { logId: 'log-1', historyAction: action } }) } };
    await assert.doesNotReject(() => ns.handleHistoryClick(event));
    assert.equal(ns.els.prompt.value, 'test'); assert.equal(getRunCount(), 0);
    ns.saveWorkspaceDraft = () => Promise.resolve();
    await ns.handleHistoryClick(event);
    assert.equal(getRunCount(), action === 'regenerate' ? 1 : 0);
  }
});
