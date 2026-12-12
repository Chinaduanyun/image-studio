const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require('/tmp/image-workspace-browser-tools/node_modules/playwright');
(async()=>{const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'production-browser-')),base='http://127.0.0.1:18794',phrase='fixture payment password';let server,browser;
try{
 process.env.DATA_DIR=dir;process.env.APP_ORIGIN=base;
 const store=require('../lib/store'),{initializeUserAuth}=require('../lib/auth-schema'),{hashPassword}=require('../lib/passwords');
 const data=store.emptyStore(),user=initializeUserAuth({email:'owner@fixture.test',active:true,isAdmin:true,balanceMicros:1230000});user.passwordCredential=await hashPassword(phrase);user.passwordVersion=1;data.users[user.email]=user;await store.saveDataStore(data);
 const preload=path.join(dir,'fixture.cjs');fs.writeFileSync(preload,`
 const root=${JSON.stringify(root)};
 const deny=()=>{throw Error('Fixture outbound forbidden');};
 require('node:http').request=require('node:https').request=deny;require('node:net').connect=require('node:tls').connect=deny;global.fetch=deny;
 const fs=require('node:fs'),path=require('node:path'),read=fs.readFileSync;fs.readFileSync=function(file,...args){if(typeof file==='string'&&['config.local.js','.alipay-sandbox.json'].includes(path.basename(file)))throw Error('Private read forbidden');return read.call(this,file,...args);};
 function inject(file,exports){const id=require.resolve(root+file);require.cache[id]={id,filename:id,loaded:true,exports};}
 inject('/lib/api-market-config.js',{loadLocalConfig:()=>({}),getLocalApiMarketConfig:()=>({}),loadApiMarketConfig:()=>({apiKey:'',baseUrl:'http://127.0.0.1:1',model:'gpt-image-2'})});
 const config=Object.freeze({mode:'production',appId:'2021000000000000',sellerId:'2088000000000000',returnUrl:${JSON.stringify(base+'/payments/return')},gateway:'https://openapi.alipay.com/gateway.do'});
 inject('/lib/alipay-production-config.js',{loadProductionAlipayConfig:()=>config});
 inject('/lib/alipay-production-client.js',{createProductionAlipayClient:()=>({binding:Object.freeze({mode:config.mode,appId:config.appId,sellerId:config.sellerId}),verify:async()=>true,exec:async()=>{throw Error('No browser reconciliation network');},page:order=>'<form method="post" action="https://openapi.alipay.com/gateway.do"><input type="hidden" name="out_trade_no" value="'+order.id+'"><script>throw Error("must strip")</script></form>'})});
 console.log('Fixture egress guard/config/client installed before consumers');`);
 const log=fs.openSync('/tmp/alipay-production-20261029/integration-browser-server.log','w');server=spawn(process.execPath,['--require',preload,'server.js'],{cwd:root,env:{PATH:process.env.PATH,HOME:dir,DATA_DIR:dir,APP_ORIGIN:base,ALIPAY_MODE:'production',HOST:'127.0.0.1',PORT:'18794',ADMIN_EMAIL:'',CPA_CONFIG_FILE:path.join(dir,'absent'),HYBRID_MARKET_CONFIG_FILE:path.join(dir,'absent2')},stdio:['ignore',log,log]});fs.closeSync(log);
 for(let i=0;i<100;i++){if(server.exitCode!==null)throw Error('server exited');try{if((await fetch(base)).ok)break;}catch{}await new Promise(r=>setTimeout(r,50));}
 browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 for(const width of [1440,390]){
  const ctx=await browser.newContext({viewport:{width,height:900}}),p=await ctx.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin===base)return route.continue();if(u.origin==='https://openapi.alipay.com'&&u.pathname==='/gateway.do'&&route.request().method()==='POST')return route.fulfill({contentType:'text/html',body:'fixture intercepted cashier'});return route.abort();});
  await p.goto(base);await p.locator('#emailInput').fill(user.email);await p.locator('#passwordInput').fill(phrase);await p.locator('#passwordInput').press('Enter');await p.locator('#sandboxRechargeLink').waitFor();assert.equal(await p.locator('#sandboxRechargeLink').innerText(),'充值');await p.locator('#sandboxRechargeLink').click();await p.locator('#refresh:not(:disabled)').waitFor();
  assert.equal(await p.locator('[data-tier]').count(),4);assert.equal(await p.locator('#create').innerText(),'充值 ¥10.00');assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.doesNotMatch(await p.locator('body').innerText(),/支付宝支付|充值真实账户余额|付款确认后充值到账|余额可用于图片生成|付款状态由服务端确认|上次提交仍待确认|待付款/);
  await p.screenshot({path:`/tmp/alipay-production-20261029/integration-payments-${width}.png`});
  await p.locator('[data-tier="custom"]').click();await p.locator('#customAmount').fill('12.34');const payloads=[];
  await p.route(base+'/api/payments',route=>{if(route.request().method()==='POST'){payloads.push(route.request().postDataJSON());return route.abort();}return route.continue();});
  await p.locator('#create').click();await p.locator('#status').filter({hasText:'结果未知'}).waitFor();await p.reload();await p.locator('#refresh:not(:disabled)').waitFor();assert.equal(await p.locator('#status').innerText(),'');assert.equal(await p.locator('#customAmount').inputValue(),'12.34');await p.locator('#create').click();await p.locator('#status').filter({hasText:'结果未知'}).waitFor();assert.equal(payloads[0].key,payloads[1].key);
  await p.unroute(base+'/api/payments');await p.locator('#create').click();await p.waitForURL('https://openapi.alipay.com/**');
  await p.goto(base+'/payments/return?trade_status=TRADE_SUCCESS&redirect=https://example.test');assert.equal(new URL(p.url()).pathname,'/');assert.equal(new URL(p.url()).search,'');await p.locator('#appShell').waitFor({state:'visible'});
  await p.goto(base+'/payments');await p.locator('#refresh:not(:disabled)').waitFor();
  const expectedOrders=width===1440?1:2; // Both viewports use the same fixture account and store.
  assert.equal(await p.locator('#orders .payment-order').count(),expectedOrders);assert.equal(await p.locator('#orders .order-badge').count(),0);assert.doesNotMatch(await p.locator('#orders').innerText(),/待付款/);assert.equal(await p.locator('#orders button').count(),expectedOrders*2);
  await p.route(base+'/api/payments',async route=>{if(route.request().method()==='POST')return route.fulfill({json:{order:{id:'fixture'},html:'<form method="post" action="https://openapi-sandbox.dl.alipaydev.com/gateway.do"></form>'}});return route.continue();});
  await p.locator('#create').click();await p.locator('#status').filter({hasText:'支付表单无效'}).waitFor();assert.equal(p.url(),base+'/payments');
  await p.evaluate(()=>{localStorage.setItem('imageGenToken','away');dispatchEvent(new StorageEvent('storage',{key:'imageGenToken'}));localStorage.setItem('imageGenToken','back');});assert.equal(await p.locator('#create').isDisabled(),true);assert.equal(await p.locator('#orders').innerText(),'');assert.deepEqual(errors,[]);
  console.log('PASS production actual password login/core/store/UI, unknown reload same key, exact POST intercepted, crossmode rejected, neutral return, account invalidation '+width);await ctx.close();
 }
}finally{await browser?.close();if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),new Promise((_,j)=>setTimeout(()=>{server.kill('SIGKILL');j(Error('shutdown timeout'));},5000).unref())]);}fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
