const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../app/workspace.js'),'utf8');
function harness(draft, selected='') {
  const h = {draft,selected,restored:true,restoring:false,hydrating:null,editPreparation:null,draftHydrationError:null,
    revision:0,draftRevision:0,registry:new Map([['view',{taskId:'existing'}]]),next:{},writes:0,confirms:0,
    ns:{state:{edit:selected ? {} : draft.edit || {},referenceImages:selected ? [] : draft.references},
      els:{prompt:{value:selected ? 'task' : draft.prompt},editPrompt:{value:selected ? '' : draft.editPrompt}},invalidateReferenceReads:()=>1,isReferenceGenerationCurrent:()=>true,setStatus(){}},
    window:{confirm(){h.confirms++;return h.approved;}},captureDraft:()=>draft,
    context:()=>({}),current:()=>true,restoreDraft:async()=>{},persist:async()=>h.writes++,drawer:{close(){}},
    sync:async()=>true,requestInputs:()=>[],storageError:err=>{throw err;}};
  const section = (a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
  vm.runInNewContext(section('  next.onclick = async','  const recoveryPanels') +
    section('  function confirmDraftReplacement','  function promptPreview') +
    section('  async function copyTask','  const oldUpdate'),h);
  h.copy = ()=>h.ns.copyRequestToDraft({id:'new',prompt:'B'});
  return h;
}
for (const selected of ['', 'view']) {
  for (const action of ['new','copy']) {
    test(`${action} protects draft while ${selected?'viewing a task':'editing'}, writes only on confirmation`,async()=>{
      for (const content of [{prompt:'A'},{references:[{}]},{editPrompt:'A'},{edit:{sourceUrl:'A'}},{edit:{maskStrokes:[{}]}},{edit:{markupSourceUrl:'A'}},{edit:{referenceImages:[{}]}}]) {
        const h = harness(content,selected), run = action==='new' ? h.next.onclick : h.copy;
        await run(); assert.equal(h.confirms,1); assert.equal(h.writes,0); assert.equal(h.draft,content);
        h.approved=true; await run(); assert.equal(h.writes,1); assert.equal(h.draft.prompt,action==='new'?'':'B');
      }
    });
  }
}
test('blank drafts do not prompt and an in-flight read cannot be replaced',async()=>{
  const h = harness({prompt:'  ',references:[],edit:{strokes:[]}});
  await h.copy(); assert.equal(h.confirms,0); assert.equal(h.writes,1);
  h.ns.referencesLoading=()=>true; h.approved=true;
  await h.next.onclick(); await h.copy(); assert.equal(h.writes,1);
});
test('an edit completed during a delayed copy invalidates replacement', async()=>{
  const h = harness({prompt:'A'}); h.approved=true;
  h.ns.getWorkspaceDraftRevision=()=>h.draftRevision;
  h.sync=async()=>{h.draftRevision++;return true;};
  await h.copy(); assert.equal(h.writes,0); assert.equal(h.draft.prompt,'A');
});
test('an edit started during a delayed copy invalidates replacement', async()=>{
  const h = harness({prompt:'A'}); h.approved=true;
  h.sync=async()=>{h.ns.state.edit.imageLoading=true;return true;};
  await h.copy(); assert.equal(h.writes,0); assert.equal(h.draft.prompt,'A');
});
