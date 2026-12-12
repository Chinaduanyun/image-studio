// Independent one-fen test authority. No account, credit or fulfillment entitlement.
const { isDeepStrictEqual: equal } = require('node:util');
const POLICY = Object.freeze({business:'moment-film',purpose:'real-one-fen-test',policyVersion:1,amountFen:1,currency:'CNY'});
const identity = ['id','intentId','orderId',...Object.keys(POLICY),'appId','sellerId','createdAt','expiresAt'];
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const trade = v => typeof v === 'string' && /^[\x21-\x7e]{1,64}$/.test(v);
function fail() { throw new Error('Invalid Moment financial authority'); }
function exact(v, keys) { if (!record(v) || Object.keys(v).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(v,k))) fail(); }
function validateIntent(v) {
 exact(v,['id','intentId','orderId',...Object.keys(POLICY)]);
 if (!/^mf[a-f0-9]{32}$/.test(v.id) || !hex(v.intentId) || !hex(v.orderId) || Object.keys(POLICY).some(k => v[k] !== POLICY[k])) fail();
 return v;
}
function validateSnapshot(data) {
 const b=data.momentPayments;if(b===undefined)return;
 exact(b,['version','orders','events','outbox','nonces']);
 if(!record(b.nonces)||Object.keys(b.nonces).length>10000||Object.entries(b.nonces).some(([k,v])=>!/^request:[a-f0-9]{48}$/.test(k)||!Number.isSafeInteger(v)||v<0))fail();
 if(b.version!==1||!record(b.orders)||!Array.isArray(b.events)||!record(b.outbox))fail();
 const orders=new Set(),intents=new Set(),trades=new Set(),events=new Set(),paid=new Set();
 for(const [id,o] of Object.entries(b.orders)) {
  exact(o,[...identity,'status',...(o.tradeNo===undefined?[]:['tradeNo'])]);
  validateIntent(Object.fromEntries(['id','intentId','orderId',...Object.keys(POLICY)].map(k=>[k,o[k]])));
  if(o.id!==id||!trade(o.appId)||!trade(o.sellerId)||!date(o.createdAt)||!date(o.expiresAt)||Date.parse(o.expiresAt)<=Date.parse(o.createdAt)||!['pending','paid'].includes(o.status)||orders.has(o.orderId)||intents.has(o.intentId))fail();
  orders.add(o.orderId);intents.add(o.intentId);
  if(o.tradeNo!==undefined){if(!trade(o.tradeNo)||trades.has(o.tradeNo))fail();trades.add(o.tradeNo);}
  if((o.status==='paid')!==(o.tradeNo!==undefined))fail();
 }
 for(const e of b.events){
  exact(e,['id','type','paymentId','tradeNo','evidence','providerStatus','at']);
  const o=b.orders[e.paymentId];
  if(!o||e.id!==`paid:${o.id}`||e.type!=='paid'||events.has(e.id)||paid.has(o.id)||o.status!=='paid'||e.tradeNo!==o.tradeNo||!['notify','query'].includes(e.evidence)||!['TRADE_SUCCESS','TRADE_FINISHED'].includes(e.providerStatus)||!date(e.at))fail();
  events.add(e.id);paid.add(o.id);
  const delivery=b.outbox[e.id];
  exact(delivery,['eventId','attempts','nextAttemptAt','deliveredAt']);
  if(delivery.eventId!==e.id||!Number.isSafeInteger(delivery.attempts)||delivery.attempts<0||!Number.isSafeInteger(delivery.nextAttemptAt)||delivery.nextAttemptAt<0||(delivery.deliveredAt!==null&&!date(delivery.deliveredAt)))fail();
 }
 if(Object.keys(b.outbox).length!==events.size)fail();
 for(const o of Object.values(b.orders))if((o.status==='paid')!==paid.has(o.id))fail();
}
function validateHistory(previous,candidate){
 validateSnapshot(candidate);
 const old=previous.momentPayments;if(!old)return;
 const next=candidate.momentPayments;
 if(next)for(const [nonce,expiry] of Object.entries(old.nonces))if(expiry>Date.now()&&next.nonces[nonce]!==expiry)fail();
 if(!next||next.events.length<old.events.length||!equal(old.events,next.events.slice(0,old.events.length)))fail();
 for(const [id,o] of Object.entries(old.orders)){
  const n=next.orders[id];if(!n||identity.some(k=>!equal(o[k],n[k]))||(o.status==='paid'&&!equal(o,n)))fail();
 }
 for(const [id,d] of Object.entries(old.outbox)){
  const n=next.outbox[id];if(!n||n.attempts<d.attempts||n.nextAttemptAt<d.nextAttemptAt||(d.deliveredAt!==null&&!equal(d,n)))fail();
 }
}
module.exports={POLICY,identity,validateIntent,validateSnapshot,validateHistory};
