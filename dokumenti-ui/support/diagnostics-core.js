'use strict';
// Dokumenti opt-in diagnostics client: scrubbing, the local queue (bounded, persisted in userData), batches per
// dokumenti/server/API.md (POST /api/diagnostics, DELETE /api/diagnostics/<installId>), backoff.
// Plain Node (no Electron; the Electron wiring is support-main.js), shared; copied into each app's src/main/generated/.
//
// Inert while the user has not opted in: every recording call returns after one cheap check, nothing is written
// to disk, no installId exists, no timer runs and nothing is sent.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const server = require('./support-server');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_RE = /^[0-9A-Za-z.+_-]{1,40}$/;
const COMMAND_RE = /^[a-z0-9._-]{1,60}$/;
const FORMAT_RE = /^[a-z0-9]{1,10}$/;
const ERROR_CLASS_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const QUEUE_FILE = 'diagnostics-queue.json';
const LIMITS = {
  queueEvents: 200, queueBytes: 256 * 1024, batchEvents: 50, batchBytes: 60 * 1024, usageKeys: 200, usageMax: 1000000,
  errorsPerSession: 20, name: 100, message: 500, stack: 4000, maxAgeMs: 30 * 24 * 3600 * 1000,
  backoffBaseMs: 10 * 60 * 1000, backoffMaxMs: 6 * 3600 * 1000,
};

const cut = (s, n) => { const a = [...String(s)]; return a.length > n ? a.slice(0, n).join('') : String(s); };
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ------------------------------------------------------------------ scrubbing

const DOC_EXT = '(?:docx?|dotx?|docm|rtf|odt|ott|xlsx?|xlsm|xltx|csv|tsv|ods|pptx?|ppsx|odp|key|pages|numbers|pdf|txt|md|html?|xml|json|zip|png|jpe?g|gif|heic)';
const DOC_FILE_RE = new RegExp(`[^\\s'"\`\\\\/()<>:]+\\.${DOC_EXT}\\b`, 'gi');
const CODE_RE = /\.(?:js|mjs|cjs|ts|node|wasm|html|asar)(?::\d+){0,2}\)?$/i;
const isCode = p => CODE_RE.test(p);
const looksLikePath = s => /(^|[\s])(~|[A-Za-z]:)?[\\/]/.test(s) || /[\\/][^\\/]+[\\/]/.test(s) || new RegExp(`\\.${DOC_EXT}$`, 'i').test(s.trim());

