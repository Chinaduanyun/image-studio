const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(fetchImage) {
  const state = {session:{user:{email:'a@example.test'}}, accountEpoch:1};
  const calls = [], downloads = [], revoked = [];
  let archive;
  const window = {ImageGen:{state}, setTimeout:fn => fn()};
  const context = vm.createContext({
    window, TextEncoder, Uint8Array, Blob,
    fetch(url, options) { calls.push({url, options}); return fetchImage(url, state); },
    URL:{createObjectURL(blob) { archive = blob; return 'blob:fixture'; }, revokeObjectURL:url => revoked.push(url)},
    document:{
      getElementById:() => ({}), querySelectorAll:() => [], body:{appendChild() {}},
      createElement:() => ({click() { downloads.push({name:this.download, archive}); }, remove() {}})
    }
  });
  for (const script of ['studio', 'zip', 'project-export']) {
    vm.runInContext(fs.readFileSync(`app/${script}.js`, 'utf8'), context);
  }
  return {...window.StudioProjectExport, photos:window.ImageGen.studio.photos, calls, downloads, revoked};
}

const local = '/api/stored-images/';
const photo = (url, id='work', index=0) => ({url, work:{id}, index});
const image = bytes => new Response(Uint8Array.from(bytes), {headers:{'Content-Type':'image/png'}});

test('summary counts final actual cost once per work, distinguishes zero from unknown', () => {
  const {summary} = load();
  const settled = {settled:true, actualCostMicros:17};
  const works = [
    {id:'batch', aggregateBilling:settled, billing:{...settled, actualCostMicros:999}},
    {id:'batch', aggregateBilling:settled}, {id:'task', ...settled},
    {id:'free', billing:{settled:true, actualCostMicros:0}},
    {id:'pending', aggregateBilling:{settled:false, actualCostMicros:50, settledActualCostMicros:10}},
    {id:'pending', aggregateBilling:{settled:false}},
    {id:'missing', settled:true, actualCostMicros:null, chargedMicros:4, estimatedCostMicros:5},
    {id:'bad', settled:true, actualCostMicros:-1}, {id:'string', settled:true, actualCostMicros:'12'}
  ];
  assert.deepEqual({...summary(works.map(work => ({work})))}, {count:9, workCount:7, settledMicros:34, unknownCount:4});
});

test('download stores only selected original candidates in a real ZIP, with unique safe names', async () => {
  const {download, photos, calls, downloads, revoked} = load(url => image(url.endsWith('a.png') ? [1,2] : [3]));
  const a = local+'a.png', b = local+'b.png';
  const batch = photos({id:'../图/1', kind:'batch', imageUrls:[local+'unselected.png', a], children:[{index:4, imageUrl:a}]});
  const result = await download([batch[1], photo(b, '../图/1', 4)], '../项目:1');
  assert.deepEqual({...result}, {downloaded:2, skipped:0});
  assert.deepEqual(calls.map(call => call.url), [a,b]);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, '项目__项目_1.zip');
  assert.deepEqual(revoked, ['blob:fixture']);
  const zip = Buffer.from(await downloads[0].archive.arrayBuffer());
  let pos = 0;
  for (const [name, bytes] of [['1__图_1_5.png',[1,2]], ['2__图_1_5.png',[3]]]) {
    assert.equal(zip.readUInt32LE(pos), 0x04034b50);
    const end = pos + 30 + zip.readUInt16LE(pos+26);
    assert.equal(zip.toString('utf8', pos+30, end), name);
    pos = end + zip.readUInt32LE(pos+18);
    assert.deepEqual([...zip.subarray(end, pos)], bytes);
  }
  assert.equal(zip.readUInt32LE(pos), 0x02014b50);
});

test('only local originals are requested, failed images skipped, all-failed selection rejected', async () => {
  const {download, calls, downloads} = load(url => {
    if (url.endsWith('bad.png')) throw new Error('offline');
    if (url.endsWith('html.png')) return new Response('not an image');
    return image([1]);
  });
  const bad = ['https://other.test/a.png', '//other.test/a.png', 'data:image/png,1', '/api/generate',
    local+'../a.png', local+'%2fa.png', local+'thumb/a.png', local+'a.png?q=1', local+'bad.png', local+'html.png'];
  const selection = bad.map(url => photo(url));
  assert.deepEqual({...await download([...selection, photo(local+'good.png')])}, {downloaded:1, skipped:bad.length});
  assert.deepEqual(calls.map(call => call.url), ['bad','html','good'].map(id => local+id+'.png'));
  for (const {options} of calls) assert.deepEqual({...options}, {mode:'same-origin', credentials:'same-origin', redirect:'error'});
  await assert.rejects(download(selection), /打包失败/);
  assert.equal(downloads.length, 1);
});

test('account change during body read cancels the ZIP and subsequent fetches', async () => {
  const {download, calls, downloads} = load((url, state) => ({
    ok:true, headers:new Headers({'content-type':'image/png'}),
    body:{getReader:() => ({async read() { state.accountEpoch++; return {done:true}; }, async cancel() {}})}
  }));
  await assert.rejects(download([photo(local+'a.png'), photo(local+'b.png')]), /账号已切换/);
  assert.equal(calls.length, 1);
  assert.equal(downloads.length, 0);
});

test('download enforces selection and cumulative streamed byte limits without a partial download', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  const {download, calls, downloads} = load(url => {
    if (url.endsWith('small.png')) return image([1]);
    let count = 0;
    return new Response(new ReadableStream({pull(controller) {
      if (count++ < 100) controller.enqueue(chunk); else controller.close();
    }}), {headers:{'Content-Type':'image/png'}});
  });
  const small = photo(local+'small.png');
  await assert.rejects(download(Array(501).fill(small)), /500/);
  assert.equal(calls.length, 0);
  await assert.rejects(download([small, photo(local+'large.png')]), /100 MiB/);
  assert.equal(downloads.length, 0);
});
