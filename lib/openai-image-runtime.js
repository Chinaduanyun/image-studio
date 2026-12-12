// Startup owns this one runtime. No request-driven secret loading or activation.
const { createRuntimeLoader } = require('./openai-images-config');
const { createBackgroundImageClient } = require('./openai-responses');
const { createOpenAIImageTaskRunner } = require('./openai-image-task-runner');
const { getImageModels } = require('./image-models');
let runtime;
function getOpenAIImageRuntime() {
  if (runtime) return runtime;
  const config=createRuntimeLoader(process.env.OPENAI_IMAGES_CONFIG_FILE || '')();
  const accessVerified=require('./openai-image-access').loadVerifiedAccess(process.env.OPENAI_IMAGES_ACCESS_FILE || '',config);
  const operatorAuthorized=require('./openai-image-access').loadOperatorAuthorization(process.env.OPENAI_IMAGES_OPERATOR_AUTHORIZATION_FILE || '',config);
  const operations=['generation','edit','mask','markup','gif','svg'];
  const features=Object.fromEntries(operations.map(operation=>{const verified=require('./openai-image-access').loadV2Access(process.env.OPENAI_IMAGES_V2_ACCESS_FILE||'',config,operation);const authorized=require('./openai-image-access').loadV2Access(process.env.OPENAI_IMAGES_V2_OPERATOR_AUTHORIZATION_FILE||'',config,operation,{operator:true});const ready=config.configured&&require('./openai-image-access').loadV3Authorization(process.env.OPENAI_IMAGES_V3_OPERATOR_AUTHORIZATION_FILE||'',config,operation);return [operation,{supported:true,ready,reasonCodes:ready?[]:['image26_operation_unauthorized'],protocol:operation==='generation'?'images-generations':'images-edits',protocols:['images-generations','images-edits','responses-background'],liveConformance:'not-verified',limits:{maxImages:1,maxInputs:16,...(operation==='gif'?{minFrames:2,maxFrames:16,aggregatePixels:40*1024*1024}:{}),...(operation==='markup'?{maxPixels:16777216}:{})}}];}));
  const ready=features.generation.ready;
  const backgroundClient=createBackgroundImageClient(config),imageClient=require('./openai-images').createImageClient(config);
  const runner=createOpenAIImageTaskRunner({client:{...backgroundClient,dispatch:imageClient.dispatch},onState:require('./openai-image-billing').settleDirectTask});
  runtime=Object.freeze({runner,capabilities:Object.freeze({configured:config.configured,accessVerified,operatorAuthorized,liveConformance:'not-verified',ready,mainModel:null,responsesMainModel:'gpt-6-luna',mainModelCostCovered:true,protocol:'images-generations',protocols:['images-generations','images-edits','responses-background'],reasonCodes:Object.freeze(ready?[]:['access_unverified']),
    pricing:require('./openai-images-pricing').FORMAT_POLICY,authorSelectionEnabled:process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED==='true',
    models:getImageModels().filter(m=>m.selectable).map(m=>({id:m.id,ready:m.provider==='quick',...(m.provider==='openai-direct'?{ready,selectable:m.selectable,legacy:m.legacy,formats:m.formats,qualities:m.qualities,complexities:m.complexities,features,background:true,maxImagesPerApplicationRequest:4,maxImagesPerRequest:1,markup:true,mask:true}:{})}))})});
  return runtime;
}
function publicDirectTask(log) {
  const files=(field)=>log.assetsDeletedAt ? [] : (log[field] || []).map(f=>require('./image-media-dto').publicMediaFile(f)).filter(Boolean);
  const imageFiles=files('imageFiles');
  return {kind:'task',taskId:log.taskId,task_id:log.taskId,clientRequestId:log.clientRequestId,status:log.status,provider:'openai-direct',protocol:log.executionSettings?.protocol||'responses-background',settings:log.settings,
    imageFiles,imageUrls:imageFiles.map(f=>f.url),inputFiles:files('inputFiles'),assetsDeleted:Boolean(log.assetsDeletedAt),archiveStatus:log.archiveStatus,
    billing:{estimatedCostMicros:log.estimatedCostMicros ?? null,chargedMicros:log.chargedMicros ?? null,actualCostMicros:log.settled===true ? (log.actualCostMicros ?? null) : null,settled:log.settled===true,settlementStatus:log.settlementStatus || 'pending'},
    usage:{images:log.actualUsage || {state:'unknown'},mainModel:log.mainModelUsage || {state:'unknown'}}};
}
const safeBatchHistory = new WeakSet();
function publicDirectLog(log) {
  if (safeBatchHistory.has(log)) return log;
  // History needs prompt/settings/reuse and billing, not execution internals.
  const keys=['batchId','batchIndex','batchSize','id','type','email','model','prompt','createdAt','completedAt','status','taskId','clientRequestId','idempotencyKey','settings','referenceImageCount','pricingVersion','billingPolicy','pricingSnapshot','fixedQuoteMicros','estimatedCostMicros','chargedMicros','actualCostMicros','settled','settlementStatus','balanceBeforeMicros','balanceAfterMicros','balanceUpdatedAt','archiveStatus','delivery','hiddenFromHistory','assetsDeletedAt','assetDeletionStatus','provider'];
  const safe=Object.fromEntries(keys.filter(k=>log[k]!==undefined).map(k=>[k,log[k]]));
  const task=publicDirectTask(log);
  return {...safe,imageFiles:task.imageFiles,inputFiles:task.inputFiles,imageUrls:task.imageUrls,remoteImageUrls:[],...(log.assetsDeletedAt?{assetsDeleted:true}:{})};
}
function publicDirectBatch(logs) {
  const group=require('./task-workspace').groupDto(logs);
  return {...group,batch_id:group.batchId,provider:'openai-direct'};
}
function publicDirectBatchHistory(logs) {
  const group = publicDirectBatch(logs);
  const ordered = logs.slice().sort((a,b) => a.batchIndex - b.batchIndex);
  const first = ordered[0];
  const latest = ordered.reduce((previous,log) => Date.parse(log.balanceUpdatedAt || log.createdAt) >= Date.parse(previous.balanceUpdatedAt || previous.createdAt) ? log : previous);
  const billing = { ...group.billing, pricingVersion:first.pricingVersion, billingPolicy:first.billingPolicy,
    settlementStatus:group.billing.settled ? 'settled' : 'pending' };
  const history = { ...group, type:'generation', email:first.email, pricingVersion:first.pricingVersion,
    billingPolicy:first.billingPolicy, ...billing, billing, aggregateBilling:billing,
    balanceBeforeMicros:first.balanceBeforeMicros, balanceAfterMicros:latest.balanceAfterMicros,
    ...(group.assetsDeleted ? { assetsDeletedAt:first.assetsDeletedAt, assetDeletionStatus:'deleted' } : {}) };
  safeBatchHistory.add(history);
  return history;
}
module.exports={getOpenAIImageRuntime,publicDirectTask,publicDirectLog,publicDirectBatch,publicDirectBatchHistory};
