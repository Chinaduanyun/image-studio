const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const store=require('../lib/store');const {createPayments}=require('../lib/alipay-payments');
test('custom exact bounds, normalized idempotency, fixed compatibility and account isolation',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'custom-payment-'));const old=process.env.DATA_DIR;process.env.DATA_DIR=dir;
 try{
 require('./auth-fixture.cjs').saveFixture({version:1,users:{'a@test':{email:'a@test',active:true,isAdmin:true,balanceMicros:123}},sessions:{a:{email:'a@test',expiresAt:'2099-01-01'}},spendLogs:[]});
 const req={headers:{authorization:'Bearer a'}};let result,now=Date.now();const p=createPayments({mode:'sandbox',appId:'app',sellerId:'seller'},{page:()=>'<form></form>',verify:()=>true,exec:async()=>result},()=>now);
 for(const amount of [undefined,12.34,{},'', '0','0.001','-1','+1','1e2','NaN','Infinity','1000.01','１２','1.234'])await assert.rejects(p.create(req,'custom','invalid-custom-key',amount));
 for(const [text,fen] of [['0.01',1],['12.34',1234],['1000',100000]]){const {order}=await p.create(req,'custom',`custom-key-${fen}-unique`,text);assert.equal(order.amountFen,fen);assert.equal(order.creditMicros,fen*10000);}
 const a=await p.create(req,'custom','normalized-custom-key',' 0.1 ');const b=await p.create(req,'custom','normalized-custom-key','0.10');assert.equal(a.order.id,b.order.id);await assert.rejects(p.create(req,'custom','normalized-custom-key','0.11'));
 await assert.rejects(p.create(req,'small','fixed-override-key','1'));assert.equal((await p.create(req,'small','fixed-normal-key')).order.amountFen,1000);
 assert.equal((await p.create(req,'twenty','fixed-twenty-key')).order.amountFen,2000);
 assert.equal((await p.create(req,'medium','fixed-thirty-key')).order.amountFen,3000);
 await assert.rejects(p.create({headers:{}},'custom','unauthorized-key-unique','12.34'));
 const {order}=await p.create(req,'custom','custom-refund-key-unique','12.34');const event={app_id:'app',seller_id:'seller',out_trade_no:order.id,total_amount:'12.34',trade_no:'custom-trade',trade_status:'TRADE_SUCCESS',notify_id:'custom-notify',sign_type:'RSA2'};await p.notify(event);assert.equal(p.list(req).balanceMicros,12340000);
 result={code:'10000'};const refund=await p.refund(req,order.id);now+=10001;result={...event,code:'10000',out_request_no:refund.id,refund_amount:'12.34',refund_status:'REFUND_SUCCESS'};await p.refund(req,order.id,true);assert.equal(p.list(req).balanceMicros,0);assert.equal(store.loadDataStore().users['a@test'].balanceMicros,123);assert.deepEqual(store.loadDataStore().spendLogs,[]);
 }finally{if(old===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true});}
});
