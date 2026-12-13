#!/usr/bin/env node
'use strict';
// Pre-publish check of a Dokumenti app's Windows setup.exe on a real Windows PC, driven from the Mac over ssh
// (RELEASING.md "Windows installer check"). The PC side is win-installer-check.ps1 (copied over on each run): settings
// backup + sha256 of every settings file, optional baseline install, the setup under test with /S, the installed
// state checked item by item, settings compared, optional restore. Prints the PC's output and exits 0 only if every
// check passed.
//
//   node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode upgrade \
//     --setup tekst/dist/Slova-1.1.1-win-x64-setup.exe --baseline-release tekst-v1.0.6 --restore-release tekst-v1.0.6
//
//   --app tabele|tekst|skripta|xmlviewer   which app (tekst = Slova, xmlviewer = XML Prikaz)
//   --mode fresh|upgrade|reinstall
//        fresh: the registered copy is uninstalled first (app data kept), then the setup must install from scratch;
//        upgrade: an older version must be registered (install one with --baseline-…); reinstall: the same version.
//   --setup <file> | --setup-release <tag>     the setup.exe under test: a local file (copied to the PC; skipped when
//        the PC already has a file with that sha256) or the published one of a GitHub release (downloaded on the PC,
//        checked against the release notes' sha256(...) line)
//   --baseline <file> | --baseline-release <tag>   installed with /S before the setup under test (upgrade mode)
//   --uninstall-first   uninstall the registered copy (app data kept) before the baseline
//   --restore <file> | --restore-release <tag>     afterwards: uninstall (app data kept) and install this one
//   --host <ssh host>   the Windows PC; default $DOKUMENTI_WIN_HOST (key auth; the remote login shell must be PowerShell, the Windows
//                       OpenSSH default on this PC)
//
// The PC needs nothing installed (PowerShell 5.1, curl.exe and scp/ssh server are part of Windows). Nothing of the
// app may be running there: the check refuses to start otherwise. Files go to %USERPROFILE%\dokumenti-installer-check.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..');
const REMOTE_DIR = 'dokumenti-installer-check'; // under the remote user's home (scp and ssh start there)
const RELEASES = 'https://github.com/omnitaskba/dokumenti/releases/download';

function args(argv) {
  const o = { host: process.env.DOKUMENTI_WIN_HOST };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error('unexpected argument ' + a);
    const k = a.slice(2);
    if (k === 'uninstall-first') { o.uninstallFirst = true; continue; }
    o[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  if (!['tabele', 'tekst', 'skripta', 'xmlviewer'].includes(o.app)) throw new Error('--app tabele|tekst|skripta|xmlviewer');
  if (!['fresh', 'upgrade', 'reinstall'].includes(o.mode)) throw new Error('--mode fresh|upgrade|reinstall');
  if (!o.setup && !o.setupRelease) throw new Error('--setup <file> or --setup-release <tag>');
  if (!o.host) throw new Error('--host <ssh host> (or set DOKUMENTI_WIN_HOST)');
  return o;
}

/** electron-builder's per-app GUID (uninstall key, Software\<GUID>): UUID v5 of the appId in its namespace. */
function appGuid(appId) {
  const ns = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex');
  const h = crypto.createHash('sha1').update(Buffer.concat([ns, Buffer.from(appId)])).digest();
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-');
}

/** What the check asserts for `app`, read from the repository (package.json, installer-win.nsh). */
function appFacts(app) {
  const root = path.join(REPO, app);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const nshFile = path.join(root, 'scripts', 'installer-win.nsh');
  const nsh = fs.readFileSync(nshFile, 'utf8');
  // the NSIS macros are named after the product name without spaces (XML Prikaz: XMLPrikazType); the other apps' names have none
  const macroName = pkg.productName.replace(/\s+/g, '');
  const fileTypes = require('./store-win').fileTypesFromNsh(nshFile, macroName);
  const progIdPrefix = (new RegExp(`!macro ${macroName}Type EXT DESC\\s*\\n\\s*WriteRegStr SHCTX "Software\\\\Classes\\\\([A-Za-z]+)\\.\\$\\{EXT\\}"`).exec(nsh) || [])[1];
  const registeredName = (/WriteRegStr SHCTX "Software\\RegisteredApplications" "([^"]+)"/.exec(nsh) || [])[1];
  if (!progIdPrefix || !registeredName) throw new Error(`cannot read the ProgID / RegisteredApplications name from ${nshFile}`);
  const legacyExe = (/^!define DOKUMENTI_LEGACY_EXE "([^"]+)"/m.exec(nsh) || [])[1];
  const legacyName = legacyExe ? legacyExe.replace(/\.exe$/i, '') : null;
  return {
    app, productName: pkg.productName, version: pkg.version, exe: `${pkg.productName}.exe`, guid: appGuid(pkg.bundleId),
    // settings stay in %APPDATA%\<the name the app had first> (Slova: Tekst; main.js pins userData)
    dataDir: legacyName || pkg.productName,
    fileTypes, progIdPrefix, registeredName,
    legacyExes: legacyExe ? [legacyExe] : [], legacyNames: legacyName ? [legacyName] : [], legacyDirs: legacyName ? [legacyName] : [],
  };
}

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** { file, url, sha256 } of a release's setup.exe, from its assets and its notes' sha256(...) line (gh CLI). */
function releaseSetup(tag) {
  const r = JSON.parse(execFileSync('gh', ['release', 'view', tag, '--repo', 'omnitaskba/dokumenti', '--json', 'assets,body'], { encoding: 'utf8' }));
  const asset = r.assets.map(a => a.name).find(n => /-win-x64-setup\.exe$/.test(n));
  if (!asset) throw new Error(`${tag}: no *-win-x64-setup.exe asset`);
  const m = new RegExp(`^sha256\\(${asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)= ([0-9a-f]{64})\\s*$`, 'm').exec(r.body);
  if (!m) throw new Error(`${tag}: no "sha256(${asset})= <hex>" line in the release notes`);
  return { file: asset, url: `${RELEASES}/${tag}/${asset}`, sha256: m[1] };
}

