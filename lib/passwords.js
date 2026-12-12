const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const parameters = Object.freeze({ N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
let running = 0;
const queue = [];
function validPassword(value) {
  return typeof value === 'string' && [...value].length >= 12 && [...value].length <= 128 && Buffer.byteLength(value) <= 1024;
}
function validCredential(c) {
  return Boolean(c && typeof c === 'object' && !Array.isArray(c) && typeof c.algorithm === 'string' && typeof c.salt === 'string' && typeof c.hash === 'string' && Object.keys(c).sort().join(',') === 'algorithm,hash,salt' && c.algorithm === 'scrypt-v1' && /^[a-f0-9]{64}$/.test(c.salt) && /^[a-f0-9]{128}$/.test(c.hash));
}
async function derive(password, salt) {
  if (running >= 2) {
    if (queue.length >= 8) throw new Error('Authentication temporarily unavailable');
    await new Promise(resolve => queue.push(resolve));
  } else running++;
  try { return await scrypt(password, Buffer.from(salt, 'hex'), 64, parameters); }
  finally { const next = queue.shift(); if (next) next(); else running--; }
}
async function hashPassword(password) {
  if (!validPassword(password)) throw new Error('Password must contain 12–128 characters');
  const salt = crypto.randomBytes(32).toString('hex');
  return { algorithm: 'scrypt-v1', salt, hash: (await derive(password, salt)).toString('hex') };
}
async function verifyPassword(password, credential) {
  if (!validPassword(password)) return false;
  const usable = validCredential(credential);
  const hash = await derive(password, usable ? credential.salt : '00'.repeat(32));
  return crypto.timingSafeEqual(hash, Buffer.from(usable ? credential.hash : '00'.repeat(64), 'hex')) && usable;
}
module.exports = { validPassword, validCredential, hashPassword, verifyPassword };
