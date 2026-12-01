'use strict';
// Where "save all and quit" (used by the installer before replacing the app) saves a document.
const path = require('path');

const pad = n => String(n).padStart(2, '0');
/** "2026-12-01 093005" in local time */
function stamp(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** dir/base.ext, or "base 2.ext", "base 3.ext"… — the first one for which exists() is false. */
function uniquePath(dir, base, ext, exists) {
  let p = path.join(dir, base + ext);
  for (let i = 2; exists(p); i++) p = path.join(dir, `${base} ${i}${ext}`);
  return p;
}

/**
 * Target for saving a document without asking: an .xlsx opened from disk is saved in place; anything
 * else (untitled, or .csv/.tsv/.xls/.xlsm, which can only be saved as .xlsx) goes to a new .xlsx next
 * to the original (or in documentsDir as "Untitled <stamp>.xlsx"), never overwriting an existing file.
 */
function saveAllTarget({ filePath, sourceFormat }, { documentsDir, now = new Date(), exists }) {
  if (filePath && sourceFormat === 'xlsx') return filePath;
  if (filePath) return uniquePath(path.dirname(filePath), path.basename(filePath, path.extname(filePath)), '.xlsx', exists);
  return uniquePath(documentsDir, 'Untitled ' + stamp(now), '.xlsx', exists);
}

module.exports = { saveAllTarget, uniquePath, stamp };
