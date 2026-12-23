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
  crumbs: 30, crumbRing: 150, context: 8192, fp: 4096, errorEvent: 32 * 1024,
  backoffBaseMs: 10 * 60 * 1000, backoffMaxMs: 6 * 3600 * 1000,
};

const cut = (s, n) => { const a = [...String(s)]; return a.length > n ? a.slice(0, n).join('') : String(s); };
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ------------------------------------------------------------------ scrubbing

const DOC_EXT = '(?:docx?|dotx?|docm|rtf|odt|ott|xlsx?|xlsm|xltx|csv|tsv|ods|pptx?|ppsx|odp|key|pages|numbers|pdf|txt|md|html?|xml|json|zip|png|jpe?g|gif|heic)';
const DOC_FILE_RE = new RegExp(`[^\\s'"\`\\\\/()<>:]+\\.${DOC_EXT}\\b`, 'gi');
const CODE_RE = /\.(?:js|mjs|cjs|ts|node|wasm|html|asar)(?::\d+){0,2}\)?$/i;
const isCode = p => CODE_RE.test(p);
// a path that may have spaces in its folder and file names: separators, then a last part that is a document file name
// (spaces allowed, up to its extension) or one word
const SPACED_PATH_RE = new RegExp(`(^|[\\s(=,[])((?:~|[A-Za-z]:)?[\\\\/](?:[^\\\\/\\n'"\`<>()]*?[\\\\/])+(?:[^\\\\/\\n'"\`<>()]{0,120}?\\.${DOC_EXT}\\b|[^\\s'"\`<>()\\\\/,;]*))`, 'g');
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
  // an unquoted path whose folder names have spaces ("~/Documents/Ivan Horvat/Plan.xlsx"): from its first separator
  // through the last one, then its last part
  s = s.replace(SPACED_PATH_RE, (m, pre, p) => (isCode(p) || /^<\w+>$/.test(p) ? m : pre + '<path>'));
  s = s.replace(/(^|[\s(=,[])((?:~|[A-Za-z]:)?[\\/][^\s'"`()<>,;[\]]+|~(?=[\s)]|$))/g, (m, pre, p) => (isCode(p) || p === '~' ? m : pre + '<path>'));
  s = s.replace(DOC_FILE_RE, '<file>');
  for (const name of [ctx.fullName, ctx.user].filter(n => n && String(n).trim().length >= 3).sort((a, b) => String(b).length - String(a).length)) {
    s = s.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(String(name).trim())}(?=$|[^\\p{L}\\p{N}])`, 'giu'), '$1<user>');
  }
  // web addresses (they can carry tokens or names in the path and query), IP addresses, UUIDs, long digit runs
  // (account, phone or ID numbers). Digits right after ':' are stack positions (app.js:107:25145) and stay.
  s = s.replace(/\b(?:https?|wss?|ftp):\/\/[^\s'"`<>()]+/gi, '<url>');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  s = s.replace(/(?<![\w.:])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, '<ip>');
  s = s.replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:?){1,6}(?![\w:])/gi, '<ip>');
  s = s.replace(/(?<![A-Za-z0-9_:.-])\d{6,}(?![A-Za-z0-9_]|\.m?js)/g, '<n>');
  return s;
}

