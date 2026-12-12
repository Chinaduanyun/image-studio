const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=name=>fs.readFileSync(require.resolve('../app/'+name),'utf8');
const gate=()=>{let release;const promise=new Promise(r=>release=r);return {promise,release};};
const blob=new Blob(['synthetic'],{type:'image/png'});
function account(){return {accountEpoch:1,session:{token:'A',user:{email:'a@example.invalid'}},referenceImages:[],edit:{referenceImages:[],strokes:[],maskStrokes:[{}],mode:'mask',image:{},naturalWidth:32,naturalHeight:32}};}
function switchAccount(ns){ns.state.accountEpoch++;ns.state.session={token:'B',user:{email:'b@example.invalid'}};}
test('deferred archived-reference blob cannot stage old bytes under the next account',async()=>{
 const pending=gate();let posts=0,reading;
 const entered=gate();const ns={state:account(),constants:{MAX_REFERENCE_IMAGES:16},els:{model:{value:'gpt-image-2.5-flare'}},isDirectModel:()=>true,setReferenceStatus(){},requestJson:async()=>{posts++;assert.fail('stale staging POST');}};
 vm.runInNewContext(source('references.js'),{window:{ImageGen:ns,location:{href:'https://site.invalid/',origin:'https://site.invalid'}},URL,fetch:async()=>({ok:true,blob(){entered.release();return pending.promise;}})});
 reading=ns.addReferenceFromUrl('/api/stored-images/original.png');await entered.promise;switchAccount(ns);pending.release(blob);assert.equal(await reading,false);assert.equal(posts,0);
});
function editHarness(fetch){let posts=0;const ns={state:account(),els:{editBaseCanvas:{},editModel:{value:'gpt-image-2.5-flare'},model:{value:'gpt-image-2.5-flare'}},isDirectModel:()=>true,updateEditControls(){},setEditEmptyStatus(){},setEditStatus(){},uploadDirectInput:async()=>{posts++;assert.fail('stale staging POST');}};vm.runInNewContext(source('edit.js'),{window:{ImageGen:ns,confirm:()=>true},fetch,AbortSignal});return {ns,posts:()=>posts};}
test('deferred editor original blob checks edit/account context before staging',async()=>{
 const pending=gate(),entered=gate();const {ns,posts}=editHarness(async()=>({ok:true,blob(){entered.release();return pending.promise;}}));const reading=ns.loadPreparedEditImage('/api/stored-images/original.png','stored');await entered.promise;switchAccount(ns);pending.release(blob);await reading;assert.equal(posts(),0);
});
test('deferred mask canvas export checks edit/account context before either staging POST',async()=>{
 const pending=gate(),entered=gate();const {ns,posts}=editHarness(()=>assert.fail('no fetch'));
 Object.assign(ns,{setSelectValue:(element,value)=>{element.value=value;},workspaceSubmit:{ready:()=>true},hasPendingGeneration:()=>false,estimatePrice:()=>({ok:true}),exportMaskBlobs:()=>{entered.release();return pending.promise;},setStatus(){}});
 Object.assign(ns.els,{editPrompt:{value:'Change painted region'},editAnnotationText:{value:''},editAppendToggle:{checked:false},editAspectRatio:{value:'1:1'},editResolution:{value:'1k'}});
 const submitting=ns.handleEditSubmit();await entered.promise;switchAccount(ns);pending.release({base:blob,mask:blob});await submitting;assert.equal(posts(),0);
});
test('upload helper refuses captured stale credentials before issuing a staging request',async()=>{
 let posts=0;const ns={state:account(),requestJson:async()=>{posts++;}};vm.runInNewContext(source('references.js'),{window:{ImageGen:ns}});const captured={epoch:1,token:'A',email:'a@example.invalid'};switchAccount(ns);await assert.rejects(ns.uploadDirectInput(blob,captured),/账号已变化/);assert.equal(posts,0);
});
test('real workspace mask DTO retains allowlisted input roles for fail-closed copy validation',()=>{
 const {taskWorkspace}=require('../lib/task-workspace'),text=source('workspace.js'),start=text.indexOf('  function requestInputs(task) {'),end=text.indexOf('  async function copyTask',start);
 const inputs=vm.runInNewContext(text.slice(start,end)+';requestInputs',{ns:{constants:{MAX_REFERENCE_IMAGES:16}}});
 const log={id:'mask',type:'generation',email:'a',model:'gpt-image-2.5-flare',status:'completed',settled:true,createdAt:new Date().toISOString(),referenceImageCount:2,settings:{native_edit_mode:'mask'},inputFiles:[{fileName:'base.png',role:'base',sourceIndex:0,secret:'never'},{fileName:'ref.png',role:'reference',sourceIndex:1},{fileName:'mask.png',role:'mask',sourceIndex:2}]};
 const dto=taskWorkspace({spendLogs:[log]},'a').tasks[0],result=inputs(dto);assert.deepEqual(result.map(f=>f.role),['base','reference','mask']);assert.equal(result[0].secret,undefined);assert.equal(result[2].sourceIndex,2);
 for(const files of [result.slice(0,-1),[result[0],result[2],result[2]],[result[2],result[1],result[0]]])assert.throws(()=>inputs({...dto,inputFiles:files}),/不完整/);
});
for(const mask of [false,true])test(`hydration persists refreshed ${mask?'base and mask':'base'} tokens before original staging expires`,async()=>{
 const text=source('workspace.js'),start=text.indexOf('  async function restoreDraft('),end=text.indexOf('  const capsule',start);
 const original='/api/image-inputs/upload_oldbase',oldMask='/api/image-inputs/upload_oldmask',draft={fields:{model:'gpt-image-2.5-flare'},editorFields:{},references:[],edit:{sourceUrl:original,...(mask?{maskSourceUrl:oldMask}:{}),strokes:[],referenceImages:[]}};
 let saved;const reads=[];const ns={state:account(),els:{prompt:{},model:{}},updatePendingUi(){},resetResult(){},resetEditState(){},isDirectModel:()=>true,renderEditor(){},redrawEditAnnotations(){},updatePromptStats(){},updateModelUi(){},renderReferences(){}};
 class Image{constructor(){this.naturalWidth=32;this.naturalHeight=32;}set src(value){this.value=value;queueMicrotask(()=>this.onload());}}
 const ctx={ns,draft,hydrating:null,selected:'',revision:0,draftHydrationError:null,fields:['model'],context:()=>({}),current:()=>true,structuredClone,render(){},Image,
 fetchInput:async file=>{reads.push(file.url);return {value:file.url.replace('old','fresh')};},persist:async()=>{saved=structuredClone(ctx.draft);}};
 vm.createContext(ctx);vm.runInContext(text.slice(start,end)+';this.restore=restoreDraft;',ctx);await ctx.restore();assert.equal(ns.state.edit.sourceUrl,original.replace('old','fresh'));assert.equal(saved.edit.sourceUrl,ns.state.edit.sourceUrl);if(mask)assert.equal(saved.edit.maskSourceUrl,oldMask.replace('old','fresh'));
 ctx.draft=saved;ctx.fetchInput=async file=>{assert.ok(!file.url.includes('old'),'expired original must not be read');return {value:file.url+'2'};};await ctx.restore();assert.ok(saved.edit.sourceUrl.endsWith('2'));if(mask)assert.ok(saved.edit.maskSourceUrl.endsWith('2'));
});
