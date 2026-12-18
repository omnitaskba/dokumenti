'use strict';
// File access in a Mac App Store copy of a Dokumenti app (Electron's MAS build, process.mas === true, App Sandbox).
// Shared; copied into each app's src/main/generated/ by its scripts/sync-ui.js (first user: Tabele). Pure apart from
// the injected `start` (app.startAccessingSecurityScopedResource) and `exists`; unit-tested by mas/test.js and the
// apps' test/run.js. XML Prikaz (the pilot) has its own copy of the bookmark part (xmlviewer/src/main/bookmarks.js,
// same API) and can switch to this file.
//
// The sandbox rules this follows (docs/RELEASING.md "Mac App Store"):
// - A file outside the container may be read and written only once the user granted it: picked in the Open or Save
//   dialog, dropped on a window or the Dock icon, or opened from the Finder. The grant covers that one file, not its
//   folder (so no temporary file next to it, no sibling "name 2.xlsx"), and lasts until the app quits.
// - After a restart only a security-scoped bookmark gives the access back. Electron makes one only through the Open
//   and Save dialogs (securityScopedBookmarks: true -> `bookmarks` / `bookmark`, base64; '' when it failed); a file that
//   came by double-click, drag and drop or open-file gets none. So the in-app Open Recent lists only files with a
//   bookmark; app.addRecentDocument (the Dock menu, File ▸ Open Recent of the system) keeps its own.
// - start(bookmark) returns stop(); every start must be stopped (Electron: otherwise kernel resources leak and, in the
//   end, the sandbox extension is lost). Apps that write later (Save) hold the access while the document is open:
//   createAccess().acquire on open, hold(doc, …), release(doc) when its window closes.
//
//   isMas(proc)                         -> true only in a Mac App Store copy (macOS + process.mas === true)
//   useSingleInstanceLock({ mas })      -> false in a MAS copy (LaunchServices keeps one instance there and hands it
//                                          further files through open-file; inside the sandbox a lock that cannot be
//                                          taken would quit every start)
//   isBookmark(v)                       -> a well-formed base64 bookmark string
//   sanitize(b, recent)                 -> only well-formed entries for paths on the recent list
//   remember(b, file, bookmark, recent) -> b with file's bookmark (a failed '' one never replaces a good one), pruned
//   forget(b, file)                     -> b without file
//   withAccess(b, file, fn, start)      -> fn() inside start(bookmark) … stop() when file has one, else plain fn()
//   recentVisible(list, b, { mas, exists }) -> the Open Recent entries to show: with a bookmark in a MAS copy (it
//                                          cannot even look at the others after a restart), else exists(file)
//   createAccess({ start })             -> { acquire(bookmark) -> stop | null, hold(owner, stop), replace(owner, stop),
//                                          release(owner), releaseAll(), count(owner) }: access held per owner (a
//                                          document); `start` null (not a MAS copy) makes it inert
//
// settings.json "bookmarks": { "<absolute path>": "<base64 bookmark>" }, at most one per Open Recent entry; empty and
// unused outside a MAS copy. Pages never see it (the main process strips it from what it sends them).

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_LEN = 16384; // a bookmark is typically 1–3 KB of base64; anything far larger is not one of ours

const isMas = (proc = process) => !!proc && proc.platform === 'darwin' && proc.mas === true;
const useSingleInstanceLock = ({ mas = false } = {}) => mas !== true;

const isBookmark = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_LEN && v.length % 4 === 0 && B64.test(v);
const plain = b => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

function sanitize(b, recent = []) {
  const keep = new Set(Array.isArray(recent) ? recent.filter(f => typeof f === 'string') : []);
  const out = {};
  for (const [file, bm] of Object.entries(plain(b))) if (keep.has(file) && isBookmark(bm)) out[file] = bm;
  return out;
}

function remember(b, file, bookmark, recent = []) {
  const next = { ...plain(b) };
  if (isBookmark(bookmark)) next[file] = bookmark;
  return sanitize(next, recent);
}

function forget(b, file) {
  const next = { ...plain(b) };
  delete next[file];
  return next;
}

function safeStart(start, bm) {
  if (!isBookmark(bm) || typeof start !== 'function') return null;
  try {
    const stop = start(bm);
    return typeof stop === 'function' ? stop : null;
  } catch (e) { return null; } // a stale or foreign bookmark: the caller tries the file anyway
}

function withAccess(b, file, fn, start) {
  const bm = Object.prototype.hasOwnProperty.call(plain(b), file) ? b[file] : null;
  const stop = safeStart(start, bm);
  try {
    return fn();
  } finally {
    if (stop) { try { stop(); } catch (e) { /* ignore */ } }
  }
}

function recentVisible(list, b, { mas = false, exists = () => true } = {}) {
  const files = Array.isArray(list) ? list.filter(f => typeof f === 'string') : [];
  const marks = plain(b);
  return files.filter(f => (mas ? isBookmark(marks[f]) : !!exists(f)));
}

function createAccess({ start = null } = {}) {
  const held = new Map(); // owner -> [stop]
  const once = stop => { let done = false; return () => { if (done) return; done = true; try { stop(); } catch (e) { /* ignore */ } }; };
  const api = {
    acquire: bm => { const stop = safeStart(start, bm); return stop ? once(stop) : null; },
    hold(owner, stop) {
      if (typeof stop !== 'function') return false;
      if (!held.has(owner)) held.set(owner, []);
      held.get(owner).push(stop);
      return true;
    },
    // a new file for the same document (Save As): the new access first, then the old one goes
    replace(owner, stop) {
      if (typeof stop !== 'function') return false;
      const old = held.get(owner) || [];
      held.set(owner, [stop]);
      for (const s of old) s();
      return true;
    },
    release(owner) {
      const list = held.get(owner) || [];
      held.delete(owner);
      for (const s of list) s();
      return list.length;
    },
    releaseAll() { let n = 0; for (const owner of [...held.keys()]) n += api.release(owner); return n; },
    count: owner => (held.get(owner) || []).length,
  };
  return api;
}

module.exports = { isMas, useSingleInstanceLock, isBookmark, sanitize, remember, forget, withAccess, recentVisible, createAccess, MAX_LEN };
