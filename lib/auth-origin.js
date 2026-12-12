function appOrigin() {
  const value = process.env.APP_ORIGIN;
  if (!value) throw new Error('APP_ORIGIN is required');
  const url = new URL(value);
  if (url.origin !== value || url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Invalid APP_ORIGIN');
  return value;
}
function allowedMutation(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin) return origin === appOrigin();
  // Browser credential endpoints always require Origin. Only explicit nonbrowser bearer callers may omit it.
  return !String(req.url || '').startsWith('/api/auth/') && !req.headers.cookie && !req.headers['sec-fetch-site'] && /^Bearer\s+\S+$/i.test(req.headers.authorization || '');
}
module.exports = { appOrigin, allowedMutation };
