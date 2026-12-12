const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const assert = require('node:assert/strict');
(async () => {
 const root=path.join(__dirname,'..'), dir=fs.mkdtempSync(path.join(os.tmpdir(),'payment-parent-'));
 const base='http://127.0.0.1:18789';
 fs.writeFileSync(path.join(dir,'app-data.json'),JSON.stringify({version:1,users:{'payment-qa@example.test':{email:'payment-qa@example.test',active:true,balanceMicros:123456,isAdmin:true}},sessions:{},spendLogs:[]}),{mode:0o600});
 const proc=spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:'18789',DATA_DIR:dir,ALIPAY_MODE:'sandbox',ALIPAY_LOCAL_ORIGIN:base,ADMIN_EMAIL:''},stdio:['ignore','ignore','ignore']});
 let browser;
 try {
  for(let i=0;i<100;i++){try{if((await fetch(base)).ok)break;}catch{} await new Promise(r=>setTimeout(r,50)); if(i===99)throw new Error('local server failed');}
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const context=await browser.newContext({viewport}); const page=await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base+'/payments/return?out_trade_no=forged&trade_status=TRADE_SUCCESS');
   assert.match(await page.locator('body').innerText(),/回跳参数不是付款凭证/);
   await page.goto(base);
   const login=await page.evaluate(async()=>{const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'payment-qa@example.test'})});const data=await r.json();localStorage.setItem('imageGenToken',data.token);localStorage.setItem('imageGenEmail',data.user.email);return {ok:r.ok,available:data.user.sandboxPaymentsAvailable};});
   assert.equal(login.ok,true);assert.equal(login.available,true);
   await page.reload();await page.locator('#sandboxRechargeLink').waitFor();await page.locator('#sandboxRechargeLink').click();
   await page.waitForURL(base+'/payments');await page.locator('#status').filter({hasText:'沙箱测试余额'}).waitFor();
   await page.screenshot({path:`/tmp/alipay-integration-20261027/ui-custom-${viewport.width}.png`});
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
   assert.equal(await page.locator('select').count(),0);
   assert.equal(await page.locator('[data-tier]').count(),4);
   assert.match(await page.locator('#create').innerText(),/¥10\.00/);
   for (const [tier,amount] of [['small','10.00'],['twenty','20.00'],['medium','30.00']]) {
    await page.locator(`[data-tier="${tier}"]`).focus();await page.keyboard.press('Enter');
    assert.match(await page.locator('#create').innerText(),new RegExp(amount.replace('.','\\.')));
    assert.equal(await page.locator('#customAmount').isVisible(),false);
   }
   await page.locator('[data-tier="custom"]').click();
   assert.equal(await page.locator('#customAmount').isVisible(),true);
   for (const amount of ['0.01','12.34','1000']) {
    await page.locator('#customAmount').fill(amount);
    await page.locator('#create').filter({hasText:`¥${Number(amount).toFixed(2)}`}).waitFor();
   }
   await page.locator('#customAmount').fill('1e2');
   await page.locator('#create').click();await page.locator('#status').filter({hasText:'最多两位小数'}).waitFor();
   await page.locator('#customAmount').fill('12.34');
   let payloads=[];
   await page.route(base+'/api/payments',async route=>{
    if(route.request().method()==='POST'){payloads.push(route.request().postDataJSON());await route.abort();}else await route.continue();
   });
   await page.locator('#create').dblclick();await page.locator('#status').filter({hasText:'结果未知'}).waitFor();
   assert.equal(payloads.length,1);
   await page.reload();await page.locator('#status').filter({hasText:'上次提交仍待确认'}).waitFor();
   assert.equal(await page.locator('#customAmount').inputValue(),'12.34');
   assert.match(await page.locator('#create').innerText(),/¥12\.34/);
   await page.locator('#create').click();await page.locator('#status').filter({hasText:'结果未知'}).waitFor();
   assert.equal(payloads[0].key,payloads[1].key);
   await page.locator('[data-tier="small"]').click();await page.locator('#create').click();await page.locator('#status').filter({hasText:'结果未知'}).waitFor();
   assert.notEqual(payloads[1].key,payloads[2].key);assert.equal(payloads[2].tier,'small');
   await page.unroute(base+'/api/payments');await page.locator('[data-tier="custom"]').click();await page.locator('#customAmount').fill('12.34');
   const heights=await page.locator('button').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));assert.ok(heights.every(h=>h>=44));
   await page.keyboard.press('Tab');assert.ok(await page.evaluate(()=>document.activeElement!==document.body));
   await page.screenshot({path:`/tmp/alipay-integration-20261027/ui-custom-${viewport.width}.png`});
   let method=''; await page.route('https://openapi-sandbox.dl.alipaydev.com/**',async route=>{method=route.request().method();await route.fulfill({status:200,contentType:'text/html',body:'<p>QA intercepted: no payment sent</p>'});});
   await page.locator('#create').click();await page.waitForURL('https://openapi-sandbox.dl.alipaydev.com/**');assert.equal(method,'POST');
   await page.goto(base+'/payments');await page.locator('#status').filter({hasText:'上次提交仍待确认'}).waitFor();
   const actionHeights=await page.locator('#orders button').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));assert.ok(actionHeights.length>0&&actionHeights.every(h=>h>=44));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.evaluate(()=>localStorage.setItem('imageGenToken','different-account-token'));
   await page.locator('#refresh').click();await page.locator('#status').filter({hasText:'账户已切换'}).waitFor();assert.equal(await page.locator('#orders').innerText(),'');
   assert.deepEqual(errors,[]);
   console.log(`PASS payments ${viewport.width}x${viewport.height}: real local auth/config/form generation, gateway POST intercepted (never sent), neutral forged return, account-change guard, no overflow`);
   await context.close();
  }
  const disk=JSON.parse(fs.readFileSync(path.join(dir,'app-data.json'),'utf8'));assert.equal(disk.users['payment-qa@example.test'].balanceMicros,123456);assert.equal(disk.spendLogs.length,0);assert.equal(Object.keys(disk.sandboxPayments.orders).length,2);assert.ok(Object.values(disk.sandboxPayments.orders).every(o=>o.amountFen===1234));
  console.log('PASS sandbox order creation did not alter real balance/spend logs; no external request or paid generation');
 } finally {if(browser)await browser.close();proc.kill('SIGTERM');await new Promise(r=>proc.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
