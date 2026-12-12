const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const sharp=require('sharp');
const store=require('../lib/store');
const {prepareDirectDescriptor,createOpenAIImageTaskRunner}=require('../lib/openai-image-task-runner');
test('asset rename failure retains all paid siblings, explicit local retry restores metadata without POST',async()=>{
 const prior=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'p2a-archive-'));process.env.DATA_DIR=dir;
 const rename=fs.renameSync;let calls=0;
 try {
  store.saveDataStore(store.emptyStore());
  const png=await sharp({create:{width:16,height:16,channels:3,background:'red'}}).png().toBuffer();
  const d=await prepareDirectDescriptor({id:'archive',email:'test@example.invalid',pricingSnapshot:{opaque:true},options:{model:'gpt-image-2.5-sunburst',quality:'low',width:1024,height:1024,prompt:'test',n:4}});
  await store.withDataStoreMutation(data=>data.spendLogs.push({id:'archive',email:'test@example.invalid',pricingSnapshot:{opaque:true},settled:false,status:'queued',...d.admission}));
  const runner=createOpenAIImageTaskRunner({client:{async dispatch(){calls++;return {ok:true,images:[{index:0,bytes:png},{index:2,bytes:png}],usage:{state:'unknown'},issues:[{index:1,code:'invalid_image'}],delivery:'partial'};}}});
  fs.renameSync=function(a,b){if(String(b).includes('_result_2.'))throw new Error('archive fault');return rename.apply(this,arguments);};
  assert.equal((await runner.start('archive',d)).state,'attention_required');
  fs.renameSync=rename;
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'pending-results/archive.json'))).images.length,2);
  await runner.recoverLocal({retry:true});const row=store.loadDataStore().spendLogs[0];assert.equal(row.imageFiles.length,2);assert.equal(row.delivery,'partial');assert.equal(row.settled,false);assert.equal(calls,1);
 } finally {fs.renameSync=rename;if(prior===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=prior;fs.rmSync(dir,{recursive:true,force:true});}
});
