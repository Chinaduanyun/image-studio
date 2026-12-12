// Pure financial authority: always invoked by store, including cold synchronous saves.
const { isDeepStrictEqual: equal } = require('node:util');
const immutable = ['id','key','account','mode','appId','sellerId','amountFen','creditMicros','createdAt','expiresAt','creditPolicyVersion'];
function fail() { throw new Error('Invalid production financial authority'); }
function safe(n) { return Number.isSafeInteger(n) && n >= 0; }
function trade(n) { return typeof n === 'string' && /^[\x21-\x7e]{1,64}$/.test(n); }
function record(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function date(v) { return typeof v === 'string' && Number.isFinite(Date.parse(v)); }
function validateSnapshot(data) {
  const b = data.productionPayments;
  if (b === undefined) return;
  if (!record(b) || b.version !== 1 || !record(b.orders) || !Array.isArray(b.events)) fail();
  const allocated = new Map();
  const trades = new Set(), keys = new Set(), credits = new Set(), ids = new Set();
  for (const [id,o] of Object.entries(b.orders)) {
    if (!record(o) || o.id !== id || !/^pr[a-f0-9]{32}$/.test(id) || o.mode !== 'production' || !trade(o.appId) || !trade(o.sellerId) || typeof o.account !== 'string' || !data.users[o.account] || typeof o.key !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(o.key) || !safe(o.amountFen) || o.amountFen < 1 || o.amountFen > 100000 || o.creditMicros !== o.amountFen * 10000 || o.creditPolicyVersion !== 1 || !date(o.createdAt) || !date(o.expiresAt) || Date.parse(o.expiresAt) < Date.parse(o.createdAt) || !['pending','closed','paid'].includes(o.status) || typeof o.credited !== 'boolean' || (o.status === 'paid') !== o.credited) fail();
    const key = JSON.stringify([o.account,o.appId,o.sellerId,o.key]); if (keys.has(key)) fail(); keys.add(key);
    if (o.tradeNo !== undefined) { if (!trade(o.tradeNo) || trades.has(o.tradeNo)) fail(); trades.add(o.tradeNo); }
  }
  for (const e of b.events) {
    if (!record(e) || !trade(e.id) || typeof e.orderId !== 'string' || ids.has(e.id) || !date(e.at)) fail(); ids.add(e.id);
    const o = b.orders[e.orderId]; if (!o) fail();
    if (e.type === 'close') { if (e.amountFen !== o.amountFen || e.tradeNo !== o.tradeNo) fail(); continue; }
    if (e.type !== 'credit' || credits.has(o.id) || !o.credited || !trade(o.tradeNo)) fail(); credits.add(o.id);
    for (const k of ['mode','appId','sellerId','account','amountFen','tradeNo']) if (e[k] !== o[k]) fail();
    if (e.grossMicros !== o.creditMicros || !['notify','query'].includes(e.evidence) || !['TRADE_SUCCESS','TRADE_FINISHED'].includes(e.providerStatus) || ![e.balanceBefore,e.balanceAfterGross,e.finalBalance,e.debtCollected].every(safe) || e.balanceBefore + e.grossMicros !== e.balanceAfterGross || e.balanceAfterGross - e.debtCollected !== e.finalBalance || !Array.isArray(e.allocations)) fail();
    let sum = 0; const logs = new Set();
    for (const a of e.allocations) {
      if (!record(a) || typeof a.logId !== 'string' || !a.logId || logs.has(a.logId) || !safe(a.amountMicros) || !a.amountMicros) fail();
      const matches = data.spendLogs.filter(l => record(l) && l.id === a.logId);
      if (matches.length !== 1) fail();
      const log = matches[0], total = (allocated.get(a.logId) || 0) + a.amountMicros;
      if (log.email !== e.account || !safe(log.balanceUnderpaidMicros) || !safe(log.debtCollectedMicros) || !safe(total) || total > log.debtCollectedMicros) fail();
      allocated.set(a.logId,total); logs.add(a.logId); sum += a.amountMicros;
    }
    if (!safe(sum) || sum !== e.debtCollected || (e.notifyId !== undefined && !trade(e.notifyId))) fail();
  }
  for (const o of Object.values(b.orders)) if (o.credited !== credits.has(o.id)) fail();
}
function validateHistory(previous, candidate) {
  const old = previous.productionPayments || { orders: {}, events: [] };
  const next = candidate.productionPayments;
  if (!previous.productionPayments && !next) return;
  validateSnapshot(candidate);
  const additions = next?.events.slice(old.events.length) || [];
  const balances = new Map(), debts = new Map();
  for (const e of additions.filter(e => e.type === 'credit')) {
    const before = balances.has(e.account) ? balances.get(e.account) : previous.users[e.account]?.balanceMicros;
    if (before !== e.balanceBefore) fail();
    balances.set(e.account,e.finalBalance);
    for (const a of e.allocations) {
      const prior = debts.get(a.logId) || previous.spendLogs.find(l => l.id === a.logId);
      if (!prior || prior.email !== e.account || !safe(prior.balanceUnderpaidMicros) || prior.balanceUnderpaidMicros < a.amountMicros) fail();
      debts.set(a.logId,{ ...prior, balanceUnderpaidMicros:prior.balanceUnderpaidMicros-a.amountMicros, debtCollectedMicros:(prior.debtCollectedMicros || 0)+a.amountMicros });
    }
  }
  for (const [account,balance] of balances) if (candidate.users[account]?.balanceMicros !== balance) fail();
  for (const [id,expected] of debts) {
    const actual = candidate.spendLogs.find(l => l.id === id);
    if (!actual || actual.balanceUnderpaidMicros !== expected.balanceUnderpaidMicros || actual.debtCollectedMicros !== expected.debtCollectedMicros) fail();
  }
  if (!next || next.events.length < old.events.length || !equal(old.events, next.events.slice(0,old.events.length))) fail();
  for (const [id,o] of Object.entries(old.orders)) {
    const n = next.orders[id]; if (!n || immutable.some(k => !equal(o[k],n[k])) || (o.tradeNo !== undefined && o.tradeNo !== n.tradeNo) || (o.credited && !equal(o,n))) fail();
  }
}
module.exports = { validateSnapshot, validateHistory, trade };
