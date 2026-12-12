const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = file => fs.readFileSync(require.resolve('../app/' + file), 'utf8');

test('workspace hydrates both retained auxiliaries even when the saved mode is annotation', async () => {
  const text = source('workspace.js');
  const code = text.slice(text.indexOf('  async function restoreDraft('), text.indexOf('  const capsule'));
  const draft = { fields: {}, references: [], edit: { sourceUrl: 'data:image/png;base64,eA==', mode: 'annotation', maskSourceUrl: '/api/stored-images/mask.png', markupSourceUrl: '/api/stored-images/markup.png', strokes: [], referenceImages: [] } };
  const ns = { state: {}, els: { prompt: {} }, updatePendingUi() {}, resetResult() {}, resetEditState() {}, renderEditor() {}, redrawEditAnnotations() {}, updatePromptStats() {}, updateModelUi() {}, renderReferences() {} };
  class Image { constructor() { this.naturalWidth = 32; this.naturalHeight = 32; } set src(value) { this.value = value; queueMicrotask(() => this.onload()); } }
  const reads = [];
  const context = { ns, draft, fields: [], hydrating: null, selected: '', revision: 0, draftHydrationError: null, context: () => ({}), current: () => true, structuredClone, Image, render() {}, persist: async () => {}, fetchInput: async file => { reads.push(file.role); return { value: file.url }; } };
  vm.runInNewContext(code + ';this.restore = restoreDraft;', context);
  await context.restore();
  assert.deepEqual(reads, ['mask', 'markup']);
  assert.ok(ns.state.edit.maskImage);
  assert.ok(ns.state.edit.markupImage);
});

test('native export refuses retained but unhydrated markup or mask instead of losing it', async () => {
  const ns = { state: { edit: { image: {}, naturalWidth: 32, naturalHeight: 32, markupSourceUrl: '/old', markupStrokes: [{}], maskSourceUrl: '/mask', maskStrokes: [{}] } } };
  vm.runInNewContext(source('edit-canvas.js'), { window: { ImageGen: ns } });
  await assert.rejects(ns.exportMarkupBlobs(), /尚未恢复/);
  await assert.rejects(ns.exportMaskBlobs(), /尚未恢复/);
});

test('restored native overlay plus new stroke are both exported and explicit clear discards source', async () => {
  const operations = [], ns = { state: { edit: { image: { name: 'base' }, markupImage: { name: 'old-overlay' }, markupSourceUrl: '/old', naturalWidth: 32, naturalHeight: 32, mode: 'markup', markupStrokes: [{ tool: 'brush', width: 2, points: [{ x: 1, y: 2 }] }] } }, isEditLocked: () => false, editStrokeList: () => ns.state.edit.markupStrokes, redrawEditAnnotations() {}, updateEditControls() {}, saveWorkspaceDraft() {} };
  const ctx = { drawImage(image) { operations.push(image.name); }, clearRect() { operations.push('clear'); }, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { operations.push('stroke'); } };
  const canvas = { getContext: () => ctx, toBlob: callback => callback(new Blob(['fixture'], { type: 'image/png' })) };
  vm.runInNewContext(source('edit-canvas.js'), { window: { ImageGen: ns }, document: { createElement: () => canvas } });
  await ns.exportMarkupBlobs();
  assert.deepEqual(operations, ['base', 'clear', 'old-overlay', 'stroke']);
  ns.state.edit.markupImage = null; ns.state.edit.markupStrokes = [];
  ns.redrawEditAnnotations = () => {}; ns.updateEditControls = () => {};
  ns.clearEditStrokes();
  assert.equal(ns.state.edit.markupSourceUrl, '');
});

test('SVG copy defaults and reset remove an unrelated explicit author choice', () => {
  const text = source('workspace.js');
  const assignment = text.slice(text.indexOf('      Object.assign(draft.fields,'), text.indexOf("      if(['mask','markup']", text.indexOf('      Object.assign(draft.fields,')));
  const draft = { fields: { svgAuthor: 'gpt-6.1-terra', svgEffort: 'low' } };
  vm.runInNewContext(assignment, { draft, settings: {} });
  assert.equal(draft.fields.svgAuthor, ''); assert.equal(draft.fields.svgEffort, 'none');
  const ns = { state: { publicConfig: {} }, els: { svgAuthor: { value: draft.fields.svgAuthor } } };
  vm.runInNewContext(source('image-settings.js'), { window: { ImageGen: ns } });
  assert.equal(ns.extendImageSettings({ model: 'gpt-image-2.6-flare', output_format: 'svg' }).svg, undefined);
  assert.match(source('auth.js'), /svgAuthor:'', svgEffort:'none'/);
});

for (const format of ['gif', 'svg']) test(`${format} preview retry stays on thumbnail, not original`, async () => {
  let replacement;
  const img = { replaceWith(value) { replacement = value; } };
  const thumb = { classList: { remove() {}, add() {} }, querySelector: selector => selector === 'img' ? img : null };
  const url = `/api/stored-images/result.${format}`;
  const ns = { state: { result: { imageFiles: [{ url, format, editable: false, previewUrl: `/api/stored-images/thumb/result.${format}` }] } }, isEditableMedia: file => file.editable !== false };
  const image = { addEventListener() {} };
  vm.runInNewContext(source('results.js'), { window: { ImageGen: ns }, document: { createElement: () => image } });
  await ns.handleResultAction({ target: { closest: () => ({ dataset: { retryImage: url }, closest: () => ({ dataset: { slotIndex: '0' }, querySelector: () => thumb }) }) } });
  assert.equal(replacement, image);
  assert.match(image.src, new RegExp(`/api/stored-images/thumb/result\\.${format}\\?retry=`));
});

test('editor quote note uses editor format and labels starting floor accurately; imported overlay can clear', () => {
  let effective;
  const ns = { state: { edit: { image: {}, mode: 'markup', markupSourceUrl: '/old', markupStrokes: [], strokes: [], referenceImages: [], naturalWidth: 32, naturalHeight: 32 } }, els: { editParamsNote: {}, editAspectRatio: { value: '1:1' }, editResolution: { value: '1k' }, editModel: { value: 'gpt-image-2.6-flare' }, model: { value: 'gpt-image-2.6-flare' }, editOutputFormat: { value: 'png' }, outputFormat: { value: 'svg' }, editClearBtn: {} }, estimatePrice: options => { effective = options; return { ok: true, isStartingFloor: true, unitMicros: 800000 }; }, formatMicros: value => '¥' + value / 1e6 };
  vm.runInNewContext(source('edit.js'), { window: { ImageGen: ns } });
  ns.updateEditParamsNote();
  assert.equal(effective.output_format, 'png');
  assert.match(ns.els.editParamsNote.textContent, /起价.*上传后精确报价/);
  ns.updateEditControls();
  assert.equal(ns.els.editClearBtn.disabled, false);
});
