'use strict';
// Dokumenti in-app updater, Windows path (auto.kind 'installer', API.md §4): download the setup .exe from the release
// URL into a fresh temp folder (redirects followed, https only, progress, size check, sha256 check), then start it
// detached once the app has saved everything and is quitting. Plain Node with injected fetch / fs / spawn, so the logic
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
function launch(file, { spawn = require('child_process').spawn, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new InstallerError('platform', 'the installer only runs on Windows');
  if (!path.isAbsolute(file) || !/\.exe$/i.test(file)) throw new InstallerError('url', 'not an installer path');
  const child = spawn(file, [], { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
  if (child && typeof child.unref === 'function') child.unref();
  return child;
}

module.exports = { download, launch, InstallerError, MAX_REDIRECTS };
