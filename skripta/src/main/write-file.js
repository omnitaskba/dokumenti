'use strict';
// Writes a file atomically: into a temporary file next to the target, then renamed over it. If the write or the
// rename fails, the temporary file is removed and the error rethrown; the original file is never touched before the
// rename, so it stays as it was byte for byte. Used for Fountain, FDX and PDF writes.
const fs = require('fs');
const path = require('path');

const tempName = (target, pid = process.pid) => path.join(path.dirname(target), `.${path.basename(target)}.skripta-${pid}.tmp`);

function writeAtomic(target, data, { fsImpl = fs, pid = process.pid } = {}) {
  const tmp = tempName(target, pid);
  try {
    fsImpl.writeFileSync(tmp, data);
    fsImpl.renameSync(tmp, target);
  } catch (e) {
    try { fsImpl.unlinkSync(tmp); } catch (e2) { /* nothing to clean up */ }
    throw e;
  }
}

// A leftover of an interrupted earlier write (never opened, never listed in Open Recent)
const isTempFile = file => /\.skripta-\d+\.tmp$/i.test(String(file || ''));

module.exports = { writeAtomic, tempName, isTempFile };
