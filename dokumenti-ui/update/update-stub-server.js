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
//
// Upgrade tests without publishing (all optional; the defaults are the release names of `app`):
//   assetBase: 'Slova'          asset names <assetBase>-<v>-universal.{dmg,zip} / -win-x64-setup.exe (default: App)
//   tag: 'slova-v'              release tag prefix: …/download/<tag><v>/… and …/tag/<tag><v> (default: <app>-v)
//   zipUrl: 'http://…/x.zip'    the Squirrel feed's url (macOS). The app does not check it (Squirrel downloads it), so a
//                               local file served by this stub works; see `files`.
//   exeUrl: 'https://github.com/omnitaskba/dokumenti/releases/download/<tag>/<name>.exe'   the Windows installer URL
//                               (download and auto.url). The app only accepts github.com release downloads here, so
//                               a real Windows test uses a setup.exe uploaded to a GitHub *prerelease* (the server
//                               ignores prereleases); with `sha256` and `size` of that file.
//   files: ['/abs/Slova-1.1.0-universal.zip', …]   served at <base>/files/<file name> (GET/HEAD); stub.fileUrl(name)
//   host: '127.0.0.1'           listen address ('0.0.0.0' to test a Windows machine against a stub on another one)
//
// As a command (local upgrade tests, see the --help text):
//   node update-stub-server.js --latest 1.1.0 --asset-base Slova --tag slova-v --zip dist/Slova-1.1.0-universal.zip
//   node update-stub-server.js --latest 1.1.0 --asset-base Slova --tag slova-v --exe dist/Slova-1.1.0-win-x64-setup.exe \
//     --exe-url https://github.com/omnitaskba/dokumenti/releases/download/slova-v1.1.0-test1/Slova-1.1.0-win-x64-setup.exe
const http = require('http');
const fs = require('fs');
const path = require('path');

const APPS = ['tabele', 'tekst', 'prezentacije', 'skripta', 'xmlviewer'];
const SEMVER = /^\d{1,9}\.\d{1,9}\.\d{1,9}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const REL = 'https://github.com/omnitaskba/dokumenti/releases';
const cap = s => s[0].toUpperCase() + s.slice(1);
// the release asset names where they are not the capitalised key (XML Prikaz: XMLPrikaz-<v>-…, no space)
const ASSET_BASE = { xmlviewer: 'XMLPrikaz' };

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

function start({ port = 0, host = '127.0.0.1', latest = null, notes = 'Faster opening of large files.\nFixes printing.', sha256 = 'a'.repeat(64), size = 123456,
  assetBase = null, tag = null, zipUrl = null, exeUrl = null, files = [] } = {}) {
  const stub = { requests: [], counts: { first: 0, daily: 0 }, next: {}, latest, notes, sha256, size, published: '2026-11-25T09:30:00.000Z',
    assetBase, tag, zipUrl, exeUrl };
  // name -> absolute path; only these files, by exact name (no paths from the request reach the file system)
  const served = new Map(files.map(f => [path.basename(f), path.resolve(f)]));
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    stub.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
    if (stub.logRequests) console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': status < 300 ? 'public, max-age=300' : 'no-store' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    const f = /^\/files\/([^/]+)$/.exec(url.pathname);
    if (f && ['GET', 'HEAD'].includes(req.method)) {
      let file = null;
      try { file = served.get(decodeURIComponent(f[1])) || null; } catch (e) { file = null; }
      let st = null;
      try { st = file && fs.statSync(file); } catch (e) { st = null; }
      if (!st || !st.isFile()) return send(404, { ok: false, error: 'not_found' });
      res.writeHead(200, { 'Content-Type': /\.zip$/i.test(file) ? 'application/zip' : 'application/octet-stream', 'Content-Length': st.size });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    }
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
    const asset = stub.assetBase || ASSET_BASE[app] || cap(app), tagName = `${stub.tag || `${app}-v`}${L}`;
    if (squirrel) {
      if (!L || !newer(L, version)) { res.writeHead(204); return res.end(); }
      return send(200, { url: stub.zipUrl || `${REL}/download/${tagName}/${asset}-${L}-universal.zip`, name: L, notes: stub.notes, pub_date: stub.published });
    }
    if (!L || !newer(L, version)) return send(200, { ok: true, update: false, latest: L && !newer(L, version) ? L : version });
    const win = url.searchParams.get('platform') === 'win32';
    const exe = stub.exeUrl || `${REL}/download/${tagName}/${asset}-${L}-win-x64-setup.exe`;
    return send(200, {
      ok: true, update: true, latest: L, notes: stub.notes, published: stub.published,
      page: `${REL}/tag/${tagName}`,
      download: win ? exe : `${REL}/download/${tagName}/${asset}-${L}-universal.dmg`,
      auto: win ? { kind: 'installer', url: exe, sha256: stub.sha256, size: stub.size }
        : { kind: 'squirrel-mac', feed: `http://127.0.0.1:${srv.address().port}/api/updates/${app}/squirrel?version=${encodeURIComponent(version)}&arch=${arch}` },
    });
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, host, () => {
      stub.base = `http://127.0.0.1:${srv.address().port}`;
      stub.fileUrl = name => `${stub.base}/files/${encodeURIComponent(name)}`;
      stub.close = () => new Promise(r => { if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(() => r()); });
      resolve(stub);
    });
  });
}

