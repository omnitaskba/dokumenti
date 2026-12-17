'use strict';
// Dokumenti in-app updater, the pure parts (plain Node, no Electron; shared, copied into each app's src/main/generated/
// by its scripts/sync-ui.js): the server answer (dokumenti/server/API.md §4) parsed and validated, URL rules, semver
// comparison, the check schedule, the prompt policy (skipped version, once per version per day), the settings state,
// the macOS signature check, the state machine of the update window, the save-before-restart sequence, and window
// placement (also used by support-main.js), whether an attempted Windows install happened (installOutcome), and whether
// this copy came from the Microsoft Store or the Mac App Store (isStoreCopy, storeKind). Unit-tested by update/test.js.
// support-server.js sits next to this file in the apps' generated/ folders, and in ../support/ in dokumenti-ui
const server = (() => { try { return require('./support-server'); } catch (e) { return require('../support/support-server'); } })();

const APPS = ['tabele', 'tekst', 'prezentacije', 'skripta', 'xmlviewer'];
const FIRST_CHECK_MS = 20 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const PROMPT_AGAIN_MS = 24 * 60 * 60 * 1000;
const NOTES_MAX = 4000;
const PENDING_MAX_MS = 7 * 24 * 60 * 60 * 1000; // an attempted install older than this is forgotten
const SEMVER_RE = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// ---------------------------------------------------------------- store copies (Microsoft Store, Mac App Store)

// Which store this copy came from: 'microsoft' in an MSIX/AppX package from the Microsoft Store, where Electron sets
// process.windowsStore = true (Windows only); 'mac' in a Mac App Store build, where Electron's MAS variant sets
// process.mas = true (macOS only; undefined in the Developer ID app, the DMG / update ZIP, `npm start`); else null
// (the setup.exe install, the portable zip, the direct-download Mac app). `proc` is injectable for tests.
function storeKind(proc = process) {
  if (!proc) return null;
  if (proc.platform === 'win32' && proc.windowsStore === true) return 'microsoft';
  if (proc.platform === 'darwin' && proc.mas === true) return 'mac';
  return null;
}

// True in a copy from either store. The store delivers its updates, so such a copy has no in-app updater at all
// (update-main.js: no checks, no count flags, no update window, no "not installed" message, no installer cleanup; Help
// tab and Settings without the updater's items) and About names the store as the install source (about-main.js, by
// storeKind). The one place this is decided.
function isStoreCopy(proc = process) {
  return storeKind(proc) !== null;
}

// ---------------------------------------------------------------- versions

function parseSemver(v) {
  const m = SEMVER_RE.exec(String(v == null ? '' : v));
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
}

// -1 / 0 / 1 by semver precedence (build metadata ignored); null when either is not a version
function compareSemver(a, b) {
  const x = parseSemver(a), y = parseSemver(b);
  if (!x || !y) return null;
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { if (+p !== +q) return +p < +q ? -1 : 1; continue; }
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

// ---------------------------------------------------------------- URLs

// The check request: only app, version, platform and arch (API.md §4), the UI language `lang` ('en' | 'bs', for the
// language of the release notes; left out when not given), plus, at most once each, the anonymous count flags
// `first=1` (this copy has never been counted) and `daily=1` (first check of this UTC day) from countFlags(); nothing
// else is sent: no install id, nothing that tells one copy from another.
function checkUrl({ app, version, platform, arch, count, lang }, env = process.env) {
  if (!APPS.includes(app)) throw new Error('unknown app ' + app);
  if (!parseSemver(version)) throw new Error('not a version: ' + version);
  const q = new URLSearchParams({ version: String(version), platform: platform === 'win32' ? 'win32' : 'darwin', arch: arch === 'x64' ? 'x64' : 'arm64' });
  if (count && count.first === true) q.append('first', '1');
  if (count && count.daily === true) q.append('daily', '1');
  if (lang != null) q.append('lang', lang === 'bs' ? 'bs' : 'en');
  return `${server.serverBase(env)}/api/updates/${app}?${q}`;
}

// The Squirrel feed must be the configured server's own endpoint 5 for this app (never a URL from elsewhere).
function isAllowedFeed(url, app, env = process.env) {
  let u, base;
  try { u = new URL(String(url)); base = new URL(server.serverBase(env)); } catch (e) { return false; }
  if (u.username || u.password || u.origin !== base.origin) return false;
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) return false;
  return u.pathname === `/api/updates/${app}/squirrel`;
}

