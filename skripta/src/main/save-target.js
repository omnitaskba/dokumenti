'use strict';
// Where `--save-all-and-quit` saves a script. Pure (no Electron) so npm test can cover it.
//  - a script opened from disk that can be saved in place (Fountain, or a Final Draft file the user chose
//    to keep as .fdx) is saved in place;
//  - a Final Draft file not (yet) kept as .fdx is saved as "<basename>.fountain" next to the original;
//  - an untitled script goes to "<documents>/Untitled <YYYY-MM-DD HHmmss>.fountain".
// A new file never overwrites an existing one: " 2", " 3", … is appended to the name.
const fs = require('fs');
const path = require('path');

const pad = n => String(n).padStart(2, '0');

function untitledName(now = new Date()) {
  return `Untitled ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function uniquePath(dir, base, ext, exists = fs.existsSync, p = path) {
  let candidate = p.join(dir, base + ext);
  for (let n = 2; exists(candidate); n++) candidate = p.join(dir, `${base} ${n}${ext}`);
  return candidate;
}

// doc: { filePath, canSaveInPlace }; opts: { documentsDir, now, exists, pathImpl (path.win32 on Windows; tests) }
function saveTarget(doc, { documentsDir, now = new Date(), exists = fs.existsSync, pathImpl = path } = {}) {
  const p = pathImpl;
  if (doc.filePath && doc.canSaveInPlace) return doc.filePath;
  if (doc.filePath) {
    return uniquePath(p.dirname(doc.filePath), p.basename(doc.filePath, p.extname(doc.filePath)), '.fountain', exists, p);
  }
  if (!documentsDir) throw new Error('documentsDir is required for an untitled script');
  return uniquePath(documentsDir, untitledName(now), '.fountain', exists, p);
}

module.exports = { saveTarget, uniquePath, untitledName };
