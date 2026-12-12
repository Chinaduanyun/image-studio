const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function fixture(mobile, width, height, desktop = false) {
  const canvas = () => ({style:{},getContext:()=>null});
  const edit = {image:{},naturalWidth:1200,naturalHeight:1800,displayWidth:99,displayHeight:99,strokes:[{points:[{x:600,y:900}]}]};
  const ns = {state:{edit},isMobileLayout:()=>mobile,els:{editBaseCanvas:canvas(),editAnnotationCanvas:canvas(),editCanvasStage:{clientWidth:width,clientHeight:height}}};
  vm.runInNewContext(fs.readFileSync('app/edit-canvas.js','utf8'),{window:{ImageGen:ns,matchMedia:()=>({matches:desktop}),getComputedStyle:()=>({paddingLeft:'8px',paddingRight:'8px',paddingTop:'8px',paddingBottom:'8px'})}});
  return ns;
}
test('compact canvas fits both visible dimensions without altering natural geometry or strokes',()=>{
  const ns=fixture(true,360,180), edit=ns.state.edit, strokes=JSON.stringify(edit.strokes);
  ns.sizeEditCanvases();
  assert.equal(edit.displayHeight,164); assert.equal(edit.displayWidth,109);
  assert.equal(ns.els.editBaseCanvas.width,ns.els.editAnnotationCanvas.width);
  assert.equal(ns.els.editAnnotationCanvas.style.height,'164px');
  assert.equal(edit.naturalWidth,1200); assert.equal(edit.naturalHeight,1800); assert.equal(JSON.stringify(edit.strokes),strokes);
});
test('hidden compact stage leaves last valid dimensions intact',()=>{
  for(const [width,height] of [[0,180],[360,0]]) {const ns=fixture(true,width,height);ns.sizeEditCanvases();assert.equal(ns.state.edit.displayWidth,99);assert.equal(ns.state.edit.displayHeight,99);}
});
test('unbounded legacy context retains historical 620px height fit',()=>{const ns=fixture(false,900,100);ns.sizeEditCanvases();assert.equal(ns.state.edit.displayHeight,620);});
test('bounded desktop stage fits both coincident layers without changing native geometry',()=>{
 const ns=fixture(false,900,300,true), edit=ns.state.edit, strokes=JSON.stringify(edit.strokes);
 for(let i=0;i<12;i++) ns.sizeEditCanvases();
 assert.equal(edit.displayHeight,284); assert.equal(edit.displayWidth,189);
 assert.equal(ns.els.editBaseCanvas.style.height,ns.els.editAnnotationCanvas.style.height);
 assert.equal(edit.naturalWidth,1200); assert.equal(edit.naturalHeight,1800);
 assert.equal(JSON.stringify(edit.strokes),strokes);
});
