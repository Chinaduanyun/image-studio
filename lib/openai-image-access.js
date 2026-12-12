// Operator-owned evidence of live conformance, bound to this key AND proxy.
// This is deployment evidence, not a cryptographic/sandbox authority boundary.
const fs=require('node:fs'),crypto=require('node:crypto');
const {withRuntime}=require('./openai-images-config');
const MODELS=Object.freeze(['gpt-6.1-terra','gpt-image-2.5-flare','gpt-image-2.5-sunburst']);
function configurationFingerprint(runtime) {
  return withRuntime(runtime,s=>crypto.createHash('sha256').update(JSON.stringify({apiKey:s.apiKey,proxyUrl:s.proxyUrl})).digest('hex'));
}
function loadAccess(file,runtime,operatorAuthorization=false,operation=null,v3=false) {
  let fd;
  try {
    if(typeof file!=='string' || !require('node:path').isAbsolute(file))return false;
    const named=fs.lstatSync(file);
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const before=fs.fstatSync(fd);
    if(named.isSymbolicLink() || !before.isFile() || before.dev!==named.dev || before.ino!==named.ino || before.size>4096 || (before.mode&0o7777)!==0o600 || ![0,process.getuid()].includes(before.uid))return false;
    const bytes=Buffer.alloc(4097),length=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.fstatSync(fd);
    if(length!==before.size || after.size!==before.size || after.mtimeMs!==before.mtimeMs || after.ctimeMs!==before.ctimeMs)return false;
    const e=JSON.parse(bytes.subarray(0,length).toString('utf8'));
    const timestamp=operatorAuthorization?'authorizedAt':'verifiedAt';
    if(!e || Object.keys(e).some(k=>!['version','configurationFingerprint','mainModel','imageModels','method',...(operation?['operations']:[]),...(v3?['protocols']:[]),timestamp].includes(k)))return false;
    const method=operatorAuthorization?'operator-authorized-without-live-test':'background-image-generation-confirmed';
    if(v3 && (!Array.isArray(e.protocols)||e.protocols.length!==3||!['images-generations','images-edits','responses-background'].every(p=>e.protocols.includes(p))||e.operations?.length!==6||new Set(e.operations).size!==6))return false;
    if(operation)return e.version===(v3?3:2) && e.configurationFingerprint===configurationFingerprint(runtime) && e.mainModel===(v3?'gpt-6-luna':'gpt-6.1-terra') && e.method===method && Array.isArray(e.imageModels) && e.imageModels.length===2 && ['gpt-image-2.6-flare','gpt-image-2.6-sunburst'].every(m=>e.imageModels.includes(m)) && Array.isArray(e.operations) && e.operations.includes(operation) && e.operations.every(o=>['generation','edit','mask','markup','gif','svg'].includes(o)) && Number.isFinite(Date.parse(e[timestamp])) && Date.parse(e[timestamp])<=Date.now();
    return e.version===1 && e.configurationFingerprint===configurationFingerprint(runtime) && e.mainModel==='gpt-6.1-terra' && e.method===method && Array.isArray(e.imageModels) && e.imageModels.length===2 && MODELS.slice(1).every(m=>e.imageModels.includes(m)) && Number.isFinite(Date.parse(e[timestamp])) && Date.parse(e[timestamp])<=Date.now();
  }catch{return false;}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function loadVerifiedAccess(file,runtime){return loadAccess(file,runtime);}
function loadOperatorAuthorization(file,runtime){return loadAccess(file,runtime,true);}
function loadV2Access(file,runtime,operation,{operator=false}={}){return loadAccess(file,runtime,operator,operation);}
function loadV3Authorization(file,runtime,operation){return loadAccess(file,runtime,true,operation,true);}
module.exports={loadV3Authorization,loadV2Access,loadVerifiedAccess,loadOperatorAuthorization,configurationFingerprint};
