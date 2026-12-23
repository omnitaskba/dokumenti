'use strict';
// A local stand-in for dokumenti-server (API.md) on 127.0.0.1, for tests and smoke runs only: it checks requests the
// way the server does, records them, and answers with configurable statuses. Plain Node; shared, copied into each
// app's src/main/generated/ (the smoke run starts it inside the app and points DOKUMENTI_SERVER at it).
//
//   const stub = await require('./stub-server').start();   // stub.base = 'http://127.0.0.1:<port>'
//   stub.next.feedback = 503;  stub.next.diagnostics = 429;  stub.next.report = 503;  // one-shot answers (else 200)
//   stub.requests -> [{ method, path, body }]               await stub.close()
const http = require('http');

const APPS = ['tabele', 'tekst', 'prezentacije', 'skripta', 'xmlviewer'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_RE = /^[0-9A-Za-z.+_-]{1,40}$/;
const cpLen = s => [...s].length;
// eslint-disable-next-line no-control-regex
const normTitle = s => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();

// -> null when valid, else the first bad field (API.md §1)
function checkFeedback(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'body';
  if (!APPS.includes(b.app)) return 'app';
  if (!['problem', 'request'].includes(b.type)) return 'type';
  if (typeof b.title !== 'string' || cpLen(normTitle(b.title)) < 3 || cpLen(normTitle(b.title)) > 120) return 'title';
  if (typeof b.description !== 'string' || cpLen(b.description.trim()) < 10 || cpLen(b.description.trim()) > 5000) return 'description';
  if (typeof b.appVersion !== 'string' || cpLen(b.appVersion) > 40) return 'appVersion';
  if (typeof b.os !== 'string' || cpLen(b.os) > 80) return 'os';
  if (!['en', 'bs'].includes(b.locale)) return 'locale';
  if (typeof b.website !== 'string') return 'website';
  return null;
}

// -> { field } for an envelope error, else { accepted, dropped } (API.md §2)
function checkDiagnostics(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { field: 'body' };
  if (b.schema !== 1) return { field: 'schema' };
  if (typeof b.installId !== 'string' || !UUID_RE.test(b.installId)) return { field: 'installId' };
  if (!APPS.includes(b.app)) return { field: 'app' };
  if (typeof b.appVersion !== 'string' || !VERSION_RE.test(b.appVersion)) return { field: 'appVersion' };
  if (b.build !== undefined && b.build !== '' && !(typeof b.build === 'string' && VERSION_RE.test(b.build))) return { field: 'build' };
  if (typeof b.os !== 'string' || cpLen(b.os) < 1 || cpLen(b.os) > 80) return { field: 'os' };
  if (!['arm64', 'x64'].includes(b.arch)) return { field: 'arch' };
  if (typeof b.locale !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(b.locale)) return { field: 'locale' };
  if (!Array.isArray(b.events) || b.events.length > 50) return { field: 'events' };
  let accepted = 0, dropped = 0;
  for (const e of b.events) (eventOk(e) ? accepted++ : dropped++);
  return { accepted, dropped };
}

function eventOk(e) {
  if (!e || typeof e !== 'object' || typeof e.t !== 'string' || !Number.isFinite(Date.parse(e.t))) return false;
  switch (e.kind) {
    case 'start': return true;
    case 'error': return ['main', 'renderer'].includes(e.process) && typeof e.name === 'string' && typeof e.message === 'string' &&
      (e.stack === undefined || typeof e.stack === 'string') && Buffer.byteLength(JSON.stringify(e)) <= 32768 && !errorExtrasProblem(e);
    case 'usage': return !!e.counts && typeof e.counts === 'object' &&
      Object.entries(e.counts).some(([k, n]) => /^[a-z0-9._-]{1,60}$/.test(k) && Number.isInteger(n) && n >= 1 && n <= 1000000);
    case 'file': return ['open', 'save'].includes(e.action) && /^[a-z0-9]{1,10}$/i.test(e.format || '') && typeof e.ok === 'boolean' &&
      (e.errorClass === undefined || /^[A-Za-z0-9_.-]{1,40}$/.test(e.errorClass)) &&
      (e.sizeBucket === undefined || ['<1MB', '1-10MB', '>10MB'].includes(e.sizeBucket));
    default: return false;
  }
}

// The optional parts of an error event (API.md §2: source, crumbs, context, file) -> null when they follow the
// server's rules exactly, else what is wrong. (The server ignores a bad optional part; the stub is stricter so that
// tests notice.)
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SAFE_STRING = /^[A-Za-z0-9 ._:+/()#,-]{0,80}$/;
function shapeProblem(v, depth, where) {
  if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return null;
  if (typeof v === 'string') return SAFE_STRING.test(v) ? null : `${where}: unsafe string ${JSON.stringify(v)}`;
  if (Array.isArray(v)) return `${where}: nested array`;
  if (typeof v !== 'object') return `${where}: ${typeof v}`;
  if (depth > 4) return `${where}: deeper than 4`;
  const keys = Object.keys(v);
  if (keys.length > 40) return `${where}: more than 40 keys`;
  for (const k of keys) {
    if (!SAFE_KEY.test(k)) return `${where}: key ${JSON.stringify(k)}`;
    const x = v[k];
    if (Array.isArray(x)) {
      if (x.length > 30) return `${where}.${k}: more than 30 items`;
      for (const [i, y] of x.entries()) { const p = shapeProblem(y, depth + 1, `${where}.${k}[${i}]`); if (p) return p; }
    } else { const p = shapeProblem(x, depth + 1, `${where}.${k}`); if (p) return p; }
  }
  return null;
}
// POST /api/report (API.md §6) -> null when it follows the server's rules, else what is wrong. Stricter than the
// server in one way: the error part must pass the error-event rules except the 30-breadcrumb cap (here 150).
function checkReport(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'body';
  if (b.schema !== 1) return 'schema';
  if (!APPS.includes(b.app)) return 'app';
  if (typeof b.appVersion !== 'string' || !VERSION_RE.test(b.appVersion)) return 'appVersion';
  if (b.build !== undefined && b.build !== '' && !(typeof b.build === 'string' && VERSION_RE.test(b.build))) return 'build';
  if (typeof b.os !== 'string' || cpLen(b.os) < 1 || cpLen(b.os) > 80) return 'os';
  if (!['arm64', 'x64'].includes(b.arch)) return 'arch';
  if (typeof b.locale !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(b.locale)) return 'locale';
  if (b.installId !== undefined && !(typeof b.installId === 'string' && UUID_RE.test(b.installId))) return 'installId';
  if (b.note !== undefined && (typeof b.note !== 'string' || cpLen(b.note) > 1000)) return 'note';
  const e = b.error;
  if (!e || typeof e !== 'object' || !['main', 'renderer'].includes(e.process) || typeof e.name !== 'string' || typeof e.message !== 'string') return 'error';
  if (e.crumbs !== undefined && (!Array.isArray(e.crumbs) || e.crumbs.length > 150)) return 'error.crumbs';
  const p = errorExtrasProblem({ ...e, crumbs: e.crumbs ? e.crumbs.slice(0, 30) : undefined });
  if (p) return 'error.' + p;
  if (b.extra !== undefined && (!b.extra || typeof b.extra !== 'object' || Array.isArray(b.extra))) return 'extra';
  return null;
}

function errorExtrasProblem(e) {
  if (e.source !== undefined && !['uncaught', 'rejection', 'render-gone', 'child-gone', 'ipc', 'file', 'print', 'export', 'ai', 'caught', 'test'].includes(e.source)) return 'source';
  if (e.crumbs !== undefined) {
    if (!Array.isArray(e.crumbs) || e.crumbs.length > 30) return 'crumbs';
    for (const c of e.crumbs) {
      if (!c || typeof c.a !== 'string' || !/^[a-z0-9._:+-]{1,60}$/.test(c.a) || !Number.isInteger(c.ms) || c.ms < 0 || c.ms > 86400000 ||
        (c.n !== undefined && (!Number.isInteger(c.n) || c.n < 2 || c.n > 100000))) return 'crumb ' + JSON.stringify(c);
    }
  }
  if (e.context !== undefined) {
    if (!e.context || typeof e.context !== 'object' || Array.isArray(e.context) || Buffer.byteLength(JSON.stringify(e.context)) > 8192) return 'context';
    const p = shapeProblem(e.context, 1, 'context');
    if (p) return p;
  }
  if (e.file !== undefined) {
    const f = e.file;
    if (!f || !['open', 'save', 'import', 'export', 'print'].includes(f.action) || !/^[a-z0-9]{1,10}$/.test(f.format || '')) return 'file';
    if (f.stage !== undefined && !/^[a-z0-9._:-]{1,60}$/.test(f.stage)) return 'file.stage';
    if (f.sizeBucket !== undefined && !['0-10KB', '10-100KB', '100KB-1MB', '1-10MB', '10-100MB', '100MB+'].includes(f.sizeBucket)) return 'file.sizeBucket';
    if (f.fp !== undefined) {
      if (!f.fp || typeof f.fp !== 'object' || Buffer.byteLength(JSON.stringify(f.fp)) > 4096) return 'file.fp';
      const p = shapeProblem(f.fp, 1, 'file.fp');
      if (p) return p;
    }
  }
  return null;
}

function start({ port = 0 } = {}) {
  const stub = { requests: [], next: {}, issue: 100 };
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      let body = null;
      try { body = raw.length ? JSON.parse(raw.toString('utf8')) : null; } catch (e) { body = undefined; }
      const url = new URL(req.url, 'http://x');
      stub.requests.push({ method: req.method, path: url.pathname, body, bytes: raw.length, contentType: req.headers['content-type'] || '' });
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const forced = key => { const s = stub.next[key]; delete stub.next[key]; return s; };
      if (url.pathname === '/api/feedback' && req.method === 'POST') {
        const f = forced('feedback');
        if (f === 429) return send(429, { ok: false, error: 'rate_limited' });
        if (f >= 500) return send(f, { ok: false, error: 'upstream' });
        if (raw.length > 16 * 1024) return send(413, { ok: false, error: 'too_large' });
        if (body === undefined || !/^application\/json/.test(req.headers['content-type'] || '')) return send(400, { ok: false, error: 'invalid', field: 'body' });
        const field = checkFeedback(body);
        if (field) return send(400, { ok: false, error: 'invalid', field });
        if (body.website !== '') return send(200, { ok: true });
        const number = ++stub.issue;
        return send(200, { ok: true, number, url: `https://github.com/omnitaskba/dokumenti/issues/${number}` });
      }
      if (url.pathname === '/api/diagnostics' && req.method === 'POST') {
        const f = forced('diagnostics');
        if (f === 429) return send(429, { ok: false, error: 'rate_limited' });
        if (f >= 500) return send(f, { ok: false, error: 'internal' });
        if (f === 413 || raw.length > 64 * 1024) return send(413, { ok: false, error: 'too_large' });
        if (body === undefined) return send(400, { ok: false, error: 'invalid', field: 'body' });
        const r = checkDiagnostics(body);
        if (r.field) return send(400, { ok: false, error: 'invalid', field: r.field });
        return send(200, { ok: true, accepted: r.accepted, dropped: r.dropped });
      }
      if (url.pathname === '/api/report' && req.method === 'POST') {
        const f = forced('report');
        if (f === 429) return send(429, { ok: false, error: 'rate_limited' });
        if (f >= 500) return send(f, { ok: false, error: 'internal' });
        if (raw.length > 128 * 1024) return send(413, { ok: false, error: 'too_large' });
        if (body === undefined || !/^application\/json/.test(req.headers['content-type'] || '')) return send(400, { ok: false, error: 'invalid', field: 'body' });
        const field = checkReport(body);
        if (field) return send(400, { ok: false, error: 'invalid', field });
        return send(200, { ok: true });
      }
      const del = /^\/api\/diagnostics\/([^/]+)$/.exec(url.pathname);
      if (del && req.method === 'DELETE') {
        const f = forced('delete');
        if (f) return send(f, { ok: false, error: f === 429 ? 'rate_limited' : 'internal' });
        if (!UUID_RE.test(del[1])) return send(400, { ok: false, error: 'invalid', field: 'installId' });
        return send(200, { ok: true });
      }
      if (url.pathname === '/privacy') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<p>privacy</p>'); }
      return send(404, { ok: false, error: 'not_found' });
    });
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      stub.base = `http://127.0.0.1:${srv.address().port}`;
      stub.close = () => new Promise(r => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(() => r()); });
      resolve(stub);
    });
  });
}

module.exports = { start, checkFeedback, checkDiagnostics, checkReport, eventOk, errorExtrasProblem };
