'use strict';
// Writes a file atomically: into a temporary file next to the target, then renamed over it. If the write or the
// rename fails, the temporary file is removed and the error rethrown; the original file is never touched before the
// rename, so it stays as it was byte for byte. Used for Fountain, FDX and PDF writes (writeInPlace in a Mac App
// Store copy, below).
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

// A Mac App Store copy (App Sandbox): the sandbox grants the picked or opened file only, not its folder, so the
// temporary file next to it cannot be created. `data` is the finished file (built completely before this is called;
// an error while building leaves the target untouched); it is written over the target in one call, so the file stays
// the same file (its bookmark, Finder tags and permissions stay). Only a failure during this write (disk full, the
// volume gone) can leave the target incomplete; the caller keeps the document unsaved then.
function writeInPlace(target, data, { fsImpl = fs } = {}) {
  fsImpl.writeFileSync(target, data);
}

// The writer for a copy: in place in a Mac App Store copy, atomic (temporary file + rename) everywhere else
const writerFor = ({ mas = false } = {}) => (mas ? writeInPlace : writeAtomic);

// A leftover of an interrupted earlier write (never opened, never listed in Open Recent)
const isTempFile = file => /\.skripta-\d+\.tmp$/i.test(String(file || ''));

module.exports = { writeAtomic, writeInPlace, writerFor, tempName, isTempFile };
