const crypto = require('node:crypto');
const { loadDataStore, withDataStoreMutation } = require('./store');
const { normalizeEmail, nowIso } = require('./common');
const { verifyPassword, hashPassword, validPassword } = require('./passwords');
const { requireSession, requireAdmin, createSession, publicUser } = require('./auth');
const failed = () => ({ status: 401, error: '认证失败或暂不可用。' });
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const snapshot = user => JSON.stringify([user?.passwordCredential, user?.passwordVersion, user?.authGeneration, user?.authFailures]);
const reauthFailed = () => ({ ...failed(), code: 'REAUTH_FAILED' });
function verificationResult(data, user, captured, verified) {
  if (!current(user, captured) || user.authFailures.until > Date.now()) return false;
  if (!verified) {
    user.authFailures.count = Math.min(user.authFailures.count + 1, 10);
    user.authFailures.until = Date.now() + Math.min(300000, 1000 * 2 ** (user.authFailures.count - 1));
    audit(data, 'login-failed', user.email);
    return false;
  }
  user.authFailures = { count: 0, until: 0 };
  return true;
}
const current = (user, captured) => user && user.active !== false && snapshot(user) === captured;
function audit(data, type, email, actor) {
  data.authSecurity.audit.push({ type, email, at: nowIso(), ...(actor ? { actor } : {}) });
}
function revoke(data, email) {
  for (const [key, session] of Object.entries(data.sessions)) if (session.email === email) delete data.sessions[key];
  for (const [key, invite] of Object.entries(data.authSecurity.invitations)) if (invite.email === email) delete data.authSecurity.invitations[key];
}
// Fixed-size, expiring socket-address buckets. Forwarded headers are deliberately ignored.
const clients = new Map();
let globalBucket = { count: 0, until: 0 };
function rateLimit(req, now = Date.now()) {
  if (globalBucket.until <= now) globalBucket = { count: 0, until: now + 60000 };
  for (const [key, value] of clients) if (value.until <= now) clients.delete(key);
  const key = String(req.socket?.remoteAddress || 'unknown');
  let bucket = clients.get(key);
  if (!bucket) {
    if (clients.size >= 2048) return false;
    bucket = { count: 0, until: now + 60000 }; clients.set(key, bucket);
  }
  return ++globalBucket.count <= 120 && ++bucket.count <= 20;
}
async function login(body) {
  const email = typeof body.email === 'string' && body.email.length <= 254 ? normalizeEmail(body.email) : '';
  if (!email || !validPassword(body.password)) return failed();
  const user = loadDataStore().users[email];
  const captured = snapshot(user);
  if (user?.authFailures.until > Date.now()) return failed();
  const verified = await verifyPassword(body.password, user?.passwordCredential);
  return withDataStoreMutation(data => {
    const target = data.users[email];
    if (!verificationResult(data, target, captured, verified)) return failed();
    const token = createSession(data, email);
    audit(data, 'login', email);
    return { status: 200, token, user: publicUser(target) };
  });
}
async function issue(req, body) {
  const auth = requireAdmin(req, loadDataStore());
  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
  if (!auth.ok) return failed();
  if (!email || email === auth.email || !validPassword(body.password) || auth.user.authFailures.until > Date.now()) return reauthFailed();
  const captured = snapshot(auth.user);
  const verified = await verifyPassword(body.password, auth.user.passwordCredential);
  return withDataStoreMutation(data => {
    const latest = requireAdmin(req, data);
    const target = data.users[email];
    if (!latest.ok) return failed();
    if (!verificationResult(data, latest.user, captured, verified)) return reauthFailed();
    if (!target || target.active === false || email === latest.email) return reauthFailed();
    if (target.isAdmin && Object.values(data.users).filter(u => u.isAdmin && u.active !== false && u.passwordCredential).length <= 1) return failed();
    revoke(data, email);
    target.passwordCredential = null;
    target.passwordVersion++;
    target.authGeneration++;
    target.authFailures = { count: 0, until: 0 };
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 86400000).toISOString();
    data.authSecurity.invitations[digest(token)] = { email, generation: target.authGeneration, expiresAt };
    audit(data, 'issue', email, latest.email);
    return { status: 200, invitation: token, expiresAt };
  });
}
async function redeem(body) {
  if (typeof body.token !== 'string' || !/^[a-f0-9]{64}$/.test(body.token) || !validPassword(body.password)) return failed();
  const key = digest(body.token);
  const data = loadDataStore();
  const invitation = data.authSecurity.invitations[key];
  if (!invitation || Date.parse(invitation.expiresAt) <= Date.now()) return failed();
  const captured = snapshot(data.users[invitation.email]);
  const credential = await hashPassword(body.password);
  return withDataStoreMutation(latest => {
    const invite = latest.authSecurity.invitations[key];
    const user = invite && latest.users[invite.email];
    if (!invite || !current(user, captured) || invite.generation !== user.authGeneration || Date.parse(invite.expiresAt) <= Date.now()) return failed();
    revoke(latest, invite.email);
    user.passwordCredential = credential;
    user.passwordVersion++;
    user.authGeneration++;
    user.authFailures = { count: 0, until: 0 };
    audit(latest, 'redeem', invite.email);
    return { status: 200, ok: true };
  });
}
async function change(req, body) {
  const auth = requireSession(req, loadDataStore());
  if (!auth.ok) return failed();
  if (!validPassword(body.currentPassword) || !validPassword(body.password) || auth.user.authFailures.until > Date.now()) return reauthFailed();
  const captured = snapshot(auth.user);
  const verified = await verifyPassword(body.currentPassword, auth.user.passwordCredential);
  const credential = verified ? await hashPassword(body.password) : null;
  return withDataStoreMutation(data => {
    const latest = requireSession(req, data);
    if (!latest.ok) return failed();
    if (!verificationResult(data, latest.user, captured, verified)) return reauthFailed();
    revoke(data, latest.email);
    latest.user.passwordCredential = credential;
    latest.user.passwordVersion++;
    latest.user.authGeneration++;
    latest.user.authFailures = { count: 0, until: 0 };
    const token = createSession(data, latest.email);
    audit(data, 'change', latest.email);
    return { status: 200, token, user: publicUser(latest.user) };
  });
}
module.exports = { login, issue, redeem, change, revoke, audit, rateLimit, snapshot, verificationResult };
