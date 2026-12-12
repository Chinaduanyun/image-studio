const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
function setup(){
 const policy={version:'openai-direct-fixed-format-v4',gifMultiplier:1.5,promptUsdMicrosPerByte:6,requestUsdMicros:6000,svgAuthorUsdMicros:750000,fx:8,margin:0.5,floors:{'1k':500000,gif:3000000,svg:12000000},inputEstimate:'business-fit-2048-tiles-512-v1',inputBaseTokens:256,inputTokensPerTile:256,inputUsdMicrosPerToken:8,responsesBaseUsdMicros:4096,responsesPromptBytesPerUsdMicro:8,responsesInputUsdMicrosPerFile:2048};
 const ns={els:{model:{value:'gpt-image-2.6-flare'},quality:{value:'max'},aspectRatio:{value:'1:1'},resolution:{value:'1k'},outputFormat:{value:'png'},prompt:{value:'hello'},useResponses:{value:'on',checked:false},editUseResponses:{value:'on',checked:false}},state:{referenceImages:[],publicConfig:{pricing:{directFixedV2:policy,sizeResolutionMap:{'1:1':{'1k':'1024x1024'}}}}}};
 const ctx=vm.createContext({window:{ImageGen:ns}});for(const f of ['image-settings','pricing'])vm.runInContext(fs.readFileSync(`app/${f}.js`,'utf8'),ctx);return ns;
}
test('unchecked boolean default; independent editor and quick untouched',()=>{
 const ns=setup();assert.equal(ns.extendImageSettings({model:ns.els.model.value}).use_responses,false);
 ns.els.useResponses.checked=true;assert.equal(ns.extendImageSettings({model:ns.els.model.value}).use_responses,true);
 assert.equal(ns.extendImageSettings({model:ns.els.model.value},true).use_responses,false);
 assert.equal(ns.extendImageSettings({model:'gpt-image-2'}).use_responses,undefined);
});
test('v4 fitted inputs include auxiliary; unknown dimensions explicitly incomplete',()=>{
 const ns=setup();ns.state.referenceImages=[{width:4096,height:2048}];let p=ns.estimatePrice();assert.equal(p.inputReserve,(256+256*8)*8);assert.equal(p.outerReserve,0);assert.equal(p.pendingInputEstimate,false);
 ns.els.useResponses.checked=true;p=ns.estimatePrice();assert.equal(p.outerReserve,4096+1+2048);
 ns.state.edit={naturalWidth:1024,naturalHeight:1024,mode:'mask',referenceImages:[]};p=ns.estimatePrice({editor:true,use_responses:true});assert.equal(p.inputReserve,2*(256+256*4)*8);assert.equal(p.outerReserve,4096+1+2048);
 ns.state.referenceImages=[{}];p=ns.estimatePrice();assert.equal(p.pendingInputEstimate,true);assert.match(p.detail,/不完整/);
});
test('visible estimate warns for unknown input dimensions and keeps v4 price help accessible',()=>{
 const ns=setup();for(const key of ['priceHelp','priceTotal','priceWarning','runBtn'])ns.els[key]=node();
 ns.getImageCount=()=>1;ns.updateAdvancedSummary=()=>{};ns.els.priceHelp.classList.toggle=(name,hidden)=>{ns.els.priceHelp.hidden=hidden;};
 ns.state.referenceImages=[{}];ns.updatePriceEstimate();assert.match(ns.els.priceWarning.textContent,/预估不完整/);assert.equal(ns.els.priceHelp.hidden,false);
 ns.state.referenceImages=[{width:1024,height:1024}];ns.updatePriceEstimate();assert.doesNotMatch(ns.els.priceWarning.textContent,/预估不完整/);assert.equal(ns.els.priceHelp.hidden,false);
 const html=fs.readFileSync('index.html','utf8');assert.match(html,/id="responsesSettingsField"/);assert.doesNotMatch(html,/尚未计入参考图/);
});
test('markup plus Luna rejects explicitly before capability or network',()=>{
 const ns=setup();assert.match(ns.validateImage26({model:ns.els.model.value,output_format:'png',markup_input:'retained',use_responses:true}),/原生标注不能/);
});

