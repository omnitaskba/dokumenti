'use strict';
// Dokumenti in-app updater, Windows path (auto.kind 'installer', API.md §4): download the setup .exe from the release
// URL into a fresh temp folder (redirects followed, https only, progress, size check, sha256 check), then start it
// detached once the app has saved everything and is quitting; old download folders are removed later (cleanupDownloads). Plain Node with injected fetch / fs / spawn, so the logic
// is unit-tested on any platform (update/test.js); it only RUNS on Windows. Shared, copied into src/main/generated/.
const crypto = require('crypto');
const nodeFs = require('fs');
const os = require('os');
const path = require('path');
const server = (() => { try { return require('./support-server'); } catch (e) { return require('../support/support-server'); } })();

const MAX_BYTES = 1024 * 1024 * 1024; // refuse anything absurd even without a size from the server
const MAX_REDIRECTS = 5;

class InstallerError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// Follows up to MAX_REDIRECTS redirects by hand so every hop can be checked: the first URL must be a release download
// (github.com/omnitaskba/dokumenti/releases/download/…), later hops must stay on https (GitHub's CDN).
async function open(url, { fetchImpl, signal }) {
  if (!server.isReleaseUrl(url, 'download')) throw new InstallerError('url', 'not a release download URL');
  let current = url;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetchImpl(current, { method: 'GET', redirect: 'manual', signal, headers: { Accept: 'application/octet-stream' } });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers && (typeof res.headers.get === 'function' ? res.headers.get('location') : res.headers.location);
      let next;
      try { next = new URL(loc, current); } catch (e) { throw new InstallerError('redirect', 'bad redirect'); }
      if (next.protocol !== 'https:' || next.username || next.password) throw new InstallerError('redirect', 'redirect to a non-https URL');
      current = next.href;
      continue;
    }
    if (res.status !== 200 || !res.body) throw new InstallerError('http', 'HTTP ' + res.status);
    return res;
  }
  throw new InstallerError('redirect', 'too many redirects');
}

// Async iterable of Uint8Array chunks from a fetch body (web ReadableStream or Node stream / iterable).
async function* chunks(body) {
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; }
  }
  for await (const c of body) yield c;
}

// -> { file, size, sha256 }. Throws InstallerError: url | redirect | http | size | sha256 | write | aborted.
// expected: { size, sha256 } from the server (either may be null; a null sha256 is refused unless allowUnverified).
async function download(url, expected, { fetchImpl = globalThis.fetch, fs = nodeFs, tmpdir = os.tmpdir(), onProgress = () => {}, signal,
  allowUnverified = false, mkdtemp } = {}) {
  const exp = expected || {};
  if (!allowUnverified && !(typeof exp.sha256 === 'string' && /^[0-9a-f]{64}$/.test(exp.sha256))) throw new InstallerError('sha256', 'no checksum to verify against');
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'setup.exe');
  if (!/^[\w.+-]{1,120}\.exe$/i.test(name)) throw new InstallerError('url', 'unexpected file name');
  const res = await open(url, { fetchImpl, signal });
  const lenHeader = res.headers && (typeof res.headers.get === 'function' ? res.headers.get('content-length') : res.headers['content-length']);
  const total = exp.size || (Number(lenHeader) > 0 ? Number(lenHeader) : null);
  if (exp.size && Number(lenHeader) > 0 && Number(lenHeader) !== exp.size) throw new InstallerError('size', 'size differs from the release');
  const dir = (mkdtemp || (p => fs.mkdtempSync(p)))(path.join(tmpdir, 'dokumenti-update-'));
  const file = path.join(dir, name);
  const hash = crypto.createHash('sha256');
  let got = 0;
  let fd;
  try {
    fd = fs.openSync(file, 'w');
    for await (const c of chunks(res.body)) {
      if (signal && signal.aborted) throw new InstallerError('aborted', 'cancelled');
      const buf = Buffer.from(c);
      got += buf.length;
      if (got > (exp.size || MAX_BYTES)) throw new InstallerError('size', 'larger than expected');
      hash.update(buf);
      fs.writeSync(fd, buf);
      onProgress(total ? (got / total) * 100 : null, got, total);
    }
    fs.closeSync(fd);
    fd = undefined;
    if (exp.size && got !== exp.size) throw new InstallerError('size', `got ${got} bytes, expected ${exp.size}`);
    const sha = hash.digest('hex');
    if (exp.sha256 && sha !== exp.sha256) throw new InstallerError('sha256', 'checksum mismatch');
    return { file, size: got, sha256: sha };
  } catch (e) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (err) { /* ignore */ } }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* ignore */ }
    if (e instanceof InstallerError) throw e;
    throw new InstallerError(signal && signal.aborted ? 'aborted' : 'write', String(e && e.message || e));
  }
}

