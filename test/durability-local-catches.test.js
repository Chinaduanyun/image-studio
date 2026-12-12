const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const seed = `const store=require('./lib/store');const d=store.emptyStore();d.users['admin@example.invalid']={email:'admin@example.invalid',active:true,isAdmin:true,balanceMicros:100000000};d.sessions.token={email:'admin@example.invalid',expiresAt:'2999-01-01T00:00:00.000Z'};d.spendLogs.push({id:'image',email:'admin@example.invalid',imageFiles:[{fileName:'fixture.png'}]});require('./test/auth-fixture.cjs').saveFixture(d);const fs=require('node:fs');fs.mkdirSync(store.getImageStoreDir(),{recursive:true});fs.writeFileSync(require('node:path').join(store.getImageStoreDir(),'fixture.png'),'PRIVATE_IMAGE_BYTES');`;
async function child(t, preload = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'durability-child-'));
  const launcher = `const keepAlive=setInterval(()=>{},1000);${seed}${preload};const http=require('node:http');const listen=http.Server.prototype.listen;http.Server.prototype.listen=function(...args){this.once('listening',()=>console.log('PORT='+this.address().port));args[0]=0;return listen.apply(this,args)};require('./server');`;
  const proc = spawn(process.execPath, ['-e', launcher], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, DATA_DIR: dir, APP_ORIGIN: 'http://localhost', PORT: '0', HOST: '127.0.0.1', ADMIN_EMAIL: '', IMAGE_PROVIDER_MODE: '', API_MARKET_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; proc.stdout.on('data', b => output += b); proc.stderr.on('data', b => output += b);
  t.after(async () => { if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGKILL'); await once(proc, 'exit'); } fs.rmSync(dir, { recursive: true, force: true }); });
  async function wait(text) { const end = Date.now() + 8000; while (!output.includes(text)) { if (Date.now() > end || proc.exitCode !== null) assert.fail(output); await new Promise(r => setTimeout(r, 10)); } }
  return { proc, dir, wait, output: () => output, port: () => Number(output.match(/PORT=(\d+)/)?.[1]) };
}
function request(c, url, body) { return fetch(`http://127.0.0.1:${c.port()}${url}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer token', Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); }

const paymentFixture = `
const config={mode:'sandbox',appId:'fixture-app',sellerId:'fixture-seller',returnUrl:'http://localhost/payments/return'};
require('./lib/alipay-config').loadAlipayConfig=()=>config;
require('./lib/alipay-client').createAlipayClient=()=>({verify:async p=>p.sign==='fixture-valid',exec:async()=>({code:'10000',out_trade_no:'sbfixture',total_amount:'0.01',trade_no:'fixture-trade',trade_status:'TRADE_SUCCESS',seller_id:'fixture-seller'})});
d.sandboxPayments={orders:{sbfixture:{id:'sbfixture',key:'fixture-key-123456',account:'admin@example.invalid',mode:'sandbox',appId:config.appId,amountFen:1,creditMicros:10000,status:'pending',createdAt:'2026-01-01T00:00:00.000Z',timeExpire:'2999-01-01T00:00:00.000Z'}},events:[]};
d.spendLogs[0].type='generation';d.spendLogs[0].status='completed';d.spendLogs[0].settled=true;d.spendLogs[0].chargedMicros=100;
store.saveDataStore(d);
`;
const fault = `let armed=false,renames=0,target=1;const rename=fs.promises.rename;fs.promises.rename=async(...a)=>{await rename(...a);if(armed&&String(a[1])===store.getDataFilePath())renames++};process.on('SIGUSR1',async()=>{await store.drainDataStoreMutations();armed=true;console.log('ARMED')});const open=fs.promises.open;fs.promises.open=async(...a)=>{const h=await open(...a);if(String(a[0])===store.getDataDir()){const sync=h.sync.bind(h);h.sync=async()=>{if(armed&&renames===target){armed=false;throw Error('SECRET_SYNC_DETAIL')}return sync()}}return h};`;
async function finishFatal(c) {
  assert.equal((await request(c,'/api/me')).status,503);
  const exit=once(c.proc,'exit');c.proc.kill('SIGTERM');assert.equal((await exit)[0],1,c.output());
}
async function arm(c) { await c.wait('PORT=');c.proc.kill('SIGUSR1');await c.wait('ARMED'); }
async function notify(c, valid=true) {
  return fetch(`http://127.0.0.1:${c.port()}/api/payments/notify`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({app_id:'fixture-app',seller_id:'fixture-seller',sign_type:'RSA2',notify_id:'fixture-notify',sign:valid?'fixture-valid':'invalid',out_trade_no:'sbfixture',total_amount:'0.01',trade_no:'fixture-trade',trade_status:'TRADE_SUCCESS'})});
}
for (const action of ['notify','query']) test(`actual payment ${action} propagates postrename failure as sanitized 503`,{timeout:15000},async t=>{
  const c=await child(t,paymentFixture+fault);await arm(c);
  const res=action==='notify'?await notify(c):await request(c,'/api/payments/sbfixture/query',{});
  assert.equal(res.status,503);assert.doesNotMatch(await res.text(),/success|SECRET_SYNC_DETAIL/);
  const disk=JSON.parse(fs.readFileSync(path.join(c.dir,'app-data.json')));
  assert.equal(disk.users['admin@example.invalid'].sandboxBalanceMicros,10000);
  assert.equal(disk.users['admin@example.invalid'].balanceMicros,100000000);
  assert.equal(disk.sandboxPayments.events.filter(e=>e.type==='credit').length,1);
  assert.equal((await request(c,'/api/payments/sbfixture/query',{})).status,503);
  assert.equal(JSON.parse(fs.readFileSync(path.join(c.dir,'app-data.json'))).sandboxPayments.events.length,1);
  await finishFatal(c);
});
test('second asset deletion completion commit propagates postrename failure as 503',{timeout:15000},async t=>{
  const c=await child(t,paymentFixture+fault+'target=2;');await arm(c);
  const res=await fetch(`http://127.0.0.1:${c.port()}/api/me/logs/image/assets`,{method:'DELETE',headers:{Authorization:'Bearer token',Origin:'http://localhost','x-confirm-delete':'permanent'}});
  assert.equal(res.status,503);assert.doesNotMatch(await res.text(),/SECRET_SYNC_DETAIL/);
  const disk=JSON.parse(fs.readFileSync(path.join(c.dir,'app-data.json')));assert.equal(disk.spendLogs[0].assetDeletionStatus,'complete');assert.equal(disk.users['admin@example.invalid'].balanceMicros,100000000);
  await finishFatal(c);
});
test('ordinary invalid notification, payment error and cleanup failure retain local fallback semantics',{timeout:15000},async t=>{
  const c=await child(t,paymentFixture+`const unlink=fs.unlinkSync;fs.unlinkSync=(file)=>{if(String(file).endsWith('fixture.png'))throw Error('ordinary cleanup');return unlink(file)};`);await c.wait('PORT=');
  const rejected=await notify(c,false);assert.equal(rejected.status,200);assert.equal(await rejected.text(),'fail');
  assert.equal((await request(c,'/api/payments/missing/query',{})).status,400);
  const cleanup=await fetch(`http://127.0.0.1:${c.port()}/api/me/logs/image/assets`,{method:'DELETE',headers:{Authorization:'Bearer token',Origin:'http://localhost','x-confirm-delete':'permanent'}});
  assert.equal(cleanup.status,500);assert.equal((await request(c,'/api/me')).status,200);
  const exit=once(c.proc,'exit');c.proc.kill('SIGTERM');assert.equal((await exit)[0],0,c.output());
});
