const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
  const readers = [];
  const element = () => ({ value: '', disabled: false, replaceChildren() {}, classList: { toggle() {} } });
  const ns = { state: { accountEpoch: 0, session: { user: { email: 'a@test.invalid' } }, referenceImages: [] },
    constants: { MAX_REFERENCE_IMAGES: 16, MAX_REFERENCE_IMAGE_BYTES: 5, MAX_REFERENCE_TOTAL_BYTES: 18 },
    els: { referenceFileInput: element() }, renderReferences() {}, setReferenceStatus() {} };
  const context = vm.createContext({ window: { ImageGen: ns }, FileReader: class { readAsDataURL() { readers.push(this); } } });
  vm.runInContext(fs.readFileSync(require.resolve('../app/references.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(require.resolve('../app/generation.js'), 'utf8'), context);
  ns.renderReferences = () => {}; ns.setStatus = () => {};
  ns.state.session.token = 'test';
  Object.assign(ns.els, { model:{value:'quick'}, prompt:{value:'test'}, imageCount:{value:'1'}, aspectRatio:{value:'1:1'}, resolution:{value:'1k'} });
  Object.assign(ns, { getImageCount:()=>1, isOfficialModel:()=>false, hasPendingGeneration:()=>false, resetGenerationSteps(){}, setGenerationStep(){}, estimatePrice:()=>({ok:true}), formatMicros:String });
  return { ns, abort() { readers.shift().onabort(); }, finish(value = 'AA==') { const reader = readers.shift(); reader.result = `data:image/png;base64,${value}`; reader.onload(); } };
}
const file = { name: 'reference.png', type: 'image/png', size: 5 };
test('generation waits for the entire file batch and for concurrent URL reads', async () => {
  const h = harness(), {ns} = h, calls = [];
  ns.runGeneration = settings => calls.push(settings);
  const files = ns.addReferenceFileList([file, file]);
  h.finish(); await Promise.resolve();
  assert.equal(ns.state.referenceImages.length, 1);
  await ns.handleRun(); assert.equal(calls.length, 0);
  let release;
  ns.addReferenceFromUrl = () => new Promise(resolve => { release = resolve; });
  const urls = ns.addReferenceUrls(['A']);
  h.finish('AQ=='); await files;
  assert.equal(ns.validate(), false);
  release(false); await urls;
  await ns.handleRun(); assert.equal(calls.length, 1);
  assert.deepEqual(Array.from(calls[0].image_urls), ['data:image/png;base64,AA==','data:image/png;base64,AQ==']);
});
test('reader abort releases submit lock and reports rejection', async () => {
  const h = harness(), read = h.ns.addReferenceFileList([file]);
  h.abort(); assert.equal((await read).rejected.length,1); assert.equal(h.ns.validate(),true);
});
test('failed upload and invalidated old read release only their own lock', async () => {
  const h = harness(), {ns} = h;
  const old = ns.addReferenceFileList([file]); ns.clearReferences();
  assert.equal(ns.validate(), true);
  ns.isDirectModel = () => true;
  let fail; ns.uploadDirectInput = () => new Promise((_, reject) => { fail = reject; });
  const next = ns.addReferenceFileList([file]); h.finish(); await old;
  assert.equal(ns.validate(), false); fail(new Error('offline')); await next;
  assert.equal(ns.validate(), true);
});
test('reference read generation invalidation discards deferred results and leaves new list untouched', async () => {
  const h = harness();
  const pending = h.ns.addReferenceFileList([file]);
  h.ns.clearReferences(); h.finish();
  assert.equal((await pending).aborted, true);
  assert.equal(h.ns.state.referenceImages.length, 0);
});
test('overlapping reference reads recheck total bytes after decoding', async () => {
  const h = harness(); h.ns.state.referenceImages = [{ bytes: 10 }];
  const first = h.ns.addReferenceFileList([file]), second = h.ns.addReferenceFileList([file]);
  h.finish(); assert.equal((await first).added, 1);
  h.finish(); const rejected = await second;
  assert.equal(rejected.added, 0); assert.match(rejected.rejected[0], /18MB/);
  assert.equal(h.ns.state.referenceImages.reduce((sum, ref) => sum + ref.bytes, 0), 15);
});
test('account boundary invalidates deferred reference reads', async () => {
  const h = harness(); const pending = h.ns.addReferenceFileList([file]);
  h.ns.state.accountEpoch++; h.ns.state.session.user.email = 'b@test.invalid'; h.finish();
  assert.equal((await pending).aborted, true); assert.equal(h.ns.state.referenceImages.length, 0);
});
