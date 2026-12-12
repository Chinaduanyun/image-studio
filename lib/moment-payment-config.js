const fs=require('node:fs');
function key(file){
 if(typeof file!=='string'||!require('node:path').isAbsolute(file))throw Error('Protected key path required');
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.size!==32)throw Error('Protected 32-byte key required');
 return fs.readFileSync(file);
}
function loadMomentPaymentConfig(env=process.env){
 if(env.MOMENT_PAYMENTS_ENABLED!=='true')return null;
 const callback=new URL(env.MOMENT_PAYMENT_CALLBACK_URL);
 if(callback.protocol!=='https:'||callback.username||callback.password||callback.search||callback.hash||callback.pathname!=='/api/internal/image-payments/paid')throw Error('Pinned HTTPS callback required');
 const requestKeyId=env.MOMENT_PAYMENT_REQUEST_KEY_ID,eventKeyId=env.MOMENT_PAYMENT_EVENT_KEY_ID;
 if(![requestKeyId,eventKeyId].every(k=>typeof k==='string'&&/^[-A-Za-z0-9]{1,40}$/.test(k)))throw Error('Machine key ID required');
 const requestKey=key(env.MOMENT_PAYMENT_REQUEST_KEY_FILE),eventKey=key(env.MOMENT_PAYMENT_EVENT_KEY_FILE);
 if(requestKey.equals(eventKey))throw Error('Separate direction keys required');
 return Object.freeze({callbackUrl:callback.href,requestKeyId,eventKeyId,requestKey,eventKey});
}
module.exports={loadMomentPaymentConfig};
