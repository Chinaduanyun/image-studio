const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const store = require('../lib/store');
const {saveFixture} = require('./auth-fixture.cjs');
const uploads = require('../lib/direct-image-uploads');
const {quoteDirectImages} = require('../lib/openai-images-pricing');
const {prepareUploadedDescriptor, createOpenAIImageTaskRunner} = require('../lib/openai-image-task-runner');
const {settleDirectTask} = require('../lib/openai-image-billing');

for (const outcome of ['success','unknown']) {
  test(`native staged file edit ${outcome}: one dispatch, cold restart never dispatches`, async t => {
    const previous = process.env.DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-v2-'));
    process.env.DATA_DIR = dir;
    t.after(() => {
      if (previous === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = previous;
      fs.rmSync(dir, {recursive:true, force:true});
    });
    store.saveDataStore(store.emptyStore());
    const email = 'test@example.invalid';
    const baseBytes = await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
    const overlayBytes = await sharp({create:{width:16,height:16,channels:4,background:{r:255,g:0,b:0,alpha:0.5}}}).png().toBuffer();
    const base = await uploads.stageImage(email,baseBytes,{nativeMarkup:true});
    const overlay = await uploads.stageImage(email,overlayBytes,{nativeMarkup:true});
    const options = {model:'gpt-image-2.6-flare',prompt:'test',n:1,width:1024,height:1024,quality:'low',complexity:'high',background:'auto',outputFormat:'png'};
    const quote = quoteDirectImages({...options,resolution:'1k',protocol:'images-edits',priceInputs:[base,overlay]});
    assert.equal(quote.ok,true);
    const descriptor = await prepareUploadedDescriptor({id:'native',email,pricingSnapshot:quote,options,uploadTokens:[base.token],markupToken:overlay.token});
    assert.equal(descriptor.ok,true);
    saveFixture({...store.emptyStore(),users:{[email]:{email,active:true,balanceMicros:10000000-quote.totalMicros}},spendLogs:[{
      id:'native',email,...descriptor.admission,status:'queued',settled:false,pricingSnapshot:quote,
      pricingVersion:quote.pricingVersion,billingPolicy:quote.billingPolicy,fixedQuoteMicros:quote.totalMicros,
      estimatedCostMicros:quote.totalMicros,chargedMicros:quote.totalMicros
    }]});
    let posts = 0, files = 0;
    const runner = createOpenAIImageTaskRunner({onState:settleDirectTask,client:{
      async uploadFile() { return {ok:true,fileId:`file-synthetic${++files}`}; },
      async dispatch(token) {
        posts++;
        assert.equal(token.path,'/v1/images/edits');
        if (outcome === 'unknown') throw new Error('uncertain network write');
        return {ok:true,images:[{index:0,bytes:baseBytes}],delivery:'complete',issues:[],usage:{state:'unknown'}};
      }
    }});
    await runner.start('native',descriptor);
    await runner.start('native',descriptor);
    const frozen = structuredClone(store.loadDataStore().spendLogs[0].pricingSnapshot);
    const cold = createOpenAIImageTaskRunner({onState:settleDirectTask,client:{async dispatch(){assert.fail('cold POST forbidden');}}});
    await cold.recoverLocal();
    await cold.recoverLocal({retry:true});
    const row = store.loadDataStore().spendLogs[0];
    assert.equal(posts,1);
    assert.equal(files,2);
    assert.equal(row.settled,outcome === 'success');
    assert.equal(row.chargedMicros,quote.totalMicros);
    assert.deepEqual(row.pricingSnapshot,frozen);
    assert.equal(row.inputFiles.length,2);
    assert.equal(store.loadDataStore().users[email].balanceMicros,10000000-quote.totalMicros);
    if (outcome === 'success') assert.equal(row.providerStatus,'completed');
    else assert.equal(row.executionState,'submission_unknown');
  });
}
