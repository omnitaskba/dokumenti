'use strict';
// Where `--save-all-and-quit` saves a document. Pure (no Electron) so npm test can cover it.
//  - a .docx opened from disk (canSaveInPlace) is saved in place;
//  - a converted .doc/.rtf/.odt is saved as "<basename>.docx" next to the original;
//  - an untitled document goes to "<documents>/Untitled <YYYY-MM-DD HHmmss>.docx".
// A new file never overwrites an existing one: " 2", " 3", … is appended to the name.
const fs = require('fs');
const path = require('path');

const pad = n => String(n).padStart(2, '0');

function untitledName(now = new Date()) {
  return `Untitled ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function uniquePath(dir, base, ext, exists = fs.existsSync) {
  let candidate = path.join(dir, base + ext);
  for (let n = 2; exists(candidate); n++) candidate = path.join(dir, `${base} ${n}${ext}`);
  return candidate;
}

// doc: { filePath, canSaveInPlace }; opts: { documentsDir, now, exists }
function saveTarget(doc, { documentsDir, now = new Date(), exists = fs.existsSync } = {}) {
  if (doc.filePath && doc.canSaveInPlace) return doc.filePath;
  if (doc.filePath) {
    return uniquePath(path.dirname(doc.filePath), path.basename(doc.filePath, path.extname(doc.filePath)), '.docx', exists);
  }
  if (!documentsDir) throw new Error('documentsDir is required for an untitled document');
  return uniquePath(documentsDir, untitledName(now), '.docx', exists);
}

// The error save-all reports when a save did not finish: which stage it was stuck in.
// stage: 'renderer' (the window's page did not start the save), 'export' (the editor did not produce
// the .docx), 'write' (the file was not written).
function stalledSaveMessage(stage, ms) {
  const s = Math.round(ms / 1000);
  if (stage === 'renderer') return `save timed out: the window did not respond within ${s} s (renderer not responding)`;
  if (stage === 'export') return `save timed out: the editor did not finish exporting the document within ${s} s (stage: export)`;
  if (stage === 'write') return `save timed out: writing the file did not finish within ${s} s (stage: write)`;
  return `save timed out after ${s} s (stage: ${stage || 'unknown'})`;
}

module.exports = { saveTarget, uniquePath, untitledName, stalledSaveMessage };
