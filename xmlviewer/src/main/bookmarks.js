'use strict';
// Security-scoped bookmarks for Open Recent in a Mac App Store copy (pure apart from the injected `start`; tested by
// npm test). Only a MAS copy (process.mas === true) runs in the App Sandbox: it may read a file outside its container
// only while the user has granted it, i.e. for the rest of the session after picking it in the Open dialog, dropping it
// on a window or the Dock icon, or opening it from the Finder. After a restart only a security-scoped bookmark gives that
// access back. Electron creates one only through the Open dialog (dialog.showOpenDialog with securityScopedBookmarks:
// true returns `bookmarks`, base64, one per path; '' when it failed); there is no Electron API to make one for a file
// that arrived by double-click, drag and drop or open-file. So in a MAS copy the in-app Open Recent lists only files
// that have a bookmark (main.js); the system's own recent list (app.addRecentDocument, the Dock menu) keeps its own
// bookmarks and opens through open-file, which needs nothing from here.
//
// settings.json "bookmarks": { "<absolute path>": "<base64 bookmark>" }, at most one per Open Recent entry; empty and
// unused outside a MAS copy.
//   sanitize(b, recent)                 -> only well-formed entries for paths on the Open Recent list
//   remember(b, file, bookmark, recent) -> b with file's bookmark (a failed '' one is ignored), pruned to `recent`
//   forget(b, file)                     -> b without file
//   withAccess(b, file, fn, start)      -> fn() inside start(bookmark) … stop() when file has one, else plain fn();
//                                          start = app.startAccessingSecurityScopedResource. stop() always runs
//                                          (Electron: not calling it leaks kernel resources and, in the end, the
//                                          sandbox extension altogether).

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_LEN = 16384; // a bookmark is typically 1–3 KB of base64; anything far larger is not one of ours

const isBookmark = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_LEN && v.length % 4 === 0 && B64.test(v);

function sanitize(b, recent = []) {
  const keep = new Set(Array.isArray(recent) ? recent.filter(f => typeof f === 'string') : []);
  const out = {};
  if (!b || typeof b !== 'object' || Array.isArray(b)) return out;
  for (const [file, bm] of Object.entries(b)) if (keep.has(file) && isBookmark(bm)) out[file] = bm;
  return out;
}

function remember(b, file, bookmark, recent = []) {
  const next = { ...(b && typeof b === 'object' && !Array.isArray(b) ? b : {}) };
  if (isBookmark(bookmark)) next[file] = bookmark;
  return sanitize(next, recent);
}

function forget(b, file) {
  const next = { ...(b && typeof b === 'object' && !Array.isArray(b) ? b : {}) };
  delete next[file];
  return next;
}

function withAccess(b, file, fn, start) {
  const bm = b && Object.prototype.hasOwnProperty.call(b, file) ? b[file] : null;
  if (!isBookmark(bm) || typeof start !== 'function') return fn();
  let stop = null;
  try { stop = start(bm); } catch (e) { stop = null; } // a stale or foreign bookmark: try the read anyway
  try {
    return fn();
  } finally {
    if (typeof stop === 'function') { try { stop(); } catch (e) { /* ignore */ } }
  }
}

module.exports = { isBookmark, sanitize, remember, forget, withAccess, MAX_LEN };
