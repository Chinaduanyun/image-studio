const https = require('node:https');
const sharp = require('sharp');
const { createProxyAgent } = require('./proxy-agent');
const { withRuntime } = require('./openai-images-config');
const { MODEL_IDS, QUALITY_GRIDS, validateDimensions } = require('./openai-image-cost');
const contract = require('./openai-image-contract');
const { normalizeUsage } = require('./openai-images-pricing');
const MiB = 1024 * 1024;
const LIMITS = Object.freeze({ requestBytes:24*MiB, inputBytes:18*MiB, fileBytes:5*MiB, imageBytes:20*MiB, responseBytes:112*MiB, errorBytes:4096, connectionMs:15000, overallMs:180000 });
const prepared = new WeakMap();
function failure(code, certainty = 'not_submitted') { return Object.freeze({ ok:false, code, certainty }); }
function invalid() { throw new Error('Invalid OpenAI image request'); }
async function inspect(buffer, maximum) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > maximum) invalid();
  const image = sharp(buffer,{limitInputPixels:40*1024*1024,failOn:'warning'});
  const info = await image.metadata();
  if (!['png','jpeg','webp'].includes(info.format) || (info.pages || 1) !== 1) invalid();
  const stats = await image.stats();
  const swapped = [5,6,7,8].includes(info.orientation);
  return { format:info.format, width:swapped ? info.height : info.width, height:swapped ? info.width : info.height, hasAlpha:info.hasAlpha,
    transparent:info.hasAlpha && stats.channels[info.channels-1].min < 255 };
}
async function prepareRequest(options = {}) {
  try {
    const { model,quality,width,height,prompt,n=1,background='auto',outputFormat='png',outputCompression,images=[],markup,mask } = options;
    if (Object.keys(options).some(key => !['model','quality','width','height','prompt','n','background','outputFormat','outputCompression','images','markup','mask','complexity','frameCount','frameDurationMs','svg'].includes(key))) invalid();
    if (!MODEL_IDS.includes(model) || !Object.hasOwn(QUALITY_GRIDS,quality)) invalid();
    validateDimensions(width,height);
    if (!Number.isInteger(n) || n<1 || n>4 || typeof prompt !== 'string' || !prompt.trim() || prompt.length>8000) invalid();
    if(contract.isV2(model))contract.validateSettings(options);
    if (!['auto','opaque','transparent'].includes(background) || !(contract.isV2(model)?['png','jpeg','webp','gif','svg']:['png','jpeg','webp']).includes(outputFormat) || (background==='transparent' && outputFormat==='jpeg')) invalid();
    if (outputCompression !== undefined && (outputFormat==='png' || !Number.isInteger(outputCompression) || outputCompression<0 || outputCompression>100)) invalid();
    if (!Array.isArray(images) || images.length>16 || (markup && mask) || ((markup || mask) && !images.length)) invalid();
    let total = 0;
    const encode = async buffer => {
      total += buffer?.length || 0; if (total>LIMITS.inputBytes) invalid();
      const info = await inspect(buffer,LIMITS.fileBytes);
      return { info, url:`data:image/${info.format};base64,${buffer.toString('base64')}` };
    };
    const inputs = [];
    for (const buffer of images) inputs.push(await encode(buffer));
    const payload = { ...contract.toolSettings(options),model,quality,size:`${width}x${height}`,prompt,n,background,output_format:outputFormat };
    if (outputCompression !== undefined) payload.output_compression = outputCompression;
    if (inputs.length) payload.images = inputs.map(input => ({image_url:input.url}));
    if (markup || mask) {
      const aux = await encode(markup || mask), base = inputs[0].info;
      if (aux.info.format!=='png' || !aux.info.hasAlpha || !aux.info.transparent || aux.info.width!==base.width || aux.info.height!==base.height) invalid();
      if (mask && base.format!=='png') invalid();
      if(markup && (base.width*base.height>16777216 || aux.info.width*aux.info.height>16777216))invalid();
      payload[markup ? 'markup' : 'mask'] = { image_url:aux.url };
    }
    const body = Buffer.from(JSON.stringify(payload));
    if (body.length>LIMITS.requestBytes) invalid();
    const token = Object.freeze({ ok:true, method:'POST', path:inputs.length ? '/v1/images/edits' : '/v1/images/generations', n, model });
    prepared.set(token,body);
    return token;
  } catch { return failure('invalid_request'); }
}
async function normalizeResult(json, expectedCount, requestId, mediaPolicy) {
  const images = [], issues = [];
  const data = Array.isArray(json?.data) ? json.data : [];
  // Never inspect an unbounded list, even within the wire byte limit.
  for (let index=0; index<Math.min(data.length,10); index++) {
    try {
      const encoded = data[index]?.b64_json;
      if (typeof encoded !== 'string' || !encoded.length || encoded.length>Math.ceil(LIMITS.imageBytes/3)*4 || encoded.length%4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) invalid();
      const bytes = Buffer.from(encoded,'base64');
      if (bytes.toString('base64')!==encoded) invalid();
      const info = mediaPolicy ? await require('./image-media').inspectMedia(bytes,mediaPolicy) : await inspect(bytes,LIMITS.imageBytes);
      images.push({ index, bytes, contentType:`image/${info.format}`, width:info.width,height:info.height });
    } catch { issues.push({index,code:'invalid_image'}); }
  }
  if (data.length!==expectedCount || data.length>10) issues.push({code:'image_count_mismatch'});
  if (!images.length) return failure('invalid_response','unknown');
  return { ok:true, certainty:'received', images, issues, delivery:issues.length ? 'partial' : 'complete', usage:normalizeUsage(json.usage),
    ...(typeof requestId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? {requestId} : {}) };
}
// Injection is confined to a factory owned by trusted server/test code. It cannot
// manufacture configuration capabilities or change destination/proxy semantics.
function createImageClient(runtime, { request = https.request, proxyAgent = createProxyAgent, normalizeResponse = normalizeResult } = {}) {
  return Object.freeze({ prepareRequest, async dispatch(token, { signal, onWire, mediaPolicy } = {}) {
    const body = prepared.get(token);
    if (!body) return failure('invalid_prepared_request');
    if (signal?.aborted) return failure('cancelled');
    let secret;
    try { secret = withRuntime(runtime, value => value); } catch { return failure('configuration_unavailable'); }
    // Consume only after configuration/pre-abort checks; concurrent or accidental
    // repeat dispatch cannot create another paid request. Never restore on error.
    prepared.delete(token);
    return new Promise(resolve => {
      let agent, req, response, done=false, submitted=false, receiving=true, transportClosed=false;
      const closeTransport = () => {
        if (transportClosed) return;
        transportClosed=true;
        clearTimeout(timer); signal?.removeEventListener('abort',abort);
        // Error listeners remain as inert sinks for errors emitted during/after
        // destruction. They no longer have authority over the received body.
        response?.destroy(); req?.destroy(); agent?.destroy();
      };
      const finish = value => {
        if (done) return; done=true; receiving=false; closeTransport(); resolve(value);
      };
      const abort = () => { if (receiving) finish(failure('transport_failed',submitted ? 'unknown' : 'not_submitted')); };
      const timer = setTimeout(() => { if (receiving) finish(failure('deadline_exceeded','unknown')); },LIMITS.overallMs);
      signal?.addEventListener('abort',abort,{once:true});
      if (signal?.aborted) { abort(); return; }
      try {
        agent = proxyAgent(secret.proxyUrl,undefined,LIMITS.connectionMs,true);
        if (done || signal?.aborted) { abort(); agent.destroy(); return; }
        req = request({ protocol:'https:',hostname:'api.openai.com',port:443,path:token.path,method:'POST',agent,
          rejectUnauthorized:true, headers:{ Authorization:`Bearer ${secret.apiKey}`, 'Content-Type':'application/json','Content-Length':body.length } }, res => {
          response=res; const chunks=[]; let bytes=0;
          const success=res.statusCode===200;
          const maximum=success ? LIMITS.responseBytes : LIMITS.errorBytes;
          res.on('data',chunk => {
            if (!receiving) return;
            bytes+=chunk.length;
            if (bytes>maximum) finish(failure('response_too_large','unknown'));
            else if (success) chunks.push(chunk);
          });
          res.once('aborted',abort); res.on('error',abort);
          res.once('close',() => { if (!res.complete) abort(); });
          res.once('end',async () => {
            if (!receiving) return;
            if (!res.complete) return abort();
            // The complete bounded body now belongs to local processing. Retire
            // network deadline/abort authority BEFORE any asynchronous decoding.
            receiving=false;
            closeTransport();
            if (!success) return finish(failure('upstream_rejected',[400,401,403,422,429].includes(res.statusCode) ? 'rejected' : 'unknown'));
            try { const raw=Buffer.concat(chunks); if(onWire)await onWire(raw); finish(await normalizeResponse(JSON.parse(raw.toString('utf8')),token.n,res.headers['x-request-id'],mediaPolicy)); }
            catch { finish(failure('invalid_response','unknown')); }
          });
        });
        req.on('error',abort);
        if (done || signal?.aborted) { abort(); req.destroy(); agent.destroy(); return; }
        submitted=true;
        req.end(body);
      } catch { finish(failure('transport_failed','unknown')); }
    });
  } });
}
async function prepareFileEditRequest(options,files) {
 try {
  const validation=await prepareRequest({...options,images:[],markup:undefined,mask:undefined});if(!validation.ok)throw new Error();
  if(!Array.isArray(files))throw new Error();
  const originals=files.filter(f=>['base','reference'].includes(f.role)),aux=files.filter(f=>['markup','mask'].includes(f.role));
  if(!originals.length||originals.length>16||aux.length>1||files.length!==originals.length+aux.length||files.some(f=>!/^file-[A-Za-z0-9_-]{1,200}$/.test(f.fileId)))throw new Error();
  const b=originals[0],m=aux[0];
  if(m && (m.format!=='png'||!m.transparent||!m.hasAlpha||b.width!==m.width||b.height!==m.height||(m.role==='mask'&&b.format!=='png')||(m.role==='markup'&&(b.resized||m.resized||b.width*b.height>16777216))))throw new Error();
  const payload={model:options.model,prompt:options.prompt,n:1,size:`${options.width}x${options.height}`,quality:options.quality,background:options.background,output_format:options.outputFormat,...contract.toolSettings(options),images:originals.map(f=>({file_id:f.fileId})),...(m?{[m.role]:{file_id:m.fileId}}:{})};
  if(options.outputCompression!==undefined)payload.output_compression=options.outputCompression;
  const token=Object.freeze({ok:true,model:options.model,n:1,path:'/v1/images/edits'});prepared.set(token,Buffer.from(JSON.stringify(payload)));return token;
 }catch{return failure('invalid_markup');}
}
module.exports = { prepareFileEditRequest, LIMITS, prepareRequest, normalizeResult, createImageClient };
