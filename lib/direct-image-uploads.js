// Account-bound local image staging. Only normalized bytes become trusted input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),sharp=require('sharp');
const {getDataDir}=require('./store');
const {DIRECT}=require('./image-input-policy');
const TTL=24*60*60*1000;
const TOKEN=/^upload_[a-f0-9]{48}$/;
function folder(){return path.join(getDataDir(),'direct-uploads');}
function syncDir(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function ensure(){fs.mkdirSync(folder(),{recursive:true,mode:0o700});const s=fs.lstatSync(folder());if(!s.isDirectory()||s.isSymbolicLink())throw new Error('Invalid upload directory');syncDir(getDataDir());}
function write(file,bytes){const temp=file+'.tmp';const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);syncDir(folder());}
function read(file,max){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd),named=fs.lstatSync(file);if(!s.isFile()||named.isSymbolicLink()||s.ino!==named.ino||s.dev!==named.dev||s.size>max||(s.mode&0o077))throw new Error('Invalid upload file');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==s.size||after.size!==s.size||after.mtimeMs!==s.mtimeMs)throw new Error('Changed upload file');return bytes;}finally{fs.closeSync(fd);}}
function uploadBudget(email,requested){
 ensure();let own=0,total=0,count=0;const now=Date.now();
 const names=fs.readdirSync(folder());if(names.length>20000)throw new Error('上传暂存空间需要清理，请联系管理员。');
 for(const name of names){
  if(!/^upload_[a-f0-9]{48}\.(image|json)(\.tmp)?$/.test(name))continue;
  const file=path.join(folder(),name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink())throw new Error('Invalid upload file');
  // Staging is expendable; admitted inputs have their own durable task archive.
  if(now-s.mtimeMs>TTL){fs.unlinkSync(file);continue;}
  total+=s.size;
  if(name.endsWith('.json')){const m=JSON.parse(read(file,4096));if(m.email===email){own+=m.size;count++;}}
 }
 syncDir(folder());require('./image-assets').assertCapacity();
 if(own+requested>300*1024*1024||count>=128||total+requested>2*1024*1024*1024)throw new Error('上传暂存空间已满，请稍后再试；不会删除旧作品。');
}
async function normalizeImage(bytes,{nativeMarkup=false}={}){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>DIRECT.fileBytes)throw new Error('单张图片不能超过10MB。');
 const image=sharp(bytes,{limitInputPixels:DIRECT.maxSourcePixels,failOn:'warning'}),info=await image.metadata();
 if(!['png','jpeg','webp'].includes(info.format)||(info.pages||1)!==1)throw new Error('仅支持静态PNG、JPEG、WebP，不支持GIF或动画。');
 const rotated=[5,6,7,8].includes(info.orientation),width=rotated?info.height:info.width,height=rotated?info.width:info.height;
 if(!width||!height)throw new Error('图片尺寸无效。');
 let output=bytes,resized=false,outWidth=width,outHeight=height;
 if(nativeMarkup&&width*height>16777216)throw new Error('原生标注不允许独立缩放，请先选择不超过16777216像素的底图。');
 if(!nativeMarkup&&width*height>DIRECT.maxPixels){
  const ratio=Math.sqrt(DIRECT.maxPixels/(width*height));outWidth=Math.max(1,Math.floor(width*ratio));outHeight=Math.max(1,Math.floor(height*ratio));
  let transform=image.rotate().resize(outWidth,outHeight,{fit:'inside',withoutEnlargement:true});
  // PNG/alpha remain lossless; no silent JPEG conversion or black transparency.
  output=await transform.toFormat(info.format,info.format==='jpeg'?{quality:95}:info.format==='webp'?{lossless:true}:{}).toBuffer();resized=true;
 }
 if(output.length>DIRECT.fileBytes)throw new Error('等比缩图后仍超过10MB，请另存较小文件；不会继续静默降低画质。');
 const stats=await sharp(output,{limitInputPixels:DIRECT.maxPixels,failOn:'warning'}).stats();
 return {bytes:output,metadata:{format:info.format,width:outWidth,height:outHeight,size:output.length,originalSize:bytes.length,originalWidth:width,originalHeight:height,resized,hasAlpha:info.hasAlpha===true,transparent:info.hasAlpha===true && stats.channels[info.channels-1].min<255,sha256:crypto.createHash('sha256').update(output).digest('hex')}};
}
async function stageImage(email,bytes,options){
 if(typeof email!=='string'||!email)throw new Error('Upload account required');
 uploadBudget(email,bytes.length);
 const normalized=await normalizeImage(bytes,options);uploadBudget(email,normalized.bytes.length);
 const token='upload_'+crypto.randomBytes(24).toString('hex');
 const metadata={version:1,email,token,createdAt:Date.now(),expiresAt:Date.now()+TTL,...normalized.metadata};
 write(path.join(folder(),token+'.image'),normalized.bytes);write(path.join(folder(),token+'.json'),Buffer.from(JSON.stringify(metadata)));
 return {token,...normalized.metadata,expiresAt:metadata.expiresAt};
}
function resolveUpload(email,token,{allowExpired=false}={}){
 if(typeof token!=='string'||!TOKEN.test(token))throw new Error('上传图片编号无效。');
 const dir=fs.lstatSync(folder());if(!dir.isDirectory()||dir.isSymbolicLink())throw new Error('Invalid upload directory');
 const metadata=JSON.parse(read(path.join(folder(),token+'.json'),4096).toString('utf8'));
 if(metadata.version!==1||metadata.email!==email||metadata.token!==token||(!allowExpired&&metadata.expiresAt<=Date.now())||!Number.isSafeInteger(metadata.size)||metadata.size<1||metadata.size>DIRECT.fileBytes)throw new Error('上传图片已过期或无访问权限，请重新选择。');
 return {metadata,file:path.join(folder(),token+'.image')};
}
function readUpload(email,token,options){const {metadata,file}=resolveUpload(email,token,options),bytes=read(file,DIRECT.fileBytes);if(bytes.length!==metadata.size||crypto.createHash('sha256').update(bytes).digest('hex')!==metadata.sha256)throw new Error('上传图片校验失败。');return {metadata,bytes};}
module.exports={stageImage,resolveUpload,readUpload,normalizeImage,TOKEN};