function ssh(host, command, opts = {}) {
  return spawnSync('ssh', ['-o', 'ServerAliveInterval=30', host, command], { encoding: 'utf8', ...opts });
}

/** A local file -> { file, sha256 } on the PC (copied unless a file with that name and sha256 is already there). */
function upload(host, local, name = path.basename(local)) {
  const hash = sha256(local);
  const have = ssh(host, `$f = Join-Path $env:USERPROFILE '${REMOTE_DIR}\\${name}'; if (Test-Path $f) { (Get-FileHash $f -Algorithm SHA256).Hash }`);
  if ((have.stdout || '').trim().toLowerCase() !== hash) {
    console.log(`copying ${name} (${(fs.statSync(local).size / 1048576).toFixed(1)} MB) to ${host}…`);
    execFileSync('scp', ['-q', local, `${host}:${REMOTE_DIR}/${name}`], { stdio: 'inherit' });
  }
  return { file: name, sha256: hash };
}

function main() {
  const o = args(process.argv.slice(2));
  const facts = appFacts(o.app);
  const r = ssh(o.host, `New-Item -ItemType Directory -Force (Join-Path $env:USERPROFILE '${REMOTE_DIR}') | Out-Null; 'ok'`);
  if (r.status !== 0 || !/ok/.test(r.stdout)) throw new Error(`ssh ${o.host} failed: ${r.stderr || r.stdout}`);
  const pick = (file, tag) => (file ? upload(o.host, path.resolve(file)) : tag ? releaseSetup(tag) : null);
  const cfg = {
    ...facts, mode: o.mode, uninstallFirst: !!o.uninstallFirst,
    setup: pick(o.setup, o.setupRelease), baseline: pick(o.baseline, o.baselineRelease), restore: pick(o.restore, o.restoreRelease),
  };
  // the setup under test must be this version of this app
  // (download file names use the product name without spaces: XMLPrikaz-…; Tabele, Slova, Skripta unchanged)
  const want = `${facts.productName.replace(/\s+/g, '')}-${facts.version}-win-x64-setup.exe`;
  if (o.setup && path.basename(o.setup) !== want) throw new Error(`--setup is ${path.basename(o.setup)}, but ${o.app}/package.json says ${want}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'win-installer-check-'));
  const cfgFile = path.join(tmp, `check-${o.app}-${o.mode}.json`);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
  execFileSync('scp', ['-q', path.join(__dirname, 'win-installer-check.ps1'), cfgFile, `${o.host}:${REMOTE_DIR}/`], { stdio: 'inherit' });
  fs.rmSync(tmp, { recursive: true, force: true });
  const run = spawnSync('ssh', ['-o', 'ServerAliveInterval=30', o.host,
    `powershell -NoProfile -ExecutionPolicy Bypass -File $env:USERPROFILE\\${REMOTE_DIR}\\win-installer-check.ps1 -Config $env:USERPROFILE\\${REMOTE_DIR}\\${path.basename(cfgFile)}`],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1048576 });
  process.stdout.write(run.stdout || '');
  const line = (run.stdout || '').split(/\r?\n/).reverse().find(l => l.startsWith('RESULT '));
  if (!line) { console.error(`no RESULT line (ssh exit ${run.status})`); process.exit(2); }
  const res = JSON.parse(line.slice(7));
  console.log(`\n${facts.productName} ${o.mode}: setup exit code ${res.exitCode}, ${res.passed} checks passed, ${res.failed} failed` +
    (res.failed ? `: ${res.failures.join('; ')}` : '') + (res.refused ? ` (refused: ${res.refused})` : ''));
  process.exit(run.status === 0 && !res.failed && !res.refused ? 0 : 1);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('win-installer-check: ' + e.message); process.exit(2); }
}
module.exports = { appGuid, appFacts, releaseSetup };
