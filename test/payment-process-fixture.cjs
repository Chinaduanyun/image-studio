// Child-only synthetic bindings; guards precede all application/SDK consumers.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const deny=()=>{throw Error('OUTBOUND_FORBIDDEN');};
require('node:http').request=require('node:https').request=deny;require('node:net').connect=require('node:tls').connect=deny;global.fetch=deny;
const read=fs.readFileSync;fs.readFileSync=function(p,...a){if(typeof p==='string'&&['config.local.js','.alipay-sandbox.json'].includes(path.basename(p)))throw Error('PRIVATE_CONFIG_FORBIDDEN');return read.call(this,p,...a);};
function inject(file,exports){const id=require.resolve(root+file);require.cache[id]={id,filename:id,loaded:true,exports};}
inject('/lib/api-market-config.js',{loadLocalConfig:()=>({}),getLocalApiMarketConfig:()=>({}),loadApiMarketConfig:()=>({apiKey:'',baseUrl:'http://127.0.0.1:1',model:'gpt-image-2'})});
const store=require('../lib/store'),binding=Object.freeze({mode:'production',appId:'fixture-app',sellerId:'fixture-seller'});
const config=Object.freeze({...binding,returnUrl:'http://localhost/payments/return'});
const client={binding,verify:async p=>p.sign==='valid',page:()=>'<form></form>',exec:async(method,biz)=>{
 console.log('QUERY_STARTED');
 if(process.env.FIXTURE_GATE==='yes')await new Promise(resolve=>{const timer=setInterval(()=>{if(fs.existsSync(path.join(process.env.DATA_DIR,'release'))){clearInterval(timer);resolve();}},10);});
 return {verified:true,binding,response:{code:'10000',out_trade_no:biz.out_trade_no,total_amount:'0.01',trade_no:'fixture-trade',trade_status:'TRADE_SUCCESS'}};
}};
inject('/lib/alipay-production-config.js',{loadProductionAlipayConfig:()=>config});
inject('/lib/alipay-production-client.js',{createProductionAlipayClient:()=>client});
let id;
const params={app_id:binding.appId,seller_id:binding.sellerId,sign_type:'RSA2',sign:'valid',notify_id:'fixture-notify',out_trade_no:id,total_amount:'0.01',trade_no:'fixture-trade',trade_status:'TRADE_SUCCESS'};
async function main(){
 if(process.env.FIXTURE_REPLAY==='yes'){
  params.out_trade_no=Object.keys(store.loadDataStore().productionPayments.orders)[0];
  await require('../lib/production-payments').createProductionPayments(config,client).notify(params);
  const d=store.loadDataStore(),assert=require('node:assert/strict');assert.equal(d.productionPayments.events.length,1);assert.equal(d.users['a@test'].balanceMicros,5000);assert.equal(d.spendLogs[0].debtCollectedMicros,5000);console.log('PASS COLD_REPLAY_ONCE_DEBT');return;
 }
 const d=store.emptyStore();d.users['a@test']={email:'a@test',active:true,balanceMicros:0};d.sessions.token={email:'a@test',expiresAt:'2099-01-01T00:00:00.000Z'};d.spendLogs=[{id:'debt',email:'a@test',createdAt:'2020-01-01',balanceUnderpaidMicros:5000}];
 await require('./auth-fixture.cjs').saveFixture(d);
 id=(await require('../lib/production-payments').createProductionPayments(config,client).create({headers:{authorization:'Bearer token'}},'custom','fixture-intent-00001','0.01')).id;
 console.log('ORDER='+id);
 if(process.env.FIXTURE_GATE!=='yes'){
  // Keep scheduler from consuming the pending order before notification.
  inject('/lib/payment-reconciler.js',{startPaymentReconciler:()=>({stop(){},async drain(){}})});
 }
 let armed=false,renamed=false;const rename=fs.promises.rename,open=fs.promises.open;
 fs.promises.rename=async(...a)=>{await rename(...a);if(armed&&a[1]===store.getDataFilePath())renamed=true;};
 fs.promises.open=async(...a)=>{const h=await open(...a);if(a[0]===store.getDataDir()){const sync=h.sync.bind(h);h.sync=async()=>{if(armed&&renamed){armed=false;throw Error('SECRET_POST_RENAME');}return sync();};}return h;};
 process.on('SIGUSR1',()=>{armed=true;console.log('ARMED');});
 const http=require('node:http'),listen=http.Server.prototype.listen;http.Server.prototype.listen=function(...a){a[0]=0;this.once('listening',()=>console.log('PORT='+this.address().port));return listen.apply(this,a);};
 require('../server');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
