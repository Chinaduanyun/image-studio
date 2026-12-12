const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app/mobile-layout.js','utf8');

test('mobile measurement follows visible bottom edge without scrolling or canvas feedback', () => {
  const properties = {};
  const view = {querySelector:()=>({getBoundingClientRect:()=>({height:112})}),style:{setProperty:(k,v)=>properties[k]=v,getPropertyValue:()=>''},getBoundingClientRect:()=>({top:120})};
  const run = source.slice(source.indexOf('    function measure()'),source.indexOf('    const schedule')) + '\nmeasure();';
  let sizes = 0;
  vm.runInNewContext(run, {frame:true,compact:()=>true,document:{querySelector:()=>view,body:{classList:{contains:()=>true}},documentElement:{style:{setProperty:(k,v)=>properties[k]=v}}},window:{innerHeight:800,visualViewport:{height:400,offsetTop:80}},ns:{sizeEditCanvases:()=>sizes++}});
  assert.equal(properties['--mobile-keyboard-offset'],'320px');
  assert.equal(properties['--mobile-visible-height'],'400px');
  assert.equal(properties['--mobile-footer-height'],'112px');
  assert.equal(properties['--mobile-stage-height'],'180px');
  assert.equal(sizes,1);
});

test('mobile count proxy rejects disabled controls/options and dispatches only original select change', () => {
  const start = source.indexOf('      button.onclick = () => {',source.indexOf('const count ='));
  const handler = source.slice(start,source.indexOf('}; numbers.append(button);',start)+1).replace('      button.onclick = ', 'handler = ');
  for (const [disabled,optionDisabled,readOnly,expected] of [[true,false,false,false],[false,true,false,false],[false,false,true,false],[false,false,false,true]]) {
    let changed = false;
    const count = {disabled,value:'1',options:[{value:'4',disabled:optionDisabled}],dispatchEvent:event=>{changed=event.type==='change' && event.bubbles;}};
    const context = {button:{},count,value:'4',compact:()=>true,ns:{isWorkspaceReadOnly:()=>readOnly},Event:class {constructor(type,options){this.type=type;Object.assign(this,options);}}};
    vm.runInNewContext(handler+'; handler();',context);
    assert.equal(changed,expected); assert.equal(count.value,expected?'4':'1');
  }
});

test('mobile destination activation retains account epoch guard across deferred location', () => {
  const start=source.indexOf('    ns.showMobileRegion =');
  const code=source.slice(start,source.indexOf('    ns.resetMobileLayout',start));
  let callback,activated,scrolled=0;
  const ns={state:{accountEpoch:1,session:{user:{}}},activateShellView:name=>activated=name};
  vm.runInNewContext(code,{ns,compact:()=>true,document:{getElementById:()=>null,querySelector:()=>({hidden:false,querySelector:()=>({getBoundingClientRect:()=>({top:200})})})},$ :()=>null,window:{scrollY:0,scrollTo:()=>scrolled++,requestAnimationFrame:fn=>callback=fn}});
  ns.showMobileRegion('workspace','canvas'); assert.equal(activated,'workspace');
  ns.state.accountEpoch++; callback(); assert.equal(scrolled,0);
  ns.showMobileRegion('workspace','settings'); callback(); assert.equal(scrolled,1);
});


test('library/admin viewport geometry refreshes on keyboard dismissal without sizing editor', () => {
  const code = source.slice(source.indexOf('    function measure()'),source.indexOf('    const schedule')) + '\nmeasure();';
  for (const height of [350,800]) {
    const values = {};
    vm.runInNewContext(code,{frame:true,compact:()=>true,document:{querySelector:()=>({}),body:{classList:{contains:()=>false}},documentElement:{style:{setProperty:(k,v)=>values[k]=v}}},window:{innerHeight:800,visualViewport:{height,offsetTop:0}},ns:{sizeEditCanvases:()=>assert.fail('must not size hidden editor')}});
    assert.equal(values['--mobile-keyboard-offset'],`${800-height}px`);
    assert.equal(values['--mobile-visible-height'],`${height}px`);
  }
});

test('routine owned popup cleanup never closes task drawer or invalidates hydration revision', () => {
  const code = source.slice(source.indexOf('    function closeOwned()'),source.indexOf('    // Capture'));
  let revision=0;
  const drawer={open:true,close:()=>revision++};
  const menu={open:true,close() {this.open=false;}}, options={open:true,close() {this.open=false;}};
  vm.runInNewContext(code+'; closeOwned();',{menu,options,$:()=>drawer});
  assert.equal(revision,0); assert.equal(drawer.open,true);
  assert.equal(menu.open,false); assert.equal(options.open,false);
});

test('mobile layer clear cancellation and locks stop original destructive listener', () => {
  const start=source.indexOf("    options.addEventListener('click', event => {");
  const code=source.slice(start,source.indexOf('    const waiting',start));
  for (const [locked,confirm,stopped] of [[false,false,true],[true,true,true],[false,true,false]]) {
    let handler,cancelled=false; const strokes=[1],aux={url:'retained'};
    vm.runInNewContext(code,{options:{addEventListener:(_,fn)=>handler=fn},compact:()=>true,ns:{isEditLocked:()=>locked},window:{confirm:()=>confirm}});
    handler({target:{closest:()=>true},preventDefault:()=>{},stopImmediatePropagation:()=>cancelled=true});
    assert.equal(cancelled,stopped);
    if (!cancelled) { strokes.length=0; delete aux.url; }
    assert.equal(strokes.length,stopped?1:0); assert.equal(aux.url,stopped?'retained':undefined);
  }
});

test('retained resolution readout does not mutate create or edit control values', () => {
  const start=source.indexOf('      for (const prefix');
  const end=source.indexOf('    if (typeof MutationObserver',start);
  const code=source.slice(start,end).replace(/\n    }\n$/, '');
  for (const resolutionValue of ['2k','4k']) {
    const nodes={};
    for (const prefix of ['', 'edit']) {
      nodes[prefix?'editModel':'model']={value:'gpt-image-2'};
      nodes[prefix?'editResolution':'resolution']={value:resolutionValue,closest:()=>({classList:{toggle(){}},after(){}})};
    }
    const retained=new Map();
    const context={$:id=>nodes[id],compact:()=>true,retained,document:{createElement:()=>({})}};
    vm.runInNewContext(code,context);
    for (const node of retained.keys()) { assert.equal(node.value,resolutionValue); assert.equal(retained.get(node).hidden,false); }
    nodes.model.value=nodes.editModel.value='gpt-image-2.6-flare';
    vm.runInNewContext(code,context);
    for (const node of retained.keys()) { assert.equal(node.value,resolutionValue); assert.equal(retained.get(node).hidden,true); }
  }
});
