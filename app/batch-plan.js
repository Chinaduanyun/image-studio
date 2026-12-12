(() => {
  // structuredClone shares the backing memory of SharedArrayBuffer, even inside views.
  function hasSharedMemory(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (ArrayBuffer.isView(value)) return hasSharedMemory(value.buffer, seen);
    const tag = Object.prototype.toString.call(value);
    if (tag === '[object SharedArrayBuffer]') return true;
    if (tag === '[object Map]') {
      for (const [key, entry] of value) {
        if (hasSharedMemory(key, seen) || hasSharedMemory(entry, seen)) return true;
      }
    }
    if (tag === '[object Set]') {
      for (const entry of value) if (hasSharedMemory(entry, seen)) return true;
    }
    if (tag === '[object Error]' && hasSharedMemory(value.cause, seen)) return true;
    return Object.values(value).some(entry => hasSharedMemory(entry, seen));
  }

  function create({ limit = 1, submit, onChange = () => {}, restored = [] } = {}) {
    if (limit !== 1 && limit !== 2) throw new RangeError('Invalid batch limit');
    if (typeof submit !== 'function' || typeof onChange !== 'function') throw new TypeError('Invalid batch callback');

    const items = [];
    const used = new Set();
    const retryByFailure = new Map();
    let revision = 0;
    let paused = true;
    let running = 0, slots = limit;
    let disposed = false;
    let busy = false;

    function pendingCost() {
      return items.reduce((sum, item) => item.status === 'queued' ? sum + item.costMicros : sum, 0);
    }

    // Nominal cost includes every attempt, not just successful charges.
    function totalCost() {
      return items.reduce((sum, item) => sum + item.costMicros, 0);
    }

    function snapshot() {
      return {
        items: structuredClone(items), totalMicros: totalCost(), pendingMicros: pendingCost(),
        revision, paused, running
      };
    }

    function changed() {
      revision++;
      if (disposed) return;
      try { Promise.resolve(onChange(snapshot())).catch(() => {}); } catch { /* An observer cannot interrupt dispatch. */ }
    }

    // Keep confirmation, state transitions and synchronous callbacks in one transaction.
    function mutate(action) {
      if (disposed || busy) return false;
      busy = true;
      try { return action(); } finally { busy = false; }
    }

    function append(source, newId) {
      let item;
      try {
        item = structuredClone(source);
        if (!item || Object.prototype.toString.call(item) !== '[object Object]' || hasSharedMemory(item)) return false;
      } catch { return false; }
      if (newId !== undefined) { item.id = newId; item.retryOf = source.id; }
      const { id, costMicros } = item;
      if (typeof id !== 'string' || !id.trim() || used.has(id)) return false;
      if (!Number.isSafeInteger(costMicros) || costMicros < 0 || !Number.isSafeInteger(totalCost() + costMicros)) return false;
      item.status = 'queued';
      used.add(id);
      items.push(item);
      if (newId !== undefined) retryByFailure.set(source.id, newId);
      changed();
      return true;
    }

    function finish(item, result) {
      let status;
      try { status = result?.status; } catch { status = 'unknown'; }
      item.status = status === 'success' || status === 'failed' ? status : 'unknown';
      running--;
      if (item.status === 'unknown' || (!running && !items.some(entry => entry.status === 'queued'))) paused = true;
      changed();
    }

    function pump() {
      while (!paused && running < slots) {
        const item = items.find(entry => entry.status === 'queued');
        if (!item) break;
        item.status = 'running';
        running++;
        changed();
        const settle = result => {
          if (disposed) return finish(item, result);
          mutate(() => {
            finish(item, result);
            pump();
          });
        };
        try {
          Promise.resolve(submit(structuredClone(item))).then(settle, () => settle(null));
        } catch {
          finish(item, null);
        }
      }
    }

    // Hydration is never a confirmation. A tab lost after dispatch intent has
    // no authority to decide whether its request reached the service.
    if (!Array.isArray(restored)) throw new TypeError('Invalid saved plan');
    for (const entry of structuredClone(restored)) {
      const {id,costMicros,status} = entry || {};
      if (typeof id !== 'string' || !id.trim() || used.has(id) || hasSharedMemory(entry) ||
          !Number.isSafeInteger(costMicros) || costMicros < 0 || !Number.isSafeInteger(totalCost()+costMicros) ||
          !['queued','running','success','failed','unknown'].includes(status)) throw new Error('Invalid saved item');
      if (status === 'running') entry.status = 'unknown';
      if (entry.retryOf) retryByFailure.set(entry.retryOf,id);
      used.add(id); items.push(entry);
    }
    return {
      snapshot,
      add: item => mutate(() => paused && append(item)),
      remove: id => mutate(() => {
        const index = items.findIndex(item => item.id === id && item.status === 'queued');
        if (!paused || index < 0) return false;
        items.splice(index, 1);
        for (const [failureId, retryId] of retryByFailure) {
          if (retryId === id) retryByFailure.delete(failureId);
        }
        changed();
        return true;
      }),
      move: (id, toIndex) => mutate(() => {
        const index = items.findIndex(item => item.id === id && item.status === 'queued');
        if (!paused || index < 0 || !Number.isInteger(toIndex) || items[toIndex]?.status !== 'queued') return false;
        if (index === toIndex) return false;
        const queued = items.map((item,i)=>item.status === 'queued' ? i : -1).filter(i=>i>=0);
        const ordered = queued.map(i=>items[i]);
        ordered.splice(queued.indexOf(toIndex),0,ordered.splice(queued.indexOf(index),1)[0]);
        queued.forEach((i,n)=>{items[i]=ordered[n];});
        changed();
        return true;
      }),
      retry: (id, newId) => mutate(() => {
        const failed = items.find(item => item.id === id && item.status === 'failed');
        if (!paused || !failed || retryByFailure.has(id) || typeof newId !== 'string') return false;
        return append(failed, newId);
      }),
      start: (confirmedRevision, confirmedMicros, available = limit) => mutate(() => {
        if (!paused || confirmedRevision !== revision || confirmedMicros !== pendingCost()) return false;
        if (!Number.isSafeInteger(available) || available < 1) return false;
        slots = Math.min(limit,available);
        if (!items.some(item => item.status === 'queued')) return false;
        paused = false;
        changed();
        pump();
        return true;
      }),
      pause: () => mutate(() => {
        if (paused) return false;
        paused = true;
        changed();
        return true;
      }),
      dispose: () => mutate(() => {
        disposed = true;
        paused = true;
        revision++;
        return true;
      })
    };
  }

  window.StudioBatchPlan = { create };
})();