// Removes or replaces every personal part of an error message or stack:
// - the app's own install/source paths (ctx.appPaths) are removed, so frames read `src/main/main.js:12:5`;
// - the home directory and any /Users/<name>, /home/<name>, C:\Users\<name> (either slash style) become `~`;
// - e-mail addresses -> <email>; the account / full user name -> <user>;
// - quoted strings that look like a path or a document name -> '<path>'; other absolute or ~ paths that are not
//   code (.js frames etc.) -> <path>; document-like file names (report.docx) -> <file>.
function scrub(input, ctx = {}) {
  let s = String(input == null ? '' : input);
  s = s.replace(/file:\/\/\/([A-Za-z]:)/g, '$1').replace(/file:\/\//g, '');
  const variants = p => {
    if (!p || String(p).length < 2) return [];
    const a = String(p).replace(/[\\/]+$/, '');
    return [...new Set([a, a.replace(/\\/g, '/'), a.replace(/\//g, '\\'), encodeURI(a.replace(/\\/g, '/'))])];
  };
  const replacePath = (p, by, sepAfter) => {
    for (const v of variants(p)) s = s.replace(new RegExp(escapeRe(v) + (sepAfter ? '[\\\\/]?' : '(?=[\\\\/]|$|[\\s\'"):])'), 'gi'), by);
  };
  for (const p of [...(ctx.appPaths || [])].filter(Boolean).sort((a, b) => b.length - a.length)) replacePath(p, '', true);
  s = s.replace(/[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s'"`)]+/gi, '~');
  if (ctx.home) replacePath(ctx.home, '~', false);
  s = s.replace(/\/(?:Users|home)\/[^/\\\s'"`)]+/g, '~');
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  s = s.replace(/(['"`])([^'"`\n]{1,400})\1/g, (m, q, inner) => (looksLikePath(inner) && !isCode(inner.trim()) ? `${q}<path>${q}` : m));
  s = s.replace(/(^|[\s(=,[])((?:~|[A-Za-z]:)?[\\/][^\s'"`()<>,;[\]]+|~(?=[\s)]|$))/g, (m, pre, p) => (isCode(p) || p === '~' ? m : pre + '<path>'));
  s = s.replace(DOC_FILE_RE, '<file>');
  for (const name of [ctx.fullName, ctx.user].filter(n => n && String(n).trim().length >= 3).sort((a, b) => String(b).length - String(a).length)) {
    s = s.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(String(name).trim())}(?=$|[^\\p{L}\\p{N}])`, 'giu'), '$1<user>');
  }
  return s;
}

function errorEvent(proc, err, ctx, t) {
  const e = err && typeof err === 'object' ? err : { message: String(err) };
  let name = typeof e.name === 'string' && e.name ? e.name : (e.constructor && e.constructor.name !== 'Object' ? e.constructor.name : 'Error');
  const ev = {
    kind: 'error', t,
    process: proc === 'renderer' ? 'renderer' : 'main',
    name: cut(scrub(name, ctx), LIMITS.name) || 'Error',
    message: cut(scrub(e.message == null ? String(err) : e.message, ctx), LIMITS.message),
  };
  if (typeof e.stack === 'string' && e.stack) ev.stack = cut(scrub(e.stack, ctx), LIMITS.stack);
  return ev;
}

// ------------------------------------------------------------------ small helpers

function sizeBucket(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return undefined;
  return bytes < 1024 * 1024 ? '<1MB' : bytes <= 10 * 1024 * 1024 ? '1-10MB' : '>10MB';
}

// An error's class for a `file` event: the Node error code (EACCES, ENOSPC) or the class name; never the message.
function errorClassOf(err) {
  if (!err) return 'Error';
  if (typeof err === 'string') return ERROR_CLASS_RE.test(err) ? err : 'Error';
  if (typeof err.code === 'string' && ERROR_CLASS_RE.test(err.code)) return err.code;
  const n = err.name || (err.constructor && err.constructor.name);
  return typeof n === 'string' && ERROR_CLASS_RE.test(n) ? n : 'Error';
}

// 'xlsx', '.xlsx' or a file path ('/a/b/Plan.XLSX') -> 'xlsx'; anything else -> 'none'
function formatOf(fileOrExt) {
  const s = String(fileOrExt || '');
  const bare = /^\.?([^./\\]+)$/.exec(s); // an extension, with or without its dot (path.extname('.xlsx') is '')
  const ext = (bare ? bare[1] : path.extname(s).slice(1)).toLowerCase();
  return FORMAT_RE.test(ext) ? ext : 'none';
}

// The `diagnostics` entry of an app's settings.json: { asked, enabled, installId }.
function sanitizeState(v) {
  const o = v && typeof v === 'object' ? v : {};
  const enabled = o.enabled === true;
  return { asked: o.asked === true, enabled, installId: enabled && typeof o.installId === 'string' && UUID_RE.test(o.installId) ? o.installId : null };
}

const newInstallId = () => crypto.randomUUID().toLowerCase();

// ------------------------------------------------------------------ the client

// opts: app ('tekst'), dir (userData), getState() / setState(state) (the settings.json `diagnostics` entry),
// info() -> { appVersion, build, os, arch, locale }, allowNetwork (boolean or function), env, fetchImpl, now(), scrub context
// { home, user, fullName, appPaths }, log(msg).
function createClient(opts) {
  const { app, dir, getState, setState, info, env = process.env, fetchImpl, log = () => {} } = opts;
  const now = opts.now || (() => Date.now());
  const allowNetwork = typeof opts.allowNetwork === 'function' ? opts.allowNetwork : () => opts.allowNetwork !== false;
  const ctx = opts.scrub || {};
  const file = path.join(dir, QUEUE_FILE);
  let q = null; // { events: [{…, _q}], usage: {}, usageT } once loaded; null while off
  let seq = 0;
  let persistTimer = null;
  let flushing = null;
  let failures = 0;
  let backoffUntil = 0;
  let sessionErrors = 0;
  const seenErrors = new Set();

  const state = () => sanitizeState(getState());
  const enabled = () => { const s = state(); return s.enabled && !!s.installId; };
  const iso = ms => new Date(ms).toISOString();

  function load() {
    if (q) return q;
    q = { events: [], usage: {}, usageT: null };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && Array.isArray(raw.events)) q.events = raw.events.filter(e => e && typeof e === 'object' && typeof e.kind === 'string').map(e => ({ ...e, _q: ++seq }));
      if (raw && raw.usage && typeof raw.usage === 'object') {
        for (const [k, n] of Object.entries(raw.usage)) if (COMMAND_RE.test(k) && Number.isInteger(n) && n > 0) q.usage[k] = Math.min(n, LIMITS.usageMax);
      }
      if (raw && typeof raw.usageT === 'string') q.usageT = raw.usageT;
    } catch (e) { /* no queue yet */ }
    bound();
    return q;
  }

  function serialized() {
    return JSON.stringify({ v: 1, events: q.events.map(strip), usage: q.usage, usageT: q.usageT });
  }

  // max LIMITS.queueEvents events and LIMITS.queueBytes on disk; oldest dropped; older than 30 days dropped
  function bound() {
    const oldest = now() - LIMITS.maxAgeMs;
    q.events = q.events.filter(e => { const t = Date.parse(e.t); return Number.isFinite(t) && t >= oldest; });
    if (q.events.length > LIMITS.queueEvents) q.events.splice(0, q.events.length - LIMITS.queueEvents);
    while (q.events.length && Buffer.byteLength(serialized()) > LIMITS.queueBytes) q.events.shift();
  }

  function persistNow() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    if (!q || !enabled()) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, serialized());
      fs.renameSync(tmp, file);
    } catch (e) { log('diagnostics: could not write the queue: ' + e.message); }
  }
  function persistSoon() {
    if (persistTimer) return;
    persistTimer = setTimeout(persistNow, 2000);
    if (persistTimer.unref) persistTimer.unref();
  }

  function push(ev) {
    load();
    q.events.push({ ...ev, _q: ++seq });
    bound();
    persistSoon();
  }

  // ---- recording (each starts with the one cheap check)
  function start() {
    if (!enabled()) return;
    push({ kind: 'start', t: iso(now()) });
  }

  function error(proc, err) {
    if (!enabled() || sessionErrors >= LIMITS.errorsPerSession) return;
    const ev = errorEvent(proc, err, ctx, iso(now()));
    const frame = (ev.stack || '').split('\n').find(l => /^\s+at /.test(l)) || '';
    const key = [ev.process, ev.name, ev.message, frame.trim()].join('|');
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    sessionErrors++;
    push(ev);
  }

  function track(id) {
    if (!enabled() || typeof id !== 'string' || !COMMAND_RE.test(id)) return;
    load();
    if (!(id in q.usage) && Object.keys(q.usage).length >= LIMITS.usageKeys) return;
    q.usage[id] = Math.min(LIMITS.usageMax, (q.usage[id] || 0) + 1);
    if (!q.usageT) q.usageT = iso(now());
    persistSoon();
  }

  // file({ action: 'open'|'save', format: 'docx' or a file name, ok, error?, errorClass?, size? })
  function fileEvent({ action, format, ok, error: err, errorClass, size } = {}) {
    if (!enabled() || (action !== 'open' && action !== 'save')) return;
    const ev = { kind: 'file', t: iso(now()), action, format: formatOf(format), ok: !!ok };
    if (!ok) ev.errorClass = errorClass && ERROR_CLASS_RE.test(errorClass) ? errorClass : errorClassOf(err);
    const b = sizeBucket(size);
    if (b) ev.sizeBucket = b;
    push(ev);
  }

  // ---- batches
  function envelope(events) {
    const i = info() || {};
    const os = cut(String(i.os || 'unknown'), 80) || 'unknown';
    return {
      schema: 1,
      installId: state().installId,
      app,
      appVersion: VERSION_RE.test(i.appVersion || '') ? i.appVersion : '0',
      build: VERSION_RE.test(i.build || '') ? i.build : '',
      os,
      arch: i.arch === 'arm64' ? 'arm64' : 'x64',
      locale: LOCALE_RE.test(i.locale || '') ? i.locale : 'en',
      events,
    };
  }
  function strip(e) { const { _q, ...rest } = e; return rest; }

  // -> [{ body, ids, usage }] in order: at most `maxEvents` events and LIMITS.batchBytes per body; the summed usage
  // counters travel as one `usage` event in the first batch.
  function batches({ maxEvents = LIMITS.batchEvents } = {}) {
    if (!enabled()) return [];
    load();
    bound();
    const items = q.events.map(e => ({ ev: strip(e), id: e._q }));
    const usageKeys = Object.keys(q.usage);
    if (usageKeys.length) items.unshift({ ev: { kind: 'usage', t: q.usageT || iso(now()), counts: { ...q.usage } }, usage: true });
    const out = [];
    let cur = null;
    const base = Buffer.byteLength(JSON.stringify(envelope([])));
    for (const it of items) {
      const size = Buffer.byteLength(JSON.stringify(it.ev)) + 1;
      if (!cur || cur.events.length >= maxEvents || cur.bytes + size > LIMITS.batchBytes) {
        cur = { events: [], ids: [], usage: null, bytes: base };
        out.push(cur);
      }
      cur.events.push(it.ev);
      cur.bytes += size;
      if (it.usage) cur.usage = it.ev.counts; else cur.ids.push(it.id);
    }
    return out.map(b => ({ body: envelope(b.events), ids: b.ids, usage: b.usage }));
  }

  function remove(batch) {
    const ids = new Set(batch.ids);
    q.events = q.events.filter(e => !ids.has(e._q));
    if (batch.usage) {
      for (const [k, n] of Object.entries(batch.usage)) {
        const left = (q.usage[k] || 0) - n;
        if (left > 0) q.usage[k] = left; else delete q.usage[k];
      }
      if (!Object.keys(q.usage).length) q.usageT = null;
    }
  }

  // Sends queued batches (at most maxBatches). 200/400: done (dropped from the queue); 413: split; 429/5xx/network:
  // kept, exponential backoff (10 min, 20, 40, … up to 6 h).
  async function flush({ timeoutMs = 15000, maxBatches = 3 } = {}) {
    if (!enabled()) return { skipped: 'off' };
    if (!allowNetwork()) return { skipped: 'network' };
    if (now() < backoffUntil) return { skipped: 'backoff' };
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0, limit = LIMITS.batchEvents, tries = 0;
      const url = server.serverBase(env) + '/api/diagnostics';
      while (sent < maxBatches && tries++ < maxBatches * 4) {
        const b = batches({ maxEvents: limit })[0];
        if (!b) break;
        const r = await server.request('POST', url, b.body, { timeoutMs, fetchImpl });
        if (!enabled()) break; // turned off meanwhile: the queue is gone
        if (r.status === 200 || r.status === 400) {
          remove(b);
          sent++;
          failures = 0;
          if (r.status === 400) log('diagnostics: batch refused, field ' + (r.json && r.json.field));
        } else if (r.status === 413 && b.body.events.length > 1) {
          limit = Math.max(1, Math.floor(b.body.events.length / 2));
        } else if (r.status === 413) {
          remove(b);
        } else {
          failures++;
          backoffUntil = now() + Math.min(LIMITS.backoffMaxMs, LIMITS.backoffBaseMs * 2 ** (failures - 1));
          persistNow();
          return { sent, failed: r.status || r.networkError, retryAt: backoffUntil };
        }
      }
      persistNow();
      return { sent };
    })();
    try { return await flushing; } finally { flushing = null; }
  }

  // ---- what the Settings section shows: the next batch exactly as it would be sent
  function pending() {
    if (!enabled()) return null;
    const b = batches();
    return { batch: b.length ? b[0].body : envelope([]), batches: b.length, queued: q ? q.events.length : 0 };
  }

  // ---- consent
  function optIn() {
    const s = state();
    if (s.enabled && s.installId) { setState({ ...s, asked: true }); return; }
    setState({ asked: true, enabled: true, installId: newInstallId() });
    q = null;
    start();
  }
  function optOut() {
    setState({ asked: true, enabled: false, installId: null });
    clearQueue();
  }
  function markAsked() { setState({ ...state(), asked: true }); }

  function clearQueue() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    q = null;
    seenErrors.clear();
    sessionErrors = 0;
    try { fs.rmSync(file, { force: true }); } catch (e) { /* ignore */ }
  }

  // "Delete my diagnostics data": DELETE /api/diagnostics/<installId>; on 200 a new installId and an empty queue.
  async function deleteData({ timeoutMs = 15000 } = {}) {
    const s = state();
    if (!s.enabled || !s.installId) return { ok: false, reason: 'off' };
    if (!allowNetwork()) return { ok: false, reason: 'network' };
    const r = await server.request('DELETE', `${server.serverBase(env)}/api/diagnostics/${s.installId}`, undefined, { timeoutMs, fetchImpl });
    if (r.status === 200 || r.status === 400) { // 400: the id was not a valid UUID, so nothing can be stored under it
      clearQueue();
      const after = state();
      setState({ asked: true, enabled: after.enabled, installId: after.enabled ? newInstallId() : null });
      return { ok: true };
    }
    return { ok: false, reason: r.status === 429 ? 'rate_limited' : 'unavailable', status: r.status || r.networkError };
  }

  // once settings can be read (the app calls it at launch): a settings.json hand-edited to enabled without a valid id
  // gets one; a queue left over from an opt-in that was turned off by hand is removed
  function init() {
    const s = state();
    if (s.enabled && !s.installId) setState({ ...s, installId: newInstallId() });
    if (!enabled() && fs.existsSync(file)) { try { fs.rmSync(file, { force: true }); } catch (e) { /* ignore */ } }
  }

  return {
    init, enabled, state, start, error, track, file: fileEvent, batches, pending, flush, persistNow, optIn, optOut, markAsked, deleteData,
    queueFile: file, _queue: () => q, _backoff: () => ({ failures, backoffUntil }),
  };
}

module.exports = { UUID_RE, COMMAND_RE, LIMITS, QUEUE_FILE, scrub, errorEvent, sizeBucket, errorClassOf, formatOf, sanitizeState, newInstallId, createClient };
