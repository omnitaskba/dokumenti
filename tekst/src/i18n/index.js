'use strict';
// Tiny i18n helper shared by the main process and the (bundled) renderer.
// Flat keys, `{var}` placeholders, English fallback for missing keys.
const en = require('./en.json');
const bs = require('./bs.json');

const DICTIONARIES = { en, bs };
// Shown in Settings in their own language, so they are not translated.
const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'bs', name: 'Bosanski' },
];

let current = 'en';

function normalizeLanguage(code) {
  return Object.prototype.hasOwnProperty.call(DICTIONARIES, code) ? code : 'en';
}

function setLanguage(code) {
  current = normalizeLanguage(code);
  return current;
}

function getLanguage() {
  return current;
}

function translate(lang, key, vars) {
  const dict = DICTIONARIES[normalizeLanguage(lang)];
  let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : en[key];
  if (s == null) s = key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, name) => (vars[name] != null ? String(vars[name]) : m));
  return s;
}

function t(key, vars) {
  return translate(current, key, vars);
}

// Default for first run: Bosnian for bs/hr/sr system locales, English otherwise.
function defaultLanguageFor(locales) {
  const list = (Array.isArray(locales) ? locales : [locales]).filter(Boolean);
  const first = String(list[0] || '').toLowerCase();
  return /^(bs|hr|sr)\b/.test(first) || /^(bs|hr|sr)[-_]/.test(first) ? 'bs' : 'en';
}

// All keys with a given prefix, prefix stripped: used to hand SuperDoc its UI strings.
function withPrefix(prefix, lang = current) {
  const out = {};
  for (const key of Object.keys(en)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = translate(lang, key);
  }
  return out;
}

module.exports = { t, translate, setLanguage, getLanguage, normalizeLanguage, defaultLanguageFor, withPrefix, LANGUAGES, DICTIONARIES };
