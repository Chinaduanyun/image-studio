// Fixed customer selling price; never settle this from procurement usage.
const { PRICING_VERSION, quoteDirectImages } = require('./openai-images-pricing');
const { withDataStoreMutation } = require('./store');
const crypto=require('node:crypto');
const disk=require('./openai-image-files');
function snapshotValid(log) {
  const p=log.pricingSnapshot;
  if(require('./openai-image-contract').PRICING_VERSIONS.includes(log.pricingVersion))return snapshotV2Valid(log);
  if(log.provider!=='openai-direct' || log.billingPolicy!==PRICING_VERSION || !p || p.billingPolicy!==PRICING_VERSION || log.pricingVersion!==PRICING_VERSION)return false;
  if(log.providerContractVersion!==1 || log.executionVersion!=='openai-images-execution-v1' || log.taskId!==`openai_${log.id}`)return false;
  const expected=quoteDirectImages(p);
  const digest=crypto.createHash('sha256').update(JSON.stringify({settings:log.executionSettings,inputManifest:log.inputManifest})).digest('hex');
  if(digest!==log.executionDigest || log.executionSettings?.model!==p.model || log.executionSettings?.quality!==p.quality || log.executionSettings?.width!==p.width || log.executionSettings?.height!==p.height || log.executionSettings?.n!==p.n || log.executionSettings?.mainModel!=='gpt-6.1-terra')return false;
  return expected.ok && ['model','quality','resolution','width','height','n','totalMicros','unitMicros','totalMultiplier','minimumPerImageMicros','outputEstimateUsdMicros','mainModel','platformCoversInputAndMainModel','isFixedPrice','pricingVersion','billingPolicy'].every(k=>p[k]===expected[k]) && log.model===p.model && log.estimatedCostMicros===p.totalMicros && log.fixedQuoteMicros===p.totalMicros && log.chargedMicros===p.totalMicros;
}
function snapshotV2Valid(log){
 try{const p=log.pricingSnapshot,e=log.executionSettings;if(log.provider!=='openai-direct'||log.providerContractVersion!==2||log.executionVersion!=='openai-images-execution-v2'||log.taskId!==`openai_${log.id}`||log.billingPolicy!==p.billingPolicy||log.pricingVersion!==p.pricingVersion)return false;
 if(!Array.isArray(p.priceInputs)||p.priceInputs.length!==log.inputManifest?.length||p.priceInputs.some((i,index)=>i.sha256!==log.inputManifest[index].sha256))return false;
 const expected=quoteDirectImages(p);if(!expected.ok||JSON.stringify(expected)!==JSON.stringify(p))return false;
 const digest=crypto.createHash('sha256').update(JSON.stringify({settings:e,inputManifest:log.inputManifest})).digest('hex');if(digest!==log.executionDigest)return false;
 for(const k of ['model','prompt','quality','width','height','n','complexity','background','outputFormat','outputCompression','frameCount','frameDurationMs','svg','protocol','mainModel'])if(JSON.stringify(e[k])!==JSON.stringify(p[k]))return false;
 return log.model===p.model&&log.estimatedCostMicros===p.totalMicros&&log.fixedQuoteMicros===p.totalMicros&&log.chargedMicros===p.totalMicros;
 }catch{return false;}
}
async function settleDirectTask(id) {
  return withDataStoreMutation(data=>{
    const log=data.spendLogs.find(l=>l.id===id);
    if(!log || log.settled!==false || log.assetsDeletedAt || !snapshotValid(log))return false;
    const user=data.users[log.email];
    if(!user || !Number.isSafeInteger(user.balanceMicros) || user.balanceMicros<0)throw new Error('Invalid direct billing account');
    const complete=log.executionState==='result_ready' && log.archiveStatus==='saved' && log.delivery==='complete' && log.providerStatus==='completed' && log.imageFiles?.length===1;
    // Inspect durable evidence, not only a flag whose store commit could fail.
    const hasPrivateProgress=log.hasProgressReceipt===true || disk.readProgressSpools(id).length>0 || Boolean(disk.readSpool(id)) || (log.providerContractVersion===2 && disk.readWireReceipts(id).length>0);
    const definitelyFailed=!hasPrivateProgress && ((log.executionState==='terminal_without_result' && ['failed','cancelled','incomplete'].includes(log.providerStatus)) || (log.executionState==='not_submitted' && ['not_submitted','rejected'].includes(log.executionCertainty)));
    if(!complete && !definitelyFailed)return false;
    const at=new Date().toISOString();
    if(definitelyFailed) {
      const refunded=user.balanceMicros+log.chargedMicros;
      if(!Number.isSafeInteger(refunded))throw new Error('Direct refund overflow');
      user.balanceMicros=refunded;user.updatedAt=at;log.chargedMicros=0;
    }
    log.actualCostMicros=complete ? log.fixedQuoteMicros : 0;
    log.settled=true;log.settlementStatus=complete?'settled_fixed_quote':'refunded';
    log.status=complete?'completed':'failed';log.completedAt=at;
    log.balanceAfterMicros=user.balanceMicros;log.balanceUpdatedAt=at;
    return true;
  });
}
module.exports={snapshotValid,settleDirectTask};
