const {createHash,createHmac,timingSafeEqual,randomBytes}=require('node:crypto');
const digest=body=>createHash('sha256').update(body).digest('hex');
function canonical(c,body){
 if(!['image','moment'].includes(c.audience)||!/^[-A-Za-z0-9]{1,40}$/.test(c.keyId)||!/^\d{13}$/.test(c.timestamp)||!/^[a-f0-9]{48}$/.test(c.nonce)||c.method!=='POST'||!/^\/api\/internal\/[a-z/-]+$/.test(c.path)||!Buffer.isBuffer(body)||body.length>32768)throw Error('Machine authentication rejected');
 return ['moment-payment-v1',c.audience,c.keyId,c.timestamp,c.nonce,c.method,c.path,digest(body)].join('\n');
}
function mac(key,text){if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Machine key rejected');return createHmac('sha256',key).update(text).digest('hex');}
function same(a,b){return typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));}
function sign(key,ctx,body){return mac(key,canonical(ctx,body));}
function verify(key,ctx,body,signature,now=Date.now()) {if(Math.abs(now-Number(ctx.timestamp))>120000||!same(signature,sign(key,ctx,body)))throw Error('Machine authentication rejected');return digest(Buffer.from(canonical(ctx,body)));}
function context(audience,keyId,path){return {audience,keyId,path,method:'POST',timestamp:String(Date.now()),nonce:randomBytes(24).toString('hex')};}
function responseMac(key,requestDigest,status,body){return mac(key,['moment-payment-response-v1',requestDigest,String(status),digest(body)].join('\n'));}
module.exports={digest,sign,verify,context,responseMac,same};
