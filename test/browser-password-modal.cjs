// Optional: external Playwright only; disposable data; no deployment.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require('/tmp/image-workspace-browser-tools/node_modules/playwright');
const root=path.resolve(__dirname,'..');
(async()=>{let server,browser;const dir=fs.mkdtempSync(path.join(os.tmpdir(),'password-modal-browser-'));const base='http://127.0.0.1:18793';const phrase='fixture only admin passphrase';try{
 process.env.DATA_DIR=dir;process.env.APP_ORIGIN=base;process.env.ALIPAY_MODE='disabled';
 const {initializeUserAuth}=require(root+'/lib/auth-schema'),{hashPassword}=require(root+'/lib/passwords'),store=require(root+'/lib/store');
 const data=store.emptyStore();const admin=initializeUserAuth({email:'owner@fixture.test',active:true,isAdmin:true,balanceMicros:1230000});admin.passwordCredential=await hashPassword(phrase);admin.passwordVersion=1;data.users[admin.email]=admin;data.users['member@fixture.test']=initializeUserAuth({email:'member@fixture.test',active:true,isAdmin:false,balanceMicros:4560000});data.sessions.legacy={email:admin.email,createdAt:new Date().toISOString(),expiresAt:'2099-01-01'};store.saveDataStore(data);
 // Replace the legacy configuration loader before server consumers load. Empty
 // environment strings alone would still permit config.local.js fallback.
 const preload=path.join(dir,'disabled-provider.cjs');
 fs.writeFileSync(preload,`const fs=require('node:fs'),path=require('node:path');const root=${JSON.stringify(root)};const id=require.resolve(root+'/lib/api-market-config.js');require.cache[id]={id,filename:id,loaded:true,exports:{loadLocalConfig:()=>({}),getLocalApiMarketConfig:()=>({}),loadApiMarketConfig:()=>({apiKey:'',baseUrl:'http://127.0.0.1:1',model:'gpt-image-2'})}};const read=fs.readFileSync;fs.readFileSync=function(file,...args){if(typeof file==='string'&&['config.local.js','.alipay-sandbox.json'].includes(path.basename(file)))throw Error('Private configuration read blocked in browser fixture');return read.call(this,file,...args);};console.log('Fixture provider configuration replaced before startup; private configuration reads blocked');`);
 const fd=fs.openSync('/tmp/alipay-production-20261029/password-modal-browser-server.log','w');server=spawn(process.execPath,['--require',preload,'server.js'],{cwd:root,env:{PATH:process.env.PATH,HOME:dir,DATA_DIR:dir,APP_ORIGIN:base,ALIPAY_MODE:'disabled',HOST:'127.0.0.1',PORT:'18793',ADMIN_EMAIL:'',CPA_CONFIG_FILE:path.join(dir,'absent-cpa'),HYBRID_MARKET_CONFIG_FILE:path.join(dir,'absent-market')},stdio:['ignore',fd,fd]});fs.closeSync(fd);
 for(let i=0;i<70;i++){if(server.exitCode!==null)throw Error('fixture server exited '+server.exitCode);try{if((await fetch(base)).ok)break;}catch{}if(i===69)throw Error('fixture server readiness timeout');await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 for(const width of [1440,390]) {
 const ctx=await browser.newContext({viewport:{width,height:900}}),p=await ctx.newPage();
 await p.goto(base); await p.locator('#emailInput').fill('owner@fixture.test'); await p.locator('#passwordInput').fill(phrase); await p.locator('#passwordInput').press('Enter'); await p.locator('#appShell').waitFor({state:'visible'});
 assert.equal(await p.locator('dialog.password-dialog').count(),0);
 assert.ok((await p.locator('#appShell').boundingBox()).y<150);
 await p.screenshot({path:`/tmp/alipay-production-20261029/password-workspace-${width}.png`});
 await p.locator('#changePasswordBtn').click(); assert.equal(await p.locator('dialog.password-dialog input').count(),2);
 assert.equal(await p.evaluate(()=>document.activeElement.name),'currentPassword');
 await p.screenshot({path:`/tmp/alipay-production-20261029/password-modal-${width}.png`});
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await p.keyboard.press('Escape'); assert.equal(await p.locator('dialog.password-dialog').count(),0);
 await p.locator('#changePasswordBtn').click(); assert.equal(await p.locator('[name=currentPassword]').inputValue(),'');
 await p.locator('[name=currentPassword]').fill('wrong fixture password');await p.locator('[name=password]').fill('replacement fixture password');await p.locator('dialog.password-dialog [type=submit]').click();await p.locator('dialog.password-dialog [role=status]').filter({hasText:'失败'}).waitFor();assert.ok(await p.evaluate(()=>ImageGen.state.session.token));
 await p.waitForTimeout(1100);await p.locator('[name=currentPassword]').fill(phrase);await p.locator('[name=password]').fill('replacement fixture password');await p.locator('dialog.password-dialog [type=submit]').click();await p.locator('dialog.password-dialog').waitFor({state:'detached'});
 assert.equal((await p.evaluate(async()=>{const r=await ImageGen.requestJson('/api/me');return r.ok;})),true);
 // Restore fixture credential through the same actual endpoint for the next viewport.
 await p.locator('#changePasswordBtn').click();await p.locator('[name=currentPassword]').fill('replacement fixture password');await p.locator('[name=password]').fill(phrase);await p.waitForTimeout(1100);await p.locator('dialog.password-dialog [type=submit]').click();await p.locator('dialog.password-dialog').waitFor({state:'detached'});
 await p.evaluate(()=>ImageGen.issuePasswordInvitation('member@fixture.test'));await p.locator('dialog.password-dialog input').fill(phrase);await p.locator('dialog.password-dialog [type=submit]').click();await p.locator('dialog.password-dialog [role=status]').filter({hasText:'仅显示一次'}).waitFor();const invitation=(await p.locator('dialog.password-dialog [role=status]').textContent()).match(/[a-f0-9]{64}/)[0];assert.ok(await p.locator('dialog.password-dialog [type=submit]').isDisabled());await p.keyboard.press('Escape');
 const memberContext=await browser.newContext({viewport:{width,height:900}});const member=await memberContext.newPage();await member.goto(base+'/#activate='+invitation);assert.equal(await member.evaluate(()=>location.hash),'');assert.equal(await member.locator('dialog.password-dialog input').count(),1);assert.equal(await member.locator('[name=currentPassword]').count(),0);assert.equal(await member.evaluate(token=>JSON.stringify({...localStorage,...sessionStorage}).includes(token),invitation),false);
 await member.locator('[name=password]').fill('fixture member password');await member.locator('dialog.password-dialog [type=submit]').click();await member.locator('#loginStatus').filter({hasText:'请登录'}).waitFor();await member.locator('#activatePasswordBtn').click();assert.equal(await member.locator('dialog.password-dialog input').count(),2);assert.equal(await member.locator('[name=currentPassword]').count(),0);await member.keyboard.press('Escape');await memberContext.close();
 // A deferred response after close/reset must not revive session or DOM.
 await p.evaluate(()=>{ImageGen.requestJson=()=>new Promise(resolve=>window.releasePassword=resolve);});
 await p.locator('#changePasswordBtn').click();await p.locator('[name=currentPassword]').fill(phrase);await p.locator('[name=password]').fill('late fixture password');await p.locator('dialog.password-dialog [type=submit]').click();await p.keyboard.press('Escape');
 await p.locator('#changePasswordBtn').click();const activeToken=await p.evaluate(()=>ImageGen.state.session.token);
 await p.evaluate(()=>releasePassword({ok:true,json:{token:'stale-token',user:{email:'stale@test'}}}));await p.waitForTimeout(50);
 assert.equal(await p.evaluate(()=>ImageGen.state.session.token),activeToken);assert.equal(await p.locator('dialog.password-dialog').count(),1);assert.equal(await p.locator('[name=currentPassword]').inputValue(),'');
 await p.evaluate(()=>{ImageGen.resetAccountRuntime();ImageGen.state.session=null;});assert.equal(await p.locator('dialog.password-dialog').count(),0);assert.equal(await p.evaluate(()=>ImageGen.state.session),null);
 console.log(`PASS actual login/workspace, modal focus/Escape, retry/rotation, issuance/redeem/manual, deferred cleanup, no overflow ${width}`);await ctx.close();
 }
 }finally{if(browser)await browser.close();if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),new Promise((_,reject)=>setTimeout(()=>{server.kill('SIGKILL');reject(Error('fixture shutdown timeout'));},5000).unref())]);}fs.rmSync(dir,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
