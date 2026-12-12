const {isDeepStrictEqual:equal}=require('node:util');
const {loadDataStore,withDataStoreMutation}=require('./store');
const {POLICY,validateIntent}=require('./moment-payment-schema');
const book=d=>d.momentPayments||={version:1,orders:{},events:[],outbox:{},nonces:{}};
function reject(){throw Error('Moment payment rejected');}
function createMomentPayments(config,client,clock=Date.now){
 const binding={appId:config.appId,sellerId:config.sellerId};
 const bound=o=>o&&Object.keys(binding).every(k=>o[k]===binding[k]);
 if(config.mode!=='production'||!client||client.binding?.mode!=='production'||!bound(client.binding)||!Object.isFrozen(client.binding)||typeof client.momentPage!=='function')reject();
 function receipt(id){const b=book(loadDataStore()),o=b.orders[id];if(!bound(o))reject();const e=b.events.find(e=>e.paymentId===id);return {intent:Object.fromEntries(['id','intentId','orderId',...Object.keys(POLICY)].map(k=>[k,o[k]])),status:o.status,...(e?{receipt:{...e,appId:o.appId,sellerId:o.sellerId}}:{})};}
 async function apply(id,r,evidence){
  await withDataStoreMutation(d=>{
   const b=book(d),o=b.orders[id];if(!bound(o)||!r||r.out_trade_no!==id||(r.app_id!==undefined&&r.app_id!==binding.appId)||(r.seller_id!==undefined&&r.seller_id!==binding.sellerId)||(r.currency!==undefined&&r.currency!=='CNY')||['out_biz_no','gmt_refund','refund_fee','refund_amount'].some(k=>Object.hasOwn(r,k)))reject();
   if(r.total_amount!==undefined&&r.total_amount!=='0.01')reject();
   if(!['TRADE_SUCCESS','TRADE_FINISHED'].includes(r.trade_status))return;
   if(r.total_amount!=='0.01'||typeof r.trade_no!=='string'||! /^[\x21-\x7e]{1,64}$/.test(r.trade_no)||(o.tradeNo&&o.tradeNo!==r.trade_no))reject();
   require('./payment-trade-authority').assertTradeAvailable(d,r.trade_no,id);
   if(o.status==='paid')return;
   o.status='paid';o.tradeNo=r.trade_no;
   const event={id:`paid:${id}`,type:'paid',paymentId:id,tradeNo:r.trade_no,evidence,providerStatus:r.trade_status,at:new Date(clock()).toISOString()};
   b.events.push(event);b.outbox[event.id]={eventId:event.id,attempts:0,nextAttemptAt:0,deliveredAt:null};
  });
 }
 return Object.freeze({
  async create(intent){
   validateIntent(intent);
   await withDataStoreMutation(d=>{
    const b=book(d),old=b.orders[intent.id];
    if(old){if(!bound(old)||Object.keys(intent).some(k=>!equal(intent[k],old[k])))reject();return;}
    if(Object.values(b.orders).some(o=>o.orderId===intent.orderId||o.intentId===intent.intentId))reject();
    b.orders[intent.id]={...intent,...binding,createdAt:new Date(clock()).toISOString(),expiresAt:new Date(clock()+900000).toISOString(),status:'pending'};
   });
   const result=receipt(intent.id),o=book(loadDataStore()).orders[intent.id];
   return {...result,...(o.status==='pending'&&Date.parse(o.expiresAt)-clock()>=60000?{cashier:client.momentPage(Object.freeze(structuredClone(o)))}:{})};
  },
  async query(intent){validateIntent(intent);const o=book(loadDataStore()).orders[intent.id];if(!bound(o)||Object.keys(intent).some(k=>intent[k]!==o[k]))reject();
   const envelope=await client.exec('alipay.trade.query',Object.freeze({out_trade_no:intent.id}),Object.freeze({mode:'production',...binding}));
   if(envelope?.verified!==true||!bound(envelope.binding)||envelope.binding.mode!=='production')reject();
   const r=envelope.response;
   if(!r||typeof r!=='object'||Array.isArray(r)||(r.out_trade_no!==undefined&&r.out_trade_no!==intent.id)||(r.app_id!==undefined&&r.app_id!==binding.appId)||(r.seller_id!==undefined&&r.seller_id!==binding.sellerId))reject();
   if(r.code==='10000'){
    if(!['WAIT_BUYER_PAY','TRADE_CLOSED','TRADE_SUCCESS','TRADE_FINISHED'].includes(r.trade_status))reject();
    await apply(intent.id,r,'query');
    return receipt(intent.id);
   }
   // A signed not-found observation is not proof of nonpayment or permission
   // to replace the persisted collectible identity. Other provider errors fail.
   if(r.code==='40004'&&r.sub_code==='ACQ.TRADE_NOT_EXIST'){
    const result=receipt(intent.id);
    return result.status==='paid'?result:{...result,status:'UNKNOWN',observation:'TRADE_NOT_FOUND'};
   }
   reject();
  },
  async notify(p){if(!p||p.app_id!==binding.appId||p.seller_id!==binding.sellerId||p.sign_type!=='RSA2'||typeof p.notify_id!=='string'||!p.notify_id||!await client.verify(p))reject();await apply(p.out_trade_no,p,'notify');},
  receipt
 });
}
module.exports={createMomentPayments};