function node(value='') { return {value,checked:false,textContent:'',dataset:{},classList:{toggle(){}},listeners:{},addEventListener(k,f){this.listeners[k]=f;},replaceChildren(){},append(){},setAttribute(){}}; }
function load(ns,file,document={}) {vm.runInNewContext(fs.readFileSync(`app/${file}.js`,'utf8'),{window:{ImageGen:ns},document,URL,console});}
test('reference rendering interactions refresh amount and incomplete warning',()=>{
 const ns=setup();const document={createElement:()=>node()};ns.constants={MAX_REFERENCE_IMAGES:16};
 for(const key of ['referenceCount','referenceUploadBtn','clearReferencesBtn','referencePreviewGrid'])ns.els[key]=node();
 const displayed=[];ns.updatePriceEstimate=()=>{const p=ns.estimatePrice();displayed.push([p.totalMicros,p.pendingInputEstimate]);};load(ns,'references',document);
 ns.renderReferences();ns.state.referenceImages.push({width:2048,height:2048});ns.renderReferences();
 assert.ok(displayed[1][0]>displayed[0][0]);ns.state.referenceImages.push({});ns.renderReferences();assert.equal(displayed.at(-1)[1],true);
 ns.state.referenceImages=[];ns.renderReferences();assert.deepEqual(displayed.at(-1),displayed[0]);
});
test('bound editor text, reference and mode interactions price the composed prompt and auxiliary',()=>{
 const ns=setup();const mode=node();const document={getElementById:id=>id==='editMode'?mode:null,createElement:()=>node()};load(ns,'edit',document);
 ns.state.edit={naturalWidth:1024,naturalHeight:1024,mode:'annotation',referenceImages:[]};
 for(const [k,v] of Object.entries({editPrompt:'hello',editAnnotationText:'说明'.repeat(2000),editAspectRatio:'1:1',editResolution:'1k',editOutputFormat:'png',editModel:'gpt-image-2.6-flare'}))ns.els[k]=node(v);
 ns.els.editAppendToggle=node();ns.els.editPromptStats=node();ns.els.editParamsNote=node();ns.els.editUseResponses.checked=true;
 ns.editHasImage=()=>true;ns.getEditResolution=()=> '1k';ns.isEditLocked=()=>false;ns.updateEditControls=()=>{};
 ns.els.model.addEventListener=()=>{};ns.bindEditEvents();ns.els.editPrompt.listeners.input();const before=ns.els.editParamsNote.textContent;
 ns.els.editAppendToggle.checked=true;ns.els.editAppendToggle.listeners.change();assert.notEqual(ns.els.editParamsNote.textContent,before);
 const expected=ns.estimatePrice({editor:true,prompt:ns.getComposedEditPrompt()});assert.match(ns.els.editParamsNote.textContent,new RegExp(ns.formatMicros(expected.unitMicros).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 const annotatedNote=ns.els.editParamsNote.textContent;mode.listeners.change({target:{value:'mask'}});assert.notEqual(ns.els.editParamsNote.textContent,annotatedNote);assert.equal(ns.getComposedEditPrompt(),ns.buildEditPrompt('hello',ns.els.editAnnotationText.value,false,0));
 ns.els.editReferencePreviewGrid=node();load(ns,'edit-references',document);ns.updateEditReferenceControls=()=>{};
 ns.state.edit.referenceImages.push({});ns.renderEditReferences();assert.match(ns.els.editParamsNote.textContent,/不完整/);
 ns.state.edit.referenceImages=[];ns.renderEditReferences();assert.doesNotMatch(ns.els.editParamsNote.textContent,/不完整/);
});
test('actual workspace restore loop never coerces dirty Luna values into opt-in',()=>{
 const source=fs.readFileSync('app/workspace.js','utf8');const line=source.split('\n').find(l=>l.includes('Object.entries(draft.editorFields || {})'));
 for(const value of [undefined,false,true,'false','on']){
  const checkbox={};Object.defineProperty(checkbox,'checked',{get(){return this._checked;},set(v){this._checked=Boolean(v);}});
  const ns={els:{editUseResponses:checkbox}};const draft={editorFields:value===undefined?{}:{editUseResponses:value}};checkbox.checked=false;
  vm.runInNewContext(line,{ns,draft});assert.equal(checkbox.checked,value===true);
 }
});
