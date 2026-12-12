// One disposable process per crash/restart. Provider calls are counted on disk,
// even if the runner catches an exception. Never use a network transport here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const sharp = require('sharp');
const store = require('../lib/store');
const disk = require('../lib/openai-image-files');
const hybrid = require('../lib/image-task-runner');
const { prepareDirectDescriptor, createOpenAIImageTaskRunner } = require('../lib/openai-image-task-runner');
const { settleDirectTask } = require('../lib/openai-image-billing');
const { quoteDirectImages } = require('../lib/openai-images-pricing');
const { handleMe } = require('../routes/me');
const [phase, fault] = process.argv.slice(2);
const dir = process.env.DATA_DIR;
assert.ok(dir && path.basename(dir).startsWith('phase2-recovery-'));
const email = 'offline@example.invalid', id = 'phase2';
const record = event => fs.appendFileSync(path.join(dir,'events'), `${event}\n`);
const current = () => store.loadDataStore().spendLogs[0];
const image = path.join(store.getImageStoreDir(),`${id}_result_0.png`);
const options = {model:'gpt-image-2.6-flare',prompt:'test',n:1,width:1024,height:1024,quality:'low',complexity:'high',background:'auto',outputFormat:'png'};
const background = fault === 'background-conflict';
const quote = quoteDirectImages({...options,resolution:'1k',protocol:background ? 'responses-background' : 'images-generations'});
const balance = 100000000 - quote.totalMicros;
const crash = () => process.exit(71);
const forbidden = () => { record('unexpected'); throw new Error('provider forbidden'); };
const client = {dispatch:forbidden,submit:forbidden,retrieve:forbidden};
async function settle(key) {
  const changed = await settleDirectTask(key);
  if (changed) record('settled');
  return changed;
}
async function remove() {
  const req = Readable.from([]);
  req.method = 'DELETE';
  req.headers = {authorization:'Bearer fixture','x-confirm-delete':'permanent','x-delete-work':'true'};
  const res = {writeHead(status){this.status=status;},end(){},setHeader(){}};
  const route = `/api/me/logs/${id}/assets`;
  await handleMe(req,res,route,new URL(route,'http://localhost'));
  return res.status;
}
async function main() {
  const png = await sharp({create:{width:16,height:16,channels:3,background:'#123'}}).png().toBuffer();
  const quick = fault.startsWith('quick');
  if (phase === 'start') {
    const descriptor = await prepareDirectDescriptor({id,email,pricingSnapshot:quote,options,mainModel:quote.mainModel});
    assert.ok(descriptor.ok && quote.ok);
    const row = {id,email,type:'generation',settled:false,status:'queued',estimatedCostMicros:quote.totalMicros,chargedMicros:quote.totalMicros,imageFiles:[],imageUrls:[]};
    if (quick) hybrid.initializeHybridLog(row);
    else Object.assign(row,descriptor.admission,{pricingSnapshot:quote,pricingVersion:quote.pricingVersion,billingPolicy:quote.billingPolicy,fixedQuoteMicros:quote.totalMicros});
    require('./auth-fixture.cjs').saveFixture({...store.emptyStore(),users:{[email]:{email,active:true,balanceMicros:balance}},sessions:{fixture:{email,expiresAt:'2999-01-01T00:00:00Z'}},spendLogs:[row]});
    const write = fs.writeFileSync;
    fs.writeFileSync = (fd,bytes,...args) => {
      if (typeof fd === 'number') {
        const target = fs.readlinkSync(`/proc/self/fd/${fd}`);
        if ((fault.endsWith('partial-image') && target.startsWith(`${image}.`)) ||
            (fault === 'partial-receipt' && target.endsWith('/phase2.json.tmp'))) {
          write(fd,bytes.subarray(0,9)); crash();
        }
      }
      return write(fd,bytes,...args);
    };
    if (quick) {
      if (fault === 'quick-commit') {
        const rename = fs.promises.rename;
        fs.promises.rename = async (from,to) => {
          if (to === store.getDataFilePath() && fs.existsSync(image)) crash();
          return rename(from,to);
        };
      }
      await hybrid.startTask(id,{prompt:'test',n:1},{cpa:async()=>{record('post');return [{base64:png.toString('base64')}];}});
    } else {
      client.dispatch = async (_,context) => {
        record('post');
        await context.onWire(Buffer.from(JSON.stringify({data:[{b64_json:png.toString('base64')}]})));
        if (fault === 'wire') crash();
        return {ok:true,images:[{index:0,bytes:png}],delivery:'complete',issues:[]};
      };
      if (background) client.submit = async () => {
        record('post');
        return {ok:true,responseId:'resp_phase2',status:'completed',terminal:true,result:{ok:true,images:[{index:0,bytes:png}],delivery:'complete'}};
      };
      if (fault === 'archive' || fault === 'delete-race') disk.saveAsset = async () => { throw new Error('simulated disk failure'); };
      const runner = createOpenAIImageTaskRunner({client,onState:async key=>{
        if (current().executionState === 'result_ready') {
          if (fault === 'post-commit' || fault === 'delete-interrupted') {
            assert.equal(await settle(key),true);
            if (fault === 'delete-interrupted') {
              const unlink = fs.unlinkSync;
              fs.unlinkSync = file => { if (file === image) crash(); return unlink(file); };
              await remove();
              assert.fail('did not interrupt cleanup');
            }
          }
          crash();
        }
        return settle(key);
      }});
      await runner.start(id,descriptor);
      assert.equal(current().settled,false); assert.ok(disk.readSpool(id));
      crash();
    }
    assert.fail('fault not reached');
  }
  const runner = createOpenAIImageTaskRunner({client,onState:settle});
  if (fault === 'delete-interrupted' && current().assetDeletionStatus === 'pending') {
    assert.ok(current().assetsDeletedAt && fs.existsSync(image));
  }
  await hybrid.recoverTasks(true,{network:false});
  if (phase === 'race') {
    const save = disk.saveAsset;
    let release, entered;
    const paused = new Promise(resolve=>{entered=resolve;});
    const gate = new Promise(resolve=>{release=resolve;});
    disk.saveAsset = async (...args)=>{entered();await gate;return save(...args);};
    const operation = runner.recoverLocal(); await paused;
    assert.equal(await remove(),409);
    await runner.recoverLocal({retry:true});
    release(); await operation;
    assert.equal(current().settled,true);
    assert.equal(await remove(),200); assert.equal(await remove(),200);
  }
  for (let i=0;i<2;i++) {
    await runner.recoverLocal({retry:true}); await runner.pollPending({force:true});
    await hybrid.recoverTasks(false,{cpa:forbidden,marketAdapter:{submit:forbidden,poll:forbidden}});
  }
  const data = store.loadDataStore(), log = current();
  assert.equal(data.spendLogs.length,1); assert.equal(data.users[email].balanceMicros,balance);
  assert.equal(log.chargedMicros,quote.totalMicros);
  if (phase === 'blocked') {
    assert.equal(log.settled,false); assert.equal(log.status,'attention_required');
    if (background) assert.ok(disk.readSpool(id)); else assert.ok(disk.readWireReceipts(id).length);
  } else {
    assert.equal(log.settled,true); assert.equal(log.actualCostMicros,quote.totalMicros);
    if (fault === 'delete-race' || fault === 'delete-interrupted') {
      assert.ok(log.assetsDeletedAt); assert.equal(log.assetDeletionStatus,'complete');
      if (fault === 'delete-race') assert.ok(log.hiddenFromHistory);
      assert.deepEqual(log.imageUrls,[]); assert.deepEqual(log.imageFiles,[]);
      assert.equal(fs.existsSync(image),false); assert.equal(disk.readSpool(id),null);
      assert.equal(disk.readWireReceipts(id).length,0);
    } else {
      assert.equal(log.status,'completed'); assert.deepEqual(fs.readFileSync(image),png);
    }
  }
  process.stdout.write('verified');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
