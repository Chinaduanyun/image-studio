#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { normalizeEmail } = require('../lib/common');
const { hashPassword } = require('../lib/passwords');
const { migrateForOwner } = require('../lib/auth-migration');
const { acquireStoreLock } = require('../lib/store-lock');
function hidden(prompt) {
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let value = '';
    const previous = process.stdin.isRaw;
    process.stdin.setRawMode(true); process.stdin.resume();
    const cleanup = () => { process.stdin.off('keypress', onKey); process.stdin.setRawMode(previous); process.stdin.pause(); process.stdout.write('\n'); };
    const onKey = (text, key = {}) => {
      if (key.ctrl && key.name === 'c') { cleanup(); reject(new Error('Cancelled')); }
      else if (key.name === 'return') { cleanup(); resolve(value); }
      else if (key.name === 'backspace') value = [...value].slice(0, -1).join('');
      else if (typeof text === 'string' && !key.ctrl && !key.meta && !/[\r\n\x00-\x1f\x7f]/.test(text) && Buffer.byteLength(value + text) <= 1024) value += text;
    };
    process.stdin.on('keypress', onKey);
  });
}
async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Owner TTY required');
  const [directory, suppliedEmail, ...extra] = process.argv.slice(2);
  const email = normalizeEmail(suppliedEmail);
  if (!directory || !email || extra.length) throw new Error('Usage: node deploy/bootstrap-admin.js DATA_DIRECTORY EXISTING_ADMIN_EMAIL');
  const release = acquireStoreLock(directory);
  let temp;
  try {
    const file = path.join(directory, 'app-data.json');
    if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) throw new Error('Regular store required');
    const original = fs.readFileSync(file, 'utf8');
    const identity = fs.lstatSync(file);
    const source = JSON.parse(original);
    const unchanged = () => require('../lib/auth-migration').assertSourceUnchanged(file, original, identity);
    if (!source.users?.[email]?.isAdmin || source.users[email].active === false) throw new Error('Existing active admin required');
    if (source.version === 1) {
      const input = readline.createInterface({ input: process.stdin, output: process.stdout });
      const answer = await new Promise(resolve => input.question('Legacy writer exclusion is operational, not automatically detected. Type OLD SERVICE STOPPED: ', resolve));
      input.close();
      require('../lib/auth-migration').confirmLegacyStopped(source, answer);
    }
    // Validate the entire source before asking for a password; no write occurs here.
    const shape = { algorithm: 'scrypt-v1', salt: '00'.repeat(32), hash: '00'.repeat(64) };
    migrateForOwner(source, email, shape);
    readline.emitKeypressEvents(process.stdin);
    let password = await hidden('New admin password (hidden): ');
    let confirmation = await hidden('Confirm password (hidden): ');
    if (password !== confirmation) throw new Error('Passwords do not match');
    const credential = await hashPassword(password);
    password = confirmation = '';
    unchanged();
    const data = migrateForOwner(source, email, credential);
    temp = `${file}.${process.pid}.auth.tmp`;
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(data, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    unchanged();
    fs.renameSync(temp, file); temp = null;
    const dirfd = fs.openSync(directory, 'r');
    try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
    process.stdout.write('Authentication migration committed. Legacy sessions are invalid.\n');
  } finally { if (temp) fs.rmSync(temp, { force: true }); release(); }
}
if (require.main === module) main().catch(() => { process.stderr.write('Bootstrap failed; inspect the stopped store before retrying.\n'); process.exitCode = 1; });
module.exports = { main };
