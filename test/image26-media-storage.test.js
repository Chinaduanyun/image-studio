const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const store=require('../lib/store'),files=require('../lib/openai-image-files');
const {handleStoredImage}=require('../routes/stored-images');
const {cleanupTaskFiles}=require('../lib/image-assets');
const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>');
function response(){return {headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(s,h){this.statusCode=s;Object.assign(this.headers,h);},end(b){this.body=b;}};}
async function get(name,token='owner',thumb=false){const res=response();await handleStoredImage({method:'GET',headers:{authorization:`Bearer ${token}`}},res,`/api/stored-images/${thumb?'thumb/':''}${name}`);return res;}
test('private durable SVG archive replay, receipt evidence, authorized attachments, previews, deletion and race',async()=>{
 const previous=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'image26-media-'));process.env.DATA_DIR=dir;
 try{
  const data=store.emptyStore();for(const email of ['owner@test.invalid','other@test.invalid'])data.users[email]={email,active:true,balanceMicros:100};
  for(const key of ['owner','other'])data.sessions[key]={email:`${key}@test.invalid`,expiresAt:'2999-01-01T00:00:00Z'};
  require('./auth-fixture.cjs').saveFixture(data);
  const policy={mediaPolicy:{profile:'image26-result-v1',expectedFormat:'svg'}};
  await assert.rejects(files.saveAsset('task','input',0,svg,'base',policy),{code:'INVALID_IMAGE'});
  const saved=await files.saveAsset('task','result',0,svg,'result',policy);
  await files.saveAsset('task','result',0,svg,'result',policy);
  await assert.rejects(files.saveAsset('task','result',0,Buffer.from(svg.toString().replace('red','blue')),'result',policy),/Conflicting asset/);
  const realRename=fs.renameSync;fs.renameSync=()=>{throw new Error('injected rename fault');};
  try{assert.throws(()=>files.writeWireReceipt('fault',{body:'paid evidence'}),/injected rename fault/);}finally{fs.renameSync=realRename;}
  assert.equal(files.readWireReceipts('fault')[0].envelope.body,'paid evidence');
  const realSync=fs.fsyncSync;fs.fsyncSync=(fd)=>{if(fs.fstatSync(fd).isFile())throw new Error('injected sync fault');return realSync(fd);};
  try{assert.throws(()=>files.writeWireReceipt('syncfault',{body:'paid evidence'}),/injected sync fault/);}finally{fs.fsyncSync=realSync;}
  assert.equal(files.readWireReceipts('syncfault')[0].envelope.body,'paid evidence');
  files.writeWireReceipt('task',{identity:'a',body:'unsafe paid candidate'});files.writeWireReceipt('task',{identity:'a',body:'unsafe paid candidate'});files.writeWireReceipt('task',{identity:'b',body:'different'});assert.equal(files.readWireReceipts('task').length,2);
  for(const receipt of files.readWireReceipts('task'))assert.equal(fs.statSync(receipt.file).mode&511,384);
  await store.withDataStoreMutation(d=>d.spendLogs.push({id:'task',provider:'openai-direct',type:'generation',status:'completed',settled:true,email:'owner@test.invalid',imageFiles:[saved],inputFiles:[]}));
  assert.equal((await get(saved.fileName,'other')).statusCode,403);assert.equal((await get(saved.fileName,'missing')).statusCode,401);
  const res=await get(saved.fileName);assert.equal(res.statusCode,200);assert.deepEqual(res.body,svg);assert.match(res.headers['Content-Disposition'],/^attachment;/);assert.match(res.headers['Content-Security-Policy'],/default-src 'none'/);assert.equal(res.headers['X-Content-Type-Options'],'nosniff');
  assert.equal((await get(saved.fileName,'owner',true)).headers['Content-Type'],'image/webp');
  // Tombstone during asynchronous open: final authorization must release no bytes.
  const original=fs.readFile;let fired=false;fs.readFile=(fd,callback)=>original(fd,async(err,bytes)=>{if(!fired){fired=true;await store.withDataStoreMutation(d=>{d.spendLogs[0].assetsDeletedAt=new Date().toISOString();});}callback(err,bytes);});
  try{assert.equal((await get(saved.fileName)).statusCode,404);}finally{fs.readFile=original;}
  const log=store.loadDataStore().spendLogs[0];cleanupTaskFiles(log,true);assert.equal(fs.existsSync(path.join(store.getImageStoreDir(),saved.fileName)),false);assert.equal(files.readWireReceipts('task').length,0);assert.equal((await get(saved.fileName,'owner',true)).statusCode,404);
 }finally{if(previous===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=previous;fs.rmSync(dir,{recursive:true,force:true});}
});
