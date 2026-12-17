'use strict';
// Persistent app settings: <userData>/settings.json, e.g.
// { "language": "bs", "nameColumn": 420, "diagnostics": { "asked": true, "enabled": false, "installId": null },
//   "updates": { "auto": true, "skipped": null, "prompted": null }, "recent": [...], "bookmarks": {} }
// (bookmarks: Mac App Store copies only, see bookmarks.js).
// Add new settings to BASE and validate them in settings-schema.js sanitize().
// In a Mac App Store copy (App Sandbox) <userData> is inside the app's container
// (~/Library/Containers/<bundle id>/Data/Library/Application Support/XML Prikaz), so it never sees the settings of a
// direct-download copy (~/Library/Application Support/XML Prikaz) and the other way round.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const i18n = require('../i18n');
const schema = require('./settings-schema');

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function defaults() {
  let langs = [];
  try { langs = app.getPreferredSystemLanguages(); } catch (e) { /* older Electron */ }
  if (!langs.length) langs = [app.getLocale()];
  return { ...schema.BASE, recent: [], language: i18n.defaultLanguageFor(langs) };
}

let cache = null;

function load() {
  if (cache) return cache;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (e) { raw = null; }
  cache = schema.sanitize(raw, defaults());
  return cache;
}

function update(patch) {
  cache = schema.sanitize({ ...load(), ...patch }, defaults());
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(cache, null, 2) + '\n');
  return cache;
}

module.exports = { load, update, file };
