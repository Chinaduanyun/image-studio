const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function harness(model){
 let staged=0,submitted;
 const ns={state:{accountEpoch:1,session:{token:'synthetic',user:{email:'a'}},publicConfig:{features:{hybridImages:true}},edit:{sourceUrl:'data:image/png;base64,eA==',image:{},naturalWidth:32,naturalHeight:32,mode:'annotation',strokes:[{tool:'brush',width:2,points:[{x:4,y:5}]}],maskStrokes:[],referenceImages:[]}},els:{model:{value:model},editModel:{value:model},editPrompt:{value:'Replace circled object and remove marker'},editAppendToggle:{checked:false},editAnnotationText:{value:''},editAspectRatio:{value:'1:1'},editResolution:{value:'1k'},quality:{value:'low'},outputFormat:{value:'png'},background:{value:'auto'}},setSelectValue:(el,v)=>el.value=v,isDirectModel:(m=model)=>m!=='gpt-image-2',isOfficialModel:()=>model!=='gpt-image-2',hasPendingGeneration:()=>false,estimatePrice:()=>({ok:true,unitMicros:300000}),formatMicros:String,setEditStatus(){},setStatus(){},validateEditImagePayload:()=>'',estimateRequestBodyBytes:()=>100,MAX_UPSTREAM_BODY_BYTES:24000000,runGeneration:async settings=>{submitted=settings;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit.js'),'utf8'),{window:{ImageGen:ns,location:{},confirm:()=>true},AbortSignal});
 ns.updateEditControls=()=>{};ns.exportAnnotationBlob=async()=>new Blob(['annotated'],{type:'image/png'});ns.composeEditedImage=()=>({dataUrl:'data:image/webp;base64,YW5ub3RhdGVk'});ns.uploadDirectInput=async()=>{staged++;return{value:'/api/image-inputs/upload_fixture'};};
 return {ns,staged:()=>staged,submitted:()=>submitted};
}
for(const model of ['gpt-image-2','gpt-image-2.5-flare','gpt-image-2.5-sunburst'])test(`${model} submits visible raster annotation as ordinary image input`,async()=>{
 const h=harness(model);await h.ns.handleEditSubmit();const s=h.submitted();assert.ok(s);assert.equal(s.model,model);assert.equal(s.markup,undefined);assert.equal(s.mask_input,undefined);assert.equal(s.image_urls[0],model==='gpt-image-2'?'data:image/webp;base64,YW5ub3RhdGVk':'/api/image-inputs/upload_fixture');assert.equal(h.staged(),model==='gpt-image-2'?0:1);
});
test('stale account during annotation export cannot stage or submit bytes',async()=>{
 const h=harness('gpt-image-2.5-flare');let release,entered;const ready=new Promise(r=>entered=r);h.ns.exportAnnotationBlob=()=>{entered();return new Promise(r=>release=r);};const p=h.ns.handleEditSubmit();await ready;h.ns.state.accountEpoch++;h.ns.state.session.token='changed';release(new Blob(['old'],{type:'image/png'}));await p;assert.equal(h.staged(),0);assert.equal(h.submitted(),undefined);
});
test('mask mode disables quick option and submit without changing selected channel or strokes',()=>{
 const h=harness('gpt-image-2'),options=[{value:'gpt-image-2',disabled:false},{value:'gpt-image-2.5-flare',disabled:false},{value:'gpt-image-2.5-sunburst',disabled:false}];h.ns.els.editModel.options=options;h.ns.els.editSubmitBtn={disabled:false};
 const elements={editMode:{},editModeNote:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit-canvas.js'),'utf8'),{window:{ImageGen:h.ns},document:{getElementById:id=>elements[id]}});
 h.ns.state.edit.mode='mask';h.ns.updateEditMode();assert.equal(options[0].disabled,true);assert.equal(options[1].disabled,false);assert.equal(h.ns.els.editSubmitBtn.disabled,true);assert.equal(h.ns.els.editModel.value,'gpt-image-2');assert.equal(h.ns.state.edit.strokes.length,1);
 h.ns.state.edit.mode='annotation';h.ns.updateEditMode();assert.equal(options[0].disabled,false);assert.equal(elements.editModeNote.textContent,'');h.ns.state.edit.mode='markup';h.ns.updateEditMode();assert.match(elements.editModeNote.textContent,/透明标注图层与原图分别提交/);
});
test('annotation PNG export replays visible colored strokes, not mask destination-out strokes',async()=>{
 const h=harness('gpt-image-2.5-flare'),ops=[];const ctx={save(){},restore(){},drawImage(){ops.push('base');},beginPath(){},moveTo(){},lineTo(){},stroke(){ops.push(this.globalCompositeOperation);}};const canvas={getContext:()=>ctx,toBlob:cb=>cb(new Blob(['png'],{type:'image/png'}))};vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit-canvas.js'),'utf8'),{window:{ImageGen:h.ns},document:{createElement:()=>canvas}});assert.equal((await h.ns.exportAnnotationBlob()).type,'image/png');assert.deepEqual(ops,['base','source-over']);assert.equal(ctx.strokeStyle,undefined);assert.equal(canvas.width,1);
});
