const { validCredential } = require('./passwords');
const record = x => x && typeof x === 'object' && !Array.isArray(x);
const integer = x => Number.isSafeInteger(x) && x >= 0;
const date = x => typeof x === 'string' && Number.isFinite(Date.parse(x));
function validateAuth(data) {
  const root = data.authSecurity;
  if (!record(root) || !['audit,invitations', 'audit,invitations,registrationInvitations'].includes(Object.keys(root).sort().join(',')) || !record(root.invitations) || !Array.isArray(root.audit)) throw new Error('Invalid authSecurity');
  for (const user of Object.values(data.users)) {
    if (!record(user) || !integer(user.passwordVersion) || !integer(user.authGeneration)) throw new Error('Invalid credential version');
    if (user.passwordCredential !== null && !validCredential(user.passwordCredential)) throw new Error('Invalid password credential');
    if (!record(user.authFailures) || !integer(user.authFailures.count) || !Number.isFinite(user.authFailures.until) || user.authFailures.until < 0) throw new Error('Invalid authentication backoff');
  }
  for (const [digest, invite] of Object.entries(root.invitations)) {
    if (!/^[a-f0-9]{64}$/.test(digest) || !record(invite) || Object.keys(invite).sort().join(',') !== 'email,expiresAt,generation' || !data.users[invite.email] || !integer(invite.generation) || !date(invite.expiresAt)) throw new Error('Invalid invitation');
  }
  if (Object.hasOwn(root, 'registrationInvitations')) {
    if (!record(root.registrationInvitations) || Object.keys(root.registrationInvitations).length > 100) throw new Error('Invalid registration invitations');
    const ids = new Set();
    for (const [digest, invite] of Object.entries(root.registrationInvitations)) {
      if (!/^[a-f0-9]{64}$/.test(digest) || !record(invite) || Object.keys(invite).sort().join(',') !== 'createdAt,creator,expiresAt,generation,id' || typeof invite.id !== 'string' || !/^[a-f0-9-]{36}$/.test(invite.id) || ids.has(invite.id) || typeof invite.creator !== 'string' || !invite.creator || !integer(invite.generation) || !date(invite.createdAt) || !date(invite.expiresAt) || Date.parse(invite.expiresAt) <= Date.parse(invite.createdAt) || Date.parse(invite.expiresAt) - Date.parse(invite.createdAt) > 7 * 86400000) throw new Error('Invalid registration invitation');
      ids.add(invite.id);
    }
  }
  for (const event of root.audit) {
    if (!record(event) || Object.keys(event).some(k => !['type', 'email', 'actor', 'at'].includes(k)) || !['login', 'login-failed', 'issue', 'redeem', 'change', 'owner-bootstrap'].includes(event.type) || typeof event.email !== 'string' || !date(event.at) || (event.actor !== undefined && typeof event.actor !== 'string')) throw new Error('Invalid auth audit');
  }
}
function initializeUserAuth(user) {
  Object.assign(user, { passwordVersion: 0, authGeneration: 0, passwordCredential: null, authFailures: { count: 0, until: 0 } });
  return user;
}
module.exports = { validateAuth, initializeUserAuth };
