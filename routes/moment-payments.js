const {readRequestBody,sendJson}=require('../lib/http-utils');
const auth=require('../lib/payment-s2s-auth');
const paths=['/api/internal/moment-payments/create','/api/internal/moment-payments/query'];
async function handleMomentPayments(req,res,url){
 const runtime=require('../lib/payment-runtime').getPaymentRuntime(),cfg=runtime.momentConfig;
 if(!cfg||!runtime.moment){sendJson(res,503,{error:'Moment payments disabled'});return;}
 let requestDigest;
 function respond(status,value){const body=Buffer.from(JSON.stringify(value));res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Payment-Response-Mac':auth.responseMac(cfg.requestKey,requestDigest,status,body)});res.end(body);}
 try{
  if(req.method!=='POST'||url.search||!paths.includes(url.pathname)||req.headers['content-type']!=='application/json')throw Error();
  const raw=await readRequestBody(req,32768);
  const ctx={audience:'image',keyId:req.headers['x-payment-key-id'],timestamp:req.headers['x-payment-timestamp'],nonce:req.headers['x-payment-nonce'],method:req.method,path:url.pathname};
  if(ctx.keyId!==cfg.requestKeyId)throw Error();
  requestDigest=auth.verify(cfg.requestKey,ctx,raw,req.headers['x-payment-mac']);
  await require('../lib/store').withDataStoreMutation(d=>{
   const b=d.momentPayments||={version:1,orders:{},events:[],outbox:{},nonces:{}};
   for(const [k,v] of Object.entries(b.nonces))if(v<Date.now())delete b.nonces[k];
   const nonce='request:'+ctx.nonce;if(b.nonces[nonce]||Object.keys(b.nonces).length>=10000)throw Error();b.nonces[nonce]=Number(ctx.timestamp)+120000;
  });
  const intent=JSON.parse(raw.toString('utf8'));
  const result=await runtime.moment[url.pathname.endsWith('/create')?'create':'query'](intent);
  respond(200,result);
 }catch(error){
  if(requestDigest)respond(503,{status:'UNKNOWN',error:'Payment request unavailable; retry same intent'});
  else sendJson(res,401,{error:'Machine authentication required'});
 }
}
module.exports={paths,handleMomentPayments};