// ---------- command: a stub for a manual upgrade test (node update-stub-server.js --help) ----------
const HELP = `Local update stub for upgrade tests (nothing is published; Ctrl+C stops it).
  --latest <v>        the version offered (required)
  --port <n>          default 8787
  --host <addr>       default 127.0.0.1; 0.0.0.0 to reach it from another machine (Windows test)
  --asset-base <Name> asset names <Name>-<v>-… (e.g. Slova; default: the app's own name)
  --tag <prefix>      release tag prefix (e.g. slova-v; default <app>-v)
  --zip <file>        macOS: serve this update zip and offer it as the Squirrel feed url
  --zip-url <url>     macOS: offer this url instead
  --exe <file>        Windows: sha256 and size of this setup.exe (the file uploaded for --exe-url); also served
  --exe-url <url>     Windows: the installer URL (a github.com/omnitaskba/dokumenti/releases/download/… prerelease asset)
  --sha256 <hex> --size <bytes>   Windows, instead of --exe
  --notes <text>
Then start the installed app with DOKUMENTI_SERVER=http://<this machine>:<port> and use Help > Check for Updates.`;

async function main(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--help' || k === '-h') { console.log(HELP); return null; }
    if (!k.startsWith('--') || i + 1 >= argv.length) throw new Error(`bad argument ${k}\n\n${HELP}`);
    a[k.slice(2)] = argv[++i];
  }
  if (!a.latest || !SEMVER.test(a.latest)) throw new Error(`--latest x.y.z is required\n\n${HELP}`);
  const files = [];
  const opts = { port: a.port ? Number(a.port) : 8787, host: a.host || '127.0.0.1', latest: a.latest, assetBase: a['asset-base'] || null,
    tag: a.tag || null, zipUrl: a['zip-url'] || null, exeUrl: a['exe-url'] || null, files };
  if (a.notes) opts.notes = a.notes;
  if (a.zip) files.push(a.zip);
  if (a.exe) {
    const buf = fs.readFileSync(a.exe);
    opts.sha256 = require('crypto').createHash('sha256').update(buf).digest('hex');
    opts.size = buf.length;
    files.push(a.exe);
  }
  if (a.sha256) opts.sha256 = a.sha256.toLowerCase();
  if (a.size) opts.size = Number(a.size);
  for (const f of files) if (!fs.statSync(f).isFile()) throw new Error(`not a file: ${f}`);
  const stub = await start(opts);
  if (a.zip && !opts.zipUrl) stub.zipUrl = stub.fileUrl(path.basename(a.zip));
  console.log(`update stub on ${opts.host}:${opts.port} (base ${stub.base}), offering ${a.latest}`);
  if (stub.zipUrl) console.log(`  macOS Squirrel zip: ${stub.zipUrl}`);
  if (a.exe || a['exe-url']) console.log(`  Windows installer: ${stub.exeUrl || '(default release URL)'}\n    sha256 ${stub.sha256}, size ${stub.size}`);
  for (const f of files) console.log(`  serving ${stub.fileUrl(path.basename(f))}`);
  stub.logRequests = true;
  return stub;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exit(1); });
}

module.exports = { start, checkQuery, main };
