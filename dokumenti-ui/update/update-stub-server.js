'use strict';
// A local stand-in for dokumenti-server's update endpoints (API.md §4, §5) on 127.0.0.1, for tests and smoke runs only:
// it validates the query the way the server does, records the requests, and answers from `stub.latest`. Plain Node;
// shared, copied into each app's src/main/generated/ (the smoke run starts it inside the app and points
// DOKUMENTI_SERVER at it).
//
//   const stub = await require('./update-stub-server').start({ latest: '9.9.9', notes: '…' });  // stub.base
//   stub.latest = null;                    // "up to date" ({ok, update:false, latest: <the asked version>})
//   stub.next.updates = 503 | 429 | 'garbage' | 'html';   // one-shot answer
//   stub.requests -> [{ method, path, query }]            await stub.close()
//   stub.counts -> { first, daily }: count flags of the valid checks it answered (like the server's install_counts)
const http = require('http');

const APPS = ['tabele', 'tekst', 'prezentacije', 'skripta'];
const SEMVER = /^\d{1,9}\.\d{1,9}\.\d{1,9}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const REL = 'https://github.com/omnitaskba/dokumenti/releases';
const cap = s => s[0].toUpperCase() + s.slice(1);

// -> null when valid, else the first bad field (API.md §4: app, version, platform, arch). Stricter than the server
// (which ignores anything else) so that tests notice a client sending more: the check may carry the anonymous count
// flags first=1 / daily=1 (each at most once, value exactly "1") and the UI language lang=en|bs (at most once); the
// Squirrel feed carries none of them.
function checkQuery(app, q, { squirrel = false } = {}) {
  if (!APPS.includes(app)) return 'app';
  if (!SEMVER.test(q.get('version') || '')) return 'version';
  if (!squirrel && !['darwin', 'win32'].includes(q.get('platform'))) return 'platform';
  if (!['arm64', 'x64'].includes(q.get('arch'))) return 'arch';
  // only these parameters, nothing else (privacy: the client sends app, version, platform, arch, language and the count flags only)
  const allowed = squirrel ? ['version', 'platform', 'arch'] : ['version', 'platform', 'arch', 'first', 'daily', 'lang'];
  for (const k of q.keys()) if (!allowed.includes(k)) return k;
  for (const k of ['first', 'daily']) if (q.has(k) && (q.getAll(k).length !== 1 || q.get(k) !== '1')) return k;
  if (q.has('lang') && (q.getAll('lang').length !== 1 || !['en', 'bs'].includes(q.get('lang')))) return 'lang';
  return null;
}

function newer(a, b) { // numeric MAJOR.MINOR.PATCH only (enough for the stub)
  const x = a.split(/[-+]/)[0].split('.').map(Number), y = b.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

function start({ port = 0, latest = null, notes = 'Faster opening of large files.\nFixes printing.', sha256 = 'a'.repeat(64), size = 123456 } = {}) {
  const stub = { requests: [], counts: { first: 0, daily: 0 }, next: {}, latest, notes, sha256, size, published: '2026-11-25T09:30:00.000Z' };
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    stub.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': status < 300 ? 'public, max-age=300' : 'no-store' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    const m = /^\/api\/updates\/([^/]+)(\/squirrel)?$/.exec(url.pathname);
    if (!m || !['GET', 'HEAD'].includes(req.method)) return send(404, { ok: false, error: 'not_found' });
    const [, app, squirrel] = m;
    const forced = stub.next.updates;
    delete stub.next.updates;
    if (forced === 429) return send(429, { ok: false, error: 'rate_limited' });
    if (forced >= 500) return send(forced, { ok: false, error: 'internal' });
    if (forced === 'garbage') return send(200, { ok: true, update: 'yes', latest: 42 });
    if (forced === 'html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>maintenance</html>'); }
    const field = checkQuery(app, url.searchParams, { squirrel: !!squirrel });
    if (field) return send(400, { ok: false, error: 'invalid', field });
    if (!squirrel) for (const k of ['first', 'daily']) if (url.searchParams.get(k) === '1') stub.counts[k]++;
    const version = url.searchParams.get('version');
    const arch = url.searchParams.get('arch');
    const L = stub.latest;
    if (squirrel) {
      if (!L || !newer(L, version)) { res.writeHead(204); return res.end(); }
      return send(200, { url: `${REL}/download/${app}-v${L}/${cap(app)}-${L}-universal.zip`, name: L, notes: stub.notes, pub_date: stub.published });
    }
    if (!L || !newer(L, version)) return send(200, { ok: true, update: false, latest: L && !newer(L, version) ? L : version });
    const win = url.searchParams.get('platform') === 'win32';
    const exe = `${cap(app)}-${L}-win-x64-setup.exe`;
    return send(200, {
      ok: true, update: true, latest: L, notes: stub.notes, published: stub.published,
      page: `${REL}/tag/${app}-v${L}`,
      download: win ? `${REL}/download/${app}-v${L}/${exe}` : `${REL}/download/${app}-v${L}/${cap(app)}-${L}-universal.dmg`,
      auto: win ? { kind: 'installer', url: `${REL}/download/${app}-v${L}/${exe}`, sha256: stub.sha256, size: stub.size }
        : { kind: 'squirrel-mac', feed: `http://127.0.0.1:${srv.address().port}/api/updates/${app}/squirrel?version=${encodeURIComponent(version)}&arch=${arch}` },
    });
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      stub.base = `http://127.0.0.1:${srv.address().port}`;
      stub.close = () => new Promise(r => { if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(() => r()); });
      resolve(stub);
    });
  });
}

module.exports = { start, checkQuery };
