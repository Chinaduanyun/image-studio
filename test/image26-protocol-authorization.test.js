const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createRuntimeLoader} = require('../lib/openai-images-config');
const {loadV2Access, configurationFingerprint} = require('../lib/openai-image-access');

test('old operator waiver cannot enable v2 and v2 grants are operation-specific', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-authorization-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const key = path.join(dir, 'key');
  const proof = path.join(dir, 'proof');
  fs.writeFileSync(key, JSON.stringify({apiKey:'synthetic',proxyUrl:'http://proxy.invalid'}), {mode:0o600});
  const runtime = createRuntimeLoader(key)();
  const evidence = {version:1, configurationFingerprint:configurationFingerprint(runtime),
    mainModel:'gpt-6.1-terra', imageModels:['gpt-image-2.5-flare','gpt-image-2.5-sunburst'],
    method:'operator-authorized-without-live-test', authorizedAt:new Date().toISOString()};
  fs.writeFileSync(proof, JSON.stringify(evidence), {mode:0o600});
  for (const operation of ['generation','edit','mask','markup','gif','svg']) {
    assert.equal(loadV2Access(proof, runtime, operation, {operator:true}), false);
  }
  fs.writeFileSync(proof, JSON.stringify({...evidence,version:2,
    imageModels:['gpt-image-2.6-flare','gpt-image-2.6-sunburst'],operations:['markup']}));
  assert.equal(loadV2Access(proof, runtime, 'markup', {operator:true}), true);
  assert.equal(loadV2Access(proof, runtime, 'generation', {operator:true}), false);
  assert.equal(loadV2Access(proof, runtime, 'svg', {operator:true}), false);
  assert.equal(loadV2Access(proof, runtime, 'markup'), false);
});
