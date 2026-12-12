const { MODEL_IDS, QUALITY_GRIDS } = require('./openai-image-cost');
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
const models = freeze([
  { id:'gpt-image-2', provider:'quick', selectable:true, legacy:false },
  ...['flare','sunburst'].map(name => ({ id:`gpt-image-2.5-${name}`, provider:'openai-direct', selectable:false, legacy:true,
    upstreamIds:MODEL_IDS.filter(id => id.startsWith(`gpt-image-2.5-${name}`)), qualities:Object.keys(QUALITY_GRIDS), qualityGrids:{...QUALITY_GRIDS},
    capabilities:{ generations:true, edits:true, markup:true, mask:true, backgrounds:['auto','opaque','transparent'], formats:['png','jpeg','webp'],
      count:{min:1,max:4,upstreamMax:10}, promptMax:8000, inputMax:16, explicitDimensions:true, streaming:false, batch:false } })),
  ...['flare','sunburst'].map(name=>({id:`gpt-image-2.6-${name}`,provider:'openai-direct',selectable:true,legacy:false,upstreamIds:[`gpt-image-2.6-${name}`],qualities:Object.keys(QUALITY_GRIDS),complexities:['low','medium','high'],formats:['png','jpeg','webp','gif','svg']})),
  { id:'gpt-image-2-official', provider:'legacy', selectable:false, legacy:true }
]);
function getImageModel(id) { return models.find(model => model.id === id) || null; }
function isDirectImageModel(id) { return MODEL_IDS.includes(id); }
module.exports = { getImageModel, isDirectImageModel, getImageModels:() => models };
