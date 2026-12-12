const crypto = require('node:crypto');
const { loadDataStore, withDataStoreMutation } = require('./store');
const { requireAdmin } = require('./auth');
const { appOrigin } = require('./auth-origin');
const { validPassword, hashPassword, verifyPassword } = require('./passwords');
const { snapshot, verificationResult } = require('./auth-service');
const { initializeUserAuth } = require('./auth-schema');
const own = (object, key) => Object.hasOwn(object, key);
const failed = () => ({ status: 400, error: '邀请无效、账号不可用或暂时无法注册。' });
const denied = () => ({ status: 401, error: '认证失败或暂不可用。' });
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
function emailAddress(value) {
  if (typeof value !== 'string' || value.length > 254) return '';
  const email = value.trim().toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) return '';
  const local = email.split('@')[0];
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && !['__proto__', 'constructor', 'prototype'].includes(local) ? email : '';
}
function usable(data, invite) {
  const issuer = invite && own(data.users, invite.creator) && data.users[invite.creator];
  return Boolean(issuer && issuer.active !== false && issuer.isAdmin === true && issuer.passwordCredential && issuer.authGeneration === invite.generation && Date.parse(invite.expiresAt) > Date.now());
}
function metadata(invite) { return { id: invite.id, creator: invite.creator, createdAt: invite.createdAt, expiresAt: invite.expiresAt }; }
function list(req) {
  const data = loadDataStore();
  if (!requireAdmin(req, data).ok) return denied();
  return { status: 200, invitations: Object.values(data.authSecurity.registrationInvitations || {}).filter(i => usable(data, i)).map(metadata) };
}
async function create(req, body) {
  const auth = requireAdmin(req, loadDataStore());
  if (!auth.ok) return denied();
  if (!validPassword(body.password) || auth.user.authFailures.until > Date.now()) return { ...denied(), code: 'REAUTH_FAILED' };
  const captured = snapshot(auth.user), origin = appOrigin();
  const verified = await verifyPassword(body.password, auth.user.passwordCredential);
  return withDataStoreMutation(data => {
    const latest = requireAdmin(req, data);
    if (!latest.ok || latest.email !== auth.email) return denied();
    if (!verificationResult(data, latest.user, captured, verified)) return { ...denied(), code: 'REAUTH_FAILED' };
    const map = data.authSecurity.registrationInvitations ||= {};
    for (const [key, invite] of Object.entries(map)) if (!usable(data, invite)) delete map[key];
    const pending = Object.values(map);
    if (pending.length >= 100 || pending.filter(i => i.creator === latest.email).length >= 20) return { status: 429, error: '待使用邀请已达上限，请先撤销。' };
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const invite = { id: crypto.randomUUID(), creator: latest.email, generation: latest.user.authGeneration, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * 86400000).toISOString() };
    map[digest(token)] = invite;
    return { status: 201, ...metadata(invite), link: `${origin}/#register=${token}` };
  });
}
async function revoke(req, body) {
  if (typeof body.id !== 'string' || !/^[a-f0-9-]{36}$/.test(body.id)) return failed();
  if (!requireAdmin(req, loadDataStore()).ok) return denied();
  return withDataStoreMutation(data => {
    if (!requireAdmin(req, data).ok) return denied();
    for (const [key, invite] of Object.entries(data.authSecurity.registrationInvitations || {})) if (invite.id === body.id) delete data.authSecurity.registrationInvitations[key];
    return { status: 200, ok: true };
  });
}
async function register(body) {
  const email = emailAddress(body.email);
  if (!email || !validPassword(body.password) || typeof body.token !== 'string' || !/^[a-f0-9]{64}$/.test(body.token)) return failed();
  const key = digest(body.token), data = loadDataStore();
  const invite = data.authSecurity.registrationInvitations?.[key];
  if (!usable(data, invite) || own(data.users, email)) return failed();
  const identity = JSON.stringify(invite);
  const credential = await hashPassword(body.password);
  return withDataStoreMutation(latest => {
    const current = latest.authSecurity.registrationInvitations?.[key];
    if (!usable(latest, current) || JSON.stringify(current) !== identity || own(latest.users, email)) return failed();
    const at = new Date().toISOString();
    const user = initializeUserAuth({ email, name: '', active: true, isAdmin: false, balanceMicros: 0, createdAt: at, updatedAt: at });
    user.passwordCredential = credential; user.passwordVersion = 1;
    latest.users[email] = user;
    delete latest.authSecurity.registrationInvitations[key];
    return { status: 201, ok: true };
  });
}
module.exports = { create, list, revoke, register, emailAddress };
