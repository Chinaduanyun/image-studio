const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const store = require('../lib/store');
const {saveFixture} = require('./auth-fixture.cjs');
const {quoteDirectImages} = require('../lib/openai-images-pricing');
const {prepareDirectDescriptor, createOpenAIImageTaskRunner} = require('../lib/openai-image-task-runner');
const {settleDirectTask} = require('../lib/openai-image-billing');

for (const format of ['png', 'svg', 'gif']) {
  test(`wire-only ${format} receipt survives cold recovery without another POST or refund`, async t => {
    const previous = process.env.DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-recovery-'));
    process.env.DATA_DIR = dir;
    t.after(() => {
      if (previous === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = previous;
      fs.rmSync(dir, {recursive:true, force:true});
    });
    const options = {model:'gpt-image-2.6-flare', prompt:'test', n:1, width:1024, height:1024,
      quality:'low', complexity:'high', background:'auto', outputFormat:format,
      ...(format === 'gif' ? {frameCount:9, frameDurationMs:200} : {})};
    const quote = quoteDirectImages({pricingVersion:"openai-direct-fixed-format-v3",...options, resolution:'1k', protocol:'responses-background'});
    assert.equal(quote.ok, true);
    const descriptor = await prepareDirectDescriptor({id:'wire', email:'test@example.invalid',
      pricingSnapshot:quote, options, mainModel:'gpt-6.1-terra'});
    assert.equal(descriptor.ok, true);
    saveFixture({...store.emptyStore(), users:{'test@example.invalid':{email:'test@example.invalid', active:true, balanceMicros:100000000-quote.totalMicros}},
      spendLogs:[{id:'wire', email:'test@example.invalid', ...descriptor.admission, status:'queued', settled:false,
        pricingSnapshot:quote, pricingVersion:quote.pricingVersion, billingPolicy:quote.billingPolicy,
        fixedQuoteMicros:quote.totalMicros, estimatedCostMicros:quote.totalMicros, chargedMicros:quote.totalMicros}]});
    const bytes = format === 'png' ? await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer() :
      Buffer.from(format === 'svg' ? '<svg><script>alert(1)</script></svg>' : 'GIF89a-invalid');
    let posts = 0;
    const runner = createOpenAIImageTaskRunner({onState:settleDirectTask, client:{
      async submit(token, context) {
        posts++;
        await context.onWire(Buffer.from(JSON.stringify({id:'resp_wire',status:'completed',output:[{type:'image_generation_call',result:bytes.toString('base64')}]})));
        throw new Error('crash after wire journal');
      },
      async retrieve() { assert.fail('GET forbidden'); }
    }});
    await runner.start('wire', descriptor);
    const cold = createOpenAIImageTaskRunner({onState:settleDirectTask, client:{
      async submit() { assert.fail('POST forbidden'); }, async retrieve() { assert.fail('GET forbidden'); }
    }});
    await cold.recoverLocal();
    await cold.recoverLocal({retry:true});
    const row = store.loadDataStore().spendLogs[0];
    assert.equal(posts, 1);
    assert.equal(row.chargedMicros, quote.totalMicros);
    assert.equal(row.settled, format === 'png');
    if (format === 'png') assert.equal(row.status, 'completed');
    else assert.equal(row.status, 'attention_required');
    assert.equal(store.loadDataStore().users['test@example.invalid'].balanceMicros,100000000-quote.totalMicros);
  });
}
