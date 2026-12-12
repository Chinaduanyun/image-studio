const { randomUUID } = require('node:crypto');
const { loadDataStore, withDataStoreMutation } = require('./store');
const { requireSession } = require('./auth');
const { collectUnderpaidDebtDetailed } = require('./ledger');
const { trade } = require('./production-payment-schema');
function reject() { throw new Error('Production payment rejected'); }
function fen(s) { if (typeof s !== 'string' || !/^\d+\.\d{2}$/.test(s)) return null; const n = Number(s.replace('.','')); return Number.isSafeInteger(n) ? n : null; }
function book(d) { return d.productionPayments ||= { version: 1, orders: {}, events: [] }; }
function dto(o) { const { id, amountFen, status, createdAt, expiresAt } = o; return { id, amountFen, status, createdAt, expiresAt }; }
// Trusted adapter capability, NOT a boundary against trusted in-process code:
// immutable binding + exec returns { verified:true, binding, response } only after
// own-app signed request and official SDK raw-response signature verification.
function createProductionPayments(config, client, clock = Date.now) {
  const binding = Object.freeze({ mode: config?.mode, appId: config?.appId, sellerId: config?.sellerId });
  function bound(b) { return b && Object.keys(binding).every(k => b[k] === binding[k]); }
  if (binding.mode !== 'production' || !trade(binding.appId) || !trade(binding.sellerId) || !client || !Object.isFrozen(client.binding) || !bound(client.binding) || typeof client.exec !== 'function' || typeof client.verify !== 'function') reject();
  function context(o) { if (!o || !bound(o)) reject(); }
  function auth(req,d) { const a = requireSession(req,d); if (!a.ok) reject(); return a; }
  function own(req,d,id) { const a = auth(req,d), o = book(d).orders[id]; context(o); if (o.account !== a.email) reject(); return o; }
  function latest(req,id) { return dto(own(req,loadDataStore(),id)); }
  async function exec(method,id) {
    if (!bound(client.binding)) reject();
    const envelope = await client.exec(method, Object.freeze({ out_trade_no:id }), binding);
    if (!envelope || envelope.verified !== true || !bound(envelope.binding)) reject();
    return envelope.response;
  }
  async function apply(id,r,source) {
    return withDataStoreMutation(d => {
      const b = book(d), o = b.orders[id]; context(o);
      if (!r || r.out_trade_no !== id || (r.app_id !== undefined && r.app_id !== binding.appId) || (r.seller_id !== undefined && r.seller_id !== binding.sellerId)) reject();
      if (r.trade_no !== undefined && (!trade(r.trade_no) || (o.tradeNo && o.tradeNo !== r.trade_no) || Object.values(b.orders).some(x => x.id !== id && x.tradeNo === r.trade_no))) reject();
      if (r.trade_no !== undefined) require('./payment-trade-authority').assertTradeAvailable(d,r.trade_no,id);
      const paid = ['TRADE_SUCCESS','TRADE_FINISHED'].includes(r.trade_status);
      if (paid && (!trade(r.trade_no) || fen(r.total_amount) !== o.amountFen)) reject();
      if (r.total_amount !== undefined && fen(r.total_amount) !== o.amountFen) reject();
      if (o.credited) return;
      if (['out_biz_no','gmt_refund','refund_fee'].some(k => Object.hasOwn(r,k))) return;
      if (!paid) return;
      const u = d.users[o.account]; if (!u || !Number.isSafeInteger(u.balanceMicros) || u.balanceMicros < 0) reject();
      const before = u.balanceMicros, gross = before + o.creditMicros;
      if (!Number.isSafeInteger(gross)) reject();
      u.balanceMicros = gross;
      const debt = collectUnderpaidDebtDetailed(d,o.account,new Date(clock()).toISOString());
      o.tradeNo = r.trade_no; o.credited = true; o.status = 'paid';
      b.events.push({ id:randomUUID(), type:'credit', orderId:id, tradeNo:o.tradeNo, account:o.account, mode:o.mode, appId:o.appId, sellerId:o.sellerId, amountFen:o.amountFen, grossMicros:o.creditMicros, balanceBefore:before, balanceAfterGross:gross, finalBalance:u.balanceMicros, debtCollected:debt.collected, allocations:debt.allocations, evidence:source, providerStatus:r.trade_status, ...(source === 'notify' ? { notifyId:r.notify_id } : {}), at:new Date(clock()).toISOString() });
    });
  }
  async function reconcile(id) {
    context(book(loadDataStore()).orders[id]);
    const r = await exec('alipay.trade.query',id);
    if (!r || typeof r !== 'object' || Array.isArray(r)
      || (Object.hasOwn(r,'out_trade_no') && r.out_trade_no !== id)
      || (Object.hasOwn(r,'app_id') && r.app_id !== binding.appId)
      || (Object.hasOwn(r,'seller_id') && r.seller_id !== binding.sellerId)) reject();
    if (r.code === '10000') await apply(id,r,'query');
  }
  return Object.freeze({
    async create(req,tier,key,customAmount) {
      const tiers = { small:1000, twenty:2000, medium:3000 };
      const n = tier === 'custom' && typeof customAmount === 'string' ? fen(customAmount.replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,'')) : Object.hasOwn(tiers,tier) && customAmount === undefined ? tiers[tier] : null;
      if (!n || n > 100000 || typeof key !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(key)) reject();
      const id = await withDataStoreMutation(d => {
        const a = auth(req,d), b = book(d);
        const old = Object.values(b.orders).find(o => o.account === a.email && o.key === key && bound(o));
        if (old) { if (old.amountFen !== n) reject(); return old.id; }
        const id = `pr${randomUUID().replaceAll('-','')}`;
        b.orders[id] = { id,key,account:a.email,...binding,amountFen:n,creditMicros:n*10000,status:'pending',credited:false,creditPolicyVersion:1,createdAt:new Date(clock()).toISOString(),expiresAt:new Date(clock()+900000).toISOString() };
        return id;
      });
      return latest(req,id);
    },
    list(req) { const d = loadDataStore(), a = auth(req,d); return Object.values(book(d).orders).filter(o => o.account === a.email && bound(o)).map(dto); },
    async query(req,id) { own(req,loadDataStore(),id); await reconcile(id); return latest(req,id); },
    reconcile,
    async notify(params) {
      const p = structuredClone(params);
      if (!p || p.app_id !== binding.appId || p.seller_id !== binding.sellerId || p.sign_type !== 'RSA2' || !trade(p.notify_id) || !await client.verify(p)) reject();
      await apply(p.out_trade_no,p,'notify');
    },
    async close(req,id,confirmation) {
      const target = own(req,loadDataStore(),id);
      if (confirmation?.confirmedOrderId !== id || confirmation?.confirmedAmountFen !== target.amountFen) reject();
      await reconcile(id);
      if (own(req,loadDataStore(),id).credited) return latest(req,id);
      const r = await exec('alipay.trade.close',id);
      own(req,loadDataStore(),id);
      if (r?.code === '10000') await withDataStoreMutation(d => {
        const o = own(req,d,id); context(o);
        if (r.out_trade_no !== id || !trade(r.trade_no) || (o.tradeNo && o.tradeNo !== r.trade_no) || (r.app_id !== undefined && r.app_id !== binding.appId) || (r.seller_id !== undefined && r.seller_id !== binding.sellerId) || Object.values(book(d).orders).some(x => x.id !== id && x.tradeNo === r.trade_no)) reject();
        require('./payment-trade-authority').assertTradeAvailable(d,r.trade_no,id);
        if (!o.credited && o.status !== 'closed') { o.tradeNo = r.trade_no; o.status = 'closed'; book(d).events.push({ id:randomUUID(),type:'close',orderId:id,tradeNo:o.tradeNo,amountFen:o.amountFen,at:new Date(clock()).toISOString() }); }
      });
      return latest(req,id);
    }
  });
}
module.exports = { createProductionPayments };
