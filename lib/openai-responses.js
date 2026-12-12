// Official background Responses transport. No default mainline model, no fallback.
const https = require('node:https');
const sharp = require('sharp');
const { createProxyAgent } = require('./proxy-agent');
const { withRuntime } = require('./openai-images-config');
const { prepareRequest, normalizeResult, LIMITS } = require('./openai-images');
const contract=require('./openai-image-contract');
const prepared = new WeakMap();
const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,160}$/;
const MAIN_MODELS = new Set(['gpt-5.2','gpt-5.2-pro','gpt-5.4','gpt-5.4-mini','gpt-5.4-pro','gpt-5.5','gpt-5.5-pro','gpt-5.6-cyber','gpt-5.6-luna','gpt-5.6-sol','gpt-5.6-terra','gpt-6-astra','gpt-6-luna','gpt-6-sol','gpt-6.1-sol','gpt-6.1-terra']);
const failure = (code, certainty='not_submitted') => ({ok:false,code,certainty});
async function prepareBackgroundRequest(options, mainModel) {
  // Images markup/n are NOT silently converted into a different tool contract.
  if (!MAIN_MODELS.has(mainModel)) return failure('main_model_unavailable');
  if (options?.markup) return failure('background_markup_unsupported');
  if ((options?.n ?? 1)!==1) return failure('background_count_unsupported');
  const validation=await prepareRequest(options);
  if (!validation.ok) return validation;
  const content=[{type:'input_text',text:options.prompt}];
  for (const bytes of options.images || []) {
    const info=await sharp(bytes).metadata();
    content.push({type:'input_image',image_url:`data:image/${info.format};base64,${bytes.toString('base64')}`});
  }
  const tool={...contract.toolSettings(options),type:'image_generation',model:options.model,action:content.length>1 ? 'edit' : 'generate',quality:options.quality,size:`${options.width}x${options.height}`,background:options.background || 'auto',output_format:options.outputFormat || 'png'};
  if (options.outputCompression!==undefined) tool.output_compression=options.outputCompression;
  if (options.mask) tool.input_image_mask={image_url:`data:image/png;base64,${options.mask.toString('base64')}`};
  const body=Buffer.from(JSON.stringify({model:mainModel,background:true,store:true,max_tool_calls:1,...(contract.isV2(options.model)?{max_output_tokens:8192}:{}),
    ...(['gpt-6.1-terra','gpt-6-luna'].includes(mainModel) ? {reasoning:{effort:'none'}} : {}),
    instructions:'Call the image generation tool exactly once. Preserve the user intent and requested image settings. Do not produce commentary or call other tools.',
    tool_choice:{type:'image_generation'},tools:[tool],input:[{role:'user',content}]}));
  if (body.length>LIMITS.requestBytes) return failure('request_too_large');
  const token=Object.freeze({ok:true,model:options.model,mainModel,n:1}); prepared.set(token,body);return token;
}
async function prepareFileBackgroundRequest(options,mainModel,files) {
  if(!MAIN_MODELS.has(mainModel) || !Array.isArray(files) || files.length>17)return failure('invalid_request');
  const validation=await prepareRequest({...options,images:[],mask:undefined,markup:undefined});
  if(!validation.ok || options.n!==1 || options.markup)return failure('invalid_request');
  const originals=files.filter(f=>['base','reference'].includes(f.role)),masks=files.filter(f=>f.role==='mask');
  if(originals.length>16 || masks.length>1 || originals.length+masks.length!==files.length || (masks.length&&!originals.length) || files.some(f=>!/^file-[A-Za-z0-9_-]{1,200}$/.test(f.fileId)))return failure('invalid_file_reference');
  if(masks.length){const base=originals[0],mask=masks[0];if(base.format!=='png'||mask.format!=='png'||!mask.transparent||!mask.hasAlpha||mask.width!==base.width||mask.height!==base.height)return failure('invalid_mask');}
  const tool={...contract.toolSettings(options),type:'image_generation',model:options.model,action:originals.length?'edit':'generate',quality:options.quality,size:`${options.width}x${options.height}`,background:options.background||'auto',output_format:options.outputFormat||'png'};
  if(options.outputCompression!==undefined)tool.output_compression=options.outputCompression;
  if(masks.length)tool.input_image_mask={file_id:masks[0].fileId};
  const content=[{type:'input_text',text:options.prompt},...originals.map(f=>({type:'input_image',file_id:f.fileId}))];
  const body=Buffer.from(JSON.stringify({model:mainModel,background:true,store:true,max_tool_calls:1,...(contract.isV2(options.model)?{max_output_tokens:8192}:{}),...(['gpt-6.1-terra','gpt-6-luna'].includes(mainModel)?{reasoning:{effort:'none'}}:{}),instructions:'Call the image generation tool exactly once. Preserve user intent and requested settings. Do not produce commentary or call other tools.',tool_choice:{type:'image_generation'},tools:[tool],input:[{role:'user',content}]}));
  const token=Object.freeze({ok:true,model:options.model,mainModel,n:1});prepared.set(token,body);return token;
}
function mainUsage(value) {
  // This is mainline usage, NOT the image token breakdown and not a USD quote.
  if (!value || !['input_tokens','output_tokens','total_tokens'].every(k=>Number.isSafeInteger(value[k]) && value[k]>=0) || value.input_tokens+value.output_tokens!==value.total_tokens) return {state:'unknown'};
  return {state:'reported',inputTokens:value.input_tokens,outputTokens:value.output_tokens,totalTokens:value.total_tokens};
}
async function normalizeResponse(json, expectedId, mediaPolicy) {
  if (!RESPONSE_ID.test(json?.id) || (expectedId && json.id!==expectedId)) return failure('response_identity_invalid','unknown');
  const statuses=['queued','in_progress','completed','failed','incomplete','cancelled'];
  if (!statuses.includes(json.status)) return failure('response_status_invalid','unknown');
  const output=Array.isArray(json.output) ? json.output : [];
  // Only base64 image tool outputs count as delivered assets; never fetch URLs.
  const calls=output.filter(item=>item?.type==='image_generation_call');
  // Preserve call positions: missing/empty siblings must become issues, not vanish.
  const data=calls.slice(0,10).map(item=>({b64_json:item.result}));
  let result=null;
  if (data.length) result=await normalizeResult({data},1,undefined,mediaPolicy);
  if (result?.ok && calls.length>10) {
    result.delivery='partial';result.issues.push({code:'image_count_mismatch'});
  }
  return {ok:true,certainty:'received',responseId:json.id,status:json.status,
    terminal:!['queued','in_progress'].includes(json.status),mainUsage:mainUsage(json.usage),
    ...(result?.ok ? {result:{...result,usage:{state:'unknown'},mainUsage:mainUsage(json.usage)}} : {}),
    ...(calls.length>10 ? {issues:[{code:'image_count_mismatch'}]} : {})};
}
function createBackgroundImageClient(runtime,{request=https.request,proxyAgent=createProxyAgent,normalize=normalizeResponse}={}) {
  function exchange(method,path,body,expectedId,{contentType='application/json',responseNormalizer=normalize,onWire,mediaPolicy}={}) {
    let secret;
    try { secret=withRuntime(runtime,v=>v); } catch {return Promise.resolve(failure('configuration_unavailable'));}
    return new Promise(resolve=>{
      let req,res,agent,done=false,receiving=true,submitted=false;
      const cleanup=()=>{clearTimeout(timer);res?.destroy();req?.destroy();agent?.destroy();};
      const finish=value=>{if(done)return;done=true;receiving=false;cleanup();resolve(value);};
      const abort=()=>{if(receiving)finish(failure('transport_failed',submitted?'unknown':'not_submitted'));};
      const timer=setTimeout(()=>{if(receiving)finish(failure('deadline_exceeded','unknown'));},LIMITS.overallMs);
      try {
        agent=proxyAgent(secret.proxyUrl,undefined,LIMITS.connectionMs,true);
        req=request({protocol:'https:',hostname:'api.openai.com',port:443,path,method,agent,rejectUnauthorized:true,
          headers:{Authorization:`Bearer ${secret.apiKey}`,...(body?{'Content-Type':contentType,'Content-Length':body.length}:{})}},response=>{
          res=response;let bytes=0;const chunks=[];const success=res.statusCode===200;
          res.on('error',abort);res.once('aborted',abort);res.once('close',()=>{if(!res.complete)abort();});
          res.on('data',chunk=>{if(!receiving)return;bytes+=chunk.length;if(bytes>(success?LIMITS.responseBytes:LIMITS.errorBytes))return finish(failure('response_too_large','unknown'));if(success)chunks.push(chunk);});
          res.once('end',async()=>{
            if(!receiving)return;if(!res.complete)return abort();
            receiving=false;cleanup(); // Late transport events cannot erase a received result/ID.
            if(!success)return finish(failure('upstream_rejected',[400,401,403,422,429].includes(res.statusCode)?'rejected':'unknown'));
            try {const raw=Buffer.concat(chunks);if(onWire)await onWire(raw);finish(await responseNormalizer(JSON.parse(raw.toString('utf8')),expectedId,mediaPolicy));}
            catch {finish(failure('invalid_response','unknown'));}
          });
        });
        req.on('error',abort);submitted=true;req.end(body);
      } catch {finish(failure('transport_failed','unknown'));}
    });
  }
  return Object.freeze({
    async uploadFile(bytes,format) {
      if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>10*1024*1024||!['png','jpeg','webp'].includes(format))return failure('invalid_upload');
      const boundary='image-'+require('node:crypto').randomBytes(16).toString('hex');
      const field=(name,value)=>Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
      const body=Buffer.concat([field('purpose','vision'),field('expires_after[anchor]','created_at'),field('expires_after[seconds]','86400'),Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="input.${format}"\r\nContent-Type: image/${format}\r\n\r\n`),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
      return exchange('POST','/v1/files',body,undefined,{contentType:`multipart/form-data; boundary=${boundary}`,responseNormalizer:json=>/^file-[A-Za-z0-9_-]{1,200}$/.test(json?.id)?{ok:true,fileId:json.id}:failure('invalid_file_response','unknown')});
    },
    async submit(token,context={}) {
      const body=prepared.get(token);if(!body)return failure('invalid_prepared_request');
      prepared.delete(token);return exchange('POST','/v1/responses',body,undefined,context);
    },
    retrieve(id,context={}) {
      if(!RESPONSE_ID.test(id))return Promise.resolve(failure('response_identity_invalid'));
      return exchange('GET',`/v1/responses/${id}`,undefined,id,context);
    }
  });
}
module.exports={prepareBackgroundRequest,prepareFileBackgroundRequest,createBackgroundImageClient,normalizeResponse,RESPONSE_ID};
