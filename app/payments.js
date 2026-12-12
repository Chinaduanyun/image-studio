(() => {
  const token = localStorage.getItem('imageGenToken') || '';
  const email = localStorage.getItem('imageGenEmail') || '';
  const status = document.getElementById('status');
  let invalid = false, busy = false;
  const custom = document.getElementById('customAmount');
  const customLabel = document.getElementById('customAmountLabel');
  const mode = document.body.dataset.paymentMode || 'sandbox';
  const appId = document.body.dataset.paymentAppId || '';
  const production = mode === 'production';
  const gateway = production ? 'https://openapi.alipay.com' : 'https://openapi-sandbox.dl.alipaydev.com';
  const scope = `recharge:${mode}:${appId}:${email}:${token}`;
  const terminal = new Set();
  let selectedTier = 'small';
  try {
    const pending = JSON.parse(sessionStorage.getItem(`${scope}:pendingIntent`) || 'null');
    if (pending && ['small', 'twenty', 'medium', 'custom'].includes(pending.tier)) {
      selectedTier = pending.tier;
      if (custom && selectedTier === 'custom' && typeof pending.amount === 'string') custom.value = pending.amount;
    }
  } catch { /* A damaged preference cannot establish payment or change the ledger. */ }
  function selected() {
    const fixed = { small: 1000, twenty: 2000, medium: 3000 };
    let fen = fixed[selectedTier];
    if (selectedTier === 'custom') {
      const text = custom?.value.trim() || '';
      if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return null;
      const [whole, fraction = ''] = text.split('.');
      fen = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    }
    if (!Number.isSafeInteger(fen) || fen < 1 || fen > 100000) return null;
    return { fen, amount: `${Math.floor(fen / 100)}.${String(fen % 100).padStart(2, '0')}` };
  }
  function syncAmount() {
    if (!current()) return;
    const value = selected();
    document.getElementById('create').textContent = value ? `${terminal.has(value.fen) ? '再次充值' : production ? '充值' : '支付宝测试支付'} ¥${value.amount}` : '请输入有效金额';
    const total = document.getElementById('total'); if (total) total.textContent = value ? `¥${value.amount}` : '—';
    for (const button of document.querySelectorAll('[data-tier]')) button.setAttribute('aria-pressed', String(button.dataset.tier === selectedTier));
    if (customLabel) customLabel.hidden = selectedTier !== 'custom';
    document.querySelector('.amount-custom')?.classList.toggle('is-selected', selectedTier === 'custom');
  }
  function invalidate() {
    invalid = true;
    document.getElementById('orders').replaceChildren();
    const balance = document.getElementById('sandboxBalance'); if (balance) balance.textContent = '—';
    status.textContent = '账户已切换，请刷新页面。';
    for (const control of document.querySelectorAll('button, select, input')) control.disabled = true;
  }
  function current() {
    if (invalid || token !== localStorage.getItem('imageGenToken') || email !== localStorage.getItem('imageGenEmail')) { invalidate(); return false; }
    return true;
  }
  function check() { if (!current()) throw new Error('账户已切换，请刷新页面。'); }
  async function request(path, body) {
    check();
    const response = await fetch(path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    check();
    const data = await response.json();
    check();
    if (path === '/api/payments' && !body && (data.mode !== mode || (appId && data.appId !== appId))) { invalidate(); throw new Error('支付配置已变更，请刷新页面。'); }
    if (!response.ok) {
      if (['PAYMENT_INTENT_EXPIRED','PAYMENT_INTENT_TERMINAL'].includes(data.error?.code)) {
        const value = selected(); if (value) terminal.add(value.fen);
        syncAmount();
      }
      const error = new Error(data.error?.message || '请求未完成');
      error.code = data.error?.code;
      throw error;
    }
    return data;
  }
  async function refresh() {
    const data = await request('/api/payments'); check();
    status.textContent = production ? '' : `沙箱测试余额 ¥${(data.balanceMicros / 1000000).toFixed(2)}（不能生成图片）`;
    const balance = document.getElementById('sandboxBalance'); if (balance) balance.textContent = `¥${(data.balanceMicros / 1000000).toFixed(2)}`;
    const root = document.getElementById('orders'); root.replaceChildren();
    if (!data.orders.length) root.textContent = production ? '暂无充值订单' : '暂无测试订单';
    for (const order of data.orders) {
      if (order.status !== 'pending' && sessionStorage.getItem(`${scope}:${order.amountFen}:order`) === order.id) terminal.add(order.amountFen);
    }
    syncAmount();
    for (const order of data.orders) {
      check();
      const row = document.createElement('article'); row.className = 'payment-order';
      const states = { pending: '待付款', paid: '已确认付款', closed: '已关闭', unknown: '退款待确认', refunded: '已退款' };
      const amount = document.createElement('strong'); amount.textContent = `¥${(order.amountFen / 100).toFixed(2)} `;
      const stateText = `${production && order.status === 'pending' ? '' : states[order.status] || ''} ${states[order.refund?.status] || ''}`.trim();
      const overview = document.createElement('div'); overview.className = 'order-overview';
      overview.append(amount);
      row.append(overview);
      if (stateText) {
        const badge = document.createElement('span'); badge.className = `order-badge${order.status === 'closed' ? ' is-neutral' : ''}`; badge.textContent = stateText;
        overview.append(badge);
      }
      const meta = document.createElement('div'); meta.className = 'order-meta'; meta.textContent = `${new Date(order.createdAt).toLocaleString('zh-CN')} · ${order.id}`;
      row.append(meta);
      const actionGroup = document.createElement('div'); actionGroup.className = 'order-actions';
      row.append(actionGroup);
      const actions = [['query', '查询状态']];
      if (!order.credited && order.status === 'pending') actions.push(['close', '关闭未付订单']);
      if (!production && data.isAdmin && order.credited && !order.refund) actions.push(['refund', '全额测试退款']);
      if (!production && data.isAdmin && order.refund?.status === 'unknown') actions.push(['refund', '重试退款'], ['refund-query', '查询退款']);
      for (const [action, label] of actions) {
        const button = document.createElement('button'); button.textContent = label;
        button.onclick = () => run(async () => {
          let confirmation = {};
          if (production && action === 'close') {
            if (!confirm(`确认关闭订单 ${order.id}（¥${(order.amountFen / 100).toFixed(2)}）？`)) return;
            confirmation = { confirmedOrderId:order.id, confirmedAmountFen:order.amountFen };
          }
          await request(`/api/payments/${order.id}/${action}`, confirmation); await refresh();
        });
        actionGroup.append(button);
      }
      root.append(row);
    }
  }
  async function run(fn) {
    if (!current() || busy) return;
    busy = true;
    for (const button of document.querySelectorAll('button, select, input')) button.disabled = true;
    status.textContent = '正在处理…';
    try { await fn(); } catch (error) { if (current()) status.textContent = error.message; }
    finally { busy = false; if (current()) for (const button of document.querySelectorAll('button, select, input')) button.disabled = false; }
  }
  document.getElementById('refresh').onclick = () => run(refresh);
  document.getElementById('create').onclick = () => run(async () => {
    const value = selected();
    if (!value) throw new Error('请输入 0.01–1000.00 元，最多两位小数。');
    const name = `${scope}:${value.fen}`;
    if (terminal.has(value.fen)) {
      sessionStorage.removeItem(name); sessionStorage.removeItem(`${name}:order`); terminal.delete(value.fen);
    }
    let key = sessionStorage.getItem(name);
    if (!key) { key = crypto.randomUUID(); sessionStorage.setItem(name, key); }
    sessionStorage.setItem(`${scope}:pendingIntent`, JSON.stringify({ tier: selectedTier, amount: value.amount }));
    let data;
    try { data = await request('/api/payments', { tier: selectedTier, key, ...(selectedTier === 'custom' ? { amount: value.amount } : {}) }); }
    catch (error) {
      if (['PAYMENT_INTENT_EXPIRED','PAYMENT_INTENT_TERMINAL'].includes(error.code)) throw error;
      throw new Error(`${error.message}。结果未知，请先刷新本人订单；同金额重试复用原订单。`);
    }
    check();
    if (data.order?.id) sessionStorage.setItem(`${name}:order`, data.order.id);
    const parsed = new DOMParser().parseFromString(data.html, 'text/html');
    const form = parsed.querySelector('form');
    const action = new URL(form?.action || '');
    if (!form || form.method.toLowerCase() !== 'post' || action.origin !== gateway || action.pathname !== '/gateway.do' || action.username || action.password || action.hash) throw new Error('支付表单无效。');
    const safe = document.createElement('form'); safe.method = 'POST'; safe.action = action.href;
    for (const input of form.querySelectorAll('input[type="hidden"]')) {
      const field = document.createElement('input'); field.type = 'hidden'; field.name = input.name; field.value = input.value; safe.append(field);
    }
    check();
    // Retain the same key on back/retry: an ambiguous submission must not create another order.
    document.body.append(safe); HTMLFormElement.prototype.submit.call(safe);
  });
  addEventListener('storage', event => {
    if (!event.key || ['imageGenToken', 'imageGenEmail'].includes(event.key)) invalidate();
  });
  function changeAmount() {
    syncAmount();
    status.textContent = '';
  }
  for (const button of document.querySelectorAll('[data-tier]')) button.onclick = () => {
    if (!current() || busy) return;
    selectedTier = button.dataset.tier;
    changeAmount();
    if (selectedTier === 'custom') custom?.focus();
  };
  if (custom) custom.oninput = () => { selectedTier = 'custom'; changeAmount(); };
  syncAmount();
  run(refresh);
})();
