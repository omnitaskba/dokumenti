'use strict';
// Dokumenti support: the dokumenti-server base URL, one JSON request with a timeout, and the allow-list for links
// opened in the default browser. Plain Node (no Electron), shared; copied into each app's src/main/generated/.
// Contract: dokumenti/server/API.md.

const DEFAULT_BASE = 'https://dokumenti.omnitask.ba';
const REPO_NEW_ISSUE = 'https://github.com/omnitaskba/dokumenti/issues/new';
// Release pages and assets (the updater; API.md §4): everything the server hands out starts with these.
const RELEASES_PREFIX = 'https://github.com/omnitaskba/dokumenti/releases/';
const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/omnitaskba/dokumenti/releases/download/';

// DOKUMENTI_SERVER (e.g. http://127.0.0.1:8123) points the apps at a local stub in tests.
function serverBase(env = process.env) {
  const v = String(env.DOKUMENTI_SERVER || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+$/.test(v) ? v : DEFAULT_BASE;
}

// Test and smoke runs never reach the network unless DOKUMENTI_SERVER points them at a stub.
function networkAllowed({ testMode = false, env = process.env } = {}) {
  return !testMode || !!String(env.DOKUMENTI_SERVER || '').trim();
}

function privacyUrl(lang, env = process.env) {
  return `${serverBase(env)}/privacy?lang=${lang === 'bs' ? 'bs' : 'en'}`;
}

// -> { status, json } or { status: 0, networkError } (timeout, refused, DNS, …). Never throws.
async function request(method, url, body, { timeoutMs = 15000, fetchImpl = globalThis.fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      redirect: 'error',
    });
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    return { status: res.status, json };
  } catch (e) {
    return { status: 0, json: null, networkError: ctrl.signal.aborted ? 'timeout' : String(e && (e.cause && e.cause.code || e.name) || 'error') };
  } finally {
    clearTimeout(timer);
  }
}

// Links the apps may open in the default browser: GitHub (issues), and the privacy page of the configured server.
function isAllowedExternal(url, env = process.env) {
  let u;
  try { u = new URL(String(url)); } catch (e) { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:' && u.hostname === 'github.com' && !u.port) return u.pathname.startsWith('/');
  let base;
  try { base = new URL(serverBase(env)); } catch (e) { return false; }
  return u.origin === base.origin && u.pathname === '/privacy';
}

// The updater's links: kind 'page' -> RELEASES_PREFIX, 'download' -> RELEASE_DOWNLOAD_PREFIX (plain https github.com, no
// credentials, port, '..' segments or encoded slashes). Such URLs also pass isAllowedExternal().
function isReleaseUrl(url, kind = 'download') {
  if (typeof url !== 'string' || url.length > 2000) return false;
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port || u.username || u.password) return false;
  if (/%2f|%5c|\\/i.test(url) || u.href !== url && u.href !== url + '/') return false; // nothing that normalises to another path
  const prefix = kind === 'page' ? RELEASES_PREFIX : RELEASE_DOWNLOAD_PREFIX;
  return u.href.startsWith(prefix) && u.href.length > prefix.length;
}

module.exports = { DEFAULT_BASE, REPO_NEW_ISSUE, RELEASES_PREFIX, RELEASE_DOWNLOAD_PREFIX, serverBase, networkAllowed, privacyUrl, request, isAllowedExternal, isReleaseUrl };