// Quoted parts of an error MESSAGE are often user content ("Unexpected token 'I', "Ivan" is not valid JSON",
// "cannot find sheet 'Plate 2026'"). They become '<str>' unless they are clearly ours:
// - a placeholder the scrubber put there (<path>, <file>, …) or punctuation only ('}', '<', ')');
// - an identifier in a V8/DOM message template about code (reading 'content', setting 'x', property 'x',
//   access 'x', Identifier 'x', execute 'insertBefore' on 'Node', remote method 'doc:save') that starts lower-case
//   or with _/$, or is an ALL_CAPS code (ENOENT);
// - one of the app's own identifiers (ctx.allow: node type names, command ids, IPC channels).
const QUOTES = [["'", "'"], ['"', '"'], ['`', '`'], ['“', '”'], ['‘', '’'], ['„', '“'], ['„', '”'], ['«', '»']];
const QUOTE_RE = new RegExp(QUOTES.map(([o, c]) => `(?<![\\p{L}\\p{N}])${escapeRe(o)}([^\\n]{0,400}?)${escapeRe(c)}(?![\\p{L}\\p{N}])`).join('|'), 'gu');
const TEMPLATE_BEFORE = /(?:reading|setting|property|access|Identifier|execute|on|method|module|export|named|function|element|type|event|attribute|of)\s*\(?\s*$/;
// built-in interface names that DOM and JS messages quote ("Failed to execute 'x' on 'Node'")
const BUILTINS = new Set(['Node', 'Element', 'Document', 'DocumentFragment', 'Range', 'Selection', 'Window', 'HTMLElement', 'Text',
  'CharacterData', 'DOMTokenList', 'CSSStyleDeclaration', 'CSSStyleSheet', 'EventTarget', 'MutationObserver', 'ResizeObserver',
  'IntersectionObserver', 'FileReader', 'Blob', 'File', 'URL', 'Worker', 'Response', 'Request', 'Headers', 'TextDecoder', 'TextEncoder',
  'CanvasRenderingContext2D', 'HTMLCanvasElement', 'HTMLImageElement', 'Image', 'ImageData', 'Clipboard', 'DataTransfer', 'Map', 'Set',
  'WeakMap', 'Array', 'Object', 'String', 'Number', 'Promise', 'Symbol', 'Uint8Array', 'ArrayBuffer', 'DataView', 'JSON', 'Intl']);
function keepQuoted(inner, before, allow) {
  if (BUILTINS.has(inner) && TEMPLATE_BEFORE.test(before)) return true;
  if (inner === '' || /^<(?:path|file|email|user|url|ip|uuid|n|str)>$/.test(inner)) return true;
  if (/^[^\p{L}\p{N}\s]{1,3}$/u.test(inner)) return true;
  if (allow && allow.has(inner)) return true;
  if (/^[A-Z][A-Z0-9_]{2,30}$/.test(inner)) return true;
  if (/^[a-z_$][\w$:.-]{0,59}$/.test(inner) && TEMPLATE_BEFORE.test(before)) return true;
  return false;
}
// XML/HTML tags in a message carry element and attribute names, which can be data (<Imenik>, <Ivan_Horvat id="7">)
const TAG_RE = /<\/?(?!(?:path|file|email|user|url|ip|uuid|n|str|tag|anonymous)>)[A-Za-z_][\w.:-]{0,100}(?:\s[^<>]{0,300})?\/?>/g;
function scrubMessage(input, ctx = {}) {
  const s = scrub(input, ctx).replace(TAG_RE, '<tag>');
  const allow = ctx.allow instanceof Set ? ctx.allow : new Set(ctx.allow || []);
  return s.replace(QUOTE_RE, (m, ...groups) => {
    const offset = groups[groups.length - 2];
    const inner = groups.slice(0, QUOTES.length).find(g => g !== undefined);
    if (keepQuoted(inner, s.slice(Math.max(0, offset - 24), offset), allow)) return m;
    return m[0] + '<str>' + m[m.length - 1];
  });
}
// A stack: its header (the "Name: message" lines before the first "    at " frame) is a message; frames are code.
function scrubStack(input, ctx = {}) {
  const lines = String(input == null ? '' : input).split('\n');
  let i = lines.findIndex(l => /^\s+at\s/.test(l));
  if (i < 0) i = lines.length;
  return [scrubMessage(lines.slice(0, i).join('\n'), ctx), ...lines.slice(i).map(l => scrub(l, ctx))].join('\n');
}

function errorEvent(proc, err, ctx, t) {
  const e = err && typeof err === 'object' ? err : { message: String(err) };
  let name = typeof e.name === 'string' && e.name ? e.name : (e.constructor && e.constructor.name !== 'Object' ? e.constructor.name : 'Error');
  const ev = {
    kind: 'error', t,
    process: proc === 'renderer' ? 'renderer' : 'main',
    name: cut(scrub(name, ctx), LIMITS.name) || 'Error',
    message: cut(scrubMessage(e.message == null ? String(err) : e.message, ctx), LIMITS.message),
  };
  if (typeof e.stack === 'string' && e.stack) ev.stack = cut(scrubStack(e.stack, ctx), LIMITS.stack);
  return ev;
}

// ------------------------------------------------------------------ structural context (context, file.fp)
// One rule, the same as the server's (server/src/diagnostics.js sanitiseStructure): depth ≤ 4, ≤ 40 keys per object,
// keys /^[A-Za-z][A-Za-z0-9_]{0,31}$/, values booleans, null, finite numbers, short "identifier-like" strings
// (no quotes, @, \ or other punctuation that free text needs), arrays ≤ 30; anything else is dropped. Strings are
// scrubbed first. Returns null for a non-object or when the JSON is over maxBytes.
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SAFE_STRING = /^[A-Za-z0-9 ._:+/()#,-]{0,80}$/;
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function shapeValue(v, depth, ctx) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') { const s = scrub(v, ctx); return SAFE_STRING.test(s) ? s : undefined; }
  if (isPlain(v)) return depth <= 4 ? shapeObject(v, depth, ctx) : undefined;
  return undefined;
}
function shapeObject(obj, depth, ctx) {
  const out = {};
  let keys = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (keys >= 40) break;
    if (!SAFE_KEY.test(k) || v === undefined) continue;
    let val;
    if (Array.isArray(v)) {
      if (v.length > 30) continue;
      val = v.map(x => shapeValue(x, depth + 1, ctx)).filter(x => x !== undefined);
    } else {
      val = shapeValue(v, depth + 1, ctx);
      if (val === undefined) continue;
    }
    out[k] = val;
    keys++;
  }
  return out;
}
function sanitizeShape(v, maxBytes, ctx = {}) {
  if (!isPlain(v)) return null;
  let out;
  try { out = shapeObject(v, 1, ctx); } catch (e) { return null; }
  return Buffer.byteLength(JSON.stringify(out)) > maxBytes ? null : out;
}

