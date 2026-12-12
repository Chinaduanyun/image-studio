const crypto = require('node:crypto');
const { prepareRequest } = require('./openai-images');
const { prepareBackgroundRequest, prepareFileBackgroundRequest, RESPONSE_ID } = require('./openai-responses');
const { calculateStandardUsageCost } = require('./openai-image-cost');
const store = require('./store');
const disk = require('./openai-image-files');
const descriptors = new WeakMap();
const contract=require('./openai-image-contract');
const VERSION = 'openai-images-execution-v1';
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function usageMetadata(value) {
  try {
    if (value?.state!=='complete') return {state:'unknown'};
    const cost=calculateStandardUsageCost(value);
    return {state:'complete',...cost};
  } catch { return {state:'unknown'}; }
}
// Trusted pre-admission API. The returned proof is opaque, process-local and not
// a substitute for the caller's atomic admission/quote/account authorization.
async function prepareDirectDescriptor({ id, email, pricingSnapshot, options, mainModel }) {
  disk.validId(id);
  if (typeof email!=='string' || !email || !pricingSnapshot || typeof pricingSnapshot!=='object') throw new Error('Invalid admission identity');
  if (!options || !Array.isArray(options.images || []) || (options.images || []).some(b=>!Buffer.isBuffer(b)) || ['mask','markup'].some(key=>options[key]!==undefined && !Buffer.isBuffer(options[key]))) return {ok:false,code:'invalid_request',certainty:'not_submitted'};
  const copied=structuredClone(options);
  copied.images=(options.images || []).map(b=>Buffer.from(b));
  for (const key of ['mask','markup']) if (options[key]) copied[key]=Buffer.from(options[key]);
  const token=mainModel ? await prepareBackgroundRequest(copied,mainModel) : await prepareRequest(copied);
  if (!token.ok) return token;
  const inputs=copied.images.map((bytes,index)=>({bytes,role:index===0 ? 'base' : 'reference',sourceIndex:index}));
  if (copied.markup || copied.mask) inputs.push({bytes:copied.markup || copied.mask,role:copied.markup ? 'markup' : 'mask',sourceIndex:inputs.length});
  const settings=Object.fromEntries(Object.entries(copied).filter(([key])=>!['images','mask','markup'].includes(key)));
  settings.n=token.n; settings.background=copied.background || 'auto'; settings.outputFormat=copied.outputFormat || 'png';
  if (mainModel) { settings.mainModel=mainModel; settings.protocol='responses-background'; }
  if(contract.isV2(options.model)){settings.protocol=mainModel?'responses-background':inputs.length?'images-edits':'images-generations';settings.mainModel=mainModel||null;if(mainModel)settings.outerMaxOutputTokens=8192;}
  settings.nativeEditMode=copied.mask ? 'mask' : copied.markup ? 'markup' : inputs.length ? 'reference' : 'generation';
  const inputManifest=inputs.map(({bytes,...entry})=>({...entry,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}));
  const admission=Object.freeze({provider:'openai-direct',providerContractVersion:contract.isV2(options.model)?2:1,executionVersion:contract.isV2(options.model)?contract.VERSION:VERSION,taskId:`openai_${id}`,model:token.model,executionSettings:settings,inputManifest,executionDigest:hash({settings,inputManifest})});
  const descriptor=Object.freeze({ok:true,admission:structuredClone(admission)});
  descriptors.set(descriptor,{id,email,quote:hash(pricingSnapshot),admission,inputs,token,used:false});
  return descriptor;
}
async function prepareUploadedDescriptor({id,email,pricingSnapshot,options,uploadTokens,maskToken,markupToken,mainModel='gpt-6.1-terra'}) {
  disk.validId(id);
  if(!Array.isArray(uploadTokens)||uploadTokens.length>16||new Set(uploadTokens).size!==uploadTokens.length)return {ok:false,code:'invalid_inputs'};
  const normalized={...options,n:1,background:options.background||'auto',outputFormat:options.outputFormat||'png',mainModel,protocol:mainModel?'responses-background':uploadTokens.length?'images-edits':'images-generations'};
  delete normalized.images;delete normalized.mask;delete normalized.markup;
  const validation=mainModel?await prepareBackgroundRequest(options,mainModel):await prepareRequest(options);if(!validation.ok)return validation;
  const uploads=require('./direct-image-uploads');
  const inputs=uploadTokens.map((token,index)=>({token,role:index===0?'base':'reference',sourceIndex:index,metadata:uploads.resolveUpload(email,token).metadata}));
  if(markupToken)inputs.push({token:markupToken,role:'markup',sourceIndex:inputs.length,metadata:uploads.resolveUpload(email,markupToken).metadata});
  if(markupToken){const b=inputs[0]?.metadata,m=inputs.at(-1).metadata;if(maskToken||!b||b.resized||m.resized||m.format!=='png'||!m.transparent||!m.hasAlpha||b.width!==m.width||b.height!==m.height||b.width*b.height>16777216)return {ok:false,code:'invalid_markup'};normalized.protocol='images-edits';normalized.mainModel=null;}
  if(maskToken)inputs.push({token:maskToken,role:'mask',sourceIndex:inputs.length,metadata:uploads.resolveUpload(email,maskToken).metadata});
  try {
    contract.validateStagedInputs({uploadTokens,maskToken,markupToken,stagedInputs:inputs.map(input=>input.metadata)});
  } catch { return {ok:false,code:'invalid_inputs'}; }
  if(contract.isV2(options.model)&&mainModel&&!markupToken)normalized.outerMaxOutputTokens=8192;
  normalized.nativeEditMode=markupToken?'markup':maskToken?'mask':uploadTokens.length?'reference':'generation';
  const inputManifest=inputs.map(i=>({role:i.role,sourceIndex:i.sourceIndex,sha256:i.metadata.sha256}));
  const admission={provider:'openai-direct',providerContractVersion:contract.isV2(options.model)?2:1,executionVersion:contract.isV2(options.model)?contract.VERSION:VERSION,taskId:`openai_${id}`,model:options.model,executionSettings:normalized,inputManifest,executionDigest:hash({settings:normalized,inputManifest})};
  const descriptor=Object.freeze({ok:true,admission:structuredClone(admission)});
  descriptors.set(descriptor,{id,email,quote:hash(pricingSnapshot),admission,inputs,token:null,options:structuredClone(options),used:false});return descriptor;
}
function direct(log) { return log?.provider==='openai-direct' && ((log.providerContractVersion===1 && log.executionVersion===VERSION)||(log.providerContractVersion===2 && log.executionVersion===contract.VERSION)) && log.taskId===`openai_${log.id}`; }
function writable(log) { return direct(log) && log.settled===false && !log.assetsDeletedAt && !log.deletedAt; }
function identity(log) {
  const executionDigest=hash({settings:log.executionSettings,inputManifest:log.inputManifest});
  if (executionDigest!==log.executionDigest) throw new Error('Invalid execution digest');
  return {id:log.id,email:log.email,taskId:log.taskId,model:log.model,n:log.executionSettings?.n,executionDigest,quote:hash(log.pricingSnapshot)};
}
function matches(log,proof) { return writable(log) && log.email===proof.email && hash(log.pricingSnapshot)===proof.quote && Object.entries(proof.admission).every(([key,value])=>hash(log[key])===hash(value)); }
function classify(log) { return log.executionState==='result_ready' ? 'result_ready' : log.dispatchState==='dispatch_intent' ? 'submission_unknown' : 'not_submitted'; }
function createOpenAIImageTaskRunner({client,clock=()=>new Date().toISOString(),onState=async()=>{}}={}) {
  if (typeof client?.dispatch!=='function' && (typeof client?.submit!=='function' || typeof client?.retrieve!=='function')) throw new TypeError('Trusted client required');
  const active=new Map(), attempted=new Set(); let closing=false;
  const get=id=>store.loadDataStore().spendLogs.find(log=>log.id===id);
  const mutate=(id,fn)=>store.withDataStoreMutation(data=>{const log=data.spendLogs.find(row=>row.id===id); if (writable(log)) return fn(log); return false;});
  function markAttention(id,certainty) {
    return mutate(id,log=>{ log.status='attention_required'; log.executionState=certainty==='unknown' ? 'submission_unknown' : 'not_submitted'; log.executionCertainty=certainty; });
  }
  async function attention(id,certainty) {
    await markAttention(id,certainty);
    await onState(id);
  }
  async function archive(id,receipt) {
    const log=get(id);
    if (!writable(log)) return {state:'blocked'};
    const e=receipt.envelope;
    if (e.version!==2 || e.provider!=='openai-direct' || hash(e.identity)!==hash(identity(log)) || !Array.isArray(e.images) || e.images.length<1 || e.images.length>10) throw new Error('Invalid receipt identity');
    // Validate every entry before publishing any metadata. Preserve the source on
    // failure; decoding and local recovery never authorize another provider call.
    const images=[];
    for (const item of e.images) {
      if (!Number.isInteger(item.index) || item.index<0 || item.index>9 || typeof item.base64!=='string' || item.base64.length>Math.ceil(20*1024*1024/3)*4) throw new Error('Invalid receipt image');
      const bytes=Buffer.from(item.base64,'base64');
      if (bytes.toString('base64')!==item.base64) throw new Error('Invalid receipt encoding');
      images.push({index:item.index,bytes});
    }
    if (new Set(images.map(i=>i.index)).size!==images.length) throw new Error('Duplicate receipt image');
    disk.syncReceipt(receipt.file);
    const files=[];
    for (const image of images) {
      if (!writable(get(id))) return {state:'blocked'};
      files.push(await disk.saveAsset(id,'result',image.index,image.bytes,'result',log.providerContractVersion===2?{mediaPolicy:{profile:'image26-result-v1',expectedFormat:log.executionSettings.outputFormat}}:{}));
    }
    const animationMismatch = log.providerContractVersion === 2 && log.executionSettings.outputFormat === 'gif' && files.some(file =>
      file.frameCount !== log.executionSettings.frameCount ||
      !Array.isArray(file.frameDurationsMs) ||
      file.frameDurationsMs.some(delay => delay !== log.executionSettings.frameDurationMs));
    const usage=usageMetadata(e.usage);
    await mutate(id,current=>{
      if (hash(identity(current))!==hash(e.identity)) throw new Error('Changed receipt identity');
      current.imageFiles=files; current.imageUrls=files.map(f=>`/api/stored-images/${f.fileName}`);
      if(['completed','failed','cancelled','incomplete'].includes(e.providerStatus))current.providerStatus=e.providerStatus;
      current.actualUsage=usage;
      if (e.mainUsage) current.mainModelUsage=boundedMainUsage(e.mainUsage);
      if (usage.state==='complete') current.providerCostUsdMicros=usage.providerCostUsdMicros;
      current.delivery=e.delivery==='complete' && images.length===current.executionSettings.n && !animationMismatch ? 'complete' : 'partial';
      current.resultIssues=Array.isArray(e.issues) ? e.issues.slice(0,12).map(i=>({...(Number.isInteger(i.index) ? {index:i.index} : {}),code:['invalid_image','image_count_mismatch'].includes(i.code) ? i.code : 'result_issue'})) : [];
      if (animationMismatch) current.resultIssues.push({ code: 'animation_settings_mismatch' });
      if (typeof e.requestId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(e.requestId)) current.providerRequestId=e.requestId;
      current.archiveStatus='saved'; current.executionState='result_ready'; current.executionCertainty='received'; current.status='attention_required';
    });
    await onState(id);
    return {state:get(id)?.executionState==='result_ready' ? 'result_ready' : 'blocked'};
  }
  async function run(id,descriptor) {
    const proof=descriptors.get(descriptor);
    if (!proof || proof.id!==id || proof.used || !matches(get(id),proof)) return {state:'not_admitted'};
    if (get(id).dispatchState || get(id).status!=='queued') return {state:'blocked'};
    proof.used=true;
    const inputFiles=[],providerFiles=[];
    try {
      for (const input of proof.inputs) {
        if(closing||!matches(get(id),proof))throw new Error('Scheduling stopped');
        const bytes=input.token ? require('./direct-image-uploads').readUpload(proof.email,input.token,{allowExpired:true}).bytes : input.bytes;
        if(input.token && crypto.createHash('sha256').update(bytes).digest('hex')!==input.metadata.sha256)throw new Error('Input identity changed');
        inputFiles.push(await disk.saveAsset(id,'input',input.sourceIndex,bytes,input.role));
        if(input.token){
          const saved=await mutate(id,log=>{if(!matches(log,proof)||log.dispatchState)return false;log.inputFiles=structuredClone(inputFiles);return true;});
          if(!saved||closing)throw new Error('Scheduling stopped');
          const uploaded=await client.uploadFile(bytes,input.metadata.format);
          if(!uploaded?.ok)throw new Error('Input upload failed before generation');
          providerFiles.push({...input.metadata,role:input.role,fileId:uploaded.fileId});
        }
      }
      if(proof.options){proof.token=proof.admission.executionSettings.protocol==='images-edits'?await require('./openai-images').prepareFileEditRequest(proof.options,providerFiles):proof.admission.executionSettings.protocol==='images-generations'?await prepareRequest(proof.options):await prepareFileBackgroundRequest(proof.options,proof.admission.executionSettings.mainModel,providerFiles);if(!proof.token.ok)throw new Error('Invalid file request');}
    } catch(error) { if(error.code==='STORE_COMMIT_UNCERTAIN'||!store.getDataStoreReadiness().ready)throw error;await attention(id,'not_submitted');return {state:'attention_required'}; }
    const committed=await store.withDataStoreMutation(data=>{
      const log=data.spendLogs.find(row=>row.id===id);
      if (closing || !matches(log,proof) || log.dispatchState || log.status!=='queued') return false;
      log.inputFiles=inputFiles; log.dispatchState='dispatch_intent'; log.dispatchIntentAt=clock(); log.status='processing'; log.executionState='dispatch_intent'; return true;
    });
    if (!committed || closing || !matches(get(id),proof)) return {state:'blocked'};
    let result;
    if (proof.admission.executionSettings.protocol==='responses-background') {
      const expectedIdentity=identity(get(id));
      try { result=await client.submit(proof.token,wireContext(id)); } catch { result={ok:false,certainty:'unknown'}; }
      return acceptBackground(id,result,expectedIdentity);
    }
    try { result=await client.dispatch(proof.token,wireContext(id)); } catch { result={ok:false,certainty:'unknown'}; }
    if (!result?.ok) {
      await attention(id,['not_submitted','rejected'].includes(result?.certainty) ? result.certainty : 'unknown');
      return {state:'attention_required'};
    }
    await mutate(id,log=>{log.providerStatus='completed';});
    return preserve(id,result,{id,email:proof.email,taskId:proof.admission.taskId,model:proof.admission.model,n:proof.admission.executionSettings.n,executionDigest:proof.admission.executionDigest,quote:proof.quote});
  }
  function boundedMainUsage(value) {
    if (value?.state!=='reported' || !['inputTokens','outputTokens','totalTokens'].every(k=>Number.isSafeInteger(value[k]) && value[k]>=0) || value.inputTokens+value.outputTokens!==value.totalTokens) return {state:'unknown'};
    return {state:'reported',inputTokens:value.inputTokens,outputTokens:value.outputTokens,totalTokens:value.totalTokens};
  }
  async function acceptBackground(id,response,expectedIdentity) {
    if (!response?.ok || !RESPONSE_ID.test(response.responseId)) {
      await attention(id,['not_submitted','rejected'].includes(response?.certainty) ? response.certainty : 'unknown');
      return {state:'attention_required'};
    }
    // Attempt independent ID and image journals even if one writer fails. Every
    // valid image is paid evidence, including images in a still-running Response.
    let receiptError;
    try { disk.writeResponseReceipt(id,{version:1,identity:expectedIdentity,responseId:response.responseId}); }
    catch(error) { receiptError=error; }
    try { if(response.result?.ok) stash(id,response.result,expectedIdentity,{progress:!response.terminal,providerStatus:response.status}); }
    catch(error) { receiptError ||= error; }
    if(receiptError) throw receiptError;
    // Persist the provider ID BEFORE acknowledging or scheduling another lookup.
    // A failed store commit propagates; it must never cause another POST.
    const accepted=await mutate(id,log=>{
      if (hash(identity(log))!==hash(expectedIdentity)) return false;
      if (log.providerResponseId && log.providerResponseId!==response.responseId) throw new Error('Response identity changed');
      log.providerResponseId=response.responseId;
      log.providerStatus=response.status;
      log.nextDirectPollAt=new Date(Date.parse(clock())+30000).toISOString();
      log.executionState='background_pending';log.executionCertainty='received';log.status='processing';
      log.mainModelUsage=boundedMainUsage(response.mainUsage);
      if(response.result?.ok && !response.terminal)log.hasProgressReceipt=true;
      return true;
    });
    if (!accepted) return {state:'blocked'};
    if (response.result?.ok && response.terminal) return preserve(id,response.result,expectedIdentity);
    if (response.terminal) {
      await mutate(id,log=>{log.status='attention_required';log.executionState='terminal_without_result';log.executionCertainty='received';});
      await onState(id);
      return {state:'attention_required'};
    }
    return {state:'background_pending'};
  }
  function stash(id,result,expectedIdentity,{progress=false,providerStatus}={}) {
    const log=get(id);
    if (!direct(log) || hash(identity(log))!==hash(expectedIdentity)) return false;
    // Preserve the receipt even if a concurrent tombstone blocks publication.
    const existing=progress ? null : disk.readSpool(id);
    if (existing) return true;
    const envelope={version:2,provider:'openai-direct',identity:expectedIdentity,providerStatus:providerStatus || log.providerStatus,images:result.images.map(i=>({index:i.index,base64:i.bytes.toString('base64')})),usage:usageMetadata(result.usage),mainUsage:boundedMainUsage(result.mainUsage),delivery:result.delivery,issues:result.issues?.map(i=>({index:i.index,code:i.code})),requestId:typeof result.requestId==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(result.requestId) ? result.requestId : undefined};
    if(progress) disk.writeProgressSpool(id,envelope); else disk.writeSpool(id,envelope);
    return true;
  }
  // Only a failed local publication of a native result enters this queue.
  // Never enqueue submission intent, provider errors, or Responses polling.
  const localRetries = new Map();
  function scheduleLocalRetry(id) {
    const log = get(id);
    if (!closing && writable(log) && log.providerStatus === 'completed' &&
        ['images-generations','images-edits'].includes(log.executionSettings?.protocol)) {
      localRetries.set(id, { attempts: 0, due: Date.parse(clock()) });
      return true;
    }
    return false;
  }
  async function retryLocalResults() {
    const now = Date.parse(clock());
    let remaining = 5;
    for (const [id, retry] of localRetries) {
      if (closing || !remaining) break;
      if (active.has(id) || retry.due > now) continue;
      remaining--;
      await track(id, async () => {
        const log = get(id);
        if (!writable(log) || log.providerStatus !== 'completed') return localRetries.delete(id);
        try {
          const receipt = disk.readSpool(id);
          if (!receipt) return localRetries.delete(id);
          // archive revalidates identity, bytes and tombstones, then invokes the
          // original idempotent settlement callback. No provider client here.
          await archive(id, receipt);
          localRetries.delete(id);
        } catch (error) {
          if (error.code === 'STORE_COMMIT_UNCERTAIN' || !store.getDataStoreReadiness().ready) throw error;
          retry.attempts++;
          if (retry.attempts >= 3) {
            localRetries.delete(id);
            console.error('Native image local recovery exhausted; manual review required.');
          } else retry.due = Date.parse(clock()) + 30000 * 2 ** (retry.attempts - 1);
        }
      });
    }
  }
  async function preserve(id,result,expectedIdentity) {
    try {
      if (!stash(id,result,expectedIdentity)) return {state:'blocked'};
    }
    catch (error) { if (error.code==='STORE_COMMIT_UNCERTAIN' || !store.getDataStoreReadiness().ready) throw error; await attention(id,'unknown'); return {state:'attention_required'}; }
    try { return await archive(id,disk.readSpool(id)); }
    catch (error) {
      if (error.code==='STORE_COMMIT_UNCERTAIN' || !store.getDataStoreReadiness().ready) throw error;
      const scheduled = scheduleLocalRetry(id);
      if (!scheduled || !needsFinancialReplay(get(id))) await attention(id,'unknown');
      return {state:'attention_required'};
    }
  }
  function track(id,operation) {
    const promise=Promise.resolve().then(operation).finally(()=>active.delete(id)); active.set(id,promise); return promise;
  }
  function start(id,descriptor) {
    if (closing) return Promise.resolve({state:'stopped'});
    if (active.has(id)) return active.get(id);
    return track(id,()=>run(id,descriptor));
  }
  function wireContext(id){const log=get(id);return log.providerContractVersion===2?{mediaPolicy:{profile:'image26-result-v1',expectedFormat:log.executionSettings.outputFormat},onWire:raw=>{let candidate;try{const j=JSON.parse(raw.toString('utf8'));candidate=Array.isArray(j.data)&&j.data.length || Array.isArray(j.output)&&j.output.some(o=>o?.type==='image_generation_call');}catch{candidate=true;}if(candidate)return disk.writeWireReceipt(id,{version:1,identity:identity(log),protocol:log.executionSettings.protocol,bodySha256:crypto.createHash('sha256').update(raw).digest('hex'),boundedRawBody:raw.toString('utf8')});}}:{};}
  const needsFinancialReplay=log=>['openai-direct-fixed-output-v1',...contract.PRICING_VERSIONS].includes(log?.billingPolicy) && (log.executionState==='result_ready' || log.executionState==='terminal_without_result' || (log.executionState==='not_submitted' && ['not_submitted','rejected'].includes(log.executionCertainty)));
  async function replayClassification(log) {
    if (log.executionState === 'result_ready') {
      // A committed file name is not proof of delivery after a restart. Reuse
      // archive's identity and byte checks, rebuilding only missing files.
      const receipt = disk.readSpool(log.id);
      if (!receipt) return {state:'attention_required'};
      return archive(log.id, receipt);
    }
    await onState(log.id);
    return {state:get(log.id).executionState};
  }
  async function recoverLocal({retry=false}={}) {
    const outcomes=[];
    for (const log of store.loadDataStore().spendLogs.filter(writable)) {
      if (active.has(log.id) || (attempted.has(log.id) && !retry)) continue;
      attempted.add(log.id);
      outcomes.push(await track(log.id,async()=>{
        try {
          identity(get(log.id));
          // A wire receipt may be the only durable copy after a crash between
          // transport receipt and normalized-result journaling. Replay locally;
          // never turn this evidence into permission for another paid POST.
          if (log.providerContractVersion === 2 && !disk.readSpool(log.id)) {
            const wires = disk.readWireReceipts(log.id);
            const candidates = [];
            const responseIds = new Set(log.providerResponseId ? [log.providerResponseId] : []);
            for (const wire of wires) {
              const envelope = wire.envelope;
              if (envelope.version !== 1 || hash(envelope.identity) !== hash(identity(log)) ||
                  envelope.protocol !== log.executionSettings.protocol ||
                  typeof envelope.boundedRawBody !== 'string' ||
                  crypto.createHash('sha256').update(envelope.boundedRawBody).digest('hex') !== envelope.bodySha256) {
                throw new Error('Invalid wire receipt identity');
              }
              disk.syncReceipt(wire.file);
              let json;
              try { json = JSON.parse(envelope.boundedRawBody); } catch { continue; }
              if (envelope.protocol === 'responses-background' && RESPONSE_ID.test(json?.id)) responseIds.add(json.id);
              const mediaPolicy = {profile:'image26-result-v1',expectedFormat:log.executionSettings.outputFormat};
              if (envelope.protocol === 'responses-background') {
                const response = await require('./openai-responses').normalizeResponse(json, log.providerResponseId, mediaPolicy);
                if (response.ok) candidates.push(response);
              } else {
                const result = await require('./openai-images').normalizeResult(json, log.executionSettings.n, undefined, mediaPolicy);
                if (result.ok) {
                  await mutate(log.id, current=>{current.providerStatus='completed';});
                  return await preserve(log.id, result, identity(log));
                }
              }
            }
            // Evaluate all independent evidence before choosing lifecycle state.
            // Conflicting provider identities never authorize publication.
            if (responseIds.size > 1) throw new Error('Conflicting wire Response identities');
            const completed = candidates.find(response=>response.status==='completed' && response.result?.delivery==='complete');
            const usable = completed || candidates.find(response=>response.terminal && response.result?.ok) ||
              candidates.find(response=>!response.terminal);
            if (usable) return await acceptBackground(log.id, usable, identity(log));
            if (wires.length) {
              await attention(log.id, 'unknown');
              return {state:'attention_required'};
            }
          }
          // Financial classification and settlement commit are separate durable
          // operations. Replay the idempotent callback before any reclassification.
          const latest = get(log.id);
          if (needsFinancialReplay(latest)) return await replayClassification(latest);
          // Sync and validate private in-progress bytes without finalizing delivery.
          const progressReceipts=disk.readProgressSpools(log.id);
          for(const progress of progressReceipts) {
            if(hash(progress.envelope.identity)!==hash(identity(log)))throw new Error('Invalid progress identity');
            disk.syncReceipt(progress.file);
          }
          if(progressReceipts.length)await mutate(log.id,current=>{current.hasProgressReceipt=true;});
          const receipt=disk.readSpool(log.id);
          if (receipt) return await archive(log.id,receipt);
          if (log.executionSettings?.protocol==='responses-background') {
            const acknowledged=disk.readResponseReceipt(log.id);
            if(acknowledged) {
              const e=acknowledged.envelope;
              if(e.version!==1 || !RESPONSE_ID.test(e.responseId) || hash(e.identity)!==hash(identity(log))) throw new Error('Invalid response receipt');
              disk.syncReceipt(acknowledged.file);
              await mutate(log.id,current=>{
                if(hash(identity(current))!==hash(e.identity) || (current.providerResponseId && current.providerResponseId!==e.responseId))throw new Error('Response identity changed');
                current.providerResponseId=e.responseId;
                if(current.executionState!=='terminal_without_result') {current.executionState='background_pending';current.status='processing';}
              });
              return {state:'background_pending'};
            }
          }
        } catch (error) {
          if (error.code==='STORE_COMMIT_UNCERTAIN' || !store.getDataStoreReadiness().ready) throw error;
          // A malformed receipt must not be read again by the settlement callback
          // while reporting the error, or it can abort startup for every account.
          if (!needsFinancialReplay(get(log.id))) await markAttention(log.id,'unknown');
          return {state:'attention_required'};
        }
        // Local recovery leaves acknowledged background tasks pollable; no POST.
        if (RESPONSE_ID.test(log.providerResponseId) && log.executionSettings?.protocol==='responses-background') return {state:'background_pending'};
        await attention(log.id,log.dispatchState==='dispatch_intent' ? 'unknown' : 'not_submitted');
        return {state:classify(get(log.id))};
      }));
    }
    return outcomes;
  }
  async function pollPending({force=false}={}) {
    if (!closing && localRetries.size) await retryLocalResults();
    if (closing || typeof client.retrieve!=='function') return [];
    const outcomes=[];
    const candidates=store.loadDataStore().spendLogs.filter(log=>writable(log) && log.executionSettings?.protocol==='responses-background' && (needsFinancialReplay(log) || RESPONSE_ID.test(log.providerResponseId)) && (force || !log.nextDirectPollAt || Date.parse(log.nextDirectPollAt)<=Date.parse(clock())))
      .sort((a,b)=>(Date.parse(a.nextDirectPollAt)||0)-(Date.parse(b.nextDirectPollAt)||0)).slice(0,5);
    for (const snapshot of candidates) {
      if (closing) break;
      if (active.has(snapshot.id)) continue;
      outcomes.push(await track(snapshot.id,async()=>{
        try {
        const log=get(snapshot.id);
        if (!writable(log) || log.providerResponseId!==snapshot.providerResponseId) return {state:'blocked'};
        const expectedIdentity=identity(log);
        const canPoll=await mutate(log.id,current=>{
          if (hash(identity(current))!==hash(expectedIdentity)) return false;
          current.nextDirectPollAt=new Date(Date.parse(clock())+30000).toISOString();return true;
        });
        if (!canPoll || closing) return {state:'blocked'};
        const latest = get(log.id);
        if (needsFinancialReplay(latest)) return await replayClassification(latest);
        const receipt=disk.readSpool(log.id);
        if (receipt) return await archive(log.id,receipt);
        let response;
        try { response=await client.retrieve(log.providerResponseId,wireContext(log.id)); }
        catch { return {state:'background_pending'}; }
        // GET failure can be retried later; it never authorizes another POST.
        if (!response?.ok || response.responseId!==log.providerResponseId) return {state:'background_pending'};
        return await acceptBackground(log.id,response,expectedIdentity);
        } catch(error) {
          if(error.code==='STORE_COMMIT_UNCERTAIN' || !store.getDataStoreReadiness().ready)throw error;
          await mutate(snapshot.id,log=>{
            if(!needsFinancialReplay(log)) { log.status='attention_required';log.executionState='recovery_attention'; }
            log.nextDirectPollAt=new Date(Date.parse(clock())+30000).toISOString();
          });
          return {state:'attention_required'};
        }
      }));
    }
    return outcomes;
  }
  return Object.freeze({start,recoverLocal,pollPending,stopScheduling(){closing=true;},async drain(){while(active.size) await Promise.allSettled([...active.values()]);},isActive:id=>active.has(id)});
}
module.exports={prepareDirectDescriptor,prepareUploadedDescriptor,createOpenAIImageTaskRunner,classify};
