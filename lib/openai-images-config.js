const fs = require('node:fs');
const path = require('node:path');
const secrets = new WeakMap();
const disabled = Object.freeze({ configured:false, accessVerified:false, ready:false, reasonCodes:Object.freeze(['configuration_unavailable','access_unverified','pricing_policy_unavailable']) });
function loadRuntime(file) {
  let fd;
  try {
    if (!path.isAbsolute(file)) return disabled;
    const before = fs.lstatSync(file);
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino || stat.size > 4096 || stat.size < 2 || (stat.mode & 0o7777) !== 0o600 || ![0,process.getuid()].includes(stat.uid)) return disabled;
    const bytes = Buffer.alloc(4097); const length = fs.readSync(fd,bytes,0,bytes.length,0);
    const after = fs.fstatSync(fd);
    if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return disabled;
    const config = JSON.parse(bytes.subarray(0,length).toString('utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some(key => !['apiKey','proxyUrl'].includes(key))) return disabled;
    if (typeof config.apiKey !== 'string' || typeof config.proxyUrl !== 'string') return disabled;
    const apiKey = config.apiKey.replace(/\n$/, '');
    if (!/^[\x21-\x7e]{1,512}$/.test(apiKey)) return disabled;
    const proxy = new URL(config.proxyUrl);
    if (!['http:','https:'].includes(proxy.protocol) || !proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash || /[\r\n\x00]/.test(config.proxyUrl)) return disabled;
    // Validate escaped credentials now, not during a paid dispatch.
    decodeURIComponent(proxy.username); decodeURIComponent(proxy.password);
    const runtime = Object.freeze({ configured:true, accessVerified:false, ready:false, reasonCodes:Object.freeze(['access_unverified','pricing_policy_unavailable']) });
    secrets.set(runtime,Object.freeze({ apiKey,proxyUrl:proxy.href }));
    return runtime;
  } catch { return disabled; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
// One loader belongs to one controlled startup. Failure is cached too; never use per request.
function createRuntimeLoader(file) { let loaded; return () => (loaded ||= loadRuntime(file)); }
function withRuntime(runtime, callback) {
  const secret = secrets.get(runtime);
  if (!secret) throw new Error('OpenAI image configuration unavailable');
  return callback(secret);
}
module.exports = { createRuntimeLoader, withRuntime };
