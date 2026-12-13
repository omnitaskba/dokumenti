#!/usr/bin/env node
'use strict';
// Submits an update of a Dokumenti app (Tabele, Slova, Skripta, XML Prikaz) to the Microsoft Store through the
// Microsoft Store submission API (https://manage.devcenter.microsoft.com/v1.0). See docs/RELEASING.md
// "Submitting an update".
//
//   node dokumenti-ui/scripts/store-submit.js --app skripta --package <path to .appx> \
//     --notes-en "<text>" --notes-bs "<text>" [--dry-run] [--commit]
//
// Without --commit (the default, and with --dry-run) NOTHING in the Store is changed: it reads the app and its last
// published submission (GET only) and prints the plan. It refuses (exit 2) when a pending submission exists, when the
// new version is not higher than the published one, when the package identity or publisher does not match the
// product, or when a listing language has no release notes.
//
// With --commit: create a submission (a clone of the last published one), add the new package (PendingUpload), mark
// the old package(s) PendingDelete, set releaseNotes ("What's new") for every listing language, PUT it, upload a ZIP
// holding the .appx to the submission's fileUploadUrl (Azure block blob: Put Block + Put Block List), commit, then
// poll the status until it leaves CommitStarted. Nothing else of the cloned submission is changed. A submission that
// fails after creation is left as it is (never deleted automatically); the script says how to resume or delete it.
//
// Credentials: MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET from the KEY=value file named by
// MSSTORE_ENV_FILE (as store-status.sh). They, the access token and the upload URL (it carries a SAS signature) are
// never printed.
//
// Exit codes: 0 plan OK (dry run) or commit reached PreProcessing or later; 1 usage error or unreadable package;
// 2 refused by a pre-check (nothing created); 3 API/network error before anything was created; 4 a step failed after
// the submission was created (it is left in place); 5 the commit ended in CommitFailed (or did not leave
// CommitStarted in time).
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const API = 'https://manage.devcenter.microsoft.com/v1.0/my';
const RESOURCE = 'https://manage.devcenter.microsoft.com';
const APPS = { // key -> [product name, Store ID]; the same IDs as store-status.sh and RELEASING.md
  tabele: ['Tabele', '9N4XXQHW7JCB'],
  slova: ['Slova', '9MZWB85HBBD1'],
  tekst: ['Slova', '9MZWB85HBBD1'],
  skripta: ['Skripta', '9P3V3X2WBDMK'],
  xmlviewer: ['XML Prikaz', '9PDWGCZ4VXXW'],
  xmlprikaz: ['XML Prikaz', '9PDWGCZ4VXXW'],
};
const RELEASE_NOTES_MAX = 1500; // Partner Center "What's new in this version" limit
const BLOCK_SIZE = 4 * 1024 * 1024; // accepted by every Blob service version (older ones cap a block at 4 MiB)
const BLOB_VERSION = '2019-12-12';
const POLL_SECONDS = 30;
const POLL_LIMIT_MINUTES = 30;

class Fail extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const out = (...a) => console.log(...a);

// ---------- arguments ----------
function parseArgs(argv) {
  const o = { dryRun: false, commit: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Fail(1, `${a} needs a value`); return argv[++i]; };
    if (a === '--app') o.app = val().toLowerCase();
    else if (a === '--package') o.pkg = val();
    else if (a === '--notes-en') o.notesEn = val();
    else if (a === '--notes-bs') o.notesBs = val();
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--commit') o.commit = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Fail(1, `unknown argument: ${a}`);
  }
  if (o.help) return o;
  if (o.dryRun && o.commit) throw new Fail(1, '--dry-run and --commit exclude each other');
  if (!o.app || !APPS[o.app]) throw new Fail(1, `--app must be one of: ${Object.keys(APPS).join(', ')}`);
  if (!o.pkg) throw new Fail(1, '--package <path to .appx> is required');
  return o;
}
const USAGE = 'usage: node dokumenti-ui/scripts/store-submit.js --app <tabele|slova|skripta|xmlviewer> --package <file.appx>\n'
  + '         --notes-en "<text>" --notes-bs "<text>" [--dry-run] [--commit]';

