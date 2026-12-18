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
 * mas (a Mac App Store copy, App Sandbox): only the in-place save; null for the others, which need the Save dialog
 * (the sandbox grants the opened file, not its folder, and documentsDir is the app's container, hidden from the user).
 * No MAS caller reaches save-all today (no --save-all-and-quit, no in-app updater there); this keeps it safe if one does.
 */
function saveAllTarget({ filePath, sourceFormat }, { documentsDir, now = new Date(), exists, mas = false }) {
  if (filePath && sourceFormat === 'xlsx') return filePath;
  if (mas) return null;
  if (filePath) return uniquePath(path.dirname(filePath), path.basename(filePath, path.extname(filePath)), '.xlsx', exists);
  return uniquePath(documentsDir, 'Untitled ' + stamp(now), '.xlsx', exists);
}

module.exports = { saveAllTarget, uniquePath, stamp };
