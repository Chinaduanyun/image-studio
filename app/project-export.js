(() => {
  const maxBytes = 100 * 1024 * 1024;
  const storedImage = /^\/api\/stored-images\/[\w-]+\.(png|jpe?g|webp|gif|svg)$/i;

  function summary(photos) {
    const seen = new Set();
    let settledMicros = 0, unknownCount = 0;
    for (const {work} of photos) {
      if (seen.has(work.id)) continue;
      seen.add(work.id);
      const billing = work.aggregateBilling || work.aggregate_billing || work.billing || work;
      // A batch's settled subtotal is not necessarily its final cost.
      const cost = billing.actualCostMicros;
      if (billing.settled !== true || !Number.isSafeInteger(cost) || cost < 0) unknownCount++;
      else settledMicros += cost;
    }
    return {count:photos.length, workCount:seen.size, settledMicros, unknownCount};
  }

  function safeName(value) {
    return String(value || '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48) || 'studio';
  }

  async function readImage(url, remaining, checkAccount) {
    const response = await fetch(url, {mode:'same-origin', credentials:'same-origin', redirect:'error'});
    if (!response.ok || !/^image\//i.test(response.headers.get('content-type'))) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      checkAccount();
      if (Number(response.headers.get('content-length')) > remaining) throw new RangeError();
      while (true) {
        const {done, value} = await reader.read();
        checkAccount();
        if (done) break;
        size += value.byteLength;
        if (size > remaining) throw new RangeError();
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!size) return null;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  async function download(photos, name) {
    const {studio, buildZip} = window.ImageGen;
    const account = studio.context();
    function checkAccount() {
      if (!studio.current(account)) throw new Error('账号已切换，已取消下载。');
    }
    checkAccount();
    if (!photos.length) throw new Error('没有可打包的图片。');
    if (photos.length > 500) throw new Error('一次最多打包 500 张图片，请缩小筛选范围。');
    const selection = photos.map(({work, url, index}) => ({id:work.id, url, index}));
    const files = [];
    let remaining = maxBytes;
    for (const {id, url, index} of selection) {
      const match = typeof url === 'string' && storedImage.exec(url);
      if (!match || !Number.isSafeInteger(index) || index < 0) continue;
      checkAccount();
      let data;
      try {
        data = await readImage(url, remaining, checkAccount);
      } catch (error) {
        checkAccount();
        if (error instanceof RangeError) throw new Error('图片总大小超过 100 MiB，请缩小筛选范围。');
        continue;
      }
      if (!data) continue;
      remaining -= data.byteLength;
      files.push({name:`${files.length + 1}_${safeName(id)}_${index + 1}.${match[1].toLowerCase()}`, data});
    }
    checkAccount();
    if (!files.length) throw new Error('打包失败：没有可下载的本地归档图片。');
    const anchor = document.createElement('a');
    const objectUrl = URL.createObjectURL(buildZip(files));
    try {
      anchor.href = objectUrl;
      anchor.download = `项目_${safeName(name)}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
    } finally {
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
    return {downloaded:files.length, skipped:selection.length - files.length};
  }

  window.StudioProjectExport = {summary, download};
})();
