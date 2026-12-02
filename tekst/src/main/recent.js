'use strict';
// "Open Recent" list logic (pure; tested by npm test). Newest first, unique, at most MAX entries,
// never temporary files (smoke runs, textutil conversions, anything under the system temp folder).
// Windows (opts.platform 'win32'): drive paths, and the same file in another letter case is one entry (NTFS is
// case-insensitive).
const path = require('path');

const MAX = 10;
const P = platform => (platform === 'win32' ? path.win32 : path.posix);
const key = (f, platform) => (platform === 'win32' ? f.toLowerCase() : f);

function isTempPath(file, tmpDirs = [], platform = process.platform) {
  const p = P(platform);
  const f = p.resolve(String(file || ''));
  if (!f || f === p.sep || /^[a-z]:\\?$/i.test(f)) return true;
  const unix = platform === 'win32' ? [] : ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
  const dirs = [...tmpDirs, ...unix].filter(Boolean).map(d => key(p.resolve(d), platform));
  const k = key(f, platform);
  if (dirs.some(d => k === d || k.startsWith(d.endsWith(p.sep) ? d : d + p.sep))) return true;
  return /(^|[\\/])(tekst-smoke|tekst-saveall|tekst-test)[^\\/]*[\\/]/i.test(f);
}

function addRecent(list, file, { tmpDirs = [], max = MAX, platform = process.platform } = {}) {
  const current = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  if (!file || isTempPath(file, tmpDirs, platform)) return current.slice(0, max);
  const f = P(platform).resolve(file);
  return [f, ...current.filter(x => key(x, platform) !== key(f, platform))].slice(0, max);
}

function removeRecent(list, file, platform = process.platform) {
  const f = key(P(platform).resolve(file), platform);
  return (Array.isArray(list) ? list : []).filter(x => key(x, platform) !== f);
}

// Entries whose file still exists (the menu only shows those).
function existingRecent(list, exists) {
  return (Array.isArray(list) ? list : []).filter(f => exists(f));
}

module.exports = { MAX, isTempPath, addRecent, removeRecent, existingRecent };
