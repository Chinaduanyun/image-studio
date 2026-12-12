// Frozen v2 application policy; no provider spending-bound claim.
const VERSION='openai-images-execution-v2';
const PRICING_VERSION='openai-direct-fixed-format-v6';
const PRICING_VERSIONS=Object.freeze(['openai-direct-fixed-format-v2','openai-direct-fixed-format-v3','openai-direct-fixed-format-v4','openai-direct-fixed-format-v5',PRICING_VERSION]);
const MODELS=Object.freeze(['gpt-image-2.6-flare','gpt-image-2.6-sunburst']);
const isV2=model=>MODELS.includes(model);
function validateSettings(o,{inputCount=(o.images||[]).length,svgSelection=process.env.OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED==='true'}={}) {
 if(!isV2(o.model))throw new Error('Invalid 2.6 model');
 if(o.n!==1 || !['low','medium','high','xhigh','max'].includes(o.quality) || !['low','medium','high'].includes(o.complexity))throw new Error('Invalid image quality or complexity');
 if(!['png','jpeg','webp','gif','svg'].includes(o.outputFormat)||!['auto','opaque','transparent'].includes(o.background))throw new Error('Invalid output settings');
 if(o.background==='transparent'&&!['png','webp'].includes(o.outputFormat))throw new Error('Transparent output requires PNG/WebP');
 if(o.outputCompression!==undefined&&(!['jpeg','webp'].includes(o.outputFormat)||!Number.isInteger(o.outputCompression)||o.outputCompression<0||o.outputCompression>100))throw new Error('Invalid compression');
 if(['gif','svg'].includes(o.outputFormat)&&(inputCount||o.mask||o.markup||o.background!=='auto'))throw new Error('GIF/SVG generation only');
 if(o.mask&&o.markup)throw new Error('Mask and markup are exclusive');
 if(o.outputFormat==='gif') {
  if(!Number.isInteger(o.frameCount)||o.frameCount<2||o.frameCount>16||!Number.isInteger(o.frameDurationMs)||o.frameDurationMs<20||o.frameDurationMs>2000||o.frameDurationMs%10||o.width*o.height*o.frameCount>40*1024*1024)throw new Error('Invalid GIF frame budget');
 } else if(o.frameCount!==undefined||o.frameDurationMs!==undefined)throw new Error('Frames require GIF');
 if(o.svg!==undefined) {
  if(o.outputFormat!=='svg'||!svgSelection||!o.svg||Object.keys(o.svg).sort().join(',')!=='model,reasoning'||o.svg.model!=='gpt-6.1-terra'||!o.svg.reasoning||Object.keys(o.svg.reasoning).join(',')!=='effort'||!['none','low'].includes(o.svg.reasoning.effort))throw new Error('SVG author selection unavailable');
 }
 return o;
}
function toolSettings(o){return isV2(o.model)?{complexity:o.complexity,...(o.outputFormat==='gif'?{frame_count:o.frameCount,frame_duration_ms:o.frameDurationMs}:{}),...(o.svg?{svg:o.svg}:{})}:{};}
// Metadata-only validation: no uploads, decoding or provider preparation.
function validateStagedInputs({uploadTokens=[],maskToken,markupToken,stagedInputs=[]}) {
 if(!Array.isArray(uploadTokens)||uploadTokens.length>16||new Set(uploadTokens).size!==uploadTokens.length)throw new Error('Invalid staged input list');
 if(maskToken&&markupToken)throw new Error('Mask and markup are exclusive');
 if(stagedInputs.length!==uploadTokens.length+Number(Boolean(maskToken||markupToken)))throw new Error('Invalid staged metadata');
 if(stagedInputs.reduce((sum,m)=>sum+m.size,0)>100*1024*1024)throw new Error('Input total exceeded');
 if(maskToken||markupToken){
  const base=stagedInputs[0],aux=stagedInputs.at(-1);
  if(!uploadTokens.length||!base||aux.format!=='png'||!aux.hasAlpha||!aux.transparent||base.width!==aux.width||base.height!==aux.height)throw new Error('Invalid staged mask or markup');
  if(maskToken&&base.format!=='png')throw new Error('Mask requires PNG base');
  if(markupToken&&(base.resized||aux.resized||base.width*base.height>16777216))throw new Error('Markup requires original matching geometry');
 }
}
module.exports={VERSION,PRICING_VERSION,PRICING_VERSIONS,MODELS,isV2,validateSettings,validateStagedInputs,toolSettings};
