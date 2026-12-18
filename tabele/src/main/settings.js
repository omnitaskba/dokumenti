'use strict';
// Persistent app settings: <userData>/settings.json, e.g. { "language": "bs" }.
// "diagnostics": { "asked": true, "enabled": false, "installId": null } is the shared support module's opt-in;
// "updates": { "auto": true, "skipped": null, "prompted": null, "counted": { "first": false, "day": null } } the shared
// updater's state.
// "bookmarks": { "<path>": "<base64>" } only in a Mac App Store copy: the security-scoped bookmarks of Open Recent
// entries (../dokumenti-ui/mas/mas-files.js); pages never see it (forPage). In a Mac App Store copy <userData> is inside
// the app's container (~/Library/Containers/app.omnitask.Tabele/Data/Library/Application Support/Tabele), apart from
// the direct-download copy's ~/Library/Application Support/Tabele.
// SCHEMA lists every setting with its default and validator; add new settings there.
const fs = require('fs');
const path = require('path');
const i18n = require('../i18n');
const quickbar = require('../core/quickbar');
const recent = require('../core/recent');
const { sanitizeState: sanitizeDiagnostics } = require('./generated/diagnostics-core');
const { sanitizeState: sanitizeUpdates } = require('./generated/update-core');
const masFiles = require('./generated/mas-files');

const SCHEMA = {
  language: {
    default: ({ locales }) => i18n.defaultLanguage(locales),
    valid: v => i18n.languages().some(l => l.code === v),
  },
  // show the quick options bar above the selection
  quickBar: {
    default: () => true,
    valid: v => typeof v === 'boolean',
  },
  // currency of the Currency number format: 'auto' (KM for Bosnian, otherwise €), 'BAM', 'EUR', 'USD'
  currency: {
    default: () => 'auto',
    valid: v => ['auto', 'BAM', 'EUR', 'USD'].includes(v),
  },
  // how often each quick-bar candidate command was used, from any entry point: {cmd: count}
  commandUsage: {
    default: () => ({}),
    valid: v => quickbar.validUsage(v),
  },
  // File > Open Recent: newest first, at most 10 (src/core/recent.js)
  recentFiles: {
    default: () => [],
    valid: v => recent.valid(v),
  },
  // Mac App Store copies only (mas: absent from every other copy's settings.json): { path: security-scoped bookmark }
  // for Open Recent entries (main.js rememberRecent)
  bookmarks: {
    mas: true,
    default: () => ({}),
    valid: v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= recent.MAX &&
      Object.entries(v).every(([f, b]) => typeof f === 'string' && f.length < 4096 && masFiles.isBookmark(b)),
  },
  // opt-in diagnostics (shared support module, src/main/generated/diagnostics-core.js): default off, asked once
  diagnostics: {
    default: () => sanitizeDiagnostics(null),
    valid: v => JSON.stringify(sanitizeDiagnostics(v)) === JSON.stringify(v),
  },
  // in-app updater (shared, src/main/generated/update-core.js): check automatically (default on), skipped version,
  // last automatic prompt, anonymous counting state. A stored value that is not exactly sanitised (e.g. written before
  // `counted` existed) is repaired field by field on load, so the user's choices survive.
  updates: {
    default: () => sanitizeUpdates(null),
    valid: v => JSON.stringify(sanitizeUpdates(v)) === JSON.stringify(v),
    repair: v => sanitizeUpdates(v),
  },
};

const SAVE_DELAY = 1000; // debounced writes (usage counts)
let saveTimer = null;

let file = null;
let values = {};
let masMode = false; // a Mac App Store copy: the `mas: true` settings exist

// env: { locales, mas } (mas defaults to whether this is a Mac App Store copy; tests pass it)
function load(userDataDir, env = {}) {
  file = path.join(userDataDir, 'settings.json');
  masMode = env.mas === undefined ? masFiles.isMas() : env.mas === true;
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { stored = {}; }
  values = {};
  let changed = false;
  for (const [key, def] of Object.entries(SCHEMA)) {
    if (def.mas && !masMode) continue;
    if (key in stored && def.valid(stored[key])) values[key] = stored[key];
    else { values[key] = key in stored && def.repair ? def.repair(stored[key]) : def.default(env); changed = true; }
  }
  // keep unknown keys (written by newer versions) untouched
  for (const [k, v] of Object.entries(stored)) if (!(k in SCHEMA)) values[k] = v;
  if (changed) save();
  return values;
}

function save() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(values, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn('[tabele] could not write settings', e.message);
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY);
  if (saveTimer.unref) saveTimer.unref();
}

/** Writes a pending debounced change now (call before quitting). */
function flush() { if (saveTimer) save(); }

function get(key) { return values[key]; }
function all() { return Object.assign({}, values); }
/** What a page (document or Settings window) sees: everything but the security-scoped bookmarks. */
function forPage() { const { bookmarks: _b, ...rest } = values; return rest; }
/** Keys a page may change through 'settings:set' (never the bookmarks, which only the main process writes). */
const pageMaySet = key => key !== 'bookmarks';

/** Returns true when the value changed. Throws on unknown keys / invalid values.
 *  `debounce`: write settings.json after SAVE_DELAY instead of immediately. */
function set(key, value, { debounce = false } = {}) {
  const def = SCHEMA[key];
  if (!def || (def.mas && !masMode)) throw new Error('Unknown setting ' + key);
  if (!def.valid(value)) throw new Error(`Invalid value for ${key}`);
  if (values[key] === value) return false;
  values[key] = value;
  if (debounce) scheduleSave(); else save();
  return true;
}

/** Counts one use of a quick-bar candidate command (debounced write). Returns the new counts or null. */
function bumpUsage(cmd) {
  if (!quickbar.isCandidate(cmd)) return null;
  const usage = Object.assign({}, values.commandUsage);
  usage[cmd] = (usage[cmd] || 0) + 1;
  set('commandUsage', usage, { debounce: true });
  return usage;
}

module.exports = { SCHEMA, load, get, set, all, forPage, pageMaySet, bumpUsage, flush, filePath: () => file };
