const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
test('editor display sizing fits padded content and retains fallback/aspect cap', () => {
  for (const [clientWidth, paddingLeft, paddingRight, expected] of [[644,'14px','14px',616],[644,'14.25px','14.25px',615],[644,'invalid','14px',630],[0,'14px','14px',640],[1,'14px','14px',1],[undefined,'0','0',640]]) {
    const ns = {state:{edit:{image:{},naturalWidth:640,naturalHeight:480}},els:{editBaseCanvas:{style:{}},editAnnotationCanvas:{style:{}},...(clientWidth === undefined ? {} : {editCanvasStage:{clientWidth}})}};
    vm.runInNewContext(fs.readFileSync('app/edit-canvas.js','utf8'), {window:{ImageGen:ns,getComputedStyle:()=>({paddingLeft,paddingRight})}});
    ns.drawEditBase = ns.redrawEditAnnotations = () => {};
    ns.sizeEditCanvases();
    assert.equal(ns.state.edit.displayWidth,expected);
    assert.equal(ns.els.editBaseCanvas.width,ns.els.editAnnotationCanvas.width);
    assert.equal(ns.els.editBaseCanvas.height,ns.els.editAnnotationCanvas.height);
    assert.ok(Math.abs(ns.state.edit.displayHeight-expected*.75)<=1);
    ns.state.edit.naturalHeight=4000;ns.sizeEditCanvases();assert.equal(ns.state.edit.displayHeight,Math.max(1,Math.round(Math.min(expected/640,620/4000)*4000)));
  }
});
test('Library and optional editor presentation retain exact labels and controls',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/id="historySearchInput"[^>]*placeholder="搜索提示词、模型"/);
 assert.equal((html.match(/id="editPrompt"/g)||[]).length,1);
 assert.ok(html.indexOf('id="editPrompt"')<html.indexOf('id="editModel"'));
 assert.match(html,/<details class="reference-card preview-reference-card preview-edit-reference-card"/);
 assert.match(html,/id="editAppendToggle" type="checkbox" checked/);
});
