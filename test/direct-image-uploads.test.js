const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),sharp=require('sharp');
const {stageImage,readUpload,normalizeImage}=require('../lib/direct-image-uploads');
function fixture(t){const before=process.env.DATA_DIR,dir=fs.mkdtempSync(path.join(os.tmpdir(),'image-input-'));process.env.DATA_DIR=dir;t.after(()=>{if(before===undefined)delete process.env.DATA_DIR;else process.env.DATA_DIR=before;fs.rmSync(dir,{recursive:true,force:true});});}
test('account-bound upload preserves valid original bytes and never serves another account',async t=>{
 fixture(t);const png=await sharp({create:{width:64,height:32,channels:4,background:{r:20,g:30,b:40,alpha:0.5}}}).png().toBuffer();const input=await stageImage('first@example.invalid',png);
 assert.equal(input.resized,false);assert.equal(input.size,png.length);assert.deepEqual(readUpload('first@example.invalid',input.token).bytes,png);assert.throws(()=>readUpload('second@example.invalid',input.token));assert.throws(()=>readUpload('first@example.invalid','../invalid'));
});
test('over-40-million-pixel input is proportionally resized with alpha and a visible metadata flag',async t=>{
 fixture(t);const png=await sharp({create:{width:8000,height:6000,channels:4,background:{r:1,g:2,b:3,alpha:0.4}}}).png().toBuffer();const normalized=await normalizeImage(png);assert.equal(normalized.metadata.resized,true);assert.equal(normalized.metadata.originalWidth,8000);assert.ok(normalized.metadata.width*normalized.metadata.height<=40000000);assert.ok(Math.abs(normalized.metadata.width/normalized.metadata.height-4/3)<0.001);const meta=await sharp(normalized.bytes).metadata();assert.equal(meta.hasAlpha,true);assert.equal(meta.format,'png');
});
test('GIF, oversized and animated sources are rejected rather than flattened',async()=>{
 await assert.rejects(normalizeImage(Buffer.alloc(10*1024*1024+1)),/10MB/);
 const gif=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).gif().toBuffer();await assert.rejects(normalizeImage(gif),/静态/);
});