// ---------- credentials and HTTP ----------
function readCredentials() {
  const file = process.env.MSSTORE_ENV_FILE;
  if (!file) throw new Fail(1, 'set MSSTORE_ENV_FILE to the file holding MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Fail(1, 'MSSTORE_ENV_FILE cannot be read'); }
  const want = ['MSSTORE_TENANT_ID', 'MSSTORE_CLIENT_ID', 'MSSTORE_CLIENT_SECRET'];
  const v = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=(.*)$/.exec(line);
    if (!m || !want.includes(m[1]) || m[1] in v) continue;
    v[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  const missing = want.filter((k) => !v[k]);
  if (missing.length) throw new Fail(1, `MSSTORE_ENV_FILE lacks: ${missing.join(', ')}`);
  return { tenant: v.MSSTORE_TENANT_ID, clientId: v.MSSTORE_CLIENT_ID, secret: v.MSSTORE_CLIENT_SECRET };
}

let creds = null; let token = null; let tokenAt = 0;
async function accessToken() {
  if (token && Date.now() - tokenAt < 50 * 60 * 1000) return token; // tokens last 60 minutes
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: creds.clientId, client_secret: creds.secret, resource: RESOURCE });
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(creds.tenant)}/oauth2/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' }, body,
  });
  const d = await res.json().catch(() => ({}));
  if (!d.access_token) throw new Fail(3, `token request failed (HTTP ${res.status}): ${d.error || ''} ${(d.error_description || '').split('\n')[0].slice(0, 200)}`);
  token = d.access_token; tokenAt = Date.now();
  return token;
}

async function api(method, rel, body) {
  const headers = { Authorization: `Bearer ${await accessToken()}`, 'User-Agent': 'dokumenti-store-submit' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${API}/${rel}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) { throw new Fail(3, `${method} ${rel}: network error: ${e.message}`); }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const corr = res.headers.get('MS-CorrelationId');
    const msg = data ? JSON.stringify(data) : text;
    throw new Fail(3, `${method} ${rel}: HTTP ${res.status}${corr ? ` (MS-CorrelationId ${corr})` : ''}: ${msg.slice(0, 1500)}`);
  }
  return data;
}

// ---------- the .appx (a ZIP64 archive): read AppxManifest.xml ----------
function readZipEntry(file, wanted) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557 + 20);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let e = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('not a ZIP archive (no end of central directory)');
    let cdSize = tail.readUInt32LE(e + 12); let cdOff = tail.readUInt32LE(e + 16);
    if ((cdOff === 0xffffffff || cdSize === 0xffffffff) || (e >= 20 && tail.readUInt32LE(e - 20) === 0x07064b50)) {
      if (e < 20 || tail.readUInt32LE(e - 20) !== 0x07064b50) throw new Error('ZIP64 locator missing');
      const recOff = Number(tail.readBigUInt64LE(e - 20 + 8));
      const rec = Buffer.alloc(56); fs.readSync(fd, rec, 0, 56, recOff);
      if (rec.readUInt32LE(0) !== 0x06064b50) throw new Error('ZIP64 end record missing');
      cdSize = Number(rec.readBigUInt64LE(40)); cdOff = Number(rec.readBigUInt64LE(48));
    }
    const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const method = cd.readUInt16LE(p + 10);
      let comp = cd.readUInt32LE(p + 20); let uncomp = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28); const extraLen = cd.readUInt16LE(p + 30); const commentLen = cd.readUInt16LE(p + 32);
      let local = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (name === wanted) {
        const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
        for (let x = 0; x + 4 <= extra.length;) {
          const id = extra.readUInt16LE(x); const len = extra.readUInt16LE(x + 2);
          if (id === 0x0001) {
            let q = x + 4;
            if (uncomp === 0xffffffff) { uncomp = Number(extra.readBigUInt64LE(q)); q += 8; }
            if (comp === 0xffffffff) { comp = Number(extra.readBigUInt64LE(q)); q += 8; }
            if (local === 0xffffffff) { local = Number(extra.readBigUInt64LE(q)); q += 8; }
          }
          x += 4 + len;
        }
        const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, local);
        if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('bad local header');
        const dataOff = local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
        const data = Buffer.alloc(comp); fs.readSync(fd, data, 0, comp, dataOff);
        if (method === 0) return data;
        if (method === 8) return zlib.inflateRawSync(data);
        throw new Error(`unsupported compression method ${method}`);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error(`${wanted} not found in the package`);
  } finally { fs.closeSync(fd); }
}

