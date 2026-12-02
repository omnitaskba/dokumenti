'use strict';
// Default name, folder, extension and filters of every Save dialog (pure; tested by npm test with both platforms'
// path rules). kind: 'script' (Save / Save As), 'pdf' (Export as PDF) or 'treatment' (Export treatment as PDF).
//  - a script kept as Final Draft (doc.format 'fdx' and canSaveInPlace: the user chose "Keep Final Draft Format")
//    proposes "<name>.fdx" with the Final Draft filter first; every other script proposes "<name>.fountain";
//  - next to the open file, else in Documents; an untitled script is named like its window ("Untitled 2");
//  - PDFs: "<name>.pdf" and "<name> - Treatment.pdf" (localised suffix).
// The name is made safe for Windows and macOS (no \ / : * ? " < > | or control characters, no trailing dot/space).
const path = require('path');

const safeName = name => String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim() || 'Untitled';

function saveDialogOptions({ kind = 'script', doc = {}, untitledName = 'Untitled', documentsDir = '', t = k => k, pathImpl = path } = {}) {
  const p = pathImpl;
  const base = safeName(doc.filePath ? p.basename(doc.filePath, p.extname(doc.filePath)) : untitledName);
  const dir = doc.filePath ? p.dirname(doc.filePath) : documentsDir;
  if (kind === 'pdf' || kind === 'treatment') {
    const name = kind === 'treatment' ? `${base} - ${t('tr.fileSuffix')}` : base;
    return { defaultPath: p.join(dir, safeName(name) + '.pdf'), filters: [{ name: t('filter.pdf'), extensions: ['pdf'] }], ext: 'pdf' };
  }
  const keepFdx = doc.format === 'fdx' && !!doc.canSaveInPlace;
  const fountain = { name: t('filter.fountain'), extensions: ['fountain'] };
  const fdx = { name: t('filter.fdx'), extensions: ['fdx'] };
  const ext = keepFdx ? 'fdx' : 'fountain';
  return { defaultPath: p.join(dir, base + '.' + ext), filters: keepFdx ? [fdx, fountain] : [fountain, fdx], ext };
}

// The chosen path with the proposed extension added when the user typed a name without a known one
function withExtension(chosen, ext, known = ext === 'pdf' ? ['pdf'] : ['fountain', 'fdx', 'spmd', 'txt']) {
  const e = path.extname(String(chosen)).slice(1).toLowerCase();
  return known.includes(e) ? chosen : chosen + '.' + ext;
}

module.exports = { saveDialogOptions, withExtension, safeName };
