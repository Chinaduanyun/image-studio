const test=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {handlePayments}=require('../routes/payments');
const {parseNotification}=require('../routes/payments');
function response(){return {destroyed:false,writableEnded:false,writeHead(code,headers){this.code=code;this.headers=headers;},end(body){this.body=body;this.writableEnded=true;}};}
test('payment return redirects home without trusting forged fields or retaining them in the location',async()=>{
 for (const url of ['/payments/return?trade_status=TRADE_SUCCESS&out_trade_no=forged', '/payments/return?redirect=https://example.test&return_url=//example.test']) {
  const res=response();await handlePayments({method:'GET',url,headers:{}},res,'/payments/return');
  assert.equal(res.code,303);assert.equal(res.headers['Location'],'/');
  assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers['Referrer-Policy'],'no-referrer');assert.equal(res.body,'');
 }
});
test('fresh browser payment entry shows a safe login page instead of a JSON error',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'alipay-entry-test-'));
 const previous=process.env.DATA_DIR;process.env.DATA_DIR=dir;
 try {
  const {saveDataStore}=require('../lib/store');
  require('./auth-fixture.cjs').saveFixture({version:1,users:{},sessions:{},spendLogs:[]});
  const res=response();await handlePayments({method:'GET',headers:{}},res,'/payments');
  assert.equal(res.code,200);assert.match(res.headers['Content-Type'],/^text\/html/);
  assert.equal(res.headers['Cache-Control'],'no-store');
  assert.match(res.body,/请先登录测试工作台/);assert.match(res.body,/href="\/"/);
  assert.doesNotMatch(res.body,/id="orders"|id="create"|\/app\/payments\.js/);
  const api=response();await handlePayments({method:'GET',headers:{}},api,'/api/payments');
  assert.notEqual(api.code,200);assert.doesNotMatch(api.body,/"orders"/);
 } finally {if(previous===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=previous;fs.rmSync(dir,{recursive:true,force:true});}
});
test('notification parser rejects duplicate, excessive fields and oversized values',()=>{
 assert.throws(()=>parseNotification(Buffer.from('a=1&a=2')));
 assert.throws(()=>parseNotification(Buffer.from('a='+ 'x'.repeat(8193))));
 assert.throws(()=>parseNotification(Buffer.from(Array.from({length:65},(_,i)=>`k${i}=v`).join('&'))));
});
test('request body size limit rejects instead of parsing unbounded payment input',async()=>{
 const {readRequestBody}=require('../lib/http-utils');const req=Readable.from([Buffer.alloc(2049)]);
 await assert.rejects(readRequestBody(req,2048));
});
