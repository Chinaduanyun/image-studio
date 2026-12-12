const { initializeUserAuth, validateAuth } = require('./auth-schema');
const { validCredential } = require('./passwords');
const { validateSandbox } = require('./alipay-schema');
function migrateForOwner(source, email, credential) {
  const data = structuredClone(source);
  if (!data || ![1, 2].includes(data.version) || !data.users || Array.isArray(data.users) || !data.sessions || Array.isArray(data.sessions) || !Array.isArray(data.spendLogs)) throw new Error('Invalid store');
  if (Object.keys(data).some(key => !['version', 'users', 'sessions', 'spendLogs', 'sandboxPayments', 'productionPayments', 'momentPayments', 'authSecurity'].includes(key))) throw new Error('Unknown root authority; migration requires review');
  validateSandbox(data);
  require('./production-payment-schema').validateSnapshot(data);
  require('./moment-payment-schema').validateSnapshot(data);
  require('./payment-trade-authority').validateTradeAuthority(data);
  const admin = data.users[email];
  if (!admin || admin.email !== email || admin.isAdmin !== true || admin.active === false || !validCredential(credential)) throw new Error('Explicit existing active admin required');
  if (data.version === 1) {
    if (data.authSecurity !== undefined || Object.values(data.users).some(u => !u || ['passwordVersion', 'passwordCredential', 'authGeneration', 'authFailures'].some(k => k in u))) throw new Error('Unexpected legacy auth state');
    for (const user of Object.values(data.users)) initializeUserAuth(user);
    data.authSecurity = { invitations: {}, audit: [] };
    data.version = 2;
    data.sessions = {};
  } else validateAuth(data);
  require('./auth-service').revoke(data, email);
  admin.passwordCredential = credential;
  admin.passwordVersion++;
  admin.authGeneration++;
  admin.authFailures = { count: 0, until: 0 };
  require('./auth-service').audit(data, 'owner-bootstrap', email);
  validateAuth(data);
  return data;
}
function confirmLegacyStopped(source, answer) {
  if (source.version === 1 && answer !== 'OLD SERVICE STOPPED') throw new Error('Legacy stopped-service attestation required');
}
function assertSourceUnchanged(file, original, identity) {
  const fs = require('node:fs');
  const current = fs.lstatSync(file);
  if (!current.isFile() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || current.size !== identity.size || current.mtimeMs !== identity.mtimeMs || current.ctimeMs !== identity.ctimeMs || fs.readFileSync(file, 'utf8') !== original) throw new Error('Source changed during offline bootstrap');
}
module.exports = { migrateForOwner, confirmLegacyStopped, assertSourceUnchanged };
