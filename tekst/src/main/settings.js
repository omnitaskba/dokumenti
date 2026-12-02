'use strict';
// Persistent app settings: <userData>/settings.json, e.g.
// { "language": "bs", "spelling": true, "recent": ["/path/a.docx", …],
//   "diagnostics": { "asked": true, "enabled": false, "installId": null },  (the shared support module's opt-in)
//   "updates": { "auto": true, "skipped": null, "prompted": null,          (the shared updater's state, incl. the
//                "counted": { "first": false, "day": null } } }            anonymous counting state)
// Add new settings to DEFAULTS and validate them in sanitize().
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const i18n = require('../i18n');
const { sanitizeState: sanitizeDiagnostics } = require('./generated/diagnostics-core');
const { sanitizeState: sanitizeUpdates } = require('./generated/update-core');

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
  return {
    language: s && typeof s.language === 'string' ? i18n.normalizeLanguage(s.language) : d.language,
    spelling: s && typeof s.spelling === 'boolean' ? s.spelling : d.spelling,
    recent: s && Array.isArray(s.recent) ? s.recent.filter(f => typeof f === 'string').slice(0, 10) : d.recent,
    diagnostics: sanitizeDiagnostics(s && s.diagnostics),
    updates: sanitizeUpdates(s && s.updates),
  };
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

module.exports = { load, update, file };
