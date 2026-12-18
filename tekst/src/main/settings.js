'use strict';
// Persistent app settings: <userData>/settings.json, e.g.
// { "language": "bs", "spelling": true, "recent": ["/path/a.docx", …],
//   "diagnostics": { "asked": true, "enabled": false, "installId": null },  (the shared support module's opt-in)
//   "updates": { "auto": true, "skipped": null, "prompted": null,          (the shared updater's state, incl. the
//                "counted": { "first": false, "day": null } } }            anonymous counting state)
// "bookmarks": { "<path>": "<base64>" } only in a Mac App Store copy: the security-scoped bookmarks of Open Recent
// entries (../dokumenti-ui/mas/mas-files.js); pages never see or set it (forPage, forPagePatch). In a Mac App Store
// copy <userData> is inside the app's container (~/Library/Containers/app.omnitask.Tekst/Data/Library/Application
// Support/Tekst), apart from the direct-download copy's.
// Add new settings to DEFAULTS and validate them in sanitize().
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const i18n = require('../i18n');
const { sanitizeState: sanitizeDiagnostics } = require('./generated/diagnostics-core');
const { sanitizeState: sanitizeUpdates } = require('./generated/update-core');
const masFiles = require('./generated/mas-files');
const recentLib = require('./recent');

// a Mac App Store copy: the `bookmarks` setting exists (tests switch it with setMas)
let masMode = masFiles.isMas();

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function defaults() {
  let locales = [];
  try { locales = app.getPreferredSystemLanguages(); } catch (e) { /* older Electron */ }
  if (!locales.length) locales = [app.getLocale()];
  return { language: i18n.defaultLanguageFor(locales), spelling: true, recent: [], diagnostics: sanitizeDiagnostics(null), updates: sanitizeUpdates(null) };
}

function sanitize(s) {
  const d = defaults();
  const out = {
    language: s && typeof s.language === 'string' ? i18n.normalizeLanguage(s.language) : d.language,
    spelling: s && typeof s.spelling === 'boolean' ? s.spelling : d.spelling,
    recent: s && Array.isArray(s.recent) ? s.recent.filter(f => typeof f === 'string').slice(0, 10) : d.recent,
    diagnostics: sanitizeDiagnostics(s && s.diagnostics),
    updates: sanitizeUpdates(s && s.updates),
  };
  // Mac App Store copies only: one well-formed bookmark per Open Recent entry, anything else dropped
  if (masMode) out.bookmarks = masFiles.sanitize(s && s.bookmarks, out.recent.slice(0, recentLib.MAX));
  return out;
}

let cache = null;

function load() {
  if (cache) return cache;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (e) { raw = null; }
  cache = sanitize(raw);
  return cache;
}

function update(patch) {
  cache = sanitize({ ...load(), ...patch });
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(cache, null, 2) + '\n');
  return cache;
}

/** What a page (a document window, its Settings panel) sees: everything but the security-scoped bookmarks. */
function forPage(s = load()) { const { bookmarks: _b, ...rest } = s; return rest; }
/** A settings change a page asked for ('settings:set'): never the bookmarks, which only the main process writes. */
function forPagePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return {};
  const { bookmarks: _b, ...rest } = patch;
  return rest;
}
/** Tests only: switch the Mac App Store mode and drop the cache. */
function setMas(on) { masMode = on === true; cache = null; }

module.exports = { load, update, file, forPage, forPagePatch, setMas };
