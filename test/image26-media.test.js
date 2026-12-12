const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {inspectMedia}=require('../lib/image-media');
const {publicMediaFile}=require('../lib/image-media-dto');
const policy={profile:'image26-result-v1'};
const svg=body=>Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${body}</svg>`);
test('useful static vector subset renders with gradients clips paths and text',async()=>{
 const bytes=svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="blue"/></linearGradient><clipPath id="c"><rect width="60" height="60"/></clipPath></defs><g clip-path="url(#c)"><path d="M0 0 L60 0 L60 60 Z" fill="url(#g)"/><text x="5" y="20" font-size="12">Hi &amp; bye</text></g>');
 const info=await inspectMedia(bytes,policy);assert.equal(info.format,'svg');assert.equal(info.width,64);assert.equal(info.sha256.length,64);
 await assert.rejects(inspectMedia(bytes),{code:'INVALID_IMAGE'});
 await assert.rejects(inspectMedia(bytes,{...policy,expectedFormat:'png'}),{code:'INVALID_IMAGE'});
});
test('adversarial XML CSS references namespaces and malformed grammar rejected',async()=>{
 for(const body of ['<script/>','<image href="https://example.org/a"/>','<use href="#a"/>','<foreignObject/>','<style>rect{fill:red}</style>','<rect onclick="x"/>','<rect fill="url(https://example.org/a)"/>','<rect fill="url(&#104;ttps://example.org/a)"/>','<rect fill="url(#missing)"/>','<rect style="fill:var(--x)"/>','<rect style="fill:r\\65d"/>','<rect style="@import:x"/>','<rect width="NaN"/>','<path d="M 0 0 L 1"/>','<rect x="1" x="2"/>','<g xmlns="evil"/>','<clipPath id="c"><g clip-path="url(#c)"/></clipPath>','<rect>&evil;</rect>','<?xml-stylesheet href="file:///etc/passwd"?>']) await assert.rejects(inspectMedia(svg(body),policy),{code:'INVALID_IMAGE'},body);
 for(const bytes of [Buffer.from('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+svg('')),Buffer.concat([svg(''),Buffer.from([0xff])]),svg('<g>'.repeat(70)+'</g>'.repeat(70)),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5000" height="1"/>')])await assert.rejects(inspectMedia(bytes,policy),{code:'INVALID_IMAGE'});
});
async function gif(){const raw=Buffer.alloc(8*16*3);raw.fill(255,0,8*8*3);return sharp(raw,{raw:{width:8,height:16,channels:3,pageHeight:8}}).gif({delay:[100,200],loop:0}).toBuffer();}
test('actual installed Sharp fully decodes GIF and rejects later corrupt frame',async()=>{
 const bytes=await gif();const info=await inspectMedia(bytes,policy);assert.equal(info.frameCount,2);assert.deepEqual(info.frameDurationsMs,[100,200]);await assert.rejects(inspectMedia(bytes),{code:'INVALID_IMAGE'});
 await assert.rejects(inspectMedia(bytes.subarray(0,bytes.length-3),policy),{code:'INVALID_IMAGE'});
 const corrupt=Buffer.from(bytes);let images=[];for(let i=0;i<corrupt.length;i++)if(corrupt[i]===0x2c)images.push(i);assert.ok(images.length>=2);const frame=images.at(-1);const table=(corrupt[frame+9]&128)?3*(1<<((corrupt[frame+9]&7)+1)):0;corrupt[frame+12+table]=255;await assert.rejects(inspectMedia(corrupt,policy),{code:'INVALID_IMAGE'});
 await assert.rejects(inspectMedia(Buffer.concat([bytes,Buffer.from('extra')]),policy),{code:'INVALID_IMAGE'});
});
test('static default stays static; DTO excludes all private data',async()=>{
 const bytes=await sharp({create:{width:3,height:2,channels:3,background:'red'}}).png().toBuffer();assert.equal((await inspectMedia(bytes)).format,'png');
 assert.equal(publicMediaFile({fileName:'../x.svg'}),null);
 const dto=publicMediaFile({fileName:'abc_result_0.svg',sha256:'secret',originalUrl:'secret',format:'svg'});assert.equal(dto.editable,false);assert.ok(dto.previewUrl);assert.equal(dto.sha256,undefined);assert.equal(dto.originalUrl,undefined);
});