// ---------------------------------------------------------------- the server answer

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
function cleanNotes(s) {
  if (typeof s !== 'string') return '';
  const t = s.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
  const cps = [...t];
  return cps.length > NOTES_MAX ? cps.slice(0, NOTES_MAX - 1).join('') + '…' : t;
}

// -> { ok: true, update: false, latest } | { ok: true, update: true, latest, notes, published, page, download, auto }
//    | { ok: false, reason: 'network' | 'rate_limited' | 'server' | 'invalid' }.
// `r` is support-server.request()'s { status, json }. Anything malformed is 'invalid' (ignored by the caller); URLs
// outside the release prefixes are dropped (null) rather than trusted; an update that is not newer than `current` is no
// update.
function parseResponse(r, { app, current, platform }, env = process.env) {
  if (!r || typeof r !== 'object') return { ok: false, reason: 'invalid' };
  if (r.status === 0) return { ok: false, reason: 'network' };
  if (r.status === 429) return { ok: false, reason: 'rate_limited' };
  if (r.status >= 500) return { ok: false, reason: 'server' };
  const j = r.json;
  if (r.status !== 200 || !j || typeof j !== 'object' || Array.isArray(j) || j.ok !== true || typeof j.update !== 'boolean') return { ok: false, reason: 'invalid' };
  const latest = typeof j.latest === 'string' && parseSemver(j.latest) ? j.latest : null;
  if (!j.update) return { ok: true, update: false, latest };
  if (!latest || compareSemver(latest, current) === null) return { ok: false, reason: 'invalid' };
  if (compareSemver(latest, current) !== 1) return { ok: true, update: false, latest };
  const page = server.isReleaseUrl(j.page, 'page') ? String(j.page) : null;
  const download = server.isReleaseUrl(j.download, 'download') ? String(j.download) : null;
  let auto = null;
  const a = j.auto;
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    if (a.kind === 'squirrel-mac' && platform === 'darwin' && isAllowedFeed(a.feed, app, env)) auto = { kind: 'squirrel-mac', feed: String(a.feed) };
    else if (a.kind === 'installer' && platform === 'win32' && server.isReleaseUrl(a.url, 'download') && /\.exe$/i.test(new URL(a.url).pathname)) {
      auto = {
        kind: 'installer', url: String(a.url),
        sha256: typeof a.sha256 === 'string' && /^[0-9a-f]{64}$/.test(a.sha256) ? a.sha256 : null,
        size: Number.isSafeInteger(a.size) && a.size > 0 ? a.size : null,
      };
    }
  }
  const published = typeof j.published === 'string' && Number.isFinite(Date.parse(j.published)) ? j.published : null;
  if (!download && !page && !auto) return { ok: false, reason: 'invalid' }; // nothing the user could do with it
  return { ok: true, update: true, latest, notes: cleanNotes(j.notes), published, page, download, auto };
}

// ---------------------------------------------------------------- settings state