const SOURCES = ['uncaught', 'rejection', 'render-gone', 'child-gone', 'ipc', 'file', 'print', 'export', 'ai', 'caught', 'test'];
const FILE_ACTIONS = ['open', 'save', 'import', 'export', 'print'];
const STAGE_RE = /^[a-z0-9._:-]{1,60}$/;
const CRUMB_RE = /^[a-z0-9._:+-]{1,60}$/;
const FINE_BUCKETS = ['0-10KB', '10-100KB', '100KB-1MB', '1-10MB', '10-100MB', '100MB+'];
function fineSizeBucket(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return undefined;
  const k = 1024, m = k * k;
  return bytes < 10 * k ? FINE_BUCKETS[0] : bytes < 100 * k ? FINE_BUCKETS[1] : bytes < m ? FINE_BUCKETS[2]
    : bytes < 10 * m ? FINE_BUCKETS[3] : bytes < 100 * m ? FINE_BUCKETS[4] : FINE_BUCKETS[5];
}
// a count as a bucket: 0, 1, 2-5, 6-20, 21-100, 101-1000, 1001-10000, >10000 (for things whose exact number says
// more than we need, such as the rows of a sheet)
function countBucket(n) {
  if (!Number.isFinite(n) || n < 0) return undefined;
  if (n <= 1) return String(Math.floor(n));
  for (const [hi, label] of [[5, '2-5'], [20, '6-20'], [100, '21-100'], [1000, '101-1000'], [10000, '1001-10000']]) if (n <= hi) return label;
  return '>10000';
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

// The `diagnostics` entry of an app's settings.json: { asked, enabled, installId, noOffer? }. noOffer (present only when
// true): the user chose "Don't ask again" for the offer to send a report when something goes wrong (support-main.js).
function sanitizeState(v) {
  const o = v && typeof v === 'object' ? v : {};
  const enabled = o.enabled === true;
  const out = { asked: o.asked === true, enabled, installId: enabled && typeof o.installId === 'string' && UUID_RE.test(o.installId) ? o.installId : null };
  if (o.noOffer === true) out.noOffer = true;
  return out;
}
const keepOffer = (s, next) => (s && s.noOffer ? { ...next, noOffer: true } : next);

const newInstallId = () => crypto.randomUUID().toLowerCase();

// ------------------------------------------------------------------ the client

// opts: app ('tekst'), dir (userData), getState() / setState(state) (the settings.json `diagnostics` entry),
// info() -> { appVersion, build, os, arch, locale }, allowNetwork (boolean or function), env, fetchImpl, now(), scrub context
// { home, user, fullName, appPaths }, log(msg), collect() -> true while breadcrumbs are kept in memory although
// diagnostics are off (the offer to send a report needs them; nothing is written or sent on their account).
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
  const collect = () => { try { return !!(opts.collect && opts.collect()); } catch (e) { return false; } };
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

  // ---- breadcrumbs: the last LIMITS.crumbRing actions, in memory only (never written to disk on their own, never
  // kept while diagnostics are off unless opts.collect() says the offer to send a report is on); a repeat of the same
  // action raises its count instead of adding an entry. An error event carries the last LIMITS.crumbs, the offered
  // report up to LIMITS.crumbRing.
  const ring = [];
  function crumb(name) {
    if (typeof name !== 'string' || !CRUMB_RE.test(name) || !(enabled() || collect())) return;
    const at = now();
    const last = ring[ring.length - 1];
    if (last && last.a === name) { last.n++; last.t = at; return; }
    ring.push({ a: name, t: at, n: 1 });
    if (ring.length > LIMITS.crumbRing) ring.shift();
  }
  const crumbsAt = (at, limit = LIMITS.crumbs) => ring.slice(-limit).map(c => (c.n > 1 ? { a: c.a, ms: Math.max(0, at - c.t), n: Math.min(c.n, 100000) } : { a: c.a, ms: Math.max(0, at - c.t) }));

  // eventFor(proc, err, { source, context, file }, { crumbs }) -> an error event (scrubbed message and stack, source,
  // the last `crumbs` breadcrumbs, context and file under the shape rule) without queueing it: error() below and the
  // offered report (support-main.js) build theirs with it, so the two say the same about one error.
  function eventFor(proc, err, extra = {}, { crumbs = LIMITS.crumbs, maxBytes = LIMITS.errorEvent } = {}) {
    const at = now();
    const ev = errorEvent(proc, err, ctx, iso(at));
    if (SOURCES.includes(extra.source)) ev.source = extra.source;
    if (ring.length && crumbs > 0) ev.crumbs = crumbsAt(at, crumbs);
    let base = {};
    try { base = (opts.context && opts.context()) || {}; } catch (e) { /* none */ }
    const c = sanitizeShape({ ...base, ...(isPlain(extra.context) ? extra.context : {}) }, LIMITS.context, ctx);
    if (c && Object.keys(c).length) ev.context = c;
    const f = extra.file;
    if (isPlain(f) && FILE_ACTIONS.includes(f.action)) {
      const file = { action: f.action, format: formatOf(f.format) };
      if (typeof f.stage === 'string' && STAGE_RE.test(f.stage)) file.stage = f.stage;
      const b = FINE_BUCKETS.includes(f.sizeBucket) ? f.sizeBucket : fineSizeBucket(f.size);
      if (b) file.sizeBucket = b;
      const fp = sanitizeShape(f.fp, LIMITS.fp, ctx);
      if (fp) file.fp = fp;
      ev.file = file;
    }
    // the whole event stays under maxBytes: drop the biggest optional parts first
    for (const drop of ['context', 'crumbs', 'file']) {
      if (Buffer.byteLength(JSON.stringify(ev)) <= maxBytes) break;
      delete ev[drop];
    }
    return ev;
  }

  const reported = new WeakSet(); // one report per error object (an IPC handler's error may also reach a file report)
  // error(proc, err, { source, context, file: { action, format, stage, size, fp } }) -> true when queued
  function error(proc, err, extra = {}) {
    if (!enabled() || sessionErrors >= LIMITS.errorsPerSession) return false;
    if (err && typeof err === 'object') { if (reported.has(err)) return false; reported.add(err); }
    const head = errorEvent(proc, err, ctx, iso(now()));
    const frame = (head.stack || '').split('\n').find(l => /^\s+at /.test(l)) || '';
    const key = [head.process, head.name, head.message, frame.trim()].join('|');
    if (seenErrors.has(key)) return false;
    seenErrors.add(key);
    sessionErrors++;
    push(eventFor(proc, err, extra));
    return true;
  }

  function track(id) {
    if (typeof id === 'string' && COMMAND_RE.test(id)) crumb(id);
    if (!enabled() || typeof id !== 'string' || !COMMAND_RE.test(id)) return;
    load();
    if (!(id in q.usage) && Object.keys(q.usage).length >= LIMITS.usageKeys) return;
    q.usage[id] = Math.min(LIMITS.usageMax, (q.usage[id] || 0) + 1);
    if (!q.usageT) q.usageT = iso(now());
    persistSoon();
  }

  // file({ action: 'open'|'save', format: 'docx' or a file name, ok, error?, errorClass?, size? })
  function fileEvent({ action, format, ok, error: err, errorClass, size } = {}) {
    if (action !== 'open' && action !== 'save') return;
    crumb(`file.${action}.${ok ? 'ok' : 'fail'}`);
    if (!enabled()) return;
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
    setState(keepOffer(s, { asked: true, enabled: true, installId: newInstallId() }));
    q = null;
    start();
  }
  function optOut() {
    setState(keepOffer(state(), { asked: true, enabled: false, installId: null }));
    clearQueue();
  }
  function markAsked() { setState({ ...state(), asked: true }); }

  function clearQueue() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    q = null;
    if (!collect()) ring.length = 0;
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
      setState(keepOffer(after, { asked: true, enabled: after.enabled, installId: after.enabled ? newInstallId() : null }));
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
    init, enabled, state, start, error, eventFor, crumb, crumbsNow: (limit = LIMITS.crumbRing) => crumbsAt(now(), limit), clearCrumbs: () => { ring.length = 0; },
    track, file: fileEvent, batches, pending, flush, persistNow, optIn, optOut, markAsked, deleteData,
    queueFile: file, _queue: () => q, _backoff: () => ({ failures, backoffUntil }),
  };
}

module.exports = { UUID_RE, COMMAND_RE, CRUMB_RE, SOURCES, FILE_ACTIONS, LIMITS, QUEUE_FILE, scrub, scrubMessage, scrubStack, errorEvent, sanitizeShape, fineSizeBucket, countBucket, sizeBucket, errorClassOf, formatOf, sanitizeState, newInstallId, createClient };
