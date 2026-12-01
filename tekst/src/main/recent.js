'use strict';
// "Open Recent" list logic (pure; tested by npm test). Newest first, unique, at most MAX entries,
// never temporary files (smoke runs, textutil conversions, anything under the system temp folder).
const path = require('path');

const MAX = 10;

function isTempPath(file, tmpDirs = []) {
  const f = path.resolve(String(file || ''));
  if (!f || f === path.sep) return true;
  const dirs = [...tmpDirs, '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].filter(Boolean).map(d => path.resolve(d));
  if (dirs.some(d => f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep))) return true;
  return /(^|[\\/])(tekst-smoke|tekst-saveall|tekst-test)[^\\/]*[\\/]/i.test(f);
}

function addRecent(list, file, { tmpDirs = [], max = MAX } = {}) {
  const current = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  if (!file || isTempPath(file, tmpDirs)) return current.slice(0, max);
  const f = path.resolve(file);
  return [f, ...current.filter(x => x !== f)].slice(0, max);
}

function removeRecent(list, file) {
  return (Array.isArray(list) ? list : []).filter(x => x !== path.resolve(file));
}

// Entries whose file still exists (the menu only shows those).
function existingRecent(list, exists) {
  return (Array.isArray(list) ? list : []).filter(f => exists(f));
}

module.exports = { MAX, isTempPath, addRecent, removeRecent, existingRecent };
