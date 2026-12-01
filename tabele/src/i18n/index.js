'use strict';
// Node side of i18n (main process + core). Loads every src/i18n/<code>.json; English is the fallback.
// Adding a language = adding <code>.json with the same keys (its "language.name" is shown in Settings).
const fs = require('fs');
const path = require('path');
const { createT } = require('./t');

const FALLBACK = 'en';
const dicts = {};
for (const f of fs.readdirSync(__dirname)) {
  const m = /^([a-z]{2,3}(?:-[A-Za-z]+)?)\.json$/.exec(f);
  if (m) dicts[m[1]] = JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
}

let current = FALLBACK;
let t = createT(dicts[FALLBACK], null, FALLBACK);

function languages() {
  return Object.keys(dicts).sort().map(code => ({ code, name: dicts[code]['language.name'] || code }));
}

function setLanguage(code) {
  if (!dicts[code]) code = FALLBACK;
  current = code;
  t = createT(dicts[code], dicts[FALLBACK], code);
  return code;
}

/** First-run default: Bosnian for bs/hr/sr system locales, otherwise English. */
function defaultLanguage(locales) {
  const list = (Array.isArray(locales) ? locales : [locales]).filter(Boolean);
  return list.length && /^(bs|hr|sr)([-_]|$)/i.test(String(list[0])) ? 'bs' : FALLBACK;
}

/** What the renderer needs to build its own t(): see src/i18n/t.js. */
function payload() {
  return { lang: current, strings: dicts[current], fallback: dicts[FALLBACK] };
}

module.exports = {
  FALLBACK,
  dicts,
  languages,
  setLanguage,
  defaultLanguage,
  payload,
  language: () => current,
  t: (key, vars) => t(key, vars),
  tEn: createT(dicts[FALLBACK], null, FALLBACK),
};
