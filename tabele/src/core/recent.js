'use strict';
// "Open Recent" list (settings.json `recentFiles`): newest first, at most 10, no duplicates, never temporary or
// smoke-test files.
const path = require('path');

const MAX = 10;

/** True for files that should not be remembered (temp dirs, smoke runs, hidden save temp files). */
function isTransient(file, { tmpDirs = [] } = {}) {
  if (!file || typeof file !== 'string' || !path.isAbsolute(file)) return true;
  const base = path.basename(file);
  if (base.startsWith('.') || /tabele-(smoke|test)/i.test(file)) return true;
  const norm = p => p.replace(/^\/private(?=\/)/, '').replace(/\/+$/, '') + '/';
  const f = norm(path.dirname(file));
  return tmpDirs.filter(Boolean).some(d => f.startsWith(norm(d)));
}

function add(list, file, opts = {}) {
  const cur = Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  if (isTransient(file, opts)) return cur.slice(0, MAX);
  return [file, ...cur.filter(x => x !== file)].slice(0, MAX);
}

function valid(v) {
  return Array.isArray(v) && v.length <= MAX && v.every(x => typeof x === 'string' && x.length < 4096);
}

module.exports = { MAX, isTransient, add, valid };