function manifestInfo(file) {
  const xml = readZipEntry(file, 'AppxManifest.xml').toString('utf8');
  const tag = /<Identity\b([^>]*)>/.exec(xml);
  if (!tag) throw new Error('AppxManifest.xml has no <Identity>');
  const attr = (n) => { const m = new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`).exec(tag[1]); return m ? decodeXml(m[1]) : ''; };
  const langs = [...xml.matchAll(/<Resource\b[^>]*\bLanguage\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
  return { name: attr('Name'), publisher: attr('Publisher'), version: attr('Version'), arch: attr('ProcessorArchitecture') || 'neutral', languages: langs };
}
function decodeXml(s) {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function hashFile(file) { // one pass: sha256 (for the plan) and CRC-32 (for the upload ZIP)
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256'); let crc = 0;
    fs.createReadStream(file, { highWaterMark: 1 << 20 })
      .on('data', (b) => { h.update(b); crc = zlib.crc32(b, crc); })
      .on('error', reject)
      .on('end', () => resolve({ sha256: h.digest('hex'), crc32: crc >>> 0 }));
  });
}

function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number); const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// ---------- the upload ZIP (one stored entry: the .appx at the root) ----------
async function writeUploadZip(appx, entryName, crc, size, dest) {
  if (size >= 0xffffffff) throw new Fail(1, 'package too large for the upload ZIP (4 GB)');
  const name = Buffer.from(entryName, 'utf8');
  const d = new Date(); const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
  local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(size, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10); central.writeUInt16LE(dosTime, 12); central.writeUInt16LE(dosDate, 14); central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(size, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOff = 30 + name.length + size;
  if (cdOff >= 0xffffffff) throw new Fail(1, 'package too large for the upload ZIP (4 GB)');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(cdOff, 16);
  const ws = fs.createWriteStream(dest, { mode: 0o600 });
  const write = (b) => new Promise((res, rej) => ws.write(b, (e) => (e ? rej(e) : res())));
  await write(Buffer.concat([local, name]));
  for await (const chunk of fs.createReadStream(appx, { highWaterMark: 1 << 20 })) await write(chunk);
  await write(Buffer.concat([central, name, end]));
  await new Promise((res, rej) => ws.end((e) => (e ? rej(e) : res())));
}

async function uploadBlockBlob(sasUrl, file) {
  const size = fs.statSync(file).size;
  const count = Math.ceil(size / BLOCK_SIZE);
  if (count > 50000) throw new Error('too many blocks');
  const ids = [];
  const fd = fs.openSync(file, 'r');
  try {
    for (let i = 0; i < count; i++) {
      const len = Math.min(BLOCK_SIZE, size - i * BLOCK_SIZE);
      const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, i * BLOCK_SIZE);
      const id = Buffer.from(`block-${String(i).padStart(6, '0')}`).toString('base64');
      ids.push(id);
      const url = `${sasUrl}&comp=block&blockid=${encodeURIComponent(id)}`;
      for (let attempt = 1; ; attempt++) {
        let status = 0; let detail = '';
        try {
          const r = await fetch(url, { method: 'PUT', headers: { 'x-ms-version': BLOB_VERSION, 'Content-Length': String(len) }, body: buf });
          status = r.status; if (r.status === 201) { await r.arrayBuffer(); break; }
          detail = (await r.text()).slice(0, 300);
        } catch (e) { detail = e.message; }
        if (attempt >= 4) throw new Error(`Put Block ${i + 1}/${count} failed: HTTP ${status} ${detail}`);
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
      if ((i + 1) % 10 === 0 || i + 1 === count) out(`   uploaded ${i + 1}/${count} blocks (${mb(Math.min(size, (i + 1) * BLOCK_SIZE))} of ${mb(size)})`);
    }
  } finally { fs.closeSync(fd); }
  const xml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map((id) => `<Latest>${id}</Latest>`).join('')}</BlockList>`;
  const r = await fetch(`${sasUrl}&comp=blocklist`, {
    method: 'PUT', headers: { 'x-ms-version': BLOB_VERSION, 'Content-Type': 'application/xml', 'x-ms-blob-content-type': 'application/zip' }, body: xml,
  });
  if (r.status !== 201) throw new Error(`Put Block List failed: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// ---------- plan ----------
function notesFor(lang, o) {
  const l = lang.toLowerCase();
  if (l === 'en' || l.startsWith('en-')) return o.notesEn;
  if (l === 'bs' || l.startsWith('bs-')) return o.notesBs;
  return undefined;
}

function printStatusDetails(d) {
  if (!d) return;
  for (const k of ['errors', 'warnings']) for (const x of d[k] || []) out(`   ${k.slice(0, -1)}: ${x.code || ''} ${x.details || ''}`);
  for (const c of d.certificationReports || []) out(`   certification report: ${c.date || ''} ${c.reportUrl ? '(report URL available in Partner Center)' : ''}`);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) { out(USAGE); return 0; }
  const [productName, storeId] = APPS[o.app];
  const pkgPath = path.resolve(o.pkg);
  if (!fs.existsSync(pkgPath) || !fs.statSync(pkgPath).isFile()) throw new Fail(1, `package not found: ${o.pkg}`);
  if (!/\.appx$/i.test(pkgPath)) throw new Fail(1, 'the package must be an .appx file');
  creds = readCredentials();

  const mode = o.commit ? 'COMMIT' : 'DRY RUN (nothing in the Store is changed)';
  out(`Store submission for ${productName} (${storeId}) - ${mode}`);

  // The new package
  let man;
  try { man = manifestInfo(pkgPath); } catch (e) { throw new Fail(1, `cannot read the package manifest: ${e.message}`); }
  const size = fs.statSync(pkgPath).size;
  const { sha256, crc32 } = await hashFile(pkgPath);
  const fileName = path.basename(pkgPath);

  // The app and its submissions (GET only)
  const app = await api('GET', `applications/${storeId}`);
  const problems = [];
  out('');
  out(`Product: ${app.primaryName} | identity ${app.packageIdentityName} | publisher ${app.publisherName}`);
  if (app.pendingApplicationSubmission && app.pendingApplicationSubmission.id) {
    const pid = app.pendingApplicationSubmission.id;
    let st = null; try { st = await api('GET', `applications/${storeId}/submissions/${pid}/status`); } catch (e) { out(`   (status of the pending submission could not be read: ${e.message})`); }
    out(`Pending submission: ${pid}${st ? `, status ${st.status}` : ''}`);
    if (st) printStatusDetails(st.statusDetails);
    problems.push(`a pending submission exists (${pid}); it must be published, or deleted in Partner Center, before an update can be created`);
  } else out('Pending submission: none');

  const lastId = app.lastPublishedApplicationSubmission && app.lastPublishedApplicationSubmission.id;
  if (!lastId) throw new Fail(2, 'the app has no published submission; the first submission must be made in Partner Center');
  const last = await api('GET', `applications/${storeId}/submissions/${lastId}`);
  out(`Last published submission: ${lastId} (${last.friendlyName || 'no name'}, status ${last.status})`);

  const published = (last.applicationPackages || []).filter((p) => p.fileStatus !== 'PendingDelete');
  out('');
  out('Published package(s):');
  if (!published.length) out('   none');
  for (const p of published) out(`   ${p.fileName} | version ${p.version} | ${p.architecture} | ${p.fileStatus} | id ${p.id} | ${(p.targetDeviceFamilies || []).join(', ')}`);
  const pubVersion = published.reduce((v, p) => (cmpVersion(p.version, v) > 0 ? p.version : v), '0.0.0.0');

  out('');
  out('New package:');
  out(`   file     ${fileName}`);
  out(`   size     ${size} bytes (${mb(size)})`);
  out(`   sha256   ${sha256}`);
  out(`   version  ${man.version} | ${man.arch} | languages ${man.languages.join(', ') || '?'}`);
  out(`   identity ${man.name}`);
  out(`   publisher ${man.publisher}`);
  if (man.name !== app.packageIdentityName) problems.push(`package identity "${man.name}" differs from the product's "${app.packageIdentityName}"`);
  if (man.publisher !== app.publisherName) problems.push(`package publisher "${man.publisher}" differs from the product's "${app.publisherName}"`);
  if (!/^\d+\.\d+\.\d+\.0$/.test(man.version)) problems.push(`package version ${man.version} must be x.y.z.0`);
  if (cmpVersion(man.version, pubVersion) <= 0) problems.push(`package version ${man.version} is not higher than the published ${pubVersion}`);
  if (published.some((p) => p.fileName === fileName)) problems.push(`a published package already has the file name ${fileName}`);
  for (const p of published) if (p.architecture && man.arch && p.architecture.toLowerCase() !== man.arch.toLowerCase()) out(`   note: architecture ${man.arch} differs from the published package's ${p.architecture}`);

  out('');
  out('Packages in the new submission:');
  out(`   add      ${fileName} (fileStatus PendingUpload)`);
  for (const p of published) out(`   remove   ${p.fileName} (id ${p.id}, version ${p.version}) -> fileStatus PendingDelete`);

  const langs = Object.keys(last.listings || {});
  out('');
  out(`Listing languages: ${langs.join(', ') || 'none'}`);
  for (const l of langs) {
    const n = notesFor(l, o);
    const prev = ((last.listings[l] || {}).baseListing || {}).releaseNotes || '';
    out(`   ${l}: releaseNotes (previously ${prev ? `"${prev}"` : 'empty'}) ->`);
    if (n === undefined || !String(n).trim()) { out('      (no text supplied)'); problems.push(`no release notes supplied for listing language ${l}${/^(en|bs)/i.test(l) ? '' : ' (this script supplies only en and bs)'}`); continue; }
    out(`      "${n}" (${n.length} characters)`);
    if (n.length > RELEASE_NOTES_MAX) problems.push(`release notes for ${l} are longer than ${RELEASE_NOTES_MAX} characters`);
  }
  if (!langs.length) problems.push('the published submission has no listings');
  out('');
  out('Everything else (pricing, properties, age ratings, listings text and images, notes for certification,');
  out('publish mode, restricted capability justification) stays exactly as cloned from the published submission.');

  out('');
  if (problems.length) {
    out('REFUSED:');
    for (const p of problems) out(`   - ${p}`);
    return 2;
  }
  if (!o.commit) {
    out('Plan OK. Nothing was changed. Run again with --commit to create, upload and commit this submission.');
    return 0;
  }
  return commit({ o, storeId, fileName, pkgPath, size, crc32, published });
}

async function commit({ o, storeId, fileName, pkgPath, size, crc32, published }) {
  out('Creating the submission (a clone of the last published one) ...');
  const sub = await api('POST', `applications/${storeId}/submissions`); // a failure here: exit 3, nothing created
  const sid = sub.id;
  out(`   created submission ${sid} (status ${sub.status})`);
  let step = 'update (PUT)';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dokumenti-store-'));
  try {
    const sasUrl = sub.fileUploadUrl;
    if (!sasUrl) throw new Error('the created submission has no fileUploadUrl');
    const pubIds = new Set(published.map((p) => p.id));
    for (const p of sub.applicationPackages || []) {
      if (pubIds.has(p.id) || p.fileStatus === 'Uploaded') p.fileStatus = 'PendingDelete';
    }
    (sub.applicationPackages = sub.applicationPackages || []).push({
      fileName, fileStatus: 'PendingUpload', minimumDirectXVersion: 'None', minimumSystemRam: 'None',
    });
    for (const l of Object.keys(sub.listings || {})) {
      const bl = sub.listings[l].baseListing || (sub.listings[l].baseListing = {});
      bl.releaseNotes = notesFor(l, o);
    }
    out('Updating the submission (packages, release notes) ...');
    const upd = await api('PUT', `applications/${storeId}/submissions/${sid}`, sub);
    for (const p of upd.applicationPackages || []) out(`   package ${p.fileName}: ${p.fileStatus}${p.version ? ` (version ${p.version})` : ''}`);

    step = 'upload';
    const zipPath = path.join(tmpDir, 'submission.zip');
    out('Writing the upload ZIP ...');
    await writeUploadZip(pkgPath, fileName, crc32, size, zipPath);
    out(`Uploading ${mb(fs.statSync(zipPath).size)} to the submission's blob (block blob) ...`);
    await uploadBlockBlob(sasUrl, zipPath);
    out('   upload complete');

    step = 'commit';
    out('Committing ...');
    await api('POST', `applications/${storeId}/submissions/${sid}/commit`);

    step = 'status';
    const t0 = Date.now(); let st;
    for (;;) {
      st = await api('GET', `applications/${storeId}/submissions/${sid}/status`);
      const waiting = st.status === 'CommitStarted' || (st.status === 'PendingCommit' && Date.now() - t0 < 120000);
      if (!waiting) break;
      if (Date.now() - t0 > POLL_LIMIT_MINUTES * 60000) {
        out(`Status is still ${st.status} after ${POLL_LIMIT_MINUTES} minutes. Submission ${sid}; check later with store-status.sh.`);
        return 5;
      }
      out(`   status ${st.status}; checking again in ${POLL_SECONDS} s`);
      await new Promise((r) => setTimeout(r, POLL_SECONDS * 1000));
    }
    out('');
    out(`Submission ${sid}: status ${st.status}`);
    printStatusDetails(st.statusDetails);
    if (/Failed$/.test(st.status) || st.status === 'PendingCommit') {
      out(stuckHelp(storeId, sid, step));
      return 5;
    }
    out('Committed. Follow certification with dokumenti-ui/scripts/store-status.sh or in Partner Center.');
    return 0;
  } catch (e) {
    out('');
    out(`FAILED at step "${step}": ${e.message}`);
    out(stuckHelp(storeId, sid, step));
    return 4;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function stuckHelp(storeId, sid, step) {
  return [
    `Submission ${sid} of ${storeId} was created and is left in place (step reached: ${step}); it was NOT deleted.`,
    'Its state: dokumenti-ui/scripts/store-status.sh (it shows the pending submission and its status).',
    'To finish it: Partner Center -> the app -> the in-progress submission (note: once a submission made through the',
    'API is edited in Partner Center, the API can no longer change or commit it).',
    `To delete it and start over: Partner Center -> the app -> the in-progress submission -> Delete, or the API call`,
    `DELETE ${API}/applications/${storeId}/submissions/${sid}; then run this script again.`,
  ].join('\n');
}

if (require.main !== module) module.exports = { manifestInfo, writeUploadZip, hashFile, cmpVersion };
else main().then((code) => { process.exitCode = code; }, (e) => {
  if (e instanceof Fail) {
    console.error(`error: ${e.message}`);
    if (e.code === 1) console.error(USAGE);
    process.exitCode = e.code;
  } else { console.error(`error: ${e && e.stack ? e.stack : e}`); process.exitCode = 3; }
});
