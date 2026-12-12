const fs = require('node:fs');
const path = require('node:path');
function acquireStoreLock(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, '.writer-lock');
  // Never reclaim automatically: a stale lock needs explicit owner investigation.
  const fd = fs.openSync(file, 'wx', 0o600);
  fs.writeSync(fd, String(process.pid));
  let released = false;
  return () => { if (!released) { released = true; fs.closeSync(fd); fs.unlinkSync(file); } };
}
module.exports = { acquireStoreLock };