// settings.json "updates": { auto: boolean (check automatically, default on), skipped: version | null,
// prompted: { version, at } | null (last automatic prompt), counted: { first: boolean, day: 'YYYY-MM-DD' | null }
// (anonymous counting: was this copy counted as a new install, the last UTC day it was counted as active),
// pending: { from, to, at } (only present after the Windows installer for version `to` was started from version
// `from` at `at`; read and removed on the next start, see installOutcome) }
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function isDay(d) {
  if (typeof d !== 'string' || !DAY_RE.test(d)) return false;
  const t = Date.parse(d + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}
function sanitizeCounted(c) {
  const o = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  return { first: o.first === true, day: isDay(o.day) ? o.day : null };
}
function sanitizePending(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  if (typeof p.from !== 'string' || !parseSemver(p.from) || typeof p.to !== 'string' || !parseSemver(p.to)) return null;
  if (!Number.isFinite(p.at) || p.at <= 0) return null;
  return { from: p.from, to: p.to, at: p.at };
}
function sanitizeState(s) {
  const o = s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  const p = o.prompted && typeof o.prompted === 'object' ? o.prompted : null;
  const pending = sanitizePending(o.pending);
  return {
    auto: typeof o.auto === 'boolean' ? o.auto : true,
    skipped: typeof o.skipped === 'string' && parseSemver(o.skipped) ? o.skipped : null,
    prompted: p && typeof p.version === 'string' && parseSemver(p.version) && Number.isFinite(p.at) && p.at > 0 ? { version: p.version, at: p.at } : null,
    counted: sanitizeCounted(o.counted),
    ...(pending ? { pending } : {}), // only while an attempted install is unconfirmed (keeps the usual shape otherwise)
  };
}

// ---------------------------------------------------------------- after an attempted install (Windows)

// On the start after the installer was started (state.pending), running `current`:
//   'none'      nothing was attempted
//   'installed' current is the version installed (or newer): it worked
//   'failed'    still exactly the version the install started from, within PENDING_MAX_MS: tell the user, offer to retry
//   'clear'     anything else (another version, an old or odd record): forget it silently
// Every result but 'none' means: clear `pending` now, so the message is shown at most once.
function installOutcome(state, current, now) {
  const p = sanitizeState(state).pending;
  if (!p) return 'none';
  const c = compareSemver(current, p.to);
  if (c === null) return 'clear';
  if (c >= 0) return 'installed';
  if (current !== p.from) return 'clear';
  if (!Number.isFinite(now) || now < p.at || now - p.at > PENDING_MAX_MS) return 'clear';
  return 'failed';
}

// ---------------------------------------------------------------- anonymous counting

// The UTC date of `now` (ms) as 'YYYY-MM-DD'; null for a clock that makes no sense.
function utcDay(now) {
  const d = new Date(now);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

// Which count flags a check sent at `now` carries: `first` until one check with it succeeded, `daily` on the first
// successful check of each UTC day. -> { first, daily } (both booleans; for checkUrl's `count`)
function countFlags(state, now) {
  const c = sanitizeState(state).counted;
  const today = utcDay(now);
  return { first: !c.first, daily: !!today && c.day !== today };
}

// The `counted` state after a check sent at `now` got a valid answer (update or not). A failed check keeps the old
// state, so its flags are sent again next time.
function countedAfter(state, now) {
  const c = sanitizeState(state).counted;
  return { first: true, day: utcDay(now) || c.day };
}

// Automatic checks only: not for a skipped version, and at most once per version per day. A manual check always shows.
function shouldPrompt(state, latest, now) {
  const s = sanitizeState(state);
  if (s.skipped && s.skipped === latest) return false;
  if (s.prompted && s.prompted.version === latest && now - s.prompted.at < PROMPT_AGAIN_MS && now >= s.prompted.at) return false;
  return true;
}

// ---------------------------------------------------------------- schedule

// First check FIRST_CHECK_MS after start(), then every CHECK_EVERY_MS. `enabled()` is read at each tick (the Settings
// switch), `check()` may be async; timers are injected for tests. stop() cancels.
function createScheduler({ check, enabled, setTimer = setTimeout, clearTimer = clearTimeout, first = FIRST_CHECK_MS, every = CHECK_EVERY_MS }) {
  let timer = null, running = false, stopped = true;
  const arm = ms => {
    timer = setTimer(tick, ms);
    if (timer && timer.unref) timer.unref();
  };
  async function tick() {
    timer = null;
    if (stopped) return;
    if (enabled() && !running) {
      running = true;
      try { await check(); } catch (e) { /* the next tick tries again */ } finally { running = false; }
    }
    if (!stopped) arm(every);
  }
  return {
    start() { if (!stopped) return; stopped = false; arm(first); },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; },
    active: () => !stopped,
  };
}

// ---------------------------------------------------------------- macOS signature

// `codesign -dv --verbose=2 <App.app>` (stderr) -> 'developer-id' | 'adhoc' | 'other' | 'unsigned'.
// Squirrel.Mac checks the update against the running app's designated requirement, so only a Developer ID app updates.
function signatureKind(output, teamId) {
  const s = String(output || '');
  if (/not signed at all/i.test(s)) return 'unsigned';
  if (/Signature=adhoc/.test(s)) return 'adhoc';
  const m = /^Authority=Developer ID Application: .*\(([A-Z0-9]{10})\)\s*$/m.exec(s);
  if (m && (!teamId || m[1] === teamId) && /^TeamIdentifier=[A-Z0-9]{10}\s*$/m.test(s)) return 'developer-id';
  return 'other';
}

// ---------------------------------------------------------------- the update window

// state: { view, ... }. Views: checking | uptodate | error | available | downloading | ready | installing | deferred | failed
//   | notinstalled (the start after an attempted install found the old version still running).
// Events: { type: 'check' } | { type: 'result', res, current, canAuto } | { type: 'install' } | { type: 'progress', percent }
//   | { type: 'downloaded' } | { type: 'saving' } | { type: 'saveFailed', errors } | { type: 'failed', message }
//   | { type: 'notInstalled', current, latest }
// Unknown events or events that make no sense in a view leave the state as it is.
function transition(state, ev) {
  const st = state || { view: 'idle' };
  switch (ev && ev.type) {
    case 'check':
      return ['downloading', 'ready', 'installing'].includes(st.view) ? st : { view: 'checking' };
    case 'result': {
      const r = ev.res || {};
      if (['downloading', 'ready', 'installing'].includes(st.view)) return st;
      if (!r.ok) return { view: 'error', reason: r.reason || 'invalid' };
      if (!r.update) return { view: 'uptodate', current: ev.current, latest: r.latest || ev.current };
      return { view: 'available', current: ev.current, latest: r.latest, notes: r.notes || '', published: r.published || null,
        download: r.download || r.page || null, auto: r.auto || null, canAuto: !!ev.canAuto };
    }
    case 'install':
      return st.view === 'available' && st.canAuto ? { ...st, view: 'downloading', percent: null } : st;
    case 'progress':
      return st.view === 'downloading' ? { ...st, percent: Number.isFinite(ev.percent) ? Math.max(0, Math.min(100, Math.round(ev.percent))) : null } : st;
    case 'downloaded':
      return st.view === 'downloading' ? { ...st, view: 'ready' } : st;
    case 'saving':
      return st.view === 'ready' ? { ...st, view: 'installing' } : st;
    case 'saveFailed':
      return ['ready', 'installing'].includes(st.view) ? { ...st, view: 'deferred', errors: (ev.errors || []).slice(0, 5) } : st;
    case 'failed':
      return ['available', 'downloading', 'ready', 'installing'].includes(st.view) ? { ...st, view: 'failed', message: String(ev.message || '').slice(0, 300) } : st;
    case 'notInstalled':
      if (['downloading', 'ready', 'installing'].includes(st.view) || !parseSemver(ev.current) || !parseSemver(ev.latest)) return st;
      return { view: 'notinstalled', current: ev.current, latest: ev.latest };
    default:
      return st;
  }
}

// Buttons shown per view (ids, in order); the renderer only draws these.
function buttons(st) {
  switch (st && st.view) {
    case 'available': return [...(st.canAuto ? ['install'] : []), ...(st.download ? ['download'] : []), 'later', 'skip'];
    case 'downloading': return ['hide'];
    case 'failed': return [...(st.download ? ['download'] : []), 'close'];
    case 'checking': return ['close'];
    case 'notinstalled': return ['later', 'retry'];
    case 'ready': case 'installing': return [];
    default: return ['ok'];
  }
}

// ---------------------------------------------------------------- saving before the restart

// "Install and Restart": save every document, then make sure nothing was edited while saving. `saveAll()` resolves
// { errors: [] }; `isDirty()` (optional; boolean or a promise of one) says whether any document has unsaved changes now.
// Without isDirty: one save, as before. With it: if something is dirty again after the save, save once more; still
// dirty (or the check throws twice) -> no restart. -> { ok: true } | { ok: false, errors: [...], edited: boolean }
async function saveForRestart({ saveAll, isDirty }) {
  const save = async () => {
    let r;
    try { r = await saveAll(); } catch (e) { r = { errors: [String(e && e.message || e)] }; }
    return r && Array.isArray(r.errors) ? r.errors : ['save failed'];
  };
  const dirty = async () => { try { return !!(await isDirty()); } catch (e) { return true; } }; // unknown counts as dirty
  let errors = await save();
  if (errors.length) return { ok: false, errors, edited: false };
  if (typeof isDirty !== 'function' || !(await dirty())) return { ok: true };
  errors = await save();
  if (errors.length) return { ok: false, errors, edited: false };
  if (await dirty()) return { ok: false, errors: [], edited: true };
  return { ok: true };
}

// ---------------------------------------------------------------- window placement

// Where a small window goes: centred over `anchorBounds` (the app window it belongs to; null -> centred in the work
// area), then moved into `workArea` (the display's work area, without menu bar / taskbar) so that it is entirely on
// screen; a window larger than the work area keeps its top-left corner on screen. All { x, y, width, height } in screen
// coordinates (may be negative on multi-monitor setups). -> { x, y } (integers)
function placeWindow({ size, anchorBounds, workArea }) {
  const n = v => (Number.isFinite(v) ? v : 0);
  const rect = r => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
  const wa = rect(workArea) ? workArea : { x: 0, y: 0, width: Math.max(1, n(size && size.width)), height: Math.max(1, n(size && size.height)) };
  const w = Math.max(0, Math.round(n(size && size.width))), h = Math.max(0, Math.round(n(size && size.height)));
  const a = rect(anchorBounds) ? anchorBounds : wa;
  const x = Math.round(a.x + (a.width - w) / 2), y = Math.round(a.y + (a.height - h) / 2);
  const clamp = (v, lo, size, len) => Math.round(Math.max(lo, Math.min(v, lo + len - size)));
  return { x: clamp(x, wa.x, w, wa.width), y: clamp(y, wa.y, h, wa.height) };
}

// The Electron side of placeWindow (`screen` injected: Electron's screen module, or a fake in tests). `anchor` is a
// BrowserWindow (minimised: its normal bounds), a bounds rect, or null (the display under the cursor, else the
// primary display). Moves `win` and returns the position; never throws (a window that cannot be placed stays put).
function anchorBounds(anchor) {
  if (!anchor) return null;
  if (typeof anchor.getBounds !== 'function') return anchor;
  if (anchor.isDestroyed && anchor.isDestroyed()) return null;
  return anchor.isMinimized && anchor.isMinimized() && anchor.getNormalBounds ? anchor.getNormalBounds() : anchor.getBounds();
}
function displayFor(screen, bounds) {
  if (bounds) return screen.getDisplayMatching(bounds);
  try { return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()); } catch (e) { return screen.getPrimaryDisplay(); }
}
function positionWindow(win, anchor, screen) {
  try {
    const own = win.getBounds();
    const ab = anchorBounds(anchor);
    const display = displayFor(screen, ab) || screen.getPrimaryDisplay();
    const p = placeWindow({ size: own, anchorBounds: ab, workArea: display.workArea });
    if (p.x !== own.x || p.y !== own.y) win.setPosition(p.x, p.y);
    return p;
  } catch (e) { return null; }
}
// An open window asked for again: over `anchor` if that is on another display, else where it is (kept on screen).
function sameDisplay(screen, a, b) {
  try { return screen.getDisplayMatching(a).id === screen.getDisplayMatching(b).id; } catch (e) { return true; }
}
function bringToAnchor(win, anchor, screen) {
  const ab = anchorBounds(anchor);
  let own;
  try { own = win.getBounds(); } catch (e) { return null; }
  return positionWindow(win, ab && !sameDisplay(screen, ab, own) ? ab : own, screen);
}
// After a window changed its size: keep its centre where it was, on its display.
function resizeKeepingCentre(win, before, screen) {
  return positionWindow(win, before, screen);
}

module.exports = {
  APPS, FIRST_CHECK_MS, CHECK_EVERY_MS, PROMPT_AGAIN_MS, NOTES_MAX, PENDING_MAX_MS, isStoreCopy, storeKind,
  parseSemver, compareSemver, checkUrl, isAllowedFeed, cleanNotes, parseResponse, sanitizeState, shouldPrompt, installOutcome,
  utcDay, countFlags, countedAfter,
  createScheduler, signatureKind, transition, buttons, saveForRestart,
  placeWindow, anchorBounds, positionWindow, bringToAnchor, resizeKeepingCentre,
};
