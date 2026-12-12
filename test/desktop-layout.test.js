const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app/mobile-layout.js','utf8');
// Run the actual original-node ownership functions against a small DOM model.
class Node {
 constructor(name){this.name=name;this.children=[];this.isConnected=true;}
 insertBefore(node,before=null){if(node.parentNode)node.remove();const i=before?this.children.indexOf(before):this.children.length;this.children.splice(i,0,node);node.parentNode=this;}
 append(...nodes){for(const n of nodes)this.insertBefore(n);}
 before(node){this.parentNode.insertBefore(node,this);}
 remove(){if(this.parentNode){this.parentNode.children.splice(this.parentNode.children.indexOf(this),1);this.parentNode=null;}}
 contains(node){return this.children.includes(node);}
}
test('desktop ownership returns original nodes and regenerated recharge anchor before phone migration',()=>{
 const original=new Node('original'), account=new Node('account'), desktopActions=new Node('actions');
 const ids={};for(const id of ['currentUserEmail','adminToggleBtn','changePasswordBtn','logoutBtn','taskCapsule']){ids[id]=new Node(id);original.append(ids[id]);}
 const desktopTrigger=new Node('trigger');account.append(desktopTrigger);
 const desktopMenu={open:false,close(){this.open=false;}};
 let mobile=false,focus=0;desktopTrigger.focus=()=>focus++;
 const context={desktopMoves:new Map(),desktopActions,desktopTrigger,desktopMenu,account,compact:()=>mobile,ns:{state:{session:{user:{}}}},$:id=>ids[id],document:{createComment:()=>new Node('marker'),querySelector:()=>null}};
 const code=source.slice(source.indexOf('    function desktopMove'),source.indexOf("    const menu = dialog"));
 // Event wiring is intentionally exercised separately from the ownership functions.
 context.desktopMenu.addEventListener=()=>{};
 vm.runInNewContext(code+'; syncDesktop();',context);
 assert.equal(ids.logoutBtn.parentNode,desktopActions);assert.equal(ids.taskCapsule.parentNode,account);
 ids.logoutBtn.disabled=true;ids.logoutBtn.listener=()=>71;
 ids.sandboxRechargeLink=new Node('recharge');desktopActions.insertBefore(ids.sandboxRechargeLink,ids.changePasswordBtn);
 vm.runInNewContext('syncDesktop(); syncDesktop();',context);
 assert.equal(context.desktopMoves.size,5);
 mobile=true;vm.runInNewContext('restoreDesktop(); syncDesktop();',context);
 assert.equal(context.desktopMoves.size,0);assert.equal(ids.logoutBtn.parentNode,original);
 assert.equal(ids.logoutBtn.disabled,true);assert.equal(ids.logoutBtn.listener(),71);
 assert.equal(ids.sandboxRechargeLink.parentNode,original);
 assert.equal(original.children.indexOf(ids.sandboxRechargeLink)+1,original.children.indexOf(ids.changePasswordBtn));
 mobile=false;vm.runInNewContext('syncDesktop();',context);
 assert.equal(ids.sandboxRechargeLink.parentNode,desktopActions);
 desktopMenu.open=true;vm.runInNewContext('closeDesktop(false);',context);assert.equal(desktopMenu.open,false);assert.equal(focus,0);
 desktopMenu.open=true;vm.runInNewContext('closeDesktop();',context);assert.equal(focus,1);
});
