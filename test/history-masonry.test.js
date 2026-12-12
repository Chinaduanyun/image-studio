const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function load() {
  const window = { ImageGen: {}, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync('app/history.js', 'utf8'), { window });
  return window.ImageGen;
}
test('actual history geometry packs shortest column with leftmost ties and append stability', () => {
  const ns = load(), heights = [200, 100, 50, 90, 80];
  const result = ns.historyMasonryGeometry(heights, 320, 2, 12);
  assert.deepEqual(Array.from(result.positions, p => [p.left, p.top]), [[0,0],[166,0],[166,112],[166,174],[0,212]]);
  assert.equal(result.height, 292);
  assert.equal(result.positions[0].width, 154);
  const prefix = ns.historyMasonryGeometry(heights.slice(0, 3), 320, 2, 12);
  assert.equal(JSON.stringify(prefix.positions), JSON.stringify(result.positions.slice(0, 3)));
  assert.equal(ns.historyMasonryGeometry([], 320, 2).height, 0);
});
test('cover dimensions match exact URL, reject invalid metadata, then natural image and ratio fallback', () => {
  const ns = load();
  const log = { imageUrls: ['/cover'], imageFiles: [{ url:'/other', width:99, height:1 }, { url:'/cover', width:600, height:900 }], settings:{size:'16:9'} };
  assert.equal(ns.historyCoverRatio(log, {naturalWidth:20,naturalHeight:10}), 2/3);
  log.imageFiles[1].width = Infinity;
  assert.equal(ns.historyCoverRatio(log, {naturalWidth:20,naturalHeight:10}), 2);
  assert.equal(ns.historyCoverRatio(log), 16/9);
  log.settings.size = 'auto';
  assert.equal(ns.historyCoverRatio(log), 1);
  log.imageFiles[1].width = '600';
  assert.equal(ns.historyCoverRatio(log), 1);
  log.assetsDeleted = true;
  assert.equal(ns.historyCoverRatio(log, {naturalWidth:20,naturalHeight:10}), 1);
});
test('layout batches triggers, guards hidden measurement, and uses actual row heights', () => {
  let callback, scheduled = 0;
  const window = { ImageGen: {els:{},state:{myLogs:[]}}, addEventListener(){}, requestAnimationFrame(fn){callback=fn; return ++scheduled;} };
  vm.runInNewContext(fs.readFileSync('app/history.js','utf8'), {window});
  const ns = window.ImageGen;
  ns.els.myLogsList = {getBoundingClientRect:()=>({width:0})};
  ns.scheduleHistoryMasonry(); ns.scheduleHistoryMasonry();
  assert.equal(scheduled,1); callback();
  const media = {style:{}};
  const rows = [200,100,50].map((height,i)=>({dataset:{logId:String(i)},style:{},classList:{contains:()=>true},querySelector:selector=>selector==='img'?null:media,getBoundingClientRect:()=>({height})}));
  ns.els.myLogsList = {children:rows,style:{},classList:{add(){}},getBoundingClientRect:()=>({width:320}),getClientRects:()=>[{}],addEventListener(){}};
  ns.scheduleHistoryMasonry(); callback();
  assert.equal(rows[2].style.left,'166px');
  assert.equal(rows[2].style.top,'112px');
  assert.equal(ns.els.myLogsList.style.height,'200px');
});
