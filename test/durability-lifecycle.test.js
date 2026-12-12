const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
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
function locked(c) { assert.equal(c.proc.exitCode, null); assert.throws(() => require('../lib/store-lock').acquireStoreLock(c.dir), /lock|writer|running/i); }
function request(c, url, body) { return fetch(`http://127.0.0.1:${c.port()}${url}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer token', Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); }
const fault = `let armed=false,renamed=false;const rename=fs.promises.rename;fs.promises.rename=async(...args)=>{await rename(...args);if(armed&&String(args[1])===store.getDataFilePath())renamed=true};process.on('SIGUSR1',async()=>{await store.drainDataStoreMutations();armed=true;console.log('ARMED')});const open=fs.promises.open;fs.promises.open=async(...args)=>{const h=await open(...args);if(String(args[0])===store.getDataDir()){const sync=h.sync.bind(h);h.sync=async()=>{if(armed&&renamed){armed=false;throw new Error('SECRET_FAULT_DETAIL')}return sync()}}return h};let syncCount=0;`;
const balance = '/api/admin/users/admin%40example.invalid/balance';
test('triggering uncertain real balance HTTP mutation and later requests are sanitized 503', { timeout: 15000 }, async t => {
  const c = await child(t, fault); await c.wait('PORT='); c.proc.kill('SIGUSR1'); await c.wait('ARMED');
  const response = await request(c, balance, { deltaMicros: 250, reason: 'fixture' });
  assert.equal(response.status, 503, await response.clone().text()); assert.doesNotMatch(await response.text(), /SECRET|uncertain|balanceMicros/);
  assert.equal((await request(c, '/api/me')).status, 503);
  assert.equal((await request(c, balance, { deltaMicros: 250 })).status, 503);
  const disk = JSON.parse(fs.readFileSync(path.join(c.dir, 'app-data.json'))); assert.equal(disk.users['admin@example.invalid'].balanceMicros, 100000250);
  const exit = once(c.proc, 'exit'); c.proc.kill('SIGTERM'); assert.equal((await exit)[0], 1);
});
test('delayed original image read observes fatal state via awaited route, no bytes or uncaught exception', { timeout: 15000 }, async t => {
  const c = await child(t, fault + `const read=fs.readFile;let release;fs.readFile=function(file,...args){const cb=args.pop();if(String(file).endsWith('fixture.png') || (typeof file==='number' && (()=>{const actual=fs.fstatSync(file),expected=fs.statSync(require('node:path').join(process.env.DATA_DIR,'images','fixture.png'));return actual.ino===expected.ino&&actual.dev===expected.dev;})())){console.log('IMAGE_HELD');release=()=>read.call(fs,file,...args,cb)}else return read.call(fs,file,...args,cb)};process.on('SIGUSR2',()=>release());`);
  await c.wait('PORT='); const image = request(c, '/api/stored-images/fixture.png'); await c.wait('IMAGE_HELD');
  c.proc.kill('SIGUSR1'); await c.wait('ARMED'); assert.equal((await request(c, balance, { deltaMicros: 1 })).status, 503);
  c.proc.kill('SIGUSR2'); const response = await image; assert.equal(response.status, 503, await response.clone().text()); assert.doesNotMatch(await response.text(), /PRIVATE_IMAGE_BYTES/);
  assert.equal(c.proc.exitCode, null); assert.doesNotMatch(c.output(), /uncaught|SECRET_FAULT_DETAIL/);
  const exit = once(c.proc, 'exit'); c.proc.kill('SIGTERM'); assert.equal((await exit)[0], 1);
});
for (const phase of ['initialize', 'disk-recovery']) test(`shutdown during gated ${phase} drains startup without late listen or timer`, { timeout: 15000 }, async t => {
  const setup = phase === 'initialize' ? `const original=store.initializeDataStore;store.initializeDataStore=async()=>{console.log('START_HELD');await new Promise(r=>process.once('SIGUSR2',r));return original()};` : `const runner=require('./lib/image-task-runner');const original=runner.recoverTasks;runner.recoverTasks=async(...args)=>{if(args[0]&&args[1]?.network===false){console.log('START_HELD');await new Promise(r=>process.once('SIGUSR2',r))}return original(...args)};`;
  const c = await child(t, setup + `const interval=global.setInterval;global.setInterval=(...args)=>{console.log('TIMER_INSTALLED');return interval(...args)};`);
  await c.wait('START_HELD'); const exit = once(c.proc, 'exit'); c.proc.kill('SIGTERM'); await new Promise(r => setTimeout(r, 60)); locked(c);
  c.proc.kill('SIGUSR2'); assert.equal((await exit)[0], 0, c.output()); assert.doesNotMatch(c.output(), /PORT=|TIMER_INSTALLED|Local server listening/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(c.dir, 'app-data.json'))).version, 2);
});
test('disconnected legacy HTTP submission retains writer lock through provider outcome commit', { timeout: 15000 }, async t => {
  const preload = `require('./lib/api-market-config').loadApiMarketConfig=()=>({apiKey:'fixture',baseUrl:'https://api.apimart.ai',quickBatchEnabled:false});let release;let calls=0;require('./lib/api-market-client').requestApiMarket=async()=>{calls++;console.log('PROVIDER_HELD');await new Promise(r=>release=r);return {status:200,text:JSON.stringify({task_id:'fixture-task-id'})}};process.on('SIGUSR2',()=>{console.log('PROVIDER_CALLS='+calls);release()});`;
  const c = await child(t, preload); await c.wait('PORT=');
  const req = http.request({ host: '127.0.0.1', port: c.port(), path: '/api/api-market/v1/images/generations', method: 'POST', headers: { Authorization: 'Bearer token', Origin: 'http://localhost', 'Content-Type': 'application/json' } });
  req.on('response',res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>console.error('FIXTURE_RESPONSE',res.statusCode,body))});req.on('error', () => {}); req.end(JSON.stringify({ model: 'gpt-image-2', prompt: 'synthetic fixture', n: 1, size: '1024x1024' }));
  await c.wait('PROVIDER_HELD'); req.destroy(); const exit = once(c.proc, 'exit'); c.proc.kill('SIGTERM'); await new Promise(r => setTimeout(r, 80)); locked(c);
  c.proc.kill('SIGUSR2'); assert.equal((await exit)[0], 0, c.output());
  const logs = JSON.parse(fs.readFileSync(path.join(c.dir, 'app-data.json'))).spendLogs;
  assert.ok(logs.some(log => log.taskId === 'fixture-task-id')); assert.match(c.output(), /PROVIDER_CALLS=1/);
});
