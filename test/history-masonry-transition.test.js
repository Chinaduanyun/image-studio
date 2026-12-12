const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('media geometry opts out of global reduced-motion all-property transitions before measurement', () => {
  const css = fs.readFileSync('workspace.css', 'utf8');
  // A nonzero global duration with the default property "all" starts even a
  // 0.01ms aspect-ratio transition; synchronous geometry reads see its old size.
  assert.match(css, /#myLogsList \.history-images,\s*\.preview-page #myLogsList \.history-empty\s*\{\s*transition-property:none !important;/);
  const shell = fs.readFileSync('workspace-shell.js', 'utf8');
  assert.match(shell, /const ratio = !window\.ImageGen\?\.scheduleHistoryMasonry && settings\.match/);
});

test('append lays out from final mixed cover heights, not shell settings placeholders', () => {
  let callback;
  const heights = [264.4375,175,124.6875,232.5,117.5];
  const rows = Array.from({length:31}, (_, i) => {
    const ratio = [540/960,1,960/540,600/900,2][i%5];
    let current = 1;
    const media = {style:{set aspectRatio(value){current = Number(value);}}};
    return {dataset:{logId:String(i)},style:{},classList:{contains:()=>true},querySelector:s=>s==='img'?null:media,
      getBoundingClientRect:()=>({height: Math.abs(current-ratio)<1e-9 ? heights[i%5] : 175})};
  });
  const list = {children:rows,style:{},classList:{add(){}},getBoundingClientRect:()=>({width:246}),getClientRects:()=>[{}],addEventListener(){}};
  const logs = rows.map((row,i)=>({id:String(i),imageUrls:['/'+i],imageFiles:[{url:'/'+i,width:[540,800,960,600,1000][i%5],height:[960,800,540,900,500][i%5]}],settings:{size:i%2?'auto':'9:16'}}));
  const window = {ImageGen:{els:{myLogsList:list},state:{myLogs:logs}},addEventListener(){},requestAnimationFrame(fn){callback=fn;return 1;}};
  vm.runInNewContext(fs.readFileSync('app/history.js','utf8'), {window});
  list.children = rows.slice(0,24);
  window.ImageGen.scheduleHistoryMasonry(); callback();
  const initial = rows.slice(0,24).map(row=>({...row.style}));
  list.children = rows;
  window.ImageGen.scheduleHistoryMasonry(); callback();
  initial.forEach((style,i)=>assert.deepEqual(rows[i].style,style));
  for(let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++) {
    if(rows[i].style.left===rows[j].style.left)
      assert.ok(parseFloat(rows[j].style.top)>=parseFloat(rows[i].style.top)+heights[i%5]+11.99);
  }
  assert.ok(parseFloat(list.style.height)>=Math.max(...rows.map((row,i)=>parseFloat(row.style.top)+heights[i%5])));
});
