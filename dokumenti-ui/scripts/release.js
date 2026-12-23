'use strict';
// Signed + notarised release builds for the Dokumenti apps (Tabele, Tekst, ...): Developer ID signature with the
// hardened runtime, the app notarised and stapled BEFORE it goes into the DMG (so the copy a user drags out of the
// DMG carries its own ticket and opens offline), then a signed, notarised and stapled DMG. Node built-ins and
// Apple's CLI tools only (security, codesign, spctl, hdiutil, ditto, lipo, xcrun notarytool/stapler).
// Details, one-time setup and the checklist: ../docs/RELEASING.md.
//
// Used by each app's scripts/build.js behind --release:
//   release.run({ appName, version, root, entitlements, packageApp, argv, fileBase, tag })
//     fileBase: download file names (default appName; "XMLPrikaz" for "XML Prikaz": GitHub turns spaces into dots)
//     tag: the release tag's app part (default appName lower-cased; "xmlviewer" for XML Prikaz)
//     packageApp: async ({ arch, publicRelease }) => path of the packaged, NOT ad-hoc-signed App.app
//   release.bundleMetadata(pkg, root) -> @electron/packager options for Info.plist (bundle id, versions, copyright, ...)
//   Flags: --skip-notarize (sign + DMG only), --dry-run (no packaging; prints every command it would run against the
//   bundle already in dist/), --universal (arm64 + x86_64 app via @electron/universal; default arm64).
// Env: DOKUMENTI_TEAM_ID (default 22FX9VSZ3M), DOKUMENTI_NOTARY_PROFILE (default dokumenti-notary),
//      DOKUMENTI_SIGN_IDENTITY (SHA-1 of the identity to use when several match),
//      DOKUMENTI_NOTARY_KEY + DOKUMENTI_NOTARY_KEY_ID + DOKUMENTI_NOTARY_ISSUER (App Store Connect API key used
//      directly instead of a keychain profile; all three or none).
// Self-test of the pure parts and the step order: node release.js --self-test [path/to/App.app ...]
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DEFAULT_TEAM_ID = '22FX9VSZ3M';
const DEFAULT_PROFILE = 'dokumenti-notary';

// ---------- pure helpers ----------

// `security find-identity -v -p codesigning` lines look like:
//   1) 0123…ABCD "Developer ID Application: Some Org (22FX9VSZ3M)"
function parseIdentities(output, teamId = DEFAULT_TEAM_ID) {
  const re = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application: .+ \(([A-Z0-9]+)\))"\s*$/;
  const seen = new Set();
  const out = [];
  for (const line of String(output).split('\n')) {
    const m = re.exec(line);
    if (!m || m[3] !== teamId || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ hash: m[1], name: m[2] });
  }
  return out;
}

// Returns { identity } or { problem, fix } (one identity must match; DOKUMENTI_SIGN_IDENTITY picks among several).
function pickIdentity(output, teamId = DEFAULT_TEAM_ID, wanted = '') {
  const ids = parseIdentities(output, teamId);
  if (wanted) {
    const hit = ids.find(i => i.hash === wanted.toUpperCase());
    return hit ? { identity: hit } : {
      problem: `DOKUMENTI_SIGN_IDENTITY=${wanted} is not a valid "Developer ID Application: … (${teamId})" identity in the keychain.`,
      fix: 'unset it, or pick a hash from: security find-identity -v -p codesigning',
    };
  }
  if (ids.length === 1) return { identity: ids[0] };
  if (!ids.length) return {
    problem: `Developer ID Application certificate for team ${teamId} is not installed (security find-identity -v -p codesigning lists no "Developer ID Application: … (${teamId})" identity).`,
    fix: 'double-click the downloaded developerID_application.cer to add it to the login keychain (its private key is already there), then check: security find-identity -v -p codesigning',
  };
  return {
    problem: `${ids.length} "Developer ID Application: … (${teamId})" identities found: ${ids.map(i => `${i.hash} "${i.name}"`).join(', ')}.`,
    fix: 'delete the old certificate in Keychain Access, or choose one with DOKUMENTI_SIGN_IDENTITY=<sha1>',
  };
}

const dmgName = (appName, version, arch = 'arm64') => `${appName}-${version}-${arch}.dmg`;
// The in-app updater's payload (Squirrel.Mac only installs ZIP updates; dokumenti-server's feed picks `*.zip` with the
// arch token): the stapled .app itself at the top level of the archive.
const zipName = (appName, version, arch = 'arm64') => `${appName}-${version}-${arch}.zip`;
// ditto keeps symlinks (Frameworks/*/Versions/Current), modes and extended attributes, so the signature still verifies
// after unpacking; --sequesterRsrc puts resource forks/xattrs in __MACOSX like the Finder; --keepParent stores App.app/.
const updateZipArgs = (app, zip) => ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip];
// The renderer's source maps (scripts/bundle.js leaves them in dist/sourcemaps/<version>/, never in the app) as a release
// asset for symbolicate.js. A .tar.gz, never a .zip: the update server (server/src/updates.js classifyAsset) takes any
// non-Windows .zip asset for a macOS update ZIP.
const sourcemapsName = (appName, version) => `${appName}-${version}-sourcemaps.tar.gz`;

