// Application policy, not a claim about upstream maximums. Quick remains unchanged.
const MiB=1024*1024;
const QUICK=Object.freeze({fileBytes:5*MiB,totalBytes:18*MiB,images:16,maxPixels:40000000});
const DIRECT=Object.freeze({fileBytes:10*MiB,totalBytes:100*MiB,images:16,maxPixels:40000000,maxSourcePixels:160000000});
const direct=model=>['gpt-image-2.5-flare','gpt-image-2.5-sunburst'].includes(model);
function inputPolicy(model){return direct(model)?DIRECT:QUICK;}
module.exports={QUICK,DIRECT,inputPolicy};
