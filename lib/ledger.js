// After a positive top-up, apply the user's fresh balance to their outstanding
// underpayment debts (log.balanceUnderpaidMicros produced by applyActualCostSettlement
// when actual cost exceeded the prepaid amount), oldest createdAt first, collecting as
// much as the balance allows without going negative. Marks each touched debt with
// debtCollectedMicros / debtCollectedAt and reduces balanceUnderpaidMicros in place.
// Returns the total collected.
function collectUnderpaidDebt(data, email, collectedAt) {
  const user = data.users[email];
  if (!user) return 0;
  const debts = data.spendLogs
    .filter((log) => log.email === email && (Number(log.balanceUnderpaidMicros) || 0) > 0)
    .sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
  let collected = 0;
  for (const log of debts) {
    const available = Number(user.balanceMicros) || 0;
    if (available <= 0) break;
    const owed = Number(log.balanceUnderpaidMicros) || 0;
    const take = Math.min(owed, available);
    if (take <= 0) continue;
    user.balanceMicros = available - take;
    log.balanceUnderpaidMicros = owed - take;
    log.debtCollectedMicros = (Number(log.debtCollectedMicros) || 0) + take;
    log.debtCollectedAt = collectedAt;
    collected += take;
  }
  return collected;
}

function collectUnderpaidDebtDetailed(data, email, at) {
  const user = data.users[email];
  if (!user || !Number.isSafeInteger(user.balanceMicros) || user.balanceMicros < 0) throw new Error('Invalid financial balance');
  const logs = data.spendLogs.filter(l => l.email === email);
  const ids = new Set();
  for (const l of logs) {
    for (const k of ['balanceUnderpaidMicros', 'debtCollectedMicros']) if (l[k] !== undefined && (!Number.isSafeInteger(l[k]) || l[k] < 0)) throw new Error('Invalid financial debt');
    if (l.balanceUnderpaidMicros > 0 && (typeof l.id !== 'string' || !l.id || ids.has(l.id) || !Number.isFinite(Date.parse(l.createdAt)))) throw new Error('Invalid financial debt identity');
    ids.add(l.id);
    if (!Number.isSafeInteger((l.debtCollectedMicros || 0) + (l.balanceUnderpaidMicros || 0))) throw new Error('Financial debt overflow');
  }
  const before = new Map(logs.map(l => [l.id, l.balanceUnderpaidMicros || 0]));
  const collected = collectUnderpaidDebt(data, email, at);
  const allocations = logs.filter(l => before.get(l.id) > (l.balanceUnderpaidMicros || 0)).map(l => ({ logId: l.id, amountMicros: before.get(l.id) - l.balanceUnderpaidMicros }));
  return { collected, allocations };
}
module.exports = { collectUnderpaidDebt, collectUnderpaidDebtDetailed };
