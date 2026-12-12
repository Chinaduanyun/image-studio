const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function harness(){
 const drawing=[];const ctx={globalAlpha:1,globalCompositeOperation:'source-over',save(){this.saved=this.globalCompositeOperation;},restore(){this.globalCompositeOperation=this.saved;},clearRect(){},drawImage(){},fillRect(...args){drawing.push(['fill',this.globalCompositeOperation,...args]);},strokeRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){drawing.push(['stroke',this.globalCompositeOperation]);},ellipse(){},fill(){drawing.push(['shape',this.globalCompositeOperation]);}};
 const canvas={width:100,height:100,style:{},getContext:()=>ctx,toBlob:cb=>cb(new Blob(['fixture'],{type:'image/png'}))};
 const edit={image:{},naturalWidth:100,naturalHeight:100,displayWidth:100,displayHeight:100,mode:'mask',strokes:[{tool:'brush',color:'#ff0000',width:3,points:[{x:5,y:5}]}],maskStrokes:[],referenceImages:[]};
 const ns={state:{edit},els:{editAnnotationCanvas:canvas},isEditLocked:()=>false,updateEditControls(){},saveWorkspaceDraft(){}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../app/edit-canvas.js'),'utf8'),{window:{ImageGen:ns},document:{createElement:()=>canvas}});return {ns,edit,drawing,ctx};
}
test('mask export paints transparent edit regions and eraser restores opaque preserved pixels',async()=>{
 const {ns,edit,drawing}=harness();edit.maskStrokes=[{tool:'rect',width:3,points:[{x:10,y:10},{x:40,y:40}],erase:false},{tool:'brush',width:5,points:[{x:12,y:12},{x:20,y:20}],erase:true}];
 const result=await ns.exportMaskBlobs();assert.equal(result.base.type,'image/png');assert.equal(result.mask.type,'image/png');assert.ok(drawing.some(c=>c[0]==='fill'&&c[1]==='destination-out'));assert.ok(drawing.some(c=>c[0]==='stroke'&&c[1]==='source-over'));assert.equal(edit.strokes.length,1);
});
test('mask undo/clear is separate from annotation and clears a restored mask explicitly',()=>{
 const {ns,edit}=harness();edit.maskStrokes=[{tool:'brush',points:[{x:3,y:4}]}];ns.undoEditStroke();assert.equal(edit.maskStrokes.length,0);assert.equal(edit.strokes.length,1);edit.maskImage={};edit.maskSourceUrl='/api/image-inputs/upload_fixture';ns.clearEditStrokes();assert.equal(edit.maskImage,null);assert.equal(edit.maskSourceUrl,'');assert.equal(edit.strokes.length,1);
});
test('unpainted mask cannot be submitted and large sources must be normalized first',async()=>{
 const {ns,edit}=harness();await assert.rejects(ns.exportMaskBlobs(),/涂选/);edit.maskStrokes=[{tool:'brush',points:[{x:1,y:1}]}];edit.naturalWidth=8000;edit.naturalHeight=6000;await assert.rejects(ns.exportMaskBlobs(),/4000万/);
});