// Mach-O header: { filetype } for thin or fat (first slice) binaries, else null.
const MH_EXECUTE = 2;
function machO(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(32);
    if (fs.readSync(fd, b, 0, 32, 0) < 16) return null;
    const be = b.readUInt32BE(0);
    if (be === 0xcafebabe || be === 0xcafebabf) { // fat (32/64-bit offsets): read the first slice
      if (b.readUInt32BE(4) === 0 || b.readUInt32BE(4) > 30) return null; // also rules out Java class files
      const off = be === 0xcafebabe ? b.readUInt32BE(16) : Number(b.readBigUInt64BE(16));
      const h = Buffer.alloc(16);
      if (fs.readSync(fd, h, 0, 16, off) < 16) return null;
      return headerType(h);
    }
    return headerType(b);
  } catch (e) {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
function headerType(b) {
  const le = b.readUInt32LE(0);
  if (le === 0xfeedfacf || le === 0xfeedface) return { filetype: b.readUInt32LE(12) };
  const be = b.readUInt32BE(0);
  if (be === 0xfeedfacf || be === 0xfeedface) return { filetype: b.readUInt32BE(12) };
  return null;
}

function bundleExecutable(bundle) {
  if (bundle.endsWith('.framework')) {
    // the framework's own binary lives in Versions/<X>/<Name>; signing the bundle signs it
    return { framework: path.basename(bundle, '.framework') };
  }
  let exe = path.basename(bundle, '.app');
  try {
    const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8'));
    if (m) exe = m[1];
  } catch (e) { /* binary plist or missing: fall back to the bundle name */ }
  return { file: path.join(bundle, 'Contents', 'MacOS', exe) };
}

// Ordered inside-out list of what to sign: a post-order walk (everything inside a bundle before the bundle),
// symlinks skipped (Versions/Current etc.), bundle main executables left to their bundle's signature.
// kind: dylib | node | executable | library | framework | helper-app | app; entitlements only on executables.
function signTargets(appPath) {
  const targets = [];
  const covered = new Set(); // main executables signed together with their bundle
  const walk = (dir, owner) => {
    const isBundle = dir !== appPath && /\.(app|framework)$/.test(dir);
    const ownerHere = isBundle || dir === appPath ? { dir, ...bundleExecutable(dir) } : owner;
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(p, ownerHere); continue; }
      if (!st.isFile()) continue;
      const fw = ownerHere.framework ? ownerHere : null;
      if (ownerHere.file === p) { covered.add(p); continue; }
      if (fw && path.dirname(path.dirname(p)) === path.join(fw.dir, 'Versions') && name === fw.framework) { covered.add(p); continue; }
      const mo = machO(p);
      if (!mo) continue;
      const kind = name.endsWith('.dylib') ? 'dylib' : name.endsWith('.node') ? 'node'
        : mo.filetype === MH_EXECUTE ? 'executable' : 'library';
      targets.push({ path: p, kind, entitlements: kind === 'executable' });
    }
    if (dir === appPath) targets.push({ path: dir, kind: 'app', entitlements: true });
    else if (isBundle) {
      const kind = dir.endsWith('.app') ? 'helper-app' : 'framework';
      targets.push({ path: dir, kind, entitlements: kind === 'helper-app' });
    }
  };
  walk(appPath, null);
  return targets;
}

function codesignArgs(target, identity, entitlements) {
  return ['--force', '--sign', identity, '--timestamp', '--options', 'runtime',
    ...(target.entitlements ? ['--entitlements', entitlements] : []), target.path];
}



const quote = a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);

// ---------- bundle metadata ----------

// CFBundleVersion: UTC YYYYMMDDHHmm, kept strictly increasing across builds on this machine by dist/.build-number
// (two builds in the same minute get +1).
function buildNumber(root, now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  let n = Number(`${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}`);
  const file = root && path.join(root, 'dist', '.build-number');
  if (file) {
    let last = 0;
    try { last = Number(fs.readFileSync(file, 'utf8').trim()) || 0; } catch (e) { /* first build */ }
    if (n <= last) n = last + 1;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(n) + '\n');
  }
  return String(n);
}

// The minimum macOS the Electron in node_modules declares (its own Info.plist), so the app never claims less.
function electronMinimumSystemVersion(root) {
  const plist = path.join(path.dirname(require.resolve('electron/package.json', { paths: [root] })), 'dist', 'Electron.app', 'Contents', 'Info.plist');
  const m = /<key>LSMinimumSystemVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(plist, 'utf8'));
  if (!m) throw new Error(`no LSMinimumSystemVersion in ${plist}`);
  return m[1];
}

const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// @electron/packager options for Info.plist. package.json is the one place for: bundleId (CFBundleIdentifier; must be
// final before the first public release), version (CFBundleShortVersionString), copyright (NSHumanReadableCopyright).
function bundleMetadata(pkg, root, { now } = {}) {
  if (!BUNDLE_ID.test(pkg.bundleId || '')) throw new Error(`package.json "bundleId" missing or not a reverse-DNS identifier: ${JSON.stringify(pkg.bundleId)}`);
  if (!pkg.copyright) throw new Error('package.json "copyright" missing');
  return {
    appBundleId: pkg.bundleId,
    appVersion: pkg.version,
    buildVersion: buildNumber(root, now),
    appCopyright: pkg.copyright,
    appCategoryType: 'public.app-category.productivity',
    extendInfo: { LSMinimumSystemVersion: electronMinimumSystemVersion(root), NSHumanReadableCopyright: pkg.copyright },
  };
}

// ---------- runner ----------

class ReleaseError extends Error {}
const fail = msg => { throw new ReleaseError(msg); };

