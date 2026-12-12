'use strict';
function publicMediaFile(file) {
  if (!file || typeof file.fileName!=='string' || file.fileName.length>240 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:png|jpe?g|webp|gif|svg)$/i.test(file.fileName)) return null;
  const name=file.fileName, ext=name.split('.').at(-1).toLowerCase();
  const result={fileName:name,url:`/api/stored-images/${encodeURIComponent(name)}`,previewUrl:`/api/stored-images/thumb/${encodeURIComponent(name)}`,editable:!['gif','svg'].includes(ext)};
  if(['png','jpeg','webp','gif','svg'].includes(file.format))result.format=file.format;
  if(['image/png','image/jpeg','image/webp','image/gif','image/svg+xml'].includes(file.contentType))result.contentType=file.contentType;
  for(const key of ['width','height','size','durationMs'])if(Number.isFinite(file[key])&&file[key]>0)result[key]=file[key];
  if(Number.isInteger(file.frameCount)&&file.frameCount>=2&&file.frameCount<=64)result.frameCount=file.frameCount;
  if(Array.isArray(file.frameDurationsMs)&&file.frameDurationsMs.length>=2&&file.frameDurationsMs.length<=64&&file.frameDurationsMs.every(x=>Number.isInteger(x)&&x>=20&&x<=2000&&x%10===0))result.frameDurationsMs=[...file.frameDurationsMs];
  if(['input','result','base','reference','mask','markup'].includes(file.role))result.role=file.role;
  if(Number.isInteger(file.sourceIndex)&&file.sourceIndex>=0&&file.sourceIndex<=32)result.sourceIndex=file.sourceIndex;
  return result;
}
module.exports={publicMediaFile};
