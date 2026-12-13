'use strict';
// The one place a file is read before it is shown (pure apart from the injected fs; tested by npm test). Every open
// route in main.js (File ▸ Open, command-line files, a second launch, macOS open-file / Dock drop, drag and drop onto
// a window, Open Recent) goes through main.js openPath(), which calls readXml() and nothing else to read a file.
// Whether it is well-formed XML is decided by the page's parser (src/shared/xml.js in a worker), which shows the reason
// and line in the window.
//
// readXml(file) -> Buffer (the file's bytes) or throws an Error with
//   xmlTooLarge: more than MAX_BYTES (bytes, max in the error)
//   isDir:       a folder
//   code:        the fs error (ENOENT, EACCES …)
const fs = require('fs');

const MAX_BYTES = 512 * 1024 * 1024; // what the page can hold as text and as a tree; typical report files are a few MB

function readXml(file, { fsImpl = fs, max = MAX_BYTES } = {}) {
  const st = fsImpl.statSync(file);
  if (st.isDirectory()) throw Object.assign(new Error('is a folder'), { isDir: true });
  if (st.size > max) throw Object.assign(new Error('too large'), { xmlTooLarge: true, bytes: st.size, max });
  return fsImpl.readFileSync(file);
}

const mb = n => (n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

/** The friendly detail line of a refused file (no path): t = the i18n function. */
function openErrorDetail(e, t) {
  if (e && e.xmlTooLarge) return t('dialog.openError.tooLarge', { size: mb(e.bytes), max: mb(e.max) });
  if (e && e.isDir) return t('dialog.openError.folder');
  if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return t('dialog.openError.missing');
  if (e && (e.code === 'EACCES' || e.code === 'EPERM')) return t('dialog.openError.denied');
  return t('dialog.openError.generic');
}

module.exports = { readXml, openErrorDetail, MAX_BYTES };