// run(cmd, args, label, { capture, allowFail }) -> { status, stdout, stderr }; throws on failure unless allowFail.
// `mask` values (API key id / issuer) are printed as <redacted>; `exec` replaces spawnSync (self-test).
function makeRunner(dryRun, { exec = null, mask = [], log = console.log } = {}) {
  const show = a => (mask.includes(a) ? '<redacted>' : quote(a));
  return function run(cmd, args, label, { capture = false, allowFail = false } = {}) {
    log((dryRun ? '[dry-run] $ ' : '$ ') + [cmd, ...args].map(show).join(' '));
    if (dryRun) return { status: 0, stdout: '', stderr: '' };
    const r = exec ? exec(cmd, args, { capture }) : spawnSync(cmd, args, { encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit', maxBuffer: 64 << 20 });
    if (r.error) fail(`${label}: could not run ${cmd} (${r.error.message})`);
    if (r.status !== 0 && !allowFail) {
      if (capture) process.stderr.write((r.stdout || '') + (r.stderr || ''));
      fail(`${label}: ${cmd} exited with status ${r.status}`);
    }
    return r;
  };
}

// ---------- notary credentials ----------

// Two modes, chosen automatically: the three DOKUMENTI_NOTARY_KEY* variables (an App Store Connect API key used
// directly) when they are set, otherwise the keychain profile (which itself may hold an Apple ID + app-specific
// password or an API key: notarytool handles both the same way).
function notaryAuth(env = process.env) {
  const key = env.DOKUMENTI_NOTARY_KEY, keyId = env.DOKUMENTI_NOTARY_KEY_ID, issuer = env.DOKUMENTI_NOTARY_ISSUER;
  if (key || keyId || issuer) {
    if (!(key && keyId && issuer)) return { mode: 'api-key', problem: 'DOKUMENTI_NOTARY_KEY, DOKUMENTI_NOTARY_KEY_ID and DOKUMENTI_NOTARY_ISSUER must be set together (or none of them, to use the keychain profile)' };
    return { mode: 'api-key', args: ['--key', key, '--key-id', keyId, '--issuer', issuer], mask: [keyId, issuer], describe: `App Store Connect API key ${path.basename(key)} (from DOKUMENTI_NOTARY_KEY*)` };
  }
  const profile = env.DOKUMENTI_NOTARY_PROFILE || DEFAULT_PROFILE;
  return { mode: 'profile', profile, args: ['--keychain-profile', profile], mask: [], describe: `keychain profile "${profile}"` };
}

function profileFix(profile, teamId) {
  return [
    `create the notarytool keychain profile once, in either of two ways (notarytool asks for any secret itself; nothing is stored in the repo):`,
    `        a) Apple ID + app-specific password (make one at account.apple.com → Sign-In and Security → App-Specific Passwords):`,
    `             xcrun notarytool store-credentials "${profile}" --apple-id <your Apple ID email> --team-id ${teamId}`,
    `        b) App Store Connect API key (App Store Connect → Users and Access → Integrations → Team Keys; download the .p8 once):`,
    `             xcrun notarytool store-credentials "${profile}" --key <path/to/AuthKey_KEYID.p8> --key-id <key ID> --issuer <issuer ID>`,
    `        then check: xcrun notarytool history --keychain-profile "${profile}"   (or sign only: npm run release -- --skip-notarize)`,
  ].join('\n');
}

// ---------- preflight ----------

function preflight({ teamId, auth, skipNotarize, spawn = spawnSync }) {
  const problems = [];
  let identity = null;
  const ids = spawn('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  if (ids.status !== 0) problems.push({ problem: 'security find-identity failed: ' + (ids.stderr || '').trim(), fix: 'check the login keychain is unlocked' });
  else {
    const pick = pickIdentity(ids.stdout, teamId, process.env.DOKUMENTI_SIGN_IDENTITY || '');
    if (pick.identity) identity = pick.identity; else problems.push(pick);
  }
  if (!skipNotarize) {
    if (auth.problem) problems.push({ problem: auth.problem, fix: 'see docs/RELEASING.md (one-time setup)' });
    else if (auth.mode === 'api-key' && !fs.existsSync(auth.args[1])) {
      problems.push({ problem: `DOKUMENTI_NOTARY_KEY points to a file that does not exist (${auth.args[1]})`, fix: 'point it at the downloaded AuthKey_<key id>.p8' });
    } else {
      const h = spawn('xcrun', ['notarytool', 'history', ...auth.args], { encoding: 'utf8' });
      if (h.status !== 0) {
        const why = ((h.stderr || '') + (h.stdout || '')).split('\n').map(s => s.trim()).find(Boolean) || `exit ${h.status}`;
        problems.push(auth.mode === 'profile'
          ? { problem: `notarytool keychain profile "${auth.profile}" is not usable (${why.replace(/^Error:\s*/, '')}).`, fix: profileFix(auth.profile, teamId) }
          : { problem: `the App Store Connect API key in DOKUMENTI_NOTARY_KEY* was rejected (${why.replace(/^Error:\s*/, '')}).`, fix: 'check the key file, key ID and issuer ID (App Store Connect → Users and Access → Integrations), or unset them to use the keychain profile' });
      }
    }
  }
  return { identity, problems };
}

// ---------- architecture check ----------

const ARCHS = { arm64: ['arm64'], universal: ['arm64', 'x86_64'] };
// The app's main executable, every helper app's executable and the Electron Framework binary.
function archTargets(app) {
  const fw = path.join(app, 'Contents', 'Frameworks');
  const out = [bundleExecutable(app).file, path.join(fw, 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework')];
  for (const n of fs.existsSync(fw) ? fs.readdirSync(fw).sort() : []) if (n.endsWith('.app')) out.push(bundleExecutable(path.join(fw, n)).file);
  return out;
}

// ---------- notarisation ----------

function notarise(sh, { file, auth, dryRun, label }) {
  console.log(`release: notarising ${path.basename(file)} with the ${auth.describe} (usually a few minutes)…`);
  const sub = sh('xcrun', ['notarytool', 'submit', file, ...auth.args, '--wait', '--output-format', 'json'], `notarisation submit (${label})`, { capture: true, allowFail: true });
  if (dryRun) {
    console.log(`[dry-run] on a status other than Accepted: xcrun notarytool log <submission id> ${auth.args.map(a => (auth.mask.includes(a) ? '<redacted>' : quote(a))).join(' ')}`);
    return { id: '<dry-run>', status: 'Accepted' };
  }
  let res = null;
  try { res = JSON.parse(sub.stdout); } catch (e) { /* not JSON: handled below */ }
  if (!res || !res.id) {
    process.stderr.write((sub.stdout || '') + (sub.stderr || ''));
    fail(`notarisation submit (${label}) failed (notarytool exit ${sub.status})`);
  }
  console.log(`release: notarisation ${label} ${res.id}: ${res.status}`);
  if (res.status !== 'Accepted') {
    sh('xcrun', ['notarytool', 'log', res.id, ...auth.args], `fetching the notarisation log (${label})`, { allowFail: true });
    fail(`notarisation ${res.id} (${label}) ended with status ${res.status} (log above)`);
  }
  return res;
}

// ---------- main flow ----------

// Steps (each prints its command): preflight → package → sign the app inside-out → verify (codesign, hardened
// runtime, architectures) → [zip with ditto → notarise the app → staple + validate the app] → update ZIP of the (stapled)
// app for the in-app updater → DMG from the (stapled) app → sign + verify the DMG → [notarise the DMG → staple + validate
// the DMG] → Gatekeeper checks → paths, sizes, sha256 of the DMG and the ZIP.
async function run({ appName, version, root, entitlements, packageApp, argv = process.argv, exec = null, spawn = spawnSync, env = process.env,
  fileBase = appName, tag = appName.toLowerCase() }) {
  const dryRun = argv.includes('--dry-run');
  const skipNotarize = argv.includes('--skip-notarize');
  const arch = argv.includes('--universal') ? 'universal' : 'arm64';
  const teamId = env.DOKUMENTI_TEAM_ID || DEFAULT_TEAM_ID;
  const auth = notaryAuth(env);
  const sh = makeRunner(dryRun, { exec, mask: auth.mask || [] });
  const notarisations = [];
  try {
    if (argv.includes('--install')) fail('--install is for local ad-hoc builds; it cannot be combined with --release');
    if (!fs.existsSync(entitlements)) fail(`entitlements file missing: ${entitlements}`);

    // 1. preflight
    console.log(`release: preflight (team ${teamId}, ${arch}${skipNotarize ? ', notarisation skipped' : `, notary ${auth.describe || auth.mode}`})`);
    const pf = preflight({ teamId, auth, skipNotarize, spawn });
    if (pf.problems.length) {
      const lines = pf.problems.map(p => `  missing: ${p.problem}\n      fix: ${p.fix}`).join('\n');
      if (!dryRun) {
        console.error(`release: preflight failed, nothing was built.\n${lines}`);
        return 1;
      }
      console.log(`release: preflight would fail (continuing because of --dry-run):\n${lines}`);
    }
    const identity = pf.identity || { hash: `Developer ID Application: <not installed> (${teamId})`, name: '(placeholder)' };
    console.log(`release: signing identity ${pf.identity ? `${identity.hash} "${identity.name}"` : identity.hash}`);

    // 2. package (no ad-hoc signature)
    let app;
    if (dryRun) {
      app = path.join(root, 'dist', `${appName}-darwin-${arch}`, `${appName}.app`);
      if (!fs.existsSync(app)) fail(`--dry-run needs an existing bundle at ${app}; run a ${arch} build first`);
      console.log(`[dry-run] would package ${appName}.app (${arch}) with @electron/packager (no ad-hoc signature); using the existing ${path.relative(root, app)}`);
    } else {
      app = await packageApp({ arch, publicRelease: !skipNotarize });
      if (!app || !fs.existsSync(app)) fail('packaging did not produce an app bundle');
    }

    // 3. sign inside-out with the hardened runtime
    const targets = signTargets(app);
    console.log(`release: signing ${targets.length} targets inside-out`);
    for (const t of targets) sh('codesign', codesignArgs(t, identity.hash, entitlements), `signing ${path.relative(app, t.path) || path.basename(app)}`);
    sh('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], 'codesign verification of the app');
    const runtime = sh('codesign', ['--display', '--verbose=2', app], 'reading the app signature', { capture: true });
    if (!dryRun && !/flags=0x[0-9a-f]+\([^)]*runtime/.test(runtime.stderr + runtime.stdout)) fail('the app signature does not have the hardened runtime flag');
    for (const bin of archTargets(app)) {
      const r = sh('lipo', ['-archs', bin], `architectures of ${path.relative(app, bin)}`, { capture: true });
      if (dryRun) continue;
      const got = r.stdout.trim().split(/\s+/).sort();
      if (got.join(' ') !== ARCHS[arch].join(' ')) fail(`${path.relative(app, bin)} has architectures ${got.join(' ') || '(none)'}, expected ${ARCHS[arch].join(' ')}`);
    }
    if (!dryRun) console.log(`release: architectures ok (${ARCHS[arch].join(' + ')}) for the main executable, the helpers and Electron Framework`);

    const dist = path.join(root, 'dist');
    // 4. notarise + staple the app itself, so the copy inside the DMG opens offline
    if (!skipNotarize) {
      const zip = path.join(dist, `${fileBase}-${version}-${arch}-notarize.zip`);
      sh('rm', ['-f', zip], 'removing an old notarisation zip');
      sh('ditto', ['-c', '-k', '--keepParent', app, zip], 'zipping the app for notarisation');
      notarisations.push({ what: 'app', ...notarise(sh, { file: zip, auth, dryRun, label: 'app' }) });
      sh('rm', ['-f', zip], 'removing the notarisation zip');
      sh('xcrun', ['stapler', 'staple', app], 'stapling the app');
      sh('xcrun', ['stapler', 'validate', app], 'validating the app ticket');
    }

    // 5. the in-app updater's ZIP (Squirrel.Mac) from the same signed, notarised and stapled app as the DMG
    const updZip = path.join(dist, zipName(fileBase, version, arch));
    sh('rm', ['-f', updZip], 'removing an old update ZIP');
    sh('ditto', updateZipArgs(app, updZip), 'zipping the app for the in-app updater (Squirrel.Mac)');

    // 6. DMG from the (stapled) app
    const dmg = path.join(dist, dmgName(fileBase, version, arch));
    const stage = path.join(dist, `.dmg-${fileBase}`);
    sh('rm', ['-rf', stage, dmg], 'cleaning the DMG staging folder');
    sh('mkdir', ['-p', stage], 'creating the DMG staging folder');
    sh('ditto', [app, path.join(stage, `${appName}.app`)], 'copying the app into the DMG staging folder');
    sh('ln', ['-s', '/Applications', path.join(stage, 'Applications')], 'adding the /Applications link');
    sh('hdiutil', ['create', '-volname', appName, '-srcfolder', stage, '-fs', 'HFS+', '-format', 'UDZO', '-ov', dmg], 'creating the DMG');
    sh('rm', ['-rf', stage], 'removing the DMG staging folder');
    sh('codesign', ['--force', '--sign', identity.hash, '--timestamp', dmg], 'signing the DMG');
    sh('codesign', ['--verify', '--strict', '--verbose=2', dmg], 'codesign verification of the DMG');

    // 7. notarise + staple the DMG, Gatekeeper checks
    if (skipNotarize) {
      console.log('release: --skip-notarize: not notarised. Gatekeeper check below is informational (expect "Unnotarized Developer ID").');
      sh('spctl', ['-a', '-t', 'exec', '-vv', app], 'Gatekeeper assessment of the app', { allowFail: true });
    } else {
      notarisations.push({ what: 'dmg', ...notarise(sh, { file: dmg, auth, dryRun, label: 'DMG' }) });
      sh('xcrun', ['stapler', 'staple', dmg], 'stapling the DMG');
      sh('xcrun', ['stapler', 'validate', dmg], 'validating the DMG ticket');
      sh('spctl', ['-a', '-t', 'exec', '-vv', app], 'Gatekeeper assessment of the app');
      sh('spctl', ['-a', '-t', 'open', '--context', 'context:primary-signature', '-vv', dmg], 'Gatekeeper assessment of the DMG');
    }

    // 8. the renderer's source maps -> <fileBase>-<version>-sourcemaps.tar.gz (none for an unbundled renderer: Tabele)
    const mapsDir = path.join(dist, 'sourcemaps', version);
    const mapsTgz = path.join(dist, sourcemapsName(fileBase, version));
    const haveMaps = fs.existsSync(mapsDir) && fs.readdirSync(mapsDir).some(f => f.endsWith('.map'));
    if (haveMaps) {
      sh('rm', ['-f', mapsTgz], 'removing an old source maps archive');
      sh('tar', ['-czf', mapsTgz, '-C', mapsDir, '.'], 'packing the source maps');
    } else console.log(`release: no source maps in ${path.relative(root, mapsDir)} (renderer not bundled): no ${path.basename(mapsTgz)}`);

    // 9. result
    if (dryRun) console.log(`[dry-run] would print ${dmg} and ${updZip}${haveMaps ? ` and ${mapsTgz}` : ''}, their sizes and sha256`);
    else {
      const describe = f => {
        const bytes = fs.readFileSync(f);
        return `  ${f}\n    ${(bytes.length / 1048576).toFixed(1)} MB (${bytes.length} bytes)\n    sha256 ${crypto.createHash('sha256').update(bytes).digest('hex')}`;
      };
      console.log(`\nrelease: ${skipNotarize ? 'signed (NOT notarised)' : 'signed + notarised + stapled (app and DMG)'}\n${describe(dmg)}\n${describe(updZip)}  (update ZIP for the in-app updater)` +
        (haveMaps ? `\n${describe(mapsTgz)}  (renderer source maps for symbolicate.js; not in the app)` : '') +
        notarisations.map(n => `\n  notarisation ${n.what}: ${n.id} ${n.status}`).join(''));
      console.log(`  publish: tag ${tag}-v${version}, upload ${haveMaps ? `all three files (.dmg, .zip, ${path.basename(mapsTgz)})` : 'both files'} (docs/RELEASING.md "Publishing")`);
    }
    return 0;
  } catch (e) {
    if (e instanceof ReleaseError) { console.error(`release: FAILED: ${e.message}`); return 1; }
    throw e;
  }
}

module.exports = {
  run, preflight, notaryAuth, profileFix, parseIdentities, pickIdentity, signTargets, codesignArgs, dmgName, zipName, sourcemapsName, updateZipArgs, machO, archTargets,
  bundleMetadata, buildNumber, electronMinimumSystemVersion, DEFAULT_TEAM_ID, DEFAULT_PROFILE,
};

// ---------- self-test: step order of run() with a recording fake for every external command ----------

async function selfTestFlow(assert) {
  const T = DEFAULT_TEAM_ID;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dokumenti-release-selftest-'));
  const ent = path.join(tmp, 'entitlements.plist');
  fs.writeFileSync(ent, '<plist/>');
  // a minimal fake bundle: main executable + one helper app + Electron Framework (fake Mach-O headers)
  const macho = Buffer.alloc(32); macho.writeUInt32LE(0xfeedfacf, 0); macho.writeUInt32LE(MH_EXECUTE, 12);
  const mk = (app, arch) => {
    const fw = path.join(app, 'Contents', 'Frameworks');
    for (const [p, data] of [
      [path.join(app, 'Contents', 'MacOS', 'Fake'), macho],
      [path.join(fw, 'Fake Helper.app', 'Contents', 'MacOS', 'Fake Helper'), macho],
      [path.join(fw, 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework'), macho],
      [path.join(fw, 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib'), macho],
    ]) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); }
    return app;
  };
  const scenario = async ({ argv, archs = 'arm64', notary = 'Accepted', historyStatus = 0, env = {}, names = {}, maps = false }) => {
    const appName = names.appName || 'Fake';
    const root = fs.mkdtempSync(path.join(tmp, 'app-'));
    if (maps) { // what scripts/bundle.js leaves behind for a bundled renderer
      fs.mkdirSync(path.join(root, 'dist', 'sourcemaps', '9.9.9'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist', 'sourcemaps', '9.9.9', 'app.js.map'), '{"version":3}');
    }
    const calls = [];
    let packaged = null;
    const exec = (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'codesign' && args[0] === '--display') return { status: 0, stdout: '', stderr: 'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1' };
      if (cmd === 'lipo') return { status: 0, stdout: archs + '\n', stderr: '' };
      if (cmd === 'xcrun' && args[1] === 'submit') return { status: 0, stdout: JSON.stringify({ id: `id-${path.extname(args[2])}`, status: notary }), stderr: '' };
      if (cmd === 'hdiutil') fs.writeFileSync(args[args.length - 1], 'dmg');
      if (cmd === 'ditto' && args.includes('--sequesterRsrc')) fs.writeFileSync(args[args.length - 1], 'zip');
      if (cmd === 'tar') fs.writeFileSync(args[1], 'tgz');
      return { status: 0, stdout: '', stderr: '' };
    };
    const spawn = (cmd, args) => {
      calls.push('preflight: ' + [cmd, ...args].join(' '));
      if (cmd === 'security') return { status: 0, stdout: `  1) ${'B'.repeat(40)} "Developer ID Application: Org (${T})"\n     1 valid identities found\n`, stderr: '' };
      return { status: historyStatus, stdout: '', stderr: historyStatus ? 'Error: No Keychain password item found for profile: nope' : '' };
    };
    const log = console.log, err = console.error, out = [];
    console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '));
    let code;
    try {
      code = await run({
        ...names, appName, version: '9.9.9', root, entitlements: ent, argv: ['node', 'build.js', '--release', ...argv], exec, spawn,
        env: { ...env }, packageApp: async ({ arch }) => (packaged = arch, mk(path.join(root, 'dist', `${appName}-darwin-${arch}`, `${appName}.app`), arch)),
      });
    } finally { console.log = log; console.error = err; }
    return { code, calls, out: out.join('\n'), packaged, root };
  };
  const at = (calls, re, from = 0) => { const i = calls.findIndex((c, k) => k >= from && re.test(c)); assert.ok(i >= 0, `missing step ${re}\n${calls.join('\n')}`); return i; };

  // full release: app notarised + stapled BEFORE the DMG is built; DMG built from the stapled app, then signed, notarised, stapled
  let r = await scenario({ argv: [], maps: true });
  assert.equal(r.code, 0, r.out);
  const c = r.calls;
  const signApp = c.findIndex(x => /^codesign --force .*--entitlements .* \S*\/Fake\.app$/.test(x));
  assert.ok(signApp >= 0, c.join('\n'));
  const steps = [
    signApp,
    at(c, /^codesign --verify --deep --strict/),
    at(c, /^lipo -archs/),
    at(c, /^ditto -c -k --keepParent \S*Fake\.app \S*Fake-9\.9\.9-arm64-notarize\.zip$/),
    at(c, /^xcrun notarytool submit \S*notarize\.zip --keychain-profile dokumenti-notary --wait/),
    at(c, /^xcrun stapler staple \S*Fake\.app$/),
    at(c, /^xcrun stapler validate \S*Fake\.app$/),
    at(c, /^ditto -c -k --sequesterRsrc --keepParent \S*Fake\.app \S*\/dist\/Fake-9\.9\.9-arm64\.zip$/),
    at(c, /^ditto \S*Fake\.app \S*\.dmg-Fake\/Fake\.app$/),
    at(c, /^hdiutil create/),
    at(c, /^codesign --force --sign B{40} --timestamp \S*Fake-9\.9\.9-arm64\.dmg$/),
    at(c, /^xcrun notarytool submit \S*Fake-9\.9\.9-arm64\.dmg/),
    at(c, /^xcrun stapler staple \S*\.dmg$/),
    at(c, /^xcrun stapler validate \S*\.dmg$/),
    at(c, /^spctl -a -t exec/),
    at(c, /^spctl -a -t open --context context:primary-signature/),
    at(c, /^tar -czf \S*\/dist\/Fake-9\.9\.9-sourcemaps\.tar\.gz -C \S*\/dist\/sourcemaps\/9\.9\.9 \.$/),
  ];
  steps.forEach((s, i) => i && assert.ok(steps[i - 1] < s, `step ${i} out of order:\n${c.join('\n')}`));
  // nothing is signed after the app was zipped for notarisation (the ticket must match the final signature)
  assert.ok(!c.slice(steps[3]).some(x => /^codesign --force .*Fake\.app$/.test(x)));
  assert.equal(c.filter(x => /notarytool submit/.test(x)).length, 2);
  assert.match(r.out, /notarisation app id-\.zip: Accepted/);
  assert.match(r.out, /sha256 [0-9a-f]{64}/);
  assert.match(r.out, /Fake-9\.9\.9-arm64\.dmg\n.*\n    sha256 [0-9a-f]{64}\n.*Fake-9\.9\.9-arm64\.zip\n.*\n    sha256 [0-9a-f]{64}/);
  assert.equal(c.filter(x => /--sequesterRsrc/.test(x)).length, 1);
  assert.match(r.out, /Fake-9\.9\.9-sourcemaps\.tar\.gz\n.*\n    sha256 [0-9a-f]{64}  \(renderer source maps/);
  assert.match(r.out, /publish: tag fake-v9\.9\.9, upload all three files \(\.dmg, \.zip, Fake-9\.9\.9-sourcemaps\.tar\.gz\)/);
  assert.ok(!c.some(x => /sourcemaps\.zip/.test(x)), 'source maps never as a .zip (the update server would offer it to Macs)');
  assert.ok(!c.some(x => /notarytool submit \S*Fake-9\.9\.9-arm64\.zip/.test(x)), 'the update ZIP holds the stapled app; it is not submitted itself');
  assert.equal(r.packaged, 'arm64');
  console.log('ok   release order: sign app → zip → notarise app → staple app → DMG → sign DMG → notarise DMG → staple DMG → spctl → source maps .tar.gz; update ZIP (ditto --sequesterRsrc --keepParent) of the stapled app before the DMG');

  // --skip-notarize: no notarytool / stapler at all, DMG still signed
  r = await scenario({ argv: ['--skip-notarize'] });
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.calls.some(x => /notarytool|stapler|-notarize\.zip/.test(x)), r.calls.join('\n'));
  at(r.calls, /^codesign --force --sign B{40} --timestamp \S*\.dmg$/);
  at(r.calls, /^ditto -c -k --sequesterRsrc --keepParent \S*Fake\.app \S*Fake-9\.9\.9-arm64\.zip$/);
  assert.ok(!r.calls.some(x => /^tar /.test(x)), 'no source maps (unbundled renderer): no archive');
  assert.match(r.out, /no source maps in dist\/sourcemaps\/9\.9\.9 .*no Fake-9\.9\.9-sourcemaps\.tar\.gz/);
  assert.match(r.out, /upload both files/);
  console.log('ok   --skip-notarize signs app + DMG without notarytool/stapler (update ZIP still made); no maps: no archive, two files');

  // a rejected app notarisation stops before any DMG is made, and fetches the log
  r = await scenario({ argv: [], notary: 'Invalid' });
  assert.equal(r.code, 1);
  assert.ok(r.calls.some(x => /^xcrun notarytool log id-\.zip/.test(x)));
  assert.ok(!r.calls.some(x => /^hdiutil|--sequesterRsrc/.test(x)));
  console.log('ok   rejected notarisation: log fetched, no update ZIP, no DMG');

  // --universal: packager arch universal, DMG named -universal, lipo must report both slices
  r = await scenario({ argv: ['--universal', '--skip-notarize'], archs: 'x86_64 arm64' });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.packaged, 'universal');
  at(r.calls, /Fake-9\.9\.9-universal\.dmg$/);
  at(r.calls, /--keepParent \S*Fake\.app \S*Fake-9\.9\.9-universal\.zip$/);
  r = await scenario({ argv: ['--universal', '--skip-notarize'], archs: 'arm64' });
  assert.equal(r.code, 1);
  assert.match(r.out, /expected arm64 x86_64/);
  console.log('ok   --universal: packaged universal, DMG name, lipo check rejects a thin binary');

  // a product name with a space: the app keeps it, the download files use fileBase, the tag uses tag
  r = await scenario({ argv: ['--universal'], archs: 'x86_64 arm64', names: { appName: 'Fake App', fileBase: 'FakeApp', tag: 'fakeapp' }, maps: true });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.some(x => /^ditto -c -k --sequesterRsrc --keepParent .*\/Fake App\.app \S*\/dist\/FakeApp-9\.9\.9-universal\.zip$/.test(x)), r.calls.join('\n'));
  assert.ok(r.calls.some(x => /^ditto .*\/Fake App\.app \S*\/\.dmg-FakeApp\/Fake App\.app$/.test(x)), r.calls.join('\n'));
  assert.ok(r.calls.some(x => /^xcrun notarytool submit \S*\/FakeApp-9\.9\.9-universal\.dmg /.test(x)), r.calls.join('\n'));
  assert.ok(!r.calls.some(x => /Fake App-9\.9\.9/.test(x)), 'no file named after the product name with its space');
  assert.match(r.out, /publish: tag fakeapp-v9\.9\.9,/);
  assert.ok(r.calls.some(x => /^tar -czf \S*\/dist\/FakeApp-9\.9\.9-sourcemaps\.tar\.gz /.test(x)), r.calls.join('\n'));
  console.log('ok   fileBase / tag: "Fake App.app" is released as FakeApp-<version>-universal.dmg/.zip, tag fakeapp-v<version>');

  // missing keychain profile: stops in preflight, nothing packaged, both ways to create it explained, no secrets asked
  r = await scenario({ argv: [], historyStatus: 69, env: { DOKUMENTI_NOTARY_PROFILE: 'no-such-profile-selftest' } });
  assert.equal(r.code, 1);
  assert.equal(r.packaged, null);
  assert.match(r.out, /preflight failed, nothing was built/);
  assert.match(r.out, /profile "no-such-profile-selftest" is not usable/);
  assert.match(r.out, /store-credentials "no-such-profile-selftest" --apple-id <your Apple ID email> --team-id 22FX9VSZ3M/);
  assert.match(r.out, /store-credentials "no-such-profile-selftest" --key <path\/to\/AuthKey_KEYID\.p8> --key-id <key ID> --issuer <issuer ID>/);
  assert.ok(!/--password/.test(r.out));
  console.log('ok   missing notary profile: preflight stops before packaging and describes both setups');

  // API-key mode from the environment: used for submit/history, key id and issuer never printed
  const key = path.join(tmp, 'AuthKey_TEST.p8');
  fs.writeFileSync(key, 'not a real key');
  r = await scenario({ argv: [], env: { DOKUMENTI_NOTARY_KEY: key, DOKUMENTI_NOTARY_KEY_ID: 'KEYID12345', DOKUMENTI_NOTARY_ISSUER: '00000000-1111-2222-3333-444444444444' } });
  assert.equal(r.code, 0, r.out);
  at(r.calls, /^preflight: xcrun notarytool history --key \S+AuthKey_TEST\.p8 --key-id KEYID12345 --issuer 0000/);
  at(r.calls, /^xcrun notarytool submit \S+ --key \S+ --key-id KEYID12345/);
  assert.ok(!/KEYID12345|00000000-1111/.test(r.out), 'key id / issuer printed');
  assert.match(r.out, /--key-id <redacted> --issuer <redacted>/);
  assert.match(notaryAuth({ DOKUMENTI_NOTARY_KEY: key }).problem, /must be set together/);
  assert.equal(notaryAuth({}).profile, 'dokumenti-notary');
  console.log('ok   notary credentials: keychain profile by default, API key from DOKUMENTI_NOTARY_KEY* (masked)');

  // metadata helpers
  const root = fs.mkdtempSync(path.join(tmp, 'meta-'));
  const d = new Date(Date.UTC(2026, 11, 1, 15, 4));
  assert.equal(buildNumber(root, d), '202612011504');
  assert.equal(buildNumber(root, d), '202612011505'); // same minute again: still increases
  assert.equal(buildNumber(root, new Date(Date.UTC(2026, 0, 1))), '202612011506'); // clock went back: still increases
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok   build numbers increase strictly');
}

// ---------- self-test ----------

if (require.main === module && process.argv[2] === '--self-test') (async () => {
  const assert = require('assert/strict');
  const T = '22FX9VSZ3M';
  const h = c => c.repeat(40);
  const line = (n, hash, name) => `  ${n}) ${hash} "${name}"`;
  // identity parsing
  assert.equal(parseIdentities('     0 valid identities found\n', T).length, 0);
  assert.match(pickIdentity('     0 valid identities found\n', T).problem, /not installed/);
  const one = [line(1, h('A'), 'Apple Development: X (ABCDE12345)'), line(2, h('B'), `Developer ID Application: Org d.o.o. (${T})`),
    line(3, h('C'), 'Developer ID Application: Other (ZZZZZZZZZZ)'), line(4, h('D'), `Developer ID Installer: Org (${T})`), '     4 valid identities found'].join('\n');
  assert.deepEqual(pickIdentity(one, T).identity, { hash: h('B'), name: `Developer ID Application: Org d.o.o. (${T})` });
  assert.equal(parseIdentities(one, 'ZZZZZZZZZZ')[0].hash, h('C'));
  const two = one + '\n' + line(5, h('E'), `Developer ID Application: Org (Renewed) (${T})`);
  assert.equal(parseIdentities(two, T).length, 2);
  assert.match(pickIdentity(two, T).problem, /^2 "Developer ID Application/);
  assert.equal(pickIdentity(two, T, h('e')).identity.hash, h('E'));
  assert.match(pickIdentity(two, T, h('F')).problem, /not a valid/);
  // duplicates (the same identity listed twice) count once
  assert.equal(pickIdentity(one + '\n' + line(9, h('B'), `Developer ID Application: Org d.o.o. (${T})`), T).identity.hash, h('B'));
  // DMG naming
  assert.equal(dmgName('Tekst', '1.0.0'), 'Tekst-1.0.0-arm64.dmg');
  assert.equal(dmgName('Tabele', '2.1.3', 'x64'), 'Tabele-2.1.3-x64.dmg');
  assert.equal(zipName('Tabele', '1.0.2', 'universal'), 'Tabele-1.0.2-universal.zip');
  assert.deepEqual(updateZipArgs('/d/Tabele.app', '/d/T.zip'), ['-c', '-k', '--sequesterRsrc', '--keepParent', '/d/Tabele.app', '/d/T.zip']);
  // codesign arguments
  assert.deepEqual(codesignArgs({ path: '/a.dylib', entitlements: false }, 'ID', '/e.plist'), ['--force', '--sign', 'ID', '--timestamp', '--options', 'runtime', '/a.dylib']);
  assert.deepEqual(codesignArgs({ path: '/A.app', entitlements: true }, 'ID', '/e.plist').slice(-3), ['--entitlements', '/e.plist', '/A.app']);
  console.log('ok   identities, DMG name, codesign args');
  // sign targets from real packaged bundles
  for (const app of process.argv.slice(3)) {
    const name = path.basename(app, '.app');
    const ts = signTargets(app);
    const rel = ts.map(t => path.relative(app, t.path));
    const idx = p => { const i = rel.indexOf(p); assert.ok(i >= 0, `missing ${p}`); return i; };
    const FW = 'Contents/Frameworks/', EF = FW + 'Electron Framework.framework';
    // the last target is the app itself, with entitlements
    assert.equal(ts[ts.length - 1].path, app);
    assert.equal(ts[ts.length - 1].kind, 'app');
    // every path is signed exactly once, and nothing is signed after a bundle that contains it
    assert.equal(new Set(rel).size, rel.length);
    ts.forEach((t, i) => ts.slice(i + 1).forEach(u => assert.ok(!u.path.startsWith(t.path + '/'), `${u.path} after ${t.path}`)));
    // expected Electron pieces, in inside-out order
    for (const lib of ['libffmpeg.dylib', 'libvk_swiftshader.dylib']) assert.ok(idx(`${EF}/Versions/A/Libraries/${lib}`) < idx(EF));
    assert.ok(idx(`${EF}/Versions/A/Helpers/chrome_crashpad_handler`) < idx(EF));
    assert.equal(ts[idx(`${EF}/Versions/A/Helpers/chrome_crashpad_handler`)].kind, 'executable');
    for (const fw of ['Mantle', 'ReactiveObjC', 'Squirrel']) if (fs.existsSync(path.join(app, FW, fw + '.framework'))) assert.equal(ts[idx(`${FW}${fw}.framework`)].kind, 'framework');
    if (fs.existsSync(path.join(app, FW, 'Squirrel.framework'))) assert.ok(idx(`${FW}Squirrel.framework/Versions/A/Resources/ShipIt`) < idx(`${FW}Squirrel.framework`));
    for (const hlp of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']) {
      const t = ts[idx(`${FW}${name} Helper${hlp}.app`)];
      assert.equal(t.kind, 'helper-app');
      assert.equal(t.entitlements, true);
    }
    // bundle main executables are signed by their bundle, never on their own; no symlinked paths
    assert.ok(!rel.includes(`Contents/MacOS/${name}`));
    assert.ok(!rel.includes(`${EF}/Versions/A/Electron Framework`));
    assert.ok(!rel.some(p => p.includes('/Versions/Current') || p === `${EF}/Electron Framework`));
    assert.ok(ts.filter(t => t.entitlements).every(t => ['executable', 'helper-app', 'app'].includes(t.kind)));
    console.log(`ok   sign targets for ${app}: ${ts.length} (${[...new Set(ts.map(t => t.kind))].join(', ')})`);
  }
  await selfTestFlow(assert);
})().catch(e => { console.error(e); process.exit(1); });