// Starts the downloaded installer on its own (it outlives the app, which quits right after). Never through a shell.
// The app is still quitting when it starts; the installer (each app's scripts/installer-win.nsh, customCheckAppRunning)
// waits up to 30 s for it to exit before it asks to close it.
function launch(file, { spawn = require('child_process').spawn, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new InstallerError('platform', 'the installer only runs on Windows');
  if (!path.isAbsolute(file) || !/\.exe$/i.test(file)) throw new InstallerError('url', 'not an installer path');
  const child = spawn(file, [], { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
  if (child && typeof child.unref === 'function') child.unref();
  return child;
}

// ---------------------------------------------------------------- cleaning up old downloads

// download() puts each installer into its own fs.mkdtemp folder "<tmpdir>/dokumenti-update-XXXXXX" (6 random
// characters), and the installer runs from there, so it cannot be deleted right away. Old ones are removed later
// (update-main.js, a while after the app started, when no update of this app is in progress). Only folders whose name
// is exactly that pattern, directly in the temp folder, that hold nothing but plain files, and in which nothing changed
// for STALE_MS (another Dokumenti app may be downloading into its own folder right now) are removed; never a link, never
// anything below a sub-folder.
const DOWNLOAD_DIR_RE = /^dokumenti-update-[A-Za-z0-9]{6}$/;
const STALE_MS = 60 * 60 * 1000;

// Pure decision. entries: [{ name, dir: boolean (a real directory, not a link), files: [{ name, file: boolean (a plain
// file, not a link or folder), mtimeMs }], mtimeMs }]. -> names to delete.
function staleDownloads(entries, now, { staleMs = STALE_MS, keep = [] } = {}) {
  const out = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.name !== 'string' || !DOWNLOAD_DIR_RE.test(e.name) || e.dir !== true || keep.includes(e.name)) continue;
    const files = Array.isArray(e.files) ? e.files : null;
    if (!files || files.some(f => !f || f.file !== true || typeof f.name !== 'string' || /[\\/]/.test(f.name) || f.name === '..' || f.name === '.')) continue;
    const newest = Math.max(e.mtimeMs, ...files.map(f => f.mtimeMs));
    if (!Number.isFinite(newest) || !Number.isFinite(now) || now - newest < staleMs) continue;
    out.push(e.name);
  }
  return out;
}

// Reads <tmpdir>, deletes what staleDownloads() picks: its files one by one, then the empty folder. Never throws
// (a file still in use, e.g. a running installer on Windows, stays until the next time). -> names removed
function cleanupDownloads({ fs = nodeFs, tmpdir = os.tmpdir(), now = Date.now(), staleMs = STALE_MS, keep = [] } = {}) {
  const removed = [];
  let entries;
  try {
    entries = fs.readdirSync(tmpdir, { withFileTypes: true })
      .filter(d => DOWNLOAD_DIR_RE.test(d.name))
      .map(d => {
        const dir = path.join(tmpdir, d.name);
        try {
          const st = fs.lstatSync(dir);
          if (!st.isDirectory() || st.isSymbolicLink()) return { name: d.name, dir: false };
          const files = fs.readdirSync(dir).map(n => {
            const fst = fs.lstatSync(path.join(dir, n));
            return { name: n, file: fst.isFile() && !fst.isSymbolicLink(), mtimeMs: fst.mtimeMs };
          });
          return { name: d.name, dir: true, files, mtimeMs: st.mtimeMs };
        } catch (e) { return { name: d.name, dir: false }; }
      });
  } catch (e) { return removed; }
  for (const name of staleDownloads(entries, now, { staleMs, keep })) {
    const dir = path.join(tmpdir, name);
    const entry = entries.find(e => e.name === name);
    try {
      for (const f of entry.files) fs.unlinkSync(path.join(dir, f.name));
      fs.rmdirSync(dir);
      removed.push(name);
    } catch (e) { /* in use or gone: next time */ }
  }
  return removed;
}

module.exports = { download, launch, InstallerError, MAX_REDIRECTS, DOWNLOAD_DIR_RE, STALE_MS, staleDownloads, cleanupDownloads };
