'use strict';
// Where `--save-all-and-quit` saves a document, and how a save writes the file (writeDocx). No Electron, so npm test
// can cover it.
//  - a .docx opened from disk (canSaveInPlace) is saved in place;
//  - a converted .doc/.rtf/.odt is saved as "<basename>.docx" next to the original;
//  - an untitled document goes to "<documents>/Untitled <YYYY-MM-DD HHmmss>.docx".
// A new file never overwrites an existing one: " 2", " 3", … is appended to the name.
// mas (a Mac App Store copy, App Sandbox): only the in-place save; null for the others, which need the Save dialog (the
// sandbox grants the opened file, not its folder, and documentsDir is the app's container, hidden from the user). No
// MAS caller reaches save-all today (no --save-all-and-quit, no in-app updater there); this keeps it safe if one does.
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

// doc: { filePath, canSaveInPlace }; opts: { documentsDir, now, exists, mas }
function saveTarget(doc, { documentsDir, now = new Date(), exists = fs.existsSync, mas = false } = {}) {
  if (doc.filePath && doc.canSaveInPlace) return doc.filePath;
  if (mas) return null;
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

// Writes a saved document's bytes (the finished .docx, exported by the renderer) to target.
// Normally through a hidden temporary file next to it (".<name>.tekst-<pid>.tmp"), renamed over the target, so a failed
// write never leaves a half-written file.
// inPlace (a Mac App Store copy): the App Sandbox grants the picked or opened file only, not its folder, so a file next
// to it cannot be created. The bytes are written over the target in one call (same file: its bookmark, Finder tags and
// permissions stay). The .docx is complete in memory before this, so only a failure during the write itself (disk
// full, the volume gone) can leave the file incomplete; the document then stays unsaved in its window and can be saved
// again or elsewhere.
function writeDocx(target, bytes, { inPlace = false, pid = process.pid } = {}) {
  if (inPlace) {
    fs.writeFileSync(target, bytes);
    return;
  }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tekst-${pid}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* nothing to clean up */ }
    throw e;
  }
}

module.exports = { saveTarget, uniquePath, untitledName, stalledSaveMessage, writeDocx };
