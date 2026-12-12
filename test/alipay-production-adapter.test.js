const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
// node --test isolates this file in its own child. Guard before loading SDK:
// any transport mock miss fails locally, including TLS and plain sockets.
const net = require('node:net');
const tls = require('node:tls');
const dns = require('node:dns');
const originalConnect = net.Socket.prototype.connect, originalTlsConnect = tls.connect, originalLookup = dns.lookup;
let deniedConnections = 0;
net.Socket.prototype.connect = function () { deniedConnections++; throw new Error('Test forbids outbound sockets'); };
tls.connect = function () { deniedConnections++; throw new Error('Test forbids outbound TLS'); };
dns.lookup = function () { deniedConnections++; throw new Error('Test forbids outbound DNS'); };
require('node:test').after(() => { net.Socket.prototype.connect = originalConnect; tls.connect = originalTlsConnect; dns.lookup = originalLookup; });
const { AlipaySdk } = require('alipay-sdk');
const { loadProductionAlipayConfig:load } = require('../lib/alipay-production-config');
const { createProductionAlipayClient:create } = require('../lib/alipay-production-client');
const app = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const provider = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const rawPrivate = app.privateKey.export({format:'der',type:'pkcs1'}).toString('base64');
const rawPublic = provider.publicKey.export({format:'der',type:'spki'}).toString('base64');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'alipay-adapter-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const priv = path.join(dir,'private'), pub = path.join(dir,'public');
  fs.writeFileSync(priv,rawPrivate,{mode:0o600}); fs.writeFileSync(pub,rawPublic,{mode:0o600});
  const env = { ALIPAY_MODE:'production', ALIPAY_APP_ID:'2021000000000000', ALIPAY_SELLER_ID:'2088123456789012', APP_ORIGIN:'https://studio.example.com:5578', ALIPAY_PRIVATE_KEY_FILE:priv, ALIPAY_PUBLIC_KEY_FILE:pub };
  return {env,priv,pub,dir};
}
const id = 'pr'+'a'.repeat(32), now = Date.parse('2026-10-29T12:00:00Z');
function order(c, extra={}) { return Object.freeze({id,key:'abcdefghijklmnop',account:'fixture@example.test',mode:c.mode,appId:c.appId,sellerId:c.sellerId,amountFen:1234,creditMicros:12340000,creditPolicyVersion:1,status:'pending',credited:false,createdAt:new Date(now).toISOString(),expiresAt:new Date(now+900000).toISOString(),...extra}); }
test('production config fails closed without exposing raw errors; raw key bytes preserved', t=>{
  const {env,priv,pub,dir}=fixture(t); const c=load(env);
  assert.ok(Object.isFrozen(c)); assert.equal(c.privateKey,rawPrivate); assert.equal(c.alipayPublicKey,rawPublic);
  assert.equal(load({...env,ALIPAY_MODE:'Production'}),null);
  assert.equal(c.siteOrigin,env.APP_ORIGIN);
  assert.equal(c.returnUrl,`${env.APP_ORIGIN}/payments/return`);
  const split = load({...env,ALIPAY_CALLBACK_ORIGIN:'https://old.example.test:5578'});
  assert.equal(split.siteOrigin,env.APP_ORIGIN);
  assert.equal(split.returnUrl,'https://old.example.test:5578/payments/return');
  assert.equal(split.notifyUrl,'https://old.example.test:5578/api/payments/notify');
  for (const value of ['', 'http://old.test', 'https://old.test/', 'https://user@old.test', 'https://old.test?x']) {
    assert.equal(load({...env,ALIPAY_CALLBACK_ORIGIN:value}),null);
  }
  for (const change of [{ALIPAY_APP_ID:'1'},{ALIPAY_SELLER_ID:'208812345678901'},{ALIPAY_KEY_TYPE:'PKCS9'},{ALIPAY_GATEWAY:'https://example.test'},{APP_ORIGIN:'http://example.test'},{APP_ORIGIN:'https://example.test/'},{APP_ORIGIN:'https://user:pass@example.test'},{ALIPAY_PRIVATE_KEY_FILE:'relative'}]) assert.equal(load({...env,...change}),null);
  for (const file of [priv,pub]) {
    const original=fs.readFileSync(file);
    for(const value of ['', ' '+original, original+'\n\n', original+' ', original+'\r', original.toString().slice(0,20)+'\n'+original.toString().slice(20), 'AAAA', 'A'.repeat(16388), '!!!!']) { fs.writeFileSync(file,value); assert.equal(load(env),null); }
    for(const ending of ['\n','\r\n']) { fs.writeFileSync(file,Buffer.concat([original,Buffer.from(ending)])); const loaded=load(env); assert.ok(loaded); assert.equal(loaded[file===priv?'privateKey':'alipayPublicKey'],original.toString()); assert.deepEqual(fs.readFileSync(file),Buffer.concat([original,Buffer.from(ending)])); }
    fs.writeFileSync(file,original); fs.chmodSync(file,0o644); assert.equal(load(env),null); fs.chmodSync(file,0o600);
  }
  fs.symlinkSync(priv,path.join(dir,'link')); assert.equal(load({...env,ALIPAY_PRIVATE_KEY_FILE:path.join(dir,'link')}),null);
  assert.equal(load({...env,ALIPAY_PRIVATE_KEY_FILE:dir}),null);
  const weak=crypto.generateKeyPairSync('rsa',{modulusLength:1024});
  fs.writeFileSync(pub,weak.publicKey.export({format:'der',type:'spki'}).toString('base64')); assert.equal(load(env),null);
  fs.writeFileSync(pub,rawPublic);
  fs.writeFileSync(priv,app.privateKey.export({format:'der',type:'pkcs8'}).toString('base64')); assert.equal(load(env),null);
  if(process.geteuid()===0) { fs.writeFileSync(priv,rawPrivate); fs.chownSync(priv,1,1); assert.equal(load(env),null); }
  assert.throws(()=>create({...c}),/^Error: Production payment adapter rejected$/);
});
test('SDK options, immutable binding, method restrictions, full cloned verification and sanitized failures',async t=>{
  const c=load(fixture(t).env); let options, received, verifyArgs;
  class Spy { constructor(o){ options={...o}; } async exec(...args){received=args;return {code:'40004'};} checkNotifySignV2(p){verifyArgs=p;p.extra='changed';return true;} pageExec(){throw new Error(rawPrivate);} }
  const client=create(c,{Sdk:Spy,clock:()=>now});
  assert.ok(Object.isFrozen(client.binding)); assert.equal(options.privateKey,rawPrivate); assert.equal(options.alipayPublicKey,rawPublic);
  assert.deepEqual([options.keyType,options.signType,options.timeout,options.camelcase,options.gateway],['PKCS1','RSA2',10000,false,c.gateway]);
  const envelope=await client.exec('alipay.trade.query',{out_trade_no:id},client.binding);
  assert.equal(envelope.verified,true); assert.equal(envelope.binding,client.binding); assert.deepEqual(received[2],{validateSign:true});
  for(const [method,biz,binding] of [['alipay.trade.refund',{out_trade_no:id},client.binding],['alipay.trade.query',{out_trade_no:id,app_auth_token:'x'},client.binding],['alipay.trade.query',{out_trade_no:id},{...client.binding,appId:'other'}]]) await assert.rejects(client.exec(method,biz,binding),/^Error: Production payment adapter rejected$/);
  const p={app_id:c.appId,seller_id:c.sellerId,sign_type:'RSA2',sign:'fixture',extra:'original',arbitrary:'kept'};
  assert.equal(await client.verify(p),true); assert.equal(verifyArgs.arbitrary,'kept'); assert.equal(verifyArgs.sign_type,'RSA2'); assert.equal(p.extra,'original');
  assert.equal(await client.verify({...p,app_id:'other'}),false);
  assert.throws(()=>client.page(order(c)),/^Error: Production payment adapter rejected$/);
  class Broken { exec(){throw new Error(rawPrivate);} checkNotifySignV2(){throw new Error(rawPrivate);} }
  const broken=create(c,{Sdk:Broken}); await assert.rejects(broken.exec('alipay.trade.close',{out_trade_no:id},broken.binding),/^Error: Production payment adapter rejected$/); assert.equal(await broken.verify(p),false);
});
test('actual SDK signed POST form has fixed own-app URLs, exact amount and nonrenewed absolute expiry', t=>{
  const c=load(fixture(t).env); let time=now; const client=create(c,{clock:()=>time}); const o=order(c);
  function parse(html){ const action=html.match(/action="([^"]+)"/)[1]; const p=Object.fromEntries(new URL(action).searchParams); for(const m of html.matchAll(/name="([^"]+)" value="([^"]*)"/g)) p[m[1]]=m[2].replaceAll('&quot;','"'); return {action,p,biz:JSON.parse(p.biz_content)}; }
  const a=parse(client.page(o)); time+=120000; const b=parse(client.page(o));
  assert.equal(new URL(a.action).origin+new URL(a.action).pathname,c.gateway); assert.equal(a.p.app_id,c.appId); assert.equal(a.p.notify_url,c.notifyUrl); assert.equal(a.p.return_url,c.returnUrl); assert.equal(a.p.timestamp,'2026-10-29 20:00:00');
  assert.deepEqual(a.biz,{out_trade_no:id,total_amount:'12.34',subject:'Image Studio 账户充值',product_code:'FAST_INSTANT_TRADE_PAY',time_expire:'2026-10-29 20:15:00'}); assert.equal(a.biz.time_expire,b.biz.time_expire);
  const {sign,...fields}=a.p; const signing=Object.keys(fields).sort().map(k=>`${k}=${fields[k]}`).join('&'); assert.equal(crypto.verify('RSA-SHA256',Buffer.from(signing),app.publicKey,Buffer.from(sign,'base64')),true);
  for(const extra of [{amountFen:0},{creditMicros:1},{credited:true},{status:'closed'},{appId:'other'},{id:'bad'},{expiresAt:new Date(time+59999).toISOString()},{expiresAt:'bad'}]) assert.throws(()=>client.page(order(c,extra)),/adapter rejected/);
  assert.throws(()=>client.page({...o}),/adapter rejected/);
});
test('wrong transport hook is blocked locally by socket/TLS/DNS guard', async () => {
  const urllib = require('urllib');
  const original = urllib.request;
  let wrongHookCalls = 0;
  const before = deniedConnections;
  try {
    urllib.request = async () => { wrongHookCalls++; throw new Error('wrong hook reached'); };
    // Deliberately miss the default export used by SDK. No host is allowed.
    await assert.rejects(urllib.default.request('https://egress-guard.invalid/', { timeout:100 }));
    assert.equal(wrongHookCalls,0);
    assert.ok(deniedConnections > before, 'actual urllib path must reach local deny guard');
  } finally { urllib.request = original; }
});
test('actual SDK verifies signed query responses and rejects invalid/missing signatures with mock transport only', async t=>{
  const c=load(fixture(t).env); const urllib=require('urllib').default; const original=urllib.request;
  t.after(()=>{urllib.request=original;}); let mode='valid', intercepted=0;
  urllib.request=async (url, options)=>{
    intercepted++; assert.equal(options.method,'POST');
    assert.equal(new URL(url).origin+new URL(url).pathname,c.gateway);
    const response={code:'10000',out_trade_no:id,total_amount:'12.34'};
    const body=JSON.stringify(response); const sign=crypto.sign('RSA-SHA256',Buffer.from(body),provider.privateKey).toString('base64');
    return {status:200,headers:{},data:JSON.stringify({alipay_trade_query_response:response,...(mode==='missing'?{}:{sign:mode==='valid'?sign:Buffer.alloc(256).toString('base64')})})};
  };
  const client=create(c,{clock:()=>now}); assert.equal((await client.exec('alipay.trade.query',{out_trade_no:id},client.binding)).verified,true);
  for(mode of ['invalid','missing']) await assert.rejects(client.exec('alipay.trade.query',{out_trade_no:id},client.binding),/^Error: Production payment adapter rejected$/);
  assert.equal(intercepted,3);
  // Complete notify map, including an otherwise unrecognized provider field.
  const p={app_id:c.appId,seller_id:c.sellerId,sign_type:'RSA2',out_trade_no:id,extra:'100% raw & exact'};
  const signText=Object.keys(p).sort().map(k=>`${k}=${p[k]}`).join('&'); p.sign=crypto.sign('RSA-SHA256',Buffer.from(signText),provider.privateKey).toString('base64');
  assert.equal(await client.verify(p),true); assert.equal(await client.verify({...p,extra:'tampered'}),false); assert.equal(await client.verify({...p,sign:''}),false);
});

