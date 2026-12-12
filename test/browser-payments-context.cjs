// Fixture-only deferred body/account epoch regression. No server or gateway traffic.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_EXECUTABLE,args:['--no-sandbox']});
 try {
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]) {
   const page=await browser.newPage({viewport});
   await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<button data-tier="small">10</button><button data-tier="twenty">20</button><button data-tier="medium">30</button><div class="amount-custom"><button data-tier="custom">其他金额</button><label id="customAmountLabel" hidden><input id="customAmount"></label></div><span id="total"></span><span id="sandboxBalance">¥99.00</span><button id="create">create</button><button id="refresh">refresh</button><p id="status"></p><div id="orders"></div>'}));
   await page.goto('http://localhost:18789');
   await page.evaluate(()=>{
    localStorage.setItem('imageGenToken','original');localStorage.setItem('imageGenEmail','a@test');
    window.fetch=async()=>({ok:true,json:()=>new Promise(resolve=>{window.releaseBody=resolve;})});
   });
   await page.addScriptTag({content:fs.readFileSync(path.join(__dirname,'../app/payments.js'),'utf8')});
   await page.waitForFunction(()=>window.releaseBody);
   await page.evaluate(()=>{
    localStorage.setItem('imageGenToken','other');dispatchEvent(new StorageEvent('storage',{key:'imageGenToken'}));
    localStorage.setItem('imageGenToken','original');dispatchEvent(new StorageEvent('storage',{key:'imageGenToken'}));
    releaseBody({balanceMicros:99000000,isAdmin:true,orders:[{id:'secret-old-order',status:'paid',amountFen:1}]});
   });
   await page.waitForTimeout(50);
   assert.equal(await page.locator('#orders').innerText(),'');
   assert.match(await page.locator('#status').innerText(),/账户已切换/);
   assert.equal(await page.locator('#create').isDisabled(),true);
   assert.equal(await page.locator('#refresh').isDisabled(),true);
   assert.equal(await page.locator('#customAmount').isDisabled(),true);
   assert.equal(await page.locator('#sandboxBalance').innerText(),'—');
   assert.equal(await page.locator('[data-tier]:not(:disabled)').count(),0);
   assert.equal((await page.locator('body').innerText()).includes('99.00'),false);
   console.log(`PASS deferred response body + switch away/back permanently invalidated ${viewport.width}`);
   await page.reload();
   await page.evaluate(()=>{
    localStorage.setItem('imageGenToken','original');localStorage.setItem('imageGenEmail','a@test');
    window.fetch=async(_url,options)=>({ok:true,json:()=>options.method==='POST'
     ?new Promise(resolve=>{window.releaseCreateBody=resolve;})
     :Promise.resolve({mode:'sandbox',appId:'',balanceMicros:99000000,isAdmin:true,orders:[]})});
    window.formSubmissions=0;HTMLFormElement.prototype.submit=function(){window.formSubmissions++;};
   });
   await page.addScriptTag({content:fs.readFileSync(path.join(__dirname,'../app/payments.js'),'utf8')});
   await page.locator('#status').filter({hasText:'沙箱测试余额'}).waitFor();
   await page.locator('[data-tier="custom"]').click();await page.locator('#customAmount').fill('12.34');await page.locator('#create').click();
   await page.waitForFunction(()=>window.releaseCreateBody);
   await page.evaluate(()=>{
    localStorage.setItem('imageGenToken','other');dispatchEvent(new StorageEvent('storage',{key:'imageGenToken'}));
    localStorage.setItem('imageGenToken','original');dispatchEvent(new StorageEvent('storage',{key:'imageGenToken'}));
    releaseCreateBody({html:'<form method="post" action="https://openapi-sandbox.dl.alipaydev.com/gateway.do"><input type="hidden" name="test" value="fixture"></form>'});
   });
   await page.waitForTimeout(50);
   assert.equal(await page.evaluate(()=>window.formSubmissions),0);
   assert.equal(await page.locator('form').count(),0);
   assert.equal(await page.locator('#sandboxBalance').innerText(),'—');
   assert.equal(await page.locator('button:not(:disabled),input:not(:disabled)').count(),0);
   console.log(`PASS delayed create body cannot submit form or restore controls after account invalidation ${viewport.width}`);
   await page.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
