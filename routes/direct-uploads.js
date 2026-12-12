const {readRequestBody,sendJson,send}=require('../lib/http-utils');
const {requireSession,sendAuthError}=require('../lib/auth');
const {loadDataStore}=require('../lib/store');
const {stageImage,readUpload}=require('../lib/direct-image-uploads');
const {DIRECT}=require('../lib/image-input-policy');
const active=new Set();
async function handleDirectUpload(req,res,pathname){
 const auth=requireSession(req,loadDataStore());if(!auth.ok)return sendAuthError(res,auth);
 if(req.method==='POST'&&pathname==='/api/image-inputs'){
  if(!/^image\/(png|jpeg|webp)$/.test(req.headers['content-type']||''))return sendJson(res,400,{error:{message:'仅支持静态PNG、JPEG、WebP。'}});
  if(Number(req.headers['content-length'])>DIRECT.fileBytes)return sendJson(res,413,{error:{message:'单张图片不能超过10MB。'}});
  if(active.size>=2||active.has(auth.email))return sendJson(res,429,{error:{message:'图片正在处理，请稍后再上传。'}});
  let staged;active.add(auth.email);
  const timer=setTimeout(()=>req.destroy(new Error('图片上传超时。')),30000);
  try{const bytes=await readRequestBody(req,DIRECT.fileBytes);clearTimeout(timer);staged=await stageImage(auth.email,bytes,{nativeMarkup:req.headers['x-image-input-mode']==='native-markup'});}
  catch{return sendJson(res,400,{error:{message:'图片处理失败：仅限静态PNG/JPEG/WebP、单张10MB，源图不超过1.6亿像素，或暂存空间已满。'}});}
  finally{clearTimeout(timer);active.delete(auth.email);}
  const latest=requireSession(req,loadDataStore());if(!latest.ok)return sendAuthError(res,latest);
  if(latest.email!==auth.email)return sendJson(res,403,{error:{message:'账号已变化。'}});
  return sendJson(res,201,{input:staged});
 }
 const match=pathname.match(/^\/api\/image-inputs\/(upload_[a-f0-9]{48})$/);
 if(req.method==='GET'&&match){
  try{
   const {metadata,bytes}=readUpload(auth.email,match[1]);
   const latest=requireSession(req,loadDataStore());if(!latest.ok)return sendAuthError(res,latest);
   if(latest.email!==auth.email)return sendJson(res,403,{error:{message:'账号已变化。'}});
   return send(res,200,bytes,`image/${metadata.format}`,{'X-Content-Type-Options':'nosniff','Content-Length':bytes.length});
  }catch{return sendJson(res,404,{error:{message:'图片不存在或已过期。'}});}
 }
 sendJson(res,405,{error:{message:'不支持的上传操作。'}});
}
module.exports={handleDirectUpload};
