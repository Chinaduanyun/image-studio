// Validate only the introduced sandbox authority; legacy stores remain compatible.
function validateSandbox(data) {
  const bad = () => { throw new Error('Invalid sandbox payment store'); };
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && v.length > 0;
  const integer = v => Number.isSafeInteger(v) && v >= 0;
  const time = v => text(v) && Number.isFinite(Date.parse(v));
  for (const user of Object.values(data.users || {})) {
    if (Object.hasOwn(user, 'sandboxBalanceMicros') && !integer(user.sandboxBalanceMicros)) bad();
  }
  if (!Object.hasOwn(data, 'sandboxPayments')) return;
  const book = data.sandboxPayments;
  if (!record(book) || !Object.hasOwn(book, 'orders') || !record(book.orders) || !Object.hasOwn(book, 'events') || !Array.isArray(book.events)) bad();
  const trades = new Set();
  for (const [id, o] of Object.entries(book.orders)) {
    if (!record(o)) bad();
    for (const key of ['id','account','mode','appId','amountFen','creditMicros','key','createdAt','timeExpire','status']) if (!Object.hasOwn(o,key)) bad();
    if (o.id !== id || !text(id) || !text(o.account) || !Object.hasOwn(data.users,o.account) || o.mode !== 'sandbox' || !text(o.appId) || !text(o.key)) bad();
    if (!integer(o.amountFen) || o.amountFen === 0 || !integer(o.creditMicros) || o.creditMicros !== o.amountFen * 10000) bad();
    if (!time(o.createdAt) || !time(o.timeExpire) || Date.parse(o.timeExpire) < Date.parse(o.createdAt)) bad();
    if (!['pending','paid','closed'].includes(o.status) || (o.credited !== undefined && typeof o.credited !== 'boolean')) bad();
    if ((o.status === 'paid') !== (o.credited === true) || (o.credited && !text(o.tradeNo))) bad();
    if (o.tradeNo !== undefined) { if (!text(o.tradeNo) || trades.has(o.tradeNo)) bad(); trades.add(o.tradeNo); }
    if (o.refund !== undefined) {
      const r = o.refund;
      if (!record(r) || !o.credited || !text(r.id) || r.amountFen !== o.amountFen || !['unknown','refunded'].includes(r.status)) bad();
      if (r.lastAttemptAt !== undefined && !time(r.lastAttemptAt)) bad();
    }
  }
  for (const e of book.events) {
    if (!record(e) || !['mode','type','orderId','at'].every(k => Object.hasOwn(e,k)) || e.mode !== 'sandbox' || !time(e.at) || !Object.hasOwn(book.orders,e.orderId)) bad();
    const o = book.orders[e.orderId];
    if (!['credit','refund-freeze','refund-confirmed'].includes(e.type) || !o.credited) bad();
    if (e.type === 'credit' && e.tradeNo !== o.tradeNo) bad();
    if (e.type.startsWith('refund') && !o.refund) bad();
    if (e.type === 'refund-confirmed' && o.refund.status !== 'refunded') bad();
  }
}
module.exports = { validateSandbox };
