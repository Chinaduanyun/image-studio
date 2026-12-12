const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./constants');
const { normalizeEmail, nowIso } = require('./common');
const { validateSandbox } = require('./alipay-schema');

function getDataDir() {
  return process.env.DATA_DIR || path.join(ROOT, '.data');
}

function getDataFilePath() {
  return path.join(getDataDir(), 'app-data.json');
}

function getImageStoreDir() {
  return path.join(getDataDir(), 'images');
}

function emptyStore() {
  return { version: 2, users: {}, sessions: {}, spendLogs: [], authSecurity: { invitations: {}, audit: [] } };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateStore(data) {
  if (!isRecord(data)) throw new Error('root must be an object');
  if (data.version !== 2) throw new Error('Store requires explicit offline v1 to v2 migration');
  if (!isRecord(data.users)) throw new Error('users must be an object');
  if (!isRecord(data.sessions)) throw new Error('sessions must be an object');
  if (!Array.isArray(data.spendLogs)) throw new Error('spendLogs must be an array');
  if (data.sandboxPayments !== undefined && (!isRecord(data.sandboxPayments) || !isRecord(data.sandboxPayments.orders) || !Array.isArray(data.sandboxPayments.events))) throw new Error('invalid sandboxPayments');
  validateSandbox(data);
  require('./production-payment-schema').validateSnapshot(data);
  require('./moment-payment-schema').validateSnapshot(data);
  require('./payment-trade-authority').validateTradeAuthority(data);
  require('./auth-schema').validateAuth(data);
  return data;
}

function parseStore(contents, dataFile) {
  let data;
  try {
    data = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid data store JSON at ${dataFile}: ${error.message}`, { cause: error });
  }

  try {
    return validateStore(data);
  } catch (error) {
    throw new Error(`Invalid data store at ${dataFile}: ${error.message}`, { cause: error });
  }
}

function normalizeStore(data) {
  return structuredClone(data);
}

function guardDirectory() {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Regular data directory required');
  fs.chmodSync(dir, 0o700);
}
function guardFile(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Regular store file required');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function syncDirectory() {
  const fd = fs.openSync(getDataDir(), 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function ensureDataStore() {
  guardDirectory();
  guardFile(getDataFilePath());
  if (!fs.existsSync(getDataFilePath())) {
    const temp = `${getDataFilePath()}.${require('node:crypto').randomUUID()}.tmp`;
    let renamed = false;
    try { writeSync(temp, serializeStore(emptyStore())); fs.renameSync(temp, getDataFilePath()); renamed = true; syncDirectory(); }
    catch (error) { throw renamed ? uncertain(error) : error; }
    finally { try { fs.rmSync(temp, { force: true }); } catch {} }
  }
}

function pruneExpiredSessions(data) {
  const now = Date.now();
  for (const [token, session] of Object.entries(data.sessions)) {
    if (!Number.isFinite(Date.parse(session?.expiresAt)) || Date.parse(session.expiresAt) <= now) {
      delete data.sessions[token];
    }
  }
}

function ensureAdminUser(data) {
  const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
  if (!adminEmail) return false;

  const existing = data.users[adminEmail];
  const timestamp = nowIso();
  if (existing || Object.keys(data.users).length) return false;

  data.users[adminEmail] = require('./auth-schema').initializeUserAuth({
    email: adminEmail,
    name: '管理员',
    active: true,
    isAdmin: true,
    balanceMicros: 0,
    createdAt: timestamp,
    updatedAt: timestamp
  });
  return true;
}

function serializeStore(data) {
  validateStore(data);
  return JSON.stringify(normalizeStore(data), null, 2);
}

// Committed authority is private. Every read and callback result is detached.
let memoryStore = null;
let loadedDataDir = null;
let lastSerialized = null;
let fatalState = null;
let pendingMutations = 0;
// Future ledger validators run against detached previous/candidate snapshots.
const historyValidators = new Set();
function registerDataStoreHistoryValidator(validate) {
  if (typeof validate !== 'function') throw new TypeError('History validator required');
  historyValidators.add(validate);
  return () => historyValidators.delete(validate);
}
function validateHistory(candidate, previous = loadedDataDir === getDataDir() ? memoryStore : null) {
  if (!previous) return;
  require('./production-payment-schema').validateHistory(previous, candidate);
  require('./moment-payment-schema').validateHistory(previous, candidate);
  for (const validate of historyValidators) validate(structuredClone(previous), structuredClone(candidate));
}
let dataStoreMutationQueue = Promise.resolve();
function assertReady() {
  if (fatalState && loadedDataDir === getDataDir()) throw fatalState;
}
function uncertain(error) {
  fatalState = new Error('Data store commit uncertain; stop writer and cold-recover latest disk authority', { cause: error });
  fatalState.code = 'STORE_COMMIT_UNCERTAIN';
  loadedDataDir = getDataDir();
  return fatalState;
}
function ensureLoaded() {
  assertReady();
  if (memoryStore && loadedDataDir === getDataDir()) return memoryStore;
  ensureDataStore();
  const file = getDataFilePath();
  memoryStore = parseStore(fs.readFileSync(file, 'utf8'), file);
  loadedDataDir = getDataDir();
  fatalState = null;
  lastSerialized = serializeStore(memoryStore);
  return memoryStore;
}
// Cleanup on a detached snapshot is non-authoritative; mutation cleanup commits it.
function loadDataStore() {
  const data = structuredClone(ensureLoaded());
  pruneExpiredSessions(data);
  return data;
}
function publish(serialized, candidate = JSON.parse(serialized)) {
  if (loadedDataDir !== getDataDir()) fatalState = null;
  memoryStore = structuredClone(candidate);
  loadedDataDir = getDataDir();
  lastSerialized = serialized;
}
function writeSync(file, contents) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, contents); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
// Stopped-store API only: reject overlap with any queued online mutation.
function saveDataStore(data) {
  assertReady();
  if (pendingMutations) throw new Error('Cannot synchronously save while mutations are pending');
  const serialized = serializeStore(data);
  guardDirectory();
  const file = getDataFilePath(), backup = `${file}.bak`;
  guardFile(file); guardFile(backup);
  const suffix = `${process.pid}.${require('node:crypto').randomUUID()}.tmp`;
  const temp = `${file}.${suffix}`, backupTemp = `${backup}.${suffix}`;
  let renamed = false;
  try {
    if (fs.existsSync(file)) {
      const previous = fs.readFileSync(file, 'utf8');
      try { parseStore(previous, file); } catch (error) { throw new Error(`Refusing to overwrite invalid data store: ${error.message}`); }
      validateHistory(data, parseStore(previous, file));
      writeSync(backupTemp, previous);
      fs.renameSync(backupTemp, backup); syncDirectory();
    }
    writeSync(temp, serialized);
    fs.renameSync(temp, file); renamed = true;
    syncDirectory();
    publish(serialized, data);
  } catch (error) { throw renamed ? uncertain(error) : error; }
  finally { for (const item of [temp, backupTemp]) { try { fs.rmSync(item, { force: true }); } catch {} } }
}
async function writePrivate(file, contents) {
  const handle = await fs.promises.open(file, 'wx', 0o600);
  try { await handle.writeFile(contents); await handle.sync(); } finally { await handle.close(); }
}
async function syncDirectoryAsync() {
  const handle = await fs.promises.open(getDataDir(), 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
async function persistDataStore(serialized) {
  guardDirectory();
  const file = getDataFilePath(), backup = `${file}.bak`;
  guardFile(file); guardFile(backup);
  const suffix = `${process.pid}.${require('node:crypto').randomUUID()}.tmp`;
  const temp = `${file}.${suffix}`, backupTemp = `${backup}.${suffix}`;
  let renamed = false;
  try {
    if (lastSerialized !== null) {
      await writePrivate(backupTemp, lastSerialized);
      await fs.promises.rename(backupTemp, backup);
      await syncDirectoryAsync();
    }
    await writePrivate(temp, serialized);
    await fs.promises.rename(temp, file); renamed = true;
    await syncDirectoryAsync();
  } catch (error) { throw renamed ? uncertain(error) : error; }
  finally { for (const item of [temp, backupTemp]) { try { await fs.promises.rm(item, { force: true }); } catch {} } }
}
function withDataStoreMutation(fn) {
  if (typeof fn !== 'function') return Promise.reject(new TypeError('Data store mutation must be a function'));
  pendingMutations++;
  const mutation = dataStoreMutationQueue.then(async () => {
    const draft = structuredClone(ensureLoaded());
    pruneExpiredSessions(draft);
    const result = await fn(draft);
    // A negative scan is only a hint. Compare the entire draft (including session
    // pruning) against the queued authority, never a detached, already-pruned read.
    if (result === false && require('node:util').isDeepStrictEqual(draft, memoryStore)) {
      guardFile(getDataFilePath());
      guardFile(`${getDataFilePath()}.bak`);
      return false;
    }
    // Detach before I/O, so retained callback references cannot alter this commit.
    const candidate = structuredClone(draft);
    validateHistory(candidate);
    const serialized = serializeStore(candidate);
    const detachedResult = structuredClone(result);
    await persistDataStore(serialized);
    publish(serialized, candidate);
    return detachedResult;
  }).finally(() => { pendingMutations--; });
  dataStoreMutationQueue = mutation.catch(() => {});
  return mutation;
}
async function drainDataStoreMutations() { await dataStoreMutationQueue; assertReady(); }
function getDataStoreReadiness() { return { ready: !(fatalState && loadedDataDir === getDataDir()), fatal: fatalState?.code || null }; }
function initializeDataStore() { return withDataStoreMutation(data => { ensureAdminUser(data); }); }
module.exports = {
  getDataDir, getDataFilePath, getImageStoreDir, emptyStore, normalizeStore,
  ensureDataStore, pruneExpiredSessions, ensureAdminUser, loadDataStore,
  saveDataStore, withDataStoreMutation, initializeDataStore,
  drainDataStoreMutations, getDataStoreReadiness, registerDataStoreHistoryValidator
};
