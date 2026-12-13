'use strict';
// Persistent app settings: <userData>/settings.json, e.g.
// { "language": "bs", "spelling": true, "diagnostics": { "asked": true, "enabled": false, "installId": null },
//   "updates": { "auto": true, "skipped": null, "prompted": null }, "ai": { "enabled": false, "installId": null }, "paper": "a4", "sceneNumbers": false, "navigator": true, "recent": [...] }.
// Add new settings to DEFAULTS and validate them in sanitize().
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const i18n = require('../i18n');
const { defaultPaper } = require('./paper');
const schema = require('./settings-schema');

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function systemLocales() {
  let locales = [];
  try { locales = app.getPreferredSystemLanguages(); } catch (e) { /* older Electron */ }
  try { const region = app.getSystemLocale(); if (region) locales = [region, ...locales]; } catch (e) { /* not available */ }
  if (!locales.length) locales = [app.getLocale()];
  return locales;
}

function defaults() {
  let langs = [];
  try { langs = app.getPreferredSystemLanguages(); } catch (e) { /* older Electron */ }
  if (!langs.length) langs = [app.getLocale()];
  return { ...schema.BASE, recent: [], language: i18n.defaultLanguageFor(langs), paper: defaultPaper(systemLocales()) };
}

function sanitize(s) {
  return schema.sanitize(s, defaults());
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

module.exports = { load, update, file, defaultPaper };
