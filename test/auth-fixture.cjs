// Injected test data only. Never imported by application runtime.
const credential = { algorithm: 'scrypt-v1', salt: '11'.repeat(32), hash: '22'.repeat(64) };
function prepare(data) {
  data.version = 2;
  data.authSecurity ||= { invitations: {}, audit: [] };
  for (const user of Object.values(data.users)) {
    user.passwordVersion ??= 1; user.authGeneration ??= 0;
    user.passwordCredential ??= { ...credential };
    user.authFailures ??= { count: 0, until: 0 };
  }
  for (const session of Object.values(data.sessions)) {
    session.authMethod ??= 'password'; session.passwordVersion ??= data.users[session.email]?.passwordVersion;
    session.createdAt ??= '2020-01-01T00:00:00.000Z';
  }
  return data;
}
function saveFixture(data) { return require('../lib/store').saveDataStore(prepare(data)); }
module.exports = { prepare, saveFixture, credential };
