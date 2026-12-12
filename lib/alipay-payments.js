const crypto = require('node:crypto');
const { withDataStoreMutation, loadDataStore } = require('./store');
const { requireSession } = require('./auth');
const { MICROS_PER_YUAN } = require('./constants');
const { parseFen, amount } = require('./alipay-client');
const TIERS = Object.freeze({ tiny: 1, small: 1000, twenty: 2000, medium: 3000, large: 5000 });
function denied() { throw new Error('Payment request rejected'); }
function ledger(data) { return data.sandboxPayments ||= { orders: {}, events: [] }; }
function own(req, data, id) {
  const auth = requireSession(req, data);
  const order = ledger(data).orders[id];
  if (!auth.ok || !order || order.account !== auth.email) denied();
  return { auth, order };
}
function createPayments(config, client, clock = Date.now) {
  if (config?.mode !== 'sandbox') denied();
  function context(order) { if (order.mode !== 'sandbox' || order.appId !== config.appId) denied(); }
  function latest(req, id) {
    const { order } = own(req, loadDataStore(), id); context(order);
    return structuredClone(order);
  }
  async function apply(id, result, notify = false) {
    return withDataStoreMutation(data => {
      const book = ledger(data), order = book.orders[id];
      if (!order) denied();
      context(order);
      if (result.out_trade_no !== id || parseFen(result.total_amount) !== order.amountFen || !result.trade_no) denied();
      if (notify && (result.app_id !== config.appId || result.seller_id !== config.sellerId)) denied();
      if (result.seller_id && result.seller_id !== config.sellerId) denied();
      if (order.tradeNo && order.tradeNo !== result.trade_no) denied();
      if (Object.values(book.orders).some(other => other.id !== id && other.tradeNo === result.trade_no)) denied();
      order.tradeNo = result.trade_no;
      const payment = ['TRADE_SUCCESS', 'TRADE_FINISHED'].includes(result.trade_status)
        && !['out_biz_no', 'gmt_refund', 'refund_fee'].some(key => Object.hasOwn(result, key));
      if (payment && !order.credited) {
        const user = data.users[order.account];
        if (!user) denied();
        const balance = (user.sandboxBalanceMicros || 0) + order.creditMicros;
        if (!Number.isSafeInteger(balance) || balance < 0) denied();
        user.sandboxBalanceMicros = balance;
        order.credited = true;
        order.status = 'paid';
        book.events.push({ mode: 'sandbox', type: 'credit', orderId: id, tradeNo: order.tradeNo, at: new Date().toISOString() });
      } else if (!order.credited && result.trade_status === 'TRADE_CLOSED') order.status = 'closed';
      return structuredClone(order);
    });
  }
  return {
    async create(req, tier, key, customAmount) {
      let amountFen;
      if (tier === 'custom') {
        if (typeof customAmount !== 'string') denied();
        amountFen = parseFen(customAmount.trim());
        if (amountFen === null || amountFen < 1 || amountFen > 100000) denied();
      } else {
        if (!Object.hasOwn(TIERS, tier) || customAmount !== undefined) denied();
        amountFen = TIERS[tier];
      }
      if (typeof key !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(key)) denied();
      const order = await withDataStoreMutation(data => {
        const auth = requireSession(req, data);
        if (!auth.ok) denied();
        const orders = ledger(data).orders;
        const existing = Object.values(orders).find(o => o.account === auth.email && o.key === key);
        if (existing) { if (existing.amountFen !== amountFen) denied(); context(existing); return structuredClone(existing); }
        const id = `sb${crypto.randomUUID().replaceAll('-', '')}`;
        orders[id] = { id, key, account: auth.email, mode: 'sandbox', appId: config.appId,
          amountFen, creditMicros: amountFen * (MICROS_PER_YUAN / 100), status: 'pending',
          createdAt: new Date().toISOString(), timeExpire: new Date(Date.now() + 900000).toISOString() };
        return structuredClone(orders[id]);
      });
      if (order.status !== 'pending' || Date.parse(order.timeExpire) <= Date.now()) denied();
      latest(req, order.id);
      const html = await client.page(order);
      return { order: latest(req, order.id), html };
    },
    list(req) {
      const data = loadDataStore(), auth = requireSession(req, data);
      if (!auth.ok) denied();
      return { isAdmin: auth.user.isAdmin === true, balanceMicros: auth.user.sandboxBalanceMicros || 0,
        orders: Object.values(ledger(data).orders).filter(o => o.account === auth.email && o.mode === 'sandbox' && o.appId === config.appId).slice(-20).reverse().map(o => structuredClone(o)) };
    },
    async notify(params) {
      if (params.app_id !== config.appId || params.sign_type !== 'RSA2' || !params.notify_id || !await client.verify(params)) denied();
      await apply(params.out_trade_no, params, true);
    },
    async query(req, id) {
      const { order } = own(req, loadDataStore(), id); context(order);
      const result = await client.exec('alipay.trade.query', { out_trade_no: id });
      if (result?.code === '10000') await apply(id, result);
      return latest(req, id);
    },
    async close(req, id) {
      await this.query(req, id);
      const { order } = own(req, loadDataStore(), id); context(order);
      if (order.credited) return structuredClone(order);
      const result = await client.exec('alipay.trade.close', { out_trade_no: id });
      if (result?.code === '10000') {
        if (result.out_trade_no !== id || !result.trade_no) denied();
        await withDataStoreMutation(data => {
          const { order: current } = own(req, data, id);
          if (current.tradeNo && current.tradeNo !== result.trade_no) denied();
          if (!current.credited) current.status = 'closed';
        });
      }
      return latest(req, id);
    },
    async refund(req, id, queryOnly = false) {
      const refund = await withDataStoreMutation(data => {
        const { auth, order } = own(req, data, id); context(order);
        if (!auth.user.isAdmin || !order.credited) denied();
        if (!order.refund) {
          if (queryOnly || (auth.user.sandboxBalanceMicros || 0) < order.creditMicros) denied();
          auth.user.sandboxBalanceMicros -= order.creditMicros;
          order.refund = { id: `rf${crypto.randomUUID().replaceAll('-', '')}`, amountFen: order.amountFen, status: 'unknown' };
          ledger(data).events.push({ mode: 'sandbox', type: 'refund-freeze', orderId: id, at: new Date().toISOString() });
        }
        const now = clock();
        const skip = queryOnly && order.refund.lastAttemptAt && now - Date.parse(order.refund.lastAttemptAt) < 10000;
        if (!skip && order.refund.status !== 'refunded') order.refund.lastAttemptAt = new Date(now).toISOString();
        return { ...structuredClone(order.refund), skip };
      });
      if (refund.status === 'refunded' || refund.skip) return latest(req, id).refund;
      const method = queryOnly ? 'alipay.trade.fastpay.refund.query' : 'alipay.trade.refund';
      const biz = { out_trade_no: id, out_request_no: refund.id };
      if (!queryOnly) biz.refund_amount = amount(refund.amountFen);
      const result = await client.exec(method, biz);
      // Always confirm using refund query: immediate refund responses need not echo request ID.
      if (queryOnly && result?.code === '10000' && result.refund_status === 'REFUND_SUCCESS') {
        await withDataStoreMutation(data => {
          const { order } = own(req, data, id); context(order);
          if (result.out_trade_no !== id || result.trade_no !== order.tradeNo || result.out_request_no !== refund.id
            || parseFen(result.refund_amount) !== refund.amountFen || parseFen(result.total_amount) !== order.amountFen) denied();
          if (order.refund.status !== 'refunded') {
            order.refund.status = 'refunded';
            ledger(data).events.push({ mode: 'sandbox', type: 'refund-confirmed', orderId: id, at: new Date().toISOString() });
          }
        });
      }
      return latest(req, id).refund;
    }
  };
}
module.exports = { createPayments, TIERS };
