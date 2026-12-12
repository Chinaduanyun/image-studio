const fs = require('node:fs');
const path = require('node:path');

function syncDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// The caller owns temporary-file cleanup. A failed paid receipt must remain
// available for inspection; a derived asset can be rebuilt from the receipt.
function publishHybridFile(target, temporary, bytes) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('无效资产目录。');
  syncDirectory(path.dirname(dir));
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, target);
  syncDirectory(dir);
}

module.exports = { publishHybridFile };
