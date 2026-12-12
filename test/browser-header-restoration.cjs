// Header restoration regression: guarded disposable v2 fixture; external Playwright only.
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
 for(const width of process.env.HEADER_DIAGNOSTIC_390 ? [390] : [1440,1180,390,430]) {
 await new Promise(r=>setTimeout(r,1500));
 const ctx=await browser.newContext({viewport:{width,height:900}}),p=await ctx.newPage();
 await p.goto(base); await p.locator('#emailInput').fill('owner@fixture.test'); await p.locator('#passwordInput').fill(phrase); await p.locator('#passwordInput').press('Enter'); await p.locator('#appShell').waitFor({state:'visible'});
 const stored=await p.evaluate(()=>({token:localStorage.imageGenToken,email:localStorage.imageGenEmail}));
 const restoreContext=await browser.newContext({viewport:{width,height:900}});
 await restoreContext.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 await restoreContext.addInitScript(value=>{localStorage.imageGenToken=value.token;localStorage.imageGenEmail=value.email;},stored);
 const restored=await restoreContext.newPage(); let release;
 await restored.route('**/api/me',async route=>{await new Promise(r=>release=r);await route.fulfill({status:503,json:{error:'fixture unavailable'}});});
 await restored.goto(base);await restored.waitForFunction(()=>ImageGen.state.session?.token);
 assert.equal(await restored.locator('#loginPanel').isVisible(),false);assert.equal(await restored.locator('#appShell').isVisible(),false);
 await restored.screenshot({path:`/tmp/header-loading-${width}.png`});
 release();await restored.locator('#authRestoreRetry').waitFor({state:'visible'});
 assert.equal(await restored.evaluate(()=>localStorage.imageGenToken),stored.token);
 await restored.unroute('**/api/me');
 await restored.route('**/api/me',async route=>{const response=await route.fetch();const body=await response.json();body.user={...body.user,paymentsAvailable:true,paymentMode:'production',paymentAppId:'2021000000000000'};await route.fulfill({response,json:body});});
 await restored.locator('#authRestoreRetry').click();await restored.locator('#appShell').waitFor({state:'visible'});
 assert.equal(await restored.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 assert.equal(await restored.locator('#sandboxRechargeLink').innerText(),'充值');
 assert.equal(await restored.locator('#sandboxRechargeLink').getAttribute('aria-label'),'充值');
 assert.equal(await restored.locator('#sandboxRechargeLink small').count(),0);
 assert.equal(await restored.evaluate(()=>document.querySelector('.preview-account-copy').nextElementSibling.id==='sandboxRechargeLink'&&document.querySelector('#sandboxRechargeLink').nextElementSibling.id==='changePasswordBtn'),true);
 if(width>=1180){const boxes=await Promise.all(['currentUserEmail','currentUserBalance','sandboxRechargeLink','changePasswordBtn','logoutBtn'].map(id=>restored.locator('#'+id).boundingBox()));for(let i=1;i<boxes.length;i++){assert.ok(boxes[i].x>=boxes[i-1].x+boxes[i-1].width);assert.ok(Math.abs(boxes[i].y+boxes[i].height/2-boxes[0].y-boxes[0].height/2)<2);}assert.equal(boxes[2].height,boxes[3].height);assert.equal(boxes[3].height,boxes[4].height);}
 for(const id of ['currentUserEmail','currentUserBalance','sandboxRechargeLink','changePasswordBtn','logoutBtn']){await restored.locator('#'+id).evaluate(el=>el.scrollIntoView({block:'nearest',inline:'nearest'}));await restored.waitForFunction(({id,width})=>{const el=document.getElementById(id);if(!el)return false;const b=el.getBoundingClientRect();return b.width>0&&b.x>=0&&b.right<=width;},{id,width});}
 await restored.screenshot({path:`/tmp/header-restored-${width}.png`});
 await restoreContext.close();
 if(width===430){await ctx.close();console.log('PASS restore/retry/no overflow 430; password smoke covered previous widths');continue;}
 assert.equal(await p.locator('dialog.password-dialog').count(),0);
 assert.ok((await p.locator('#appShell').boundingBox()).y<250);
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
 const activationStored=await p.evaluate(()=>({token:localStorage.imageGenToken,email:localStorage.imageGenEmail}));
 const memberContext=await browser.newContext({viewport:{width,height:900}});await memberContext.addInitScript(value=>{localStorage.imageGenToken=value.token;localStorage.imageGenEmail=value.email;},width===1180?stored:activationStored);const member=await memberContext.newPage();member.on('response',response=>{const path=new URL(response.url()).pathname;if(path.startsWith('/api/'))console.log('SANITIZED status',width,path,response.status());});member.on('pageerror',error=>console.log('SANITIZED pageerror',error.name));let releaseConfig;
 if(width===390)await member.route('**/api/me',route=>route.fulfill({status:503,json:{error:'fixture'}}));await member.route('**/api/public-config',async route=>{await new Promise(r=>releaseConfig=r);await route.continue();});await member.goto(base+'/#activate='+invitation);assert.equal(await member.evaluate(()=>location.hash),'');assert.equal(await member.locator('dialog.password-dialog').count(),0);assert.equal(await member.locator('#loginPanel').isVisible(),false);releaseConfig();if(width===390){await member.locator('#authRestoreRetry').waitFor({state:'visible'});assert.equal(await member.locator('dialog.password-dialog').count(),0);await member.unroute('**/api/me');await member.unroute('**/api/public-config');await member.locator('#authRestoreRetry').click();}await member.locator('dialog.password-dialog').waitFor({state:'visible'}).catch(async error=>{console.log('SANITIZED activation diagnostic',width,await member.evaluate(()=>({restoring:ImageGen.state.authRestoring,error:Boolean(ImageGen.state.authRestoreError),settled:ImageGen.state.authIdentitySettled,session:Boolean(ImageGen.state.session),user:Boolean(ImageGen.state.session?.user),stored:Boolean(localStorage.imageGenToken),dialog:Boolean(document.querySelector('dialog.password-dialog'))})));throw error;});assert.equal(await member.evaluate(()=>location.hash.startsWith('#activate=')),false);assert.equal(await member.locator('dialog.password-dialog input').count(),1);assert.equal(await member.locator('[name=currentPassword]').count(),0);assert.equal(await member.evaluate(token=>JSON.stringify({...localStorage,...sessionStorage}).includes(token),invitation),false);
 await member.locator('[name=password]').fill('fixture member password');await member.locator('dialog.password-dialog [type=submit]').click();await member.locator('dialog.password-dialog').waitFor({state:'detached'});assert.match(await member.locator('#loginStatus').textContent(),/请登录/);await member.evaluate(()=>{ImageGen.state.session=null;ImageGen.renderAuthState();});await member.locator('#activatePasswordBtn').click();assert.equal(await member.locator('dialog.password-dialog input').count(),2);assert.equal(await member.locator('[name=currentPassword]').count(),0);await member.keyboard.press('Escape');await memberContext.close();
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