test('PKCS8 explicit format signs through actual SDK without converting original file', t=>{
  const {env,priv}=fixture(t);
  const raw=app.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
  fs.writeFileSync(priv,raw+'\r\n');
  assert.equal(load(env),null);
  const c=load({...env,ALIPAY_KEY_TYPE:'PKCS8'});
  assert.ok(c); assert.equal(c.keyType,'PKCS8'); assert.equal(c.privateKey,raw);
  let options;
  class Spy { constructor(value){options=value;} }
  create(c,{Sdk:Spy}); assert.equal(options.keyType,'PKCS8'); assert.equal(options.privateKey,raw);
  const html=create(c,{clock:()=>now}).page(order(c));
  const fields=Object.fromEntries(new URL(html.match(/action="([^"]+)"/)[1]).searchParams);
  for(const m of html.matchAll(/name="([^"]+)" value="([^"]*)"/g))fields[m[1]]=m[2].replaceAll('&quot;','"');
  const {sign,...rest}=fields;
  const data=Object.keys(rest).sort().map(k=>`${k}=${rest[k]}`).join('&');
  assert.equal(crypto.verify('RSA-SHA256',Buffer.from(data),app.publicKey,Buffer.from(sign,'base64')),true);
  assert.equal(fs.readFileSync(priv,'utf8'),raw+'\r\n');
  fs.writeFileSync(priv,rawPrivate); assert.equal(load({...env,ALIPAY_KEY_TYPE:'PKCS8'}),null);
});
