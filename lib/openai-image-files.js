// Private direct-provider persistence. Never remove uncertain paid candidates.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getDataDir, getImageStoreDir } = require('./store');
const { inspectMedia } = require('./image-media');
const MAX_SPOOL = 282 * 1024 * 1024;
function validId(id) { if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid task identity'); return id; }
function directory(dir) {
  const parent=path.dirname(dir);
  if (!fs.existsSync(dir)) {
    if (parent!==dir) directory(parent);
    try { fs.mkdirSync(dir,{mode:0o700}); } catch(error) { if(error.code!=='EEXIST')throw error; }
  }
  const stat=fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid private directory');
  // Only private storage directories change mode, never ancestors such as /tmp.
  if (dir===getDataDir() || dir.startsWith(getDataDir()+path.sep)) fs.chmodSync(dir,0o700);
  // Also repair a previous mkdir whose parent fsync failed before publication.
  if (parent!==dir) syncDir(parent);
}
function syncDir(dir) { const fd=fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function regularRead(file, maximum) {
  const fd=fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before=fs.fstatSync(fd), named=fs.lstatSync(file);
    if (!before.isFile() || named.isSymbolicLink() || before.ino!==named.ino || before.dev!==named.dev || before.size>maximum || (before.mode & 0o077)) throw new Error('Invalid private file');
    const bytes=fs.readFileSync(fd);
    const after=fs.fstatSync(fd);
    if (bytes.length>maximum || after.size!==before.size || after.mtimeMs!==before.mtimeMs) throw new Error('Changed private file');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function durableWrite(target, temporary, bytes) {
  const dir=path.dirname(target); directory(dir);
  // Exclusive creation protects existing candidates, including incomplete receipts.
  const fd=fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let written;
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); written=fs.fstatSync(fd); } finally { fs.closeSync(fd); }
  const candidate=fs.lstatSync(temporary);
  if (!candidate.isFile() || candidate.isSymbolicLink() || candidate.ino!==written.ino || candidate.dev!==written.dev || candidate.size!==bytes.length) throw new Error('Invalid candidate');
  try { fs.lstatSync(target); throw new Error('Existing target'); } catch (error) { if (error.code!=='ENOENT') throw error; }
  fs.renameSync(temporary,target); syncDir(dir);
}
async function saveAsset(id, slot, index, bytes, role, { mediaPolicy } = {}) {
  validId(id);
  if (!['input','result'].includes(slot) || !Number.isInteger(index) || index<0 || index>32) throw new Error('Invalid asset slot');
  const info=await inspectMedia(bytes, slot==='result' ? mediaPolicy : undefined);
  const fileName=`${id}_${slot}_${index}.${info.format==='jpeg' ? 'jpg' : info.format}`;
  const target=path.join(getImageStoreDir(),fileName);
  directory(getDataDir()); directory(getImageStoreDir());
  try {
    const existing=regularRead(target,20*1024*1024);
    if (!existing.equals(bytes)) throw new Error('Conflicting asset');
    // Re-establish durability after an earlier rename/directory-sync failure.
    const fd=fs.openSync(target,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDir(getImageStoreDir());
  } catch (error) {
    if (error.code!=='ENOENT') throw error;
    durableWrite(target,`${target}.${crypto.randomUUID()}.tmp`,bytes);
  }
  return { fileName,...info,size:bytes.length,role,sourceIndex:index };
}
function spoolPaths(id) {
  validId(id); const dir=path.join(getDataDir(),'pending-results');
  return { dir, target:path.join(dir,`${id}.json`), temporary:path.join(dir,`${id}.json.tmp`) };
}
function writeSpool(id,envelope) {
  const p=spoolPaths(id); directory(getDataDir());
  const bytes=Buffer.from(JSON.stringify(envelope));
  if (bytes.length>MAX_SPOOL) throw new Error('Receipt too large');
  durableWrite(p.target,p.temporary,bytes);
}
function readSpool(id) {
  const p=spoolPaths(id);
  try {
    const stat=fs.lstatSync(p.dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid receipt directory');
  } catch (error) { if (error.code==='ENOENT') return null; throw error; }
  for (const file of [p.target,p.temporary]) {
    try { return { envelope:JSON.parse(regularRead(file,MAX_SPOOL).toString('utf8')), file }; }
    catch (error) { if (error.code!=='ENOENT') throw error; }
  }
  return null;
}
function syncReceipt(file) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncDir(path.dirname(file));
}
function responsePaths(id) {
  validId(id);const dir=path.join(getDataDir(),'pending-responses');
  return {dir,target:path.join(dir,`${id}.json`),temporary:path.join(dir,`${id}.json.tmp`)};
}
function writeResponseReceipt(id,envelope) {
  const p=responsePaths(id),bytes=Buffer.from(JSON.stringify(envelope));
  if(bytes.length>32768)throw new Error('Response receipt too large');
  const existing=readResponseReceipt(id);
  if(existing){if(JSON.stringify(existing.envelope)!==JSON.stringify(envelope))throw new Error('Conflicting response receipt');syncReceipt(existing.file);return;}
  durableWrite(p.target,p.temporary,bytes);
}
function readResponseReceipt(id) {
  const p=responsePaths(id);
  try {const stat=fs.lstatSync(p.dir);if(!stat.isDirectory() || stat.isSymbolicLink())throw new Error('Invalid receipt directory');}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
  for(const file of [p.target,p.temporary]) {
    try {return {envelope:JSON.parse(regularRead(file,32768).toString('utf8')),file};}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return null;
}
function writeProgressSpool(id,envelope) {
  const p=spoolPaths(id),bytes=Buffer.from(JSON.stringify(envelope));
  if(bytes.length>MAX_SPOOL)throw new Error('Receipt too large');
  const digest=crypto.createHash('sha256').update(bytes).digest('hex');
  const target=path.join(p.dir,`${id}.progress_${digest}.json`);
  try { regularRead(target,MAX_SPOOL);syncReceipt(target);return; }
  catch(error){if(error.code!=='ENOENT')throw error;}
  durableWrite(target,`${target}.tmp`,bytes);
}
function readProgressSpools(id) {
  const p=spoolPaths(id);let names;
  try {const stat=fs.lstatSync(p.dir);if(!stat.isDirectory() || stat.isSymbolicLink())throw new Error('Invalid receipt directory');names=fs.readdirSync(p.dir);}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  const pattern=new RegExp(`^${id}\\.progress_[a-f0-9]{64}\\.json(?:\\.tmp)?$`);
  const candidates=names.filter(name=>pattern.test(name));
  if(candidates.length>64)throw new Error('Too many progress receipts');
  return candidates.map(name=>{const file=path.join(p.dir,name);return {file,envelope:JSON.parse(regularRead(file,MAX_SPOOL).toString('utf8'))};});
}
function writeWireReceipt(id,envelope) {
  const p=spoolPaths(id),bytes=Buffer.from(JSON.stringify(envelope));
  if(bytes.length>MAX_SPOOL)throw new Error('Receipt too large');
  const digest=crypto.createHash('sha256').update(bytes).digest('hex');
  const target=path.join(p.dir,`${id}.wire_${digest}.json`);
  try {const existing=regularRead(target,MAX_SPOOL);if(!existing.equals(bytes))throw new Error('Conflicting wire receipt');syncReceipt(target);return;}
  catch(error){if(error.code!=='ENOENT')throw error;}
  durableWrite(target,`${target}.tmp`,bytes);
}
function readWireReceipts(id) {
  const p=spoolPaths(id);let names;
  try {const stat=fs.lstatSync(p.dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('Invalid receipt directory');names=fs.readdirSync(p.dir);}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  const pattern=new RegExp(`^${id}\\.wire_[a-f0-9]{64}\\.json(?:\\.tmp)?$`);
  const candidates=names.filter(name=>pattern.test(name)).sort();
  if(candidates.length>64)throw new Error('Too many wire receipts');
  return candidates.map(name=>{const file=path.join(p.dir,name);return {file,envelope:JSON.parse(regularRead(file,MAX_SPOOL).toString('utf8'))};});
}
module.exports={ writeWireReceipt,readWireReceipts,validId, saveAsset, writeSpool, readSpool, syncReceipt,writeResponseReceipt,readResponseReceipt,writeProgressSpool,readProgressSpools };
