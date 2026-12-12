'use strict';
const crypto = require('node:crypto');
const sharp = require('sharp');
const MAX_PIXELS = 40 * 1024 * 1024;
function invalid() { return Object.assign(new Error('Invalid image'), { code: 'INVALID_IMAGE' }); }
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
function numeric(s) { if (!number.test(s) || !Number.isFinite(+s) || Math.abs(+s)>1000000) throw invalid(); return +s; }
function numbers(s) { const a=s.trim().split(/[\s,]+/); if (!a.length || a.length>500000) throw invalid(); return a.map(numeric); }
function entity(s) { return s.replace(/&([^;]*);/g, (_,x)=>{ const map={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}; if(Object.hasOwn(map,x))return map[x]; if(!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(x))throw invalid(); const n=x[1]==='x'?parseInt(x.slice(2),16):+x.slice(1); if(!(n===9||n===10||n===13||n>=32&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)))throw invalid();return String.fromCodePoint(n); }).replace(/&(?!(?:amp|lt|gt|quot|apos);)/g, '&'); }
const geometry={svg:['width','height','viewBox','preserveAspectRatio'],g:[],defs:[],path:['d','pathLength'],rect:['x','y','width','height','rx','ry'],circle:['cx','cy','r'],ellipse:['cx','cy','rx','ry'],line:['x1','x2','y1','y2'],polyline:['points'],polygon:['points'],text:['x','y','dx','dy','text-anchor','font-size','font-family','font-weight'],tspan:['x','y','dx','dy','text-anchor','font-size','font-family','font-weight'],linearGradient:['x1','x2','y1','y2','gradientUnits','gradientTransform','spreadMethod'],radialGradient:['cx','cy','r','fx','fy','gradientUnits','gradientTransform','spreadMethod'],stop:['offset','stop-color','stop-opacity'],clipPath:['clipPathUnits'],title:[],desc:[]};
const presentation=['fill','stroke','stroke-width','opacity','fill-opacity','stroke-opacity','stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset','fill-rule','clip-rule','clip-path'];
function svgInfo(bytes) {
  if(bytes.length>5*1024*1024)throw invalid();
  let s=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'');
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s))throw invalid();
  s=s.replace(/^<\?xml\s+version=["']1\.0["'](?:\s+encoding=["']UTF-8["'])?\s*\?>/i,'');
  let p=0,count=0,textSize=0,root,stack=[],ids=new Map(),refs=[];
  function value(k,v,tag) {
    if(k==='id'){if(!/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/.test(v)||ids.has(v))throw invalid();ids.set(v,tag);return;}
    if(k==='style'){const seen=new Set();for(const part of v.split(';')){if(!part.trim())continue;const m=part.match(/^\s*([a-z-]+)\s*:\s*([^:]+)\s*$/);if(!m||!presentation.includes(m[1])||seen.has(m[1]))throw invalid();seen.add(m[1]);value(m[1],m[2].trim(),tag);}return;}
    if(['fill','stroke','stop-color','clip-path'].includes(k)){
      const ref=v.match(/^url\(#([A-Za-z_][A-Za-z0-9_-]{0,127})\)$/);
      if(ref){if(!['fill','stroke','clip-path'].includes(k)||['clipPath','linearGradient','radialGradient','stop'].includes(tag)||stack.some(x=>['clipPath','linearGradient','radialGradient'].includes(x)))throw invalid();refs.push([ref[1],k]);return;}
      if(k==='clip-path'){if(v!=='none')throw invalid();return;}
      if(!/^(?:none|transparent|currentColor|[a-zA-Z]{1,24}|#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s]+\))$/.test(v))throw invalid();return;
    }
    const enums={'stroke-linecap':['butt','round','square'],'stroke-linejoin':['miter','round','bevel'],'fill-rule':['nonzero','evenodd'],'clip-rule':['nonzero','evenodd'],gradientUnits:['userSpaceOnUse','objectBoundingBox'],clipPathUnits:['userSpaceOnUse','objectBoundingBox'],spreadMethod:['pad','reflect','repeat'],'text-anchor':['start','middle','end']};
    if(enums[k]){if(!enums[k].includes(v))throw invalid();return;}
    if(k==='font-family'){if(!/^[A-Za-z][A-Za-z0-9 ,_-]{0,127}$/.test(v))throw invalid();return;}
    if(k==='font-weight'){if(!/^(?:normal|bold|[1-9]00)$/.test(v))throw invalid();return;}
    if(k==='preserveAspectRatio'){if(!/^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/.test(v))throw invalid();return;}
    if(k==='transform'||k==='gradientTransform') {let rest=v, n=0;while(rest.trim()){const m=rest.match(/^\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*,?/);if(!m||++n>128)throw invalid();const a=numbers(m[2]);const lengths={matrix:[6],translate:[1,2],scale:[1,2],rotate:[1,3],skewX:[1],skewY:[1]};if(!lengths[m[1]].includes(a.length))throw invalid();rest=rest.slice(m[0].length);}return;}
    if(k==='d'){ // Tokenize path commands, then enforce each command's operand arity.
      const tokens=v.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)||[];
      if(tokens.length>500000||v.replace(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[\s,]/g,'')||!tokens.length||!/[mM]/.test(tokens[0]))throw invalid();
      let i=0,commands=0;const arity={M:2,L:2,H:1,V:1,C:6,S:4,Q:4,T:2,A:7,Z:0};while(i<tokens.length){const cmd=tokens[i++],a=arity[cmd.toUpperCase()];if(a===undefined||++commands>100000)throw invalid();let vals=[];while(i<tokens.length&&!/^[a-zA-Z]$/.test(tokens[i]))vals.push(numeric(tokens[i++]));if(a===0?vals.length:!vals.length||vals.length%a)throw invalid();if(cmd.toUpperCase()==='A')for(let j=0;j<vals.length;j+=7)if(vals[j]<0||vals[j+1]<0||![0,1].includes(vals[j+3])||![0,1].includes(vals[j+4]))throw invalid();}return;
    }
    if(k==='points'){const a=numbers(v);if(a.length<4||a.length%2)throw invalid();return;}
    if(k==='viewBox'){const a=numbers(v);if(a.length!==4||a[2]<=0||a[3]<=0)throw invalid();return;}
    if(k==='stroke-dasharray'&&v==='none')return;
    const a=numbers(v.replace(/%$/,''));if(!['x','y','dx','dy','stroke-dasharray'].includes(k)&&a.length!==1)throw invalid();
    if(/opacity$/.test(k)&&a.some(x=>x<0||x>1))throw invalid();
  }
  while(p<s.length){
    if(s.startsWith('<!--',p)){const end=s.indexOf('-->',p+4);if(end<0||s.slice(p+4,end).includes('--'))throw invalid();p=end+3;continue;}
    if(s[p]!=='<'){let end=s.indexOf('<',p);if(end<0)end=s.length;const raw=s.slice(p,end);if(/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/.test(raw))throw invalid();const t=entity(raw);textSize+=t.length;if(textSize>65536||t.trim()&&!['text','tspan','title','desc'].includes(stack.at(-1)))throw invalid();p=end;continue;}
    const close=s.slice(p).match(/^<\/([A-Za-z][A-Za-z0-9]*)\s*>/);if(close){if(stack.pop()!==close[1])throw invalid();p+=close[0].length;continue;}
    const start=s.slice(p).match(/^<([A-Za-z][A-Za-z0-9]*)/);if(!start||!Object.hasOwn(geometry,start[1])||++count>10000||stack.length>=64)throw invalid();const tag=start[1];p+=start[0].length;const attrs={};let end=false;
    while(!end){const tail=s.slice(p);const finish=tail.match(/^\s*(\/?>)/);if(finish){p+=finish[0].length;end=true;if(!root){if(tag!=='svg')throw invalid();root=attrs;}else if(!stack.length)throw invalid();if(finish[1]==='>')stack.push(tag);break;}
      const a=tail.match(/^\s+([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(["'])([^<>]*?)\2/);if(!a||Object.keys(attrs).length>=64||a[3].length>262144||Object.hasOwn(attrs,a[1]))throw invalid();p+=a[0].length;const k=a[1];if(/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/.test(a[3]))throw invalid();const v=entity(a[3]);attrs[k]=v;
      if(k==='xmlns'){if(root||tag!=='svg'||v!=='http://www.w3.org/2000/svg')throw invalid();continue;}
      if(!['id','style','transform',...presentation,...geometry[tag]].includes(k))throw invalid();value(k,v,tag);
    }
  }
  if(!root||stack.length||root.xmlns!=='http://www.w3.org/2000/svg')throw invalid();
  for(const [id,k]of refs){const type=ids.get(id);if(k==='clip-path'?type!=='clipPath':!['linearGradient','radialGradient'].includes(type))throw invalid();}
  const vb=root.viewBox?numbers(root.viewBox):null;
  const dimension=(v,f)=>v===undefined?f:numeric(v.replace(/px$/,''));
  const width=dimension(root.width,vb?.[2]),height=dimension(root.height,vb?.[3]);if(!(width>0&&height>0&&width<=4096&&height<=4096&&width*height<=16777216))throw invalid();return {width,height};
}
// Validate every LZW stream independently; libvips can conceal damaged later frames.
function gifLzw(data,min,pixels){
  let bit=0,size=min+1,next,table,previous=null,output=0,ended=false,cleared=false;
  const clear=1<<min, stop=clear+1;
  function reset(){table=Array.from({length:clear},(_,i)=>({length:1,first:i}));next=stop+1;size=min+1;previous=null;}
  reset();
  while(bit+size<=data.length*8){let code=0;for(let j=0;j<size;j++)code|=((data[(bit+j)>>3]>>((bit+j)&7))&1)<<j;bit+=size;
    if(code===clear){reset();cleared=true;continue;}if(!cleared)throw invalid();if(code===stop){ended=true;break;}
    let entry=table[code];if(!entry&&code===next&&previous)entry={length:previous.length+1,first:previous.first};if(!entry)throw invalid();output+=entry.length;if(output>pixels)throw invalid();
    if(previous&&next<4096){table[next++]={length:previous.length+1,first:previous.first};if(next===(1<<size)&&size<12)size++;}previous=entry;
  }
  if(!ended||output!==pixels)throw invalid();
}
function gifInfo(b){
  let p=6;const need=n=>{if(p+n>b.length)throw invalid();};need(7);const width=b.readUInt16LE(p),height=b.readUInt16LE(p+2),packed=b[p+4];p+=7;if(!width||!height)throw invalid();if(packed&128)p+=3*(1<<((packed&7)+1));let delays=[],delay=null,blocks=0;
  const sub=()=>{while(true){need(1);const n=b[p++];if(!n)break;need(n);p+=n;}};
  while(true){need(1);if(++blocks>10000)throw invalid();const type=b[p++];if(type===0x3b){if(p!==b.length)throw invalid();break;}
    if(type===0x21){need(1);const label=b[p++];if(label===0xf9){need(6);if(b[p]!==4||b[p+5]!==0||(b[p+1]&0xe0)||((b[p+1]>>2)&7)>3||delay!==null)throw invalid();delay=b.readUInt16LE(p+2)*10;p+=6;}else if(label===0xfe)sub();else if(label===0xff){need(17);if(b[p]!==11||!['NETSCAPE2.0','ANIMEXTS1.0'].includes(b.toString('ascii',p+1,p+12))||b[p+12]!==3||b[p+13]!==1||b[p+16]!==0)throw invalid();p+=17;}else throw invalid();continue;}
    if(type!==0x2c)throw invalid();need(9);const x=b.readUInt16LE(p),y=b.readUInt16LE(p+2),w=b.readUInt16LE(p+4),h=b.readUInt16LE(p+6),flags=b[p+8];p+=9;if(!w||!h||x+w>width||y+h>height||(flags&24)||delay===null||delay<20||delay>2000)throw invalid();delays.push(delay);delay=null;if(delays.length>64||width*height*delays.length>MAX_PIXELS)throw invalid();if(flags&128)p+=3*(1<<((flags&7)+1));need(1);if(b[p]<2||b[p]>8)throw invalid();const min=b[p++],chunks=[];while(true){need(1);const n=b[p++];if(!n)break;need(n);chunks.push(b.subarray(p,p+n));p+=n;}gifLzw(Buffer.concat(chunks),min,w*h);
  }
  if(delays.length<2||delay!==null)throw invalid();return {width,height,frameCount:delays.length,frameDurationsMs:delays,durationMs:delays.reduce((a,b)=>a+b,0)};
}
async function inspectMedia(bytes,{profile='legacy-static-v1',expectedFormat}={}){
  try{
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>20*1024*1024||!['legacy-static-v1','image26-result-v1'].includes(profile))throw invalid();
    let info,format;
    if(/^GIF8[79]a$/.test(bytes.toString('ascii',0,6))){format='gif';if(profile!=='image26-result-v1')throw invalid();info=gifInfo(bytes);const image=sharp(bytes,{animated:true,limitInputPixels:MAX_PIXELS,failOn:'warning'});const m=await image.metadata();if(m.pages!==info.frameCount||m.width!==info.width||m.pageHeight!==info.height)throw invalid();await image.raw().toBuffer();}
    else if(/^\s*(?:<|\uFEFF)/.test(bytes.toString('utf8',0,100))){format='svg';if(profile!=='image26-result-v1')throw invalid();info=svgInfo(bytes);await sharp(bytes,{limitInputPixels:16777216,failOn:'warning'}).resize({width:640,height:640,fit:'inside',withoutEnlargement:true}).webp().toBuffer();}
    else {const image=sharp(bytes,{limitInputPixels:MAX_PIXELS,failOn:'warning'}),m=await image.metadata();format=m.format;if(!['png','jpeg','webp'].includes(format)||m.pages>1)throw invalid();await image.stats();info={width:m.width,height:m.height};}
    if(expectedFormat&&format!==expectedFormat)throw invalid();return {...info,format,contentType:format==='svg'?'image/svg+xml':`image/${format}`,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),mediaValidationVersion:profile};
  }catch{throw invalid();}
}
module.exports={inspectMedia};
