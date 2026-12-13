'use strict';
// Dokumenti "Report a problem / request a feature": validation, the request body for POST /api/feedback, the
// outcome of an answer, and the pre-filled GitHub "new issue" URL used when the server cannot be reached.
// Plain Node (no Electron), shared; copied into each app's src/main/generated/. Contract: dokumenti/server/API.md.
const { REPO_NEW_ISSUE } = require('./support-server');

const APPS = ['tabele', 'tekst', 'prezentacije', 'skripta', 'xmlviewer'];
const TYPES = ['problem', 'request'];
const LIMITS = { title: [3, 120], description: [10, 5000], appVersion: 40, os: 80 };
const FALLBACK_MAX = 6000; // characters of the whole pre-filled URL (browsers and GitHub cope with this)

const cp = s => [...String(s)]; // lengths are counted in Unicode code points
const cpLen = s => cp(s).length;
const cut = (s, n) => cp(s).slice(0, n).join('');
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

// What the server does before counting: title = control characters to spaces, whitespace collapsed, trimmed;
// description = trimmed with line breaks kept.
function normTitle(s) { return String(s == null ? '' : s).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim(); }
function normDescription(s) {
  // eslint-disable-next-line no-control-regex
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
}

// -> { ok, errors: { title?: {code, min|max}, description?: … , type?: {code} } }
function validate({ type, title, description } = {}) {
  const errors = {};
  if (!TYPES.includes(type)) errors.type = { code: 'type' };
  const tl = cpLen(normTitle(title));
  if (tl < LIMITS.title[0]) errors.title = { code: 'short', min: LIMITS.title[0] };
  else if (tl > LIMITS.title[1]) errors.title = { code: 'long', max: LIMITS.title[1] };
  const dl = cpLen(normDescription(description));
  if (dl < LIMITS.description[0]) errors.description = { code: 'short', min: LIMITS.description[0] };
  else if (dl > LIMITS.description[1]) errors.description = { code: 'long', max: LIMITS.description[1] };
  return { ok: !Object.keys(errors).length, errors };
}

function buildPayload({ app, type, title, description, appVersion = '', os = '', locale = 'en' }) {
  if (!APPS.includes(app)) throw new Error('unknown app ' + app);
  return {
    app,
    type,
    title: normTitle(title),
    description: normDescription(description),
    appVersion: cut(String(appVersion || ''), LIMITS.appVersion),
    os: cut(String(os || ''), LIMITS.os),
    locale: locale === 'bs' ? 'bs' : 'en',
    website: '', // honeypot: always empty
  };
}

// The answer of POST /api/feedback -> { kind: 'ok', number, url } | { kind: 'invalid', field } | { kind: 'rate_limited' }
// | { kind: 'too_large' } | { kind: 'unavailable' } (network, timeout, 5xx/502: offer the browser fallback).
function outcome({ status, json }) {
  const j = json && typeof json === 'object' ? json : {};
  if (status === 200 && j.ok === true) {
    const url = typeof j.url === 'string' && /^https:\/\/github\.com\//.test(j.url) ? j.url : null;
    return { kind: 'ok', number: Number.isInteger(j.number) ? j.number : null, url };
  }
  if (status === 400) return { kind: 'invalid', field: typeof j.field === 'string' ? j.field : null };
  if (status === 413) return { kind: 'too_large' };
  if (status === 429) return { kind: 'rate_limited' };
  return { kind: 'unavailable' };
}

function issueBody(description, p, shortened) {
  return description + (shortened ? '\n\n[…shortened]' : '') +
    `\n\n---\nApp: ${p.appName || p.app} ${p.appVersion || ''}`.trimEnd() + `\nOS: ${p.os || '-'}\nLanguage: ${p.locale}\n(Sent from the app's browser fallback.)`;
}

// Pre-filled https://github.com/omnitaskba/dokumenti/issues/new?title=…&body=…&labels=<type>,<app>, at most
// FALLBACK_MAX characters: the description is shortened (by code points) when needed.
function fallbackUrl(p, { max = FALLBACK_MAX } = {}) {
  const title = `[${p.appName || p.app}] ${normTitle(p.title)}`;
  const desc = cp(normDescription(p.description));
  const labels = [p.type, p.app].map(encodeURIComponent).join(',');
  const make = (n, shortened) => `${REPO_NEW_ISSUE}?title=${encodeURIComponent(cut(title, 200))}` +
    `&body=${encodeURIComponent(issueBody(desc.slice(0, n).join(''), p, shortened))}&labels=${labels}`;
  let url = make(desc.length, false);
  if (url.length <= max) return url;
  let lo = 0, hi = desc.length; // longest prefix that fits
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (make(mid, true).length <= max) lo = mid; else hi = mid - 1;
  }
  url = make(lo, true);
  return url.length <= max ? url : url.slice(0, max); // only if even the footer alone is too long
}

// "macOS 15.1", "Windows 11 (build 22631)", "Linux 6.8.0" from process.platform, process.getSystemVersion() and os.release()
function osDescription(platform, systemVersion, release) {
  const v = String(systemVersion || release || '').trim();
  if (platform === 'darwin') return cut(`macOS ${v}`.trim(), LIMITS.os);
  if (platform === 'win32') {
    const build = Number((/^10\.0\.(\d+)/.exec(String(release || systemVersion || '')) || [])[1]);
    if (build) return `Windows ${build >= 22000 ? 11 : 10} (build ${build})`;
    return cut(`Windows ${v}`.trim(), LIMITS.os);
  }
  return cut(`${platform === 'linux' ? 'Linux' : platform} ${v}`.trim(), LIMITS.os);
}

module.exports = { APPS, TYPES, LIMITS, FALLBACK_MAX, cpLen, normTitle, normDescription, validate, buildPayload, outcome, fallbackUrl, osDescription };
