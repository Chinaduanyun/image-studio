const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const APP_ID = '2021000000000000';
const GATEWAY = 'https://openapi.alipay.com/gateway.do';
const loaded = new WeakSet();
function fail() { throw new Error('Invalid production payment configuration'); }
function keyFile(filename, type) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) fail();
  const before = fs.lstatSync(filename);
  const valid = s => s.isFile() && s.uid === process.geteuid() && (s.mode & 0o7777) === 0o600 && s.size > 0 && s.size <= 16384;
  if (!valid(before)) fail();
  let fd;
  try {
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(fd);
    if (!valid(opened) || opened.dev !== before.dev || opened.ino !== before.ino) fail();
    const buffer = Buffer.alloc(16385);
    let size = 0, n;
    while (size < buffer.length && (n = fs.readSync(fd, buffer, size, buffer.length - size, null))) size += n;
    const after = fs.fstatSync(fd);
    if (!valid(after) || after.size !== size || size > 16384 || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) fail();
    const contents = buffer.subarray(0, size).toString('ascii');
    if (!buffer.subarray(0,size).equals(Buffer.from(contents,'ascii'))) fail();
    // A text file may end in one line terminator. Leave the file and key
    // encoding unchanged; reject all other whitespace rather than repairing it.
    const raw = contents.replace(/\r?\n$/, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw) || !raw) fail();
    const der = Buffer.from(raw, 'base64');
    if (der.toString('base64') !== raw) fail();
    const key = type === 'spki' ? crypto.createPublicKey({ key:der, format:'der', type }) : crypto.createPrivateKey({ key:der, format:'der', type });
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048 || !key.export({format:'der',type}).equals(der)) fail();
    return raw;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function loadProductionAlipayConfig(env = process.env) {
  if (env.ALIPAY_MODE !== 'production') return null;
  try {
    const keyType = env.ALIPAY_KEY_TYPE === undefined ? 'PKCS1' : env.ALIPAY_KEY_TYPE;
    if (env.ALIPAY_APP_ID !== APP_ID || !/^2088\d{12}$/.test(env.ALIPAY_SELLER_ID || '') || !['PKCS1','PKCS8'].includes(keyType) || (env.ALIPAY_GATEWAY !== undefined && env.ALIPAY_GATEWAY !== GATEWAY)) fail();
    const site = new URL(env.APP_ORIGIN);
    if (site.protocol !== 'https:' || site.origin !== env.APP_ORIGIN) fail();
    const callbackOrigin = env.ALIPAY_CALLBACK_ORIGIN ?? env.APP_ORIGIN;
    const origin = new URL(callbackOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== callbackOrigin) fail();
    const config = Object.freeze({ mode:'production', siteOrigin:site.origin, appId:APP_ID, sellerId:env.ALIPAY_SELLER_ID, gateway:GATEWAY, keyType, privateKey:keyFile(env.ALIPAY_PRIVATE_KEY_FILE,keyType.toLowerCase()), alipayPublicKey:keyFile(env.ALIPAY_PUBLIC_KEY_FILE,'spki'), notifyUrl:`${origin.origin}/api/payments/notify`, returnUrl:`${origin.origin}/payments/return` });
    loaded.add(config);
    return config;
  } catch { return null; }
}
function isProductionAlipayConfig(config) { return loaded.has(config); }
module.exports = { loadProductionAlipayConfig, isProductionAlipayConfig };
