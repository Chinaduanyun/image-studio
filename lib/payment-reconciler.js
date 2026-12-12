const { loadDataStore, getDataStoreReadiness } = require('./store');
function startPaymentReconciler(runtime, { clock = Date.now, intervalMs = 30000, onFatal = () => {} } = {}) {
  let stopped = false, active = Promise.resolve(), running = false;
  const attempts = new Map();
  async function cycle() {
    if (stopped || running || runtime.capability.mode !== 'production') return;
    running = true;
    try {
      if (!getDataStoreReadiness().ready) throw new Error('Store unavailable');
      const { config, service } = runtime;
      const due = Object.values(loadDataStore().productionPayments?.orders || {})
        .filter(o => o.mode === config.mode && o.appId === config.appId && o.sellerId === config.sellerId && o.status === 'pending' && !o.credited && (attempts.get(o.id)?.next || 0) <= clock())
        .sort((a,b) => (attempts.get(a.id)?.last || 0) - (attempts.get(b.id)?.last || 0) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(0,5);
      let cursor = 0;
      async function worker() {
        while (!stopped && cursor < due.length) {
          const order = due[cursor++];
          const previous = attempts.get(order.id);
          const delay = Math.min((previous?.delay || 30000) * 2, 900000);
          attempts.set(order.id, { last:clock(), next:clock()+delay, delay });
          try { await service.reconcile(order.id); }
          catch (error) {
            if (error.code === 'STORE_COMMIT_UNCERTAIN' || !getDataStoreReadiness().ready) { stopped = true; onFatal(); }
            // Ordinary provider failures are intentionally not logged with raw data.
          }
        }
      }
      await Promise.all([worker(), worker()]);
    } catch { stopped = true; onFatal(); }
    finally { running = false; }
  }
  function tick() { if (!stopped && !running) active = cycle(); return active; }
  const timer = runtime.capability.mode === 'production' ? setInterval(tick, intervalMs) : null;
  timer?.unref?.();
  if (timer) tick();
  return Object.freeze({ stop() { stopped = true; clearInterval(timer); }, async drain() { await active; }, tick });
}
module.exports = { startPaymentReconciler };
