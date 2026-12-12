// Explicit direct admission; never enters CPA/Market or reprices admitted work.
const {sendJson}=require('../lib/http-utils');
const {requireSession,sendAuthError}=require('../lib/auth');
const {loadDataStore,withDataStoreMutation}=require('../lib/store');
const {activeRequestLimit}=require('../lib/task-workspace');
const {assertCapacity}=require('../lib/image-assets');
const {SIZE_RESOLUTION_MAP}=require('../lib/pricing');
const {quoteDirectImages}=require('../lib/openai-images-pricing');
const {prepareDirectDescriptor,prepareUploadedDescriptor}=require('../lib/openai-image-task-runner');
const {canonicalPayloadHash,createId}=require('../lib/common');
const crypto=require('node:crypto');
const {getOpenAIImageRuntime,publicDirectTask}=require('../lib/openai-image-runtime');
function decodeInline(value) {
  if(typeof value!=='string')throw new Error('图片必须是已上传的内嵌 PNG/JPEG/WebP。');
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if(!match || match[2].length>6990508)throw new Error('单张输入图不能超过5MB。');
  const bytes=Buffer.from(match[2],'base64');
  if(!bytes.length || bytes.length>5*1024*1024 || bytes.toString('base64')!==match[2])throw new Error('输入图片编码无效。');
  return bytes;
}
function normalizeDirectPayload(raw,email,prior) {
  let stagedInputs;
  if(raw?.use_responses!==undefined && typeof raw.use_responses!=='boolean')throw new Error('use_responses 必须为布尔值。');
  if(raw?.use_responses===true && raw?.markup_input)throw new Error('原生标注不支持 Responses API。');
  const v2=require('../lib/openai-image-contract').isV2(raw?.model);
  const allowed=['model','prompt','n','size','resolution','quality','output_format','output_compression','background','image_urls','mask','markup','bestEffortAccepted','acceptedPriceMicros','image_inputs','mask_input','markup_input','complexity','frame_count','frame_duration_ms','svg','acceptedPricingVersion','use_responses'];
  if(!raw || typeof raw!=='object' || Array.isArray(raw) || Object.keys(raw).some(k=>!allowed.includes(k)))throw new Error('官方请求包含不支持的参数。');
  if(raw.markup!==undefined)throw new Error('后台异步通道暂不支持原生标注，请使用文字修改或局部蒙版；不会自动合成标注图。');
  const count=raw.n ?? 1;
  if(!Number.isSafeInteger(count)||count<1||count>4||(!v2&&count!==1))throw new Error('生成数量必须为1至4的整数。');
  if(count>1&&(raw.mask||raw.mask_input||raw.markup_input))throw new Error('编辑仅支持生成1张。');
  if(raw.bestEffortAccepted!==true)throw new Error('请先确认本次固定报价。');
  const resolution=raw.resolution || '1k',size=raw.size || '1:1';
  if(!Object.hasOwn(SIZE_RESOLUTION_MAP,size) || !Object.hasOwn(SIZE_RESOLUTION_MAP[size],resolution))throw new Error('输出比例或清晰度无效。');
  const [width,height]=SIZE_RESOLUTION_MAP[size][resolution].split('x').map(Number);
  if(raw.image_inputs!==undefined && (!Array.isArray(raw.image_inputs)||raw.image_inputs.length>16||raw.image_urls!==undefined||raw.mask!==undefined))throw new Error('上传图片列表无效，不可混用旧格式。');
  if(raw.mask_input!==undefined && raw.image_inputs===undefined)throw new Error('蒙版必须与上传底图一起使用。');
  if(raw.image_inputs!==undefined){
    const tokens=[...raw.image_inputs,...((raw.mask_input||raw.markup_input)?[raw.mask_input||raw.markup_input]:[])];
    stagedInputs=tokens.map((token,index)=>{
      // Exact admitted replay must survive expiry/removal of expendable staging.
      const saved=prior?.stagedInputs?.[index];
      if(saved?.token===token)return saved;
      return {token,...require('../lib/direct-image-uploads').resolveUpload(email,token).metadata};
    });
    if(stagedInputs.reduce((s,m)=>s+m.size,0)>100*1024*1024)throw new Error('底图、参考图与蒙版合计不能超过100MB。');
  }
  if(raw.image_urls!==undefined && !Array.isArray(raw.image_urls))throw new Error('参考图列表无效。');
  const options={model:raw.model,prompt:raw.prompt,n:1,width,height,quality:raw.quality || 'low',background:raw.background || 'auto',outputFormat:raw.output_format || 'png',images:(raw.image_urls || []).map(decodeInline)};
  if(options.images.length>16)throw new Error('参考图最多16张。');
  if(v2){options.complexity=raw.complexity||'high';if(options.outputFormat==='gif'){options.frameCount=raw.frame_count??9;options.frameDurationMs=raw.frame_duration_ms??200;}else if(raw.frame_count!==undefined||raw.frame_duration_ms!==undefined)throw new Error('帧设置仅适用于GIF。');if(raw.svg!==undefined)options.svg=raw.svg;
    if(raw.mask_input&&raw.markup_input)throw new Error('蒙版与标注不能同时使用。');
    if(raw.markup_input && !raw.image_inputs?.length)throw new Error('原生标注需要底图。');
    require('../lib/openai-image-contract').validateSettings(options,{inputCount:raw.image_inputs?.length||options.images.length,...(prior?{svgSelection:true}:{})});
    if(raw.markup_input){const b=stagedInputs[0],m=stagedInputs.at(-1);if(b.resized||m.resized||m.format!=='png'||!m.hasAlpha||!m.transparent||b.width!==m.width||b.height!==m.height||b.width*b.height>16777216)throw new Error('原生标注底图与透明PNG必须保持原始匹配尺寸。');}
  } else if(['complexity','frame_count','frame_duration_ms','svg','markup_input'].some(k=>raw[k]!==undefined))throw new Error('旧版请求不支持新参数。');
  if(raw.output_compression!==undefined)options.outputCompression=raw.output_compression;
  if(v2)require('../lib/openai-image-contract').validateSettings(options,{inputCount:raw.image_inputs?.length||options.images.length,...(prior?{svgSelection:true}:{})});
  if(raw.mask!==undefined)options.mask=decodeInline(raw.mask);
  if([...options.images,options.mask].filter(Boolean).reduce((sum,b)=>sum+b.length,0)>18*1024*1024)throw new Error('图片总大小不能超过18MB。');
  return {options,resolution,size,...(!prior || ['openai-direct-fixed-format-v4','openai-direct-fixed-format-v5','openai-direct-fixed-format-v6'].includes(prior.pricingVersion) || raw.use_responses===true?{useResponses:raw.use_responses===true}:{}),...(raw.image_inputs!==undefined?{uploadTokens:raw.image_inputs,maskToken:raw.mask_input,markupToken:raw.markup_input,stagedInputs}:{})};
}
async function handleDirectGeneration(req,res,raw,clientRequestId,suppliedId) {
  const runtime=getOpenAIImageRuntime();
  if(!suppliedId){sendJson(res,400,{error:{code:'idempotency_key_required',message:'官方异步任务必须提供 Idempotency-Key。'}});return;}
  const auth=requireSession(req,loadDataStore());if(!auth.ok)return sendAuthError(res,auth);
  let normalized,quote,descriptor;
  const count=raw?.n ?? 1, descriptors=[];
  const batchId=count>1?createId('batch'):null;
  const responseFor=log=>log.batchId?require('../lib/openai-image-runtime').publicDirectBatch(loadDataStore().spendLogs.filter(l=>l.batchId===log.batchId&&l.email===log.email)):publicDirectTask(log);
  const id=createId('usage');
  try {
    // Preserve the pre-activation 503 contract for brand-new requests, while
    // allowing an already admitted same-account key to recover without readiness.
    const prior=loadDataStore().spendLogs.find(l=>l.email===auth.email && (l.clientRequestId===clientRequestId || l.idempotencyKey===clientRequestId));
    if(!runtime.capabilities.ready && !prior && !require('../lib/openai-image-contract').isV2(raw?.model))return sendJson(res,503,{error:{code:'openai_images_unavailable',message:'官方后台异步通道尚未完成凭据与访问验证，暂不可用。'}});
    normalized=normalizeDirectPayload(raw,auth.email,prior);
  }catch(error){sendJson(res,400,{error:{message:error.message || '官方生图参数无效。'}});return;}
  const inputManifest=normalized.uploadTokens
    ? normalized.uploadTokens.map((token,index)=>({role:index===0?'base':'reference',sourceIndex:index,sha256:normalized.stagedInputs[index].sha256}))
    : normalized.options.images.map((bytes,index)=>({role:index===0?'base':'reference',sourceIndex:index,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}));
  if(normalized.maskToken)inputManifest.push({role:'mask',sourceIndex:inputManifest.length,sha256:normalized.stagedInputs.at(-1).sha256});
  if(normalized.markupToken)inputManifest.push({role:'markup',sourceIndex:inputManifest.length,sha256:normalized.stagedInputs.at(-1).sha256});
  if(normalized.options.mask)inputManifest.push({role:'mask',sourceIndex:inputManifest.length,sha256:crypto.createHash('sha256').update(normalized.options.mask).digest('hex')});
  const requestHash=canonicalPayloadHash({options:{...normalized.options,...(count>1?{n:count}:{}),images:undefined,mask:undefined},size:normalized.size,resolution:normalized.resolution,inputManifest,...(normalized.useResponses!==undefined?{useResponses:normalized.useResponses}:{})});
  const existing=await withDataStoreMutation(data=>{
    const latest=requireSession(req,data);if(!latest.ok)return{auth:latest};
    const prior=data.spendLogs.find(l=>l.email===latest.email && (l.clientRequestId===clientRequestId || l.idempotencyKey===clientRequestId));
    return prior ? (prior.requestHash===requestHash?{duplicate:prior}:{conflict:true}) : null;
  });
  if(existing?.auth)return sendAuthError(res,existing.auth);
  if(existing?.conflict)return sendJson(res,409,{error:{code:'idempotency_conflict',message:'同一请求编号已用于不同参数。'}});
  if(existing?.duplicate)return sendJson(res,200,responseFor(existing.duplicate));
  if(!runtime.capabilities.ready && !require('../lib/openai-image-contract').isV2(normalized.options.model)){sendJson(res,503,{error:{code:'openai_images_unavailable',message:'官方后台异步通道尚未完成凭据与访问验证，暂不可用。'}});return;}
  try {
    if(!require('../lib/openai-image-contract').isV2(normalized.options.model))throw new Error('2.5仅保留历史与恢复，请选择2.6。');
    require('../lib/openai-image-contract').validateSettings(normalized.options);
    if(normalized.uploadTokens)require('../lib/openai-image-contract').validateStagedInputs(normalized);
    const feature=normalized.markupToken?'markup':normalized.maskToken?'mask':normalized.uploadTokens?.length?'edit': ['gif','svg'].includes(normalized.options.outputFormat)?normalized.options.outputFormat:'generation';
    if(!runtime.capabilities.models.find(m=>m.id===normalized.options.model)?.features?.[feature]?.ready)throw new Error('此操作尚未获得独立授权。');
    if(normalized.options.images.length)throw new Error('2.6输入请先上传，以便按可信元数据报价。');
    assertCapacity();
    quote=quoteDirectImages({...normalized.options,resolution:normalized.resolution,priceInputs:normalized.stagedInputs||[],originalInputCount:normalized.uploadTokens?.length||0,protocol:normalized.useResponses?'responses-background':inputManifest.length?'images-edits':'images-generations'});
    if(!quote.ok)throw new Error('质量或尺寸没有有效报价。');
    if(!Number.isSafeInteger(quote.totalMicros*count))throw new Error('报价无效。');
    if(raw.acceptedPriceMicros!==quote.totalMicros*count || (require('../lib/openai-image-contract').isV2(normalized.options.model)&&raw.acceptedPricingVersion!==quote.pricingVersion))throw new Error('报价已更新，请刷新后重新确认；未扣费。');
    for(let index=0;index<count;index++){
    const childId=index===0?id:createId('usage');
    descriptor=normalized.uploadTokens
      ? await prepareUploadedDescriptor({id:childId,email:auth.email,pricingSnapshot:quote,options:normalized.options,uploadTokens:normalized.uploadTokens,maskToken:normalized.maskToken,markupToken:normalized.markupToken,mainModel:normalized.useResponses?'gpt-6-luna':null})
      : await prepareDirectDescriptor({id:childId,email:auth.email,pricingSnapshot:quote,options:normalized.options,mainModel:normalized.useResponses?'gpt-6-luna':null});
    if(!descriptor.ok)throw new Error('官方生图参数或输入图片校验失败。');
    descriptors.push({id:childId,descriptor});
    }
  }catch(error){sendJson(res,400,{error:{message:error.message || '官方生图参数无效。'}});return;}
  const admitted=await withDataStoreMutation(data=>{
    const latest=requireSession(req,data);if(!latest.ok)return {auth:latest};
    const prior=data.spendLogs.find(l=>l.email===latest.email && (l.clientRequestId===clientRequestId || l.idempotencyKey===clientRequestId));
    if(prior)return prior.requestHash===requestHash ? {duplicate:prior} : {conflict:true};
    const capacity=activeRequestLimit(data,latest.email);if(capacity)return {capacity};
    if(!latest.user.active)return {disabled:true};
    const balance=latest.user.balanceMicros;
    if(!Number.isSafeInteger(balance) || balance<quote.totalMicros*count)return {insufficient:true};
    latest.user.balanceMicros=balance-quote.totalMicros*count;latest.user.updatedAt=new Date().toISOString();
    const at=latest.user.updatedAt;
    const logs=descriptors.map(({id,descriptor},batchIndex)=>{
    const childBalance=balance-quote.totalMicros*batchIndex;
    const log={id,...(batchId?{batchId,batchIndex,batchSize:count}:{}),type:'generation',email:latest.email,model:normalized.options.model,prompt:normalized.options.prompt,
      createdAt:at,submitStartedAt:at,completedAt:'',status:'queued',settled:false,
      clientRequestId,idempotencyKey:clientRequestId,requestHash,payloadHash:requestHash,
      ...descriptor.admission,settings:{use_responses:normalized.useResponses===true,...(require('../lib/openai-image-contract').isV2(normalized.options.model)?{complexity:normalized.options.complexity,...(normalized.options.frameCount!==undefined?{frame_count:normalized.options.frameCount,frame_duration_ms:normalized.options.frameDurationMs}:{}),...(normalized.options.svg?{svg:normalized.options.svg}:{})}:{}),size:normalized.size,resolution:normalized.resolution,quality:normalized.options.quality,output_format:normalized.options.outputFormat,background:normalized.options.background,native_edit_mode:descriptor.admission.executionSettings.nativeEditMode,n:1,...(normalized.options.outputCompression!==undefined ? {output_compression:normalized.options.outputCompression}:{})},
      referenceImageCount:normalized.uploadTokens?.length ?? normalized.options.images.length,
      ...(normalized.stagedInputs?{stagedInputs:normalized.stagedInputs}:{}),
      pricingVersion:quote.pricingVersion,billingPolicy:quote.billingPolicy,pricingSnapshot:quote,
      fixedQuoteMicros:quote.totalMicros,estimatedCostMicros:quote.totalMicros,chargedMicros:quote.totalMicros,actualCostMicros:null,
      balanceBeforeMicros:childBalance,balanceAfterMicros:childBalance-quote.totalMicros,balanceUpdatedAt:at,
      imageFiles:[],inputFiles:[],imageUrls:[],remoteImageUrls:[],archiveStatus:'pending',settlementStatus:'pending'};
    return log;});
    data.spendLogs.push(...logs);return {log:logs[0]};
  });
  if(admitted.auth)return sendAuthError(res,admitted.auth);
  if(admitted.conflict)return sendJson(res,409,{error:{code:'idempotency_conflict',message:'同一请求编号已用于不同参数。'}});
  if(admitted.capacity)return sendJson(res,409,{error:{code:'active_request_limit',message:'进行中的请求已达上限。',...admitted.capacity}});
  if(admitted.insufficient)return sendJson(res,402,{error:{message:'余额不足，请先充值。'}});
  if(admitted.disabled)return sendJson(res,403,{error:{message:'账号不可用。'}});
  if(admitted.duplicate)return sendJson(res,200,responseFor(admitted.duplicate));
  // Await only initial acknowledgement, not image generation. A disconnected web
  // socket does not cancel the admitted operation or its durable provider ID.
  for(const child of descriptors)runtime.runner.start(child.id,child.descriptor).catch(()=>{});
  const latest=loadDataStore().spendLogs.find(l=>l.id===id);
  sendJson(res,202,responseFor(latest));
}
async function handleImageQuotes(req,res,raw){
 const auth=requireSession(req,loadDataStore());if(!auth.ok)return sendAuthError(res,auth);
 try{const n=normalizeDirectPayload({...raw,bestEffortAccepted:true},auth.email);if(!require('../lib/openai-image-contract').isV2(n.options.model))throw new Error('请选择2.6。');if(n.options.images.length)throw new Error('请先上传图片以获取精确报价。');if(n.uploadTokens)require('../lib/openai-image-contract').validateStagedInputs(n);const q=quoteDirectImages({...n.options,resolution:n.resolution,priceInputs:n.stagedInputs||[],originalInputCount:n.uploadTokens?.length||0,protocol:n.useResponses?'responses-background':n.stagedInputs?.length?'images-edits':'images-generations'});if(!q.ok)throw new Error('参数没有有效报价。');if((raw.n??1)>1){const batch=require('../lib/openai-images-pricing').quoteDirectImageBatch({...n.options,n:raw.n,resolution:n.resolution,priceInputs:n.stagedInputs||[],originalInputCount:n.uploadTokens?.length||0,protocol:n.useResponses?'responses-background':n.stagedInputs?.length?'images-edits':'images-generations'});if(!batch.ok)throw new Error('报价无效。');return sendJson(res,200,{...batch,unit:undefined,effectiveSettings:{...n.options,n:raw.n,use_responses:n.useResponses},explanation:`本次固定报价包含${raw.n}张独立图片。`});}sendJson(res,200,{pricingVersion:q.pricingVersion,mode:'fixed',totalMicros:q.totalMicros,unitMicros:q.unitMicros,isFixedPrice:true,protocol:q.protocol,mainModel:q.mainModel,components:q.components,policy:q.policy,effectiveSettings:{...n.options,use_responses:n.useResponses},explanation:'本次价格已确定。'});}catch(e){sendJson(res,400,{error:{message:e.message}});}
}
module.exports={normalizeDirectPayload,handleDirectGeneration,handleImageQuotes};
