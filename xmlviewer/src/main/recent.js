'use strict';
// "Open Recent" list logic (pure; tested by npm test), as Skripta's. Newest first, unique, at most MAX entries, never
// temporary files (smoke runs, anything under the system temp folder).
const path = require('path');

const MAX = 10;

// p: the path module of the platform (path.win32 on Windows; injected by the tests)
function isTempPath(file, tmpDirs = [], p = path) {
  const f = p.resolve(String(file || ''));
  if (!f || f === p.sep) return true;
  const fixed = p === path.win32 ? [] : ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
  const same = (a, b) => (p === path.win32 ? a.toLowerCase() === b.toLowerCase() : a === b); // Windows paths ignore case
  const dirs = [...tmpDirs, ...fixed].filter(Boolean).map(d => p.resolve(d));
  if (dirs.some(d => same(f, d) || same(f.slice(0, (d.endsWith(p.sep) ? d : d + p.sep).length), d.endsWith(p.sep) ? d : d + p.sep))) return true;
  return /(^|[\\/])(xmlviewer-smoke|xmlviewer-test)[^\\/]*[\\/]/i.test(f);
}

function addRecent(list, file, { tmpDirs = [], max = MAX, pathImpl = path } = {}) {
  const current = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  if (!file || isTempPath(file, tmpDirs, pathImpl)) return current.slice(0, max);
  const f = pathImpl.resolve(file);
  const key = x => (pathImpl === path.win32 ? x.toLowerCase() : x);
  return [f, ...current.filter(x => key(x) !== key(f))].slice(0, max);
}

function removeRecent(list, file, { pathImpl = path } = {}) {
  const key = x => (pathImpl === path.win32 ? pathImpl.resolve(x).toLowerCase() : pathImpl.resolve(x));
  return (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && key(x) !== key(file));
}

// Entries whose file still exists (the menu only shows those).
function existingRecent(list, exists) {
  return (Array.isArray(list) ? list : []).filter(f => typeof f === 'string' && exists(f));
}

module.exports = { MAX, isTempPath, addRecent, removeRecent, existingRecent };
