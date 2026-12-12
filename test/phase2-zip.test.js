const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function download(work, history, failedUrl) {
  const ns = {state:{result:work,myLogs:[work]}};
  let archive;
  const context = vm.createContext({
    window:{ImageGen:ns,setTimeout(){}}, TextEncoder, Blob, Uint8Array, Uint32Array, DataView,
    URL:{createObjectURL(blob){archive=blob;return 'blob:offline';}},
    document:{createElement:()=>({click(){}})},
    fetch:async url=>({ok:url!==failedUrl,blob:async()=>new Blob([url],{type:'image/png'})})
  });
  for (const name of ['zip','results','history']) vm.runInContext(fs.readFileSync(require.resolve(`../app/${name}.js`),'utf8'),context);
  if (history) await ns.handleHistoryClick({target:{closest:()=>({dataset:{historyAction:'download-zip',logId:work.id}})}});
  else await ns.downloadCurrentResultZip();
  const bytes = Buffer.from(await archive.arrayBuffer()), entries = [];
  for (let offset=0;bytes.readUInt32LE(offset)===0x04034b50;) {
    const size = bytes.readUInt32LE(offset+18), nameLength = bytes.readUInt16LE(offset+26);
    const data = offset+30+nameLength+bytes.readUInt16LE(offset+28);
    entries.push([bytes.toString('utf8',offset+30,offset+30+nameLength),bytes.toString('utf8',data,data+size)]);
    offset=data+size;
  }
  return entries;
}
for (const history of [false,true]) {
  for (const missing of [0,1,2]) {
    test(`${history?'history':'current'} ZIP keeps slot names and bytes when slot ${missing+1} failed`,async()=>{
      const urls = ['A','B','C'];
      const children = urls.map((url,index)=>({index,...(index===missing ? {status:'failed'} : history ? {imageUrls:[url]} : {imageUrl:url})}));
      const work = {id:'b',batchId:'b',kind:'batch',children:children.reverse(),imageUrls:urls.filter((_,i)=>i!==missing)};
      const expected = urls.map((url,i)=>[`b_${i+1}.png`,url]).filter((_,i)=>i!==missing);
      assert.deepEqual(await download(work,history),expected);
      assert.deepEqual(await download(work,history,expected[0][1]),expected.slice(1));
    });
  }
  test('legacy flat ZIP keeps image order without a reliable child map',async()=>{
    const work = {id:'b',taskId:'b',children:[{index:0,imageUrls:['A','B']}],imageUrls:['A','B']};
    assert.deepEqual(await download(work,history),[['b_1.png','A'],['b_2.png','B']]);
  });
}
