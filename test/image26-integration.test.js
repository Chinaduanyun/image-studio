const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { taskWorkspace } = require('../lib/task-workspace');

test('workspace preserves new settings and safe media metadata without execution internals', () => {
  const log = {
    id: 'fixture', email: 'owner', type: 'generation', model: 'gpt-image-2.6-flare',
    status: 'attention_required', settled: false, createdAt: '2026-11-05T00:00:00Z',
    settings: { quality: 'max', complexity: 'low', output_format: 'gif', frame_count: 2, frame_duration_ms: 100, token: 'PRIVATE' },
    imageFiles: [{ fileName: 'fixture_result_0.gif', format: 'gif', width: 1024, height: 1024, frameCount: 2, frameDurationsMs: [100, 100], sha256: 'PRIVATE' }],
    inputFiles: [], referenceImageCount: 0, executionDigest: 'PRIVATE'
  };
  const task = taskWorkspace({ spendLogs: [log] }, 'owner').tasks[0];
  assert.equal(task.status, 'attention_required');
  assert.equal(task.settings.complexity, 'low');
  assert.equal(task.settings.frame_count, 2);
  assert.equal(task.imageFiles[0].editable, false);
  assert.equal(task.imageFiles[0].previewUrl, '/api/stored-images/thumb/fixture_result_0.gif');
  assert.doesNotMatch(JSON.stringify(task), /PRIVATE|executionDigest|sha256/);
});

test('native markup exports a separate transparent layer at original geometry', async () => {
  const operations = [], encodes = [];
  const ns = { state: { edit: { image: { name: 'base' }, naturalWidth: 64, naturalHeight: 32, markupStrokes: [{ tool: 'brush', width: 2, points: [{ x: 2, y: 3 }] }] } } };
  const ctx = {
    save() {}, restore() {}, drawImage(image) { operations.push(['draw', image.name]); },
    clearRect() { operations.push(['clear']); }, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() { operations.push(['stroke', this.globalCompositeOperation]); }
  };
  const canvas = { getContext: () => ctx, toBlob(callback) { encodes.push({ width: this.width, height: this.height, operations: structuredClone(operations) }); callback(new Blob(['fixture'], { type: 'image/png' })); } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit-canvas.js'), 'utf8'), { window: { ImageGen: ns }, document: { createElement: () => canvas } });
  const result = await ns.exportMarkupBlobs();
  assert.equal(result.base.type, 'image/png');
  assert.equal(result.markup.type, 'image/png');
  assert.deepEqual(encodes.map(item => [item.width, item.height]), [[64, 32], [64, 32]]);
  assert.deepEqual(encodes[0].operations, [['draw', 'base']]);
  assert.deepEqual(encodes[1].operations, [['draw', 'base'], ['clear'], ['stroke', 'source-over']]);
  assert.equal(canvas.width, 1);
});

test('native staging sends strict normalization header and same captured credentials', async () => {
  let request;
  const ns = { state: { accountEpoch: 1, session: { token: 'fixture-token', user: { email: 'owner' } }, referenceImages: [] }, requestJson: async (url, options) => {
    request = { url, options }; return { ok: true, json: { input: { token: 'fixture', size: 7 } } };
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../app/references.js'), 'utf8'), { window: { ImageGen: ns } });
  await ns.uploadDirectInput(new Blob(['fixture'], { type: 'image/png' }), undefined, 'markup');
  assert.equal(request.options.headers['X-Image-Input-Mode'], 'native-markup');
  assert.equal(request.options.headers.Authorization, 'Bearer fixture-token');
  assert.match(request.url, /role=markup/);
});
