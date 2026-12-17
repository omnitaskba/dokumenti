'use strict';
// Mac App Store build of a Dokumenti app (pilot: XML Prikaz). Shared; used by each app's scripts/build.js behind --mas:
//   node scripts/build.js --mas [--arm64] [--dry-run]                   (npm run store:mac)
//     Electron's Mac App Store variant (platform 'mas'), universal by default, signed with "Apple Distribution" and the
//     App Store provisioning profile embedded, then dist/<FileBase>-<version>-mas.pkg (productbuild --component)
//     signed with the Mac Installer Distribution identity: the file Transporter uploads. It does not run on this Mac
//     (Apple-distribution-signed apps only run once downloaded from the Mac App Store).
//   node scripts/build.js --mas --sandbox-test [--universal] [--dry-run]  (npm run store:mac:sandbox-test)
//     the same MAS variant and entitlements, signed with an "Apple Development" identity, arm64 by default, no .pkg:
//     a sandboxed copy that runs here, for trying the sandbox before a store submission. With a development
//     provisioning profile (DOKUMENTI_MAS_DEV_PROFILE) it carries the full store entitlements; without one it leaves
//     out the two restricted keys (com.apple.application-identifier, com.apple.developer.team-identifier) that only a
//     profile can grant, so it may not show everything a store copy would (see docs/RELEASING.md "Mac App Store").
// Signing and the .pkg go through @electron/osx-sign (sign, flat), the signer @electron/packager itself depends on and
// the one Electron's Mac App Store Submission Guide uses; it is not a separate packager. Entitlements: the app's
// build/entitlements.mas.plist (the app bundle; this script adds the application group and, where allowed, the
// identifier keys, into dist/mas/entitlements.app.plist) and build/entitlements.mas.inherit.plist (every other
// executable: app-sandbox + inherit). No hardened runtime (not used for the Mac App Store; the sandbox applies).
//
// Inputs (environment; flags where noted). Missing ones stop the build BEFORE packaging, with what to do:
//   DOKUMENTI_TEAM_ID                 team id (default 22FX9VSZ3M)
//   DOKUMENTI_MAS_PROFILE / --profile <path>
//                                     store: the "Mac App Store Connect" (App Store distribution) provisioning profile
//                                     for the app's bundle id. Unset: the newest matching one in
//                                     ~/Library/MobileDevice/Provisioning Profiles or Xcode's UserData/Provisioning
//                                     Profiles, if any.
//   DOKUMENTI_MAS_APP_IDENTITY        store: SHA-1 or full name of the app signing identity, when several match
//                                     ("Apple Distribution: … (<team>)" or "3rd Party Mac Developer Application: … (<team>)")
//   DOKUMENTI_MAS_INSTALLER_IDENTITY  store: SHA-1 or full name of the installer identity, when several match
//                                     ("3rd Party Mac Developer Installer: … (<team>)" or "Mac Installer Distribution: …")
//   DOKUMENTI_MAS_DEV_IDENTITY        sandbox test: SHA-1 or full name of the "Apple Development: …" identity
//   DOKUMENTI_MAS_DEV_PROFILE         sandbox test, optional: a macOS development profile for the bundle id that lists
//                                     this Mac
// Nothing here uploads, notarises or contacts Apple; the sandbox test also signs without a secure timestamp.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');
const { pathToFileURL } = require('url');

const DEFAULT_TEAM_ID = '22FX9VSZ3M';
const PROFILE_DIRS = [
  path.join(os.homedir(), 'Library', 'MobileDevice', 'Provisioning Profiles'),
  path.join(os.homedir(), 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
];
const ROLES = {
  // Apple's current certificate names first; the older names are still issued under the same roles
  app: { label: 'Mac App Store app signing', prefixes: ['Apple Distribution: ', '3rd Party Mac Developer Application: '], teamInName: true,
    env: 'DOKUMENTI_MAS_APP_IDENTITY', cert: 'Apple Distribution' },
  installer: { label: 'Mac App Store installer signing', prefixes: ['3rd Party Mac Developer Installer: ', 'Mac Installer Distribution: '], teamInName: true,
    env: 'DOKUMENTI_MAS_INSTALLER_IDENTITY', cert: 'Mac Installer Distribution' },
  // the name of a development certificate ends in the person's id, not the team's: any "Apple Development" identity
  dev: { label: 'development signing', prefixes: ['Apple Development: ', 'Mac Developer: '], teamInName: false,
    env: 'DOKUMENTI_MAS_DEV_IDENTITY', cert: 'Apple Development' },
};

class MasError extends Error {}
const fail = msg => { throw new MasError(msg); };

// ---------------------------------------------------------------- options

/** The run's mode and inputs from argv + env (pure). */
function options({ argv = process.argv, env = process.env } = {}) {
  const sandboxTest = argv.includes('--sandbox-test');
  const flag = name => { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };
  let arch = sandboxTest ? 'arm64' : 'universal';
  if (argv.includes('--universal')) arch = 'universal';
  if (argv.includes('--arm64')) arch = 'arm64';
  return {
    mode: sandboxTest ? 'sandbox-test' : 'store',
    arch,
    dryRun: argv.includes('--dry-run'),
    teamId: env.DOKUMENTI_TEAM_ID || DEFAULT_TEAM_ID,
    profile: sandboxTest ? (env.DOKUMENTI_MAS_DEV_PROFILE || null) : (flag('--profile') || env.DOKUMENTI_MAS_PROFILE || null),
    appIdentity: sandboxTest ? (env.DOKUMENTI_MAS_DEV_IDENTITY || '') : (env.DOKUMENTI_MAS_APP_IDENTITY || ''),
    installerIdentity: sandboxTest ? null : (env.DOKUMENTI_MAS_INSTALLER_IDENTITY || ''),
  };
}

// ---------------------------------------------------------------- identities

// `security find-identity -v [-p policy]` lines: `  1) 0123…ABCD "Apple Distribution: Some Org (22FX9VSZ3M)"`
function parseIdentities(output) {
  const out = [];
  const seen = new Set();
  for (const line of String(output).split('\n')) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"\s*$/.exec(line);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ hash: m[1], name: m[2] });
  }
  return out;
}

/** -> { identity } or { problem, fix }: exactly one identity of `role` (for `teamId`), or the one `wanted` names. */
function pickIdentity(output, role, teamId = DEFAULT_TEAM_ID, wanted = '') {
  const r = ROLES[role];
  const all = parseIdentities(output);
  const ofRole = all.filter(i => r.prefixes.some(p => i.name.startsWith(p)) && (!r.teamInName || i.name.endsWith(` (${teamId})`)));
  const names = r.prefixes.map(p => `"${p}…${r.teamInName ? ` (${teamId})` : ''}"`).join(' or ');
  if (wanted) {
    const hit = ofRole.find(i => i.hash === wanted.toUpperCase() || i.name === wanted);
    return hit ? { identity: hit } : {
      problem: `${r.env}=${wanted} is not a valid ${names} identity in the keychain.`,
      fix: 'unset it, or pick one from: security find-identity -v',
    };
  }
  if (ofRole.length === 1) return { identity: ofRole[0] };
  if (!ofRole.length) return {
    problem: `no ${r.label} identity: the keychain has no valid ${names}.`,
    fix: `create a "${r.cert}" certificate (developer.apple.com → Certificates, Identifiers & Profiles → Certificates, or Xcode → Settings → ` +
      'Accounts → Manage Certificates), add it to the login keychain with its private key, then check: security find-identity -v',
  };
  return {
    problem: `${ofRole.length} ${names} identities found: ${ofRole.map(i => `${i.hash} "${i.name}"`).join(', ')}.`,
    fix: `choose one with ${r.env}=<sha1>`,
  };
}

function keychainIdentities(spawn = spawnSync) {
  // installer certificates are not code-signing identities: list both policies
  return ['codesigning', 'basic'].map(p => spawn('security', ['find-identity', '-v', '-p', p], { encoding: 'utf8' }))
    .map(r => (r.status === 0 ? r.stdout : '')).join('\n');
}

// ---------------------------------------------------------------- provisioning profiles

/** The parts of a decoded provisioning profile (a plist object) this build checks (pure). */
function profileInfo(p) {
  const ent = (p && p.Entitlements) || {};
  const appId = ent['com.apple.application-identifier'] || ent['application-identifier'] || null;
  const devices = Array.isArray(p && p.ProvisionedDevices) ? p.ProvisionedDevices : null;
  return {
    name: (p && p.Name) || '',
    uuid: (p && p.UUID) || '',
    platforms: Array.isArray(p && p.Platform) ? p.Platform : [],
    teams: Array.isArray(p && p.TeamIdentifier) ? p.TeamIdentifier : [],
    appId,
    expires: p && p.ExpirationDate ? new Date(p.ExpirationDate) : null,
    // App Store distribution: no device list, not for all devices, no get-task-allow
    kind: devices ? 'development' : (p && p.ProvisionsAllDevices) ? 'developer-id' : ent['get-task-allow'] ? 'development' : 'app-store',
    devices: devices || [],
  };
}

/** Problems with a profile for this build (pure): [] when it fits. kind: 'app-store' | 'development'. */
function profileProblems(info, { teamId, bundleId, kind, now = new Date(), deviceId = null }) {
  const out = [];
  if (!info.platforms.includes('OSX')) out.push(`it is not a macOS profile (platform ${info.platforms.join(', ') || 'unknown'})`);
  if (info.appId !== `${teamId}.${bundleId}`) out.push(`it is for ${info.appId || 'no app id'}, not ${teamId}.${bundleId}`);
  if (!info.teams.includes(teamId)) out.push(`it is not for team ${teamId}`);
  if (!info.expires || info.expires <= now) out.push(`it expired${info.expires ? ' on ' + info.expires.toISOString().slice(0, 10) : ''}`);
  if (info.kind !== kind) out.push(`it is a ${info.kind} profile, not ${kind === 'app-store' ? 'a Mac App Store distribution' : 'a development'} profile`);
  if (kind === 'development' && deviceId && !info.devices.includes(deviceId)) out.push(`it does not list this Mac (provisioning UDID ${deviceId})`);
  return out;
}

function decodeProfile(file, { spawn = spawnSync, plist }) {
  const r = spawn('security', ['cms', '-D', '-i', file], { encoding: 'utf8', maxBuffer: 16 << 20 });
  if (r.status !== 0) return null;
  try { return profileInfo(plist.parse(r.stdout)); } catch (e) { return null; }
}

/** This Mac's provisioning UDID (System Information → Hardware), or null. */
function provisioningUdid(spawn = spawnSync) {
  const r = spawn('system_profiler', ['SPHardwareDataType'], { encoding: 'utf8' });
  const m = /Provisioning UDID:\s*(\S+)/.exec((r && r.stdout) || '');
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- entitlements

/** The app bundle's entitlements object (pure): the app's capability file plus the group and, if allowed, the ids. */
function appEntitlements(base, { teamId, bundleId, restricted }) {
  if (!base || base['com.apple.security.app-sandbox'] !== true) fail('build/entitlements.mas.plist must set com.apple.security.app-sandbox to true');
  const forbidden = Object.keys(base).filter(k => k.startsWith('com.apple.security.cs.') || k === 'com.apple.security.inherit');
  if (forbidden.length) fail(`build/entitlements.mas.plist has keys that do not belong in a Mac App Store app: ${forbidden.join(', ')}`);
  const id = `${teamId}.${bundleId}`;
  const out = { ...base, 'com.apple.security.application-groups': [id] };
  if (restricted) Object.assign(out, { 'com.apple.application-identifier': id, 'com.apple.developer.team-identifier': teamId });
  return out;
}

/** Info.plist additions for a MAS copy (pure; @electron/packager extendInfo). */
function infoPlist({ teamId }) {
  return {
    ElectronTeamID: teamId, // Electron's MAS build forms its application group from this (and osx-sign would otherwise guess it from the certificate name)
    ITSAppUsesNonExemptEncryption: false, // HTTPS only (the operating system's TLS): exempt, no export compliance documents
  };
}

/** Files and folders under `dir` that are not readable by others (directories also need search), symlinks skipped. */
function ownerOnlyFiles(dir) {
  const out = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      const mode = fs.statSync(f).mode;
      if (!(mode & 0o004) || (e.isDirectory() && !(mode & 0o001))) out.push(f);
      if (e.isDirectory()) walk(f);
    }
  };
  walk(dir);
  return out;
}

const pkgName = (fileBase, version, arch) => `${fileBase}-${version}-mas${arch === 'universal' ? '' : '-' + arch}.pkg`;

// ---------------------------------------------------------------- run

function sh(cmd, args, label, { capture = true, allowFail = false, spawn = spawnSync } = {}) {
  const r = spawn(cmd, args, { encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit', maxBuffer: 64 << 20 });
  if (r.error) fail(`${label}: could not run ${cmd} (${r.error.message})`);
  if (r.status !== 0 && !allowFail) fail(`${label}: ${cmd} exited with status ${r.status}\n${(r.stdout || '') + (r.stderr || '')}`.trim());
  return r;
}

// Every input checked before anything is packaged: { identity, installer, profile, problems }
function preflight({ opts, bundleId, root, spawn = spawnSync, plist }) {
  const problems = [];
  const ids = keychainIdentities(spawn);
  const pickOrNote = role => {
    const p = pickIdentity(ids, role, opts.teamId, role === 'installer' ? opts.installerIdentity : opts.appIdentity);
    if (p.identity) return p.identity;
    problems.push(p);
    return null;
  };
  const identity = pickOrNote(opts.mode === 'store' ? 'app' : 'dev');
  const installer = opts.mode === 'store' ? pickOrNote('installer') : null;
  const kind = opts.mode === 'store' ? 'app-store' : 'development';
  const deviceId = kind === 'development' && opts.profile ? provisioningUdid(spawn) : null;
  let profile = null;
  if (opts.profile) {
    const file = path.resolve(root, opts.profile);
    const info = fs.existsSync(file) ? decodeProfile(file, { spawn, plist }) : null;
    const bad = info ? profileProblems(info, { teamId: opts.teamId, bundleId, kind, deviceId }) : [fs.existsSync(file) ? 'it could not be decoded (security cms -D -i)' : 'the file does not exist'];
    if (bad.length) problems.push({ problem: `provisioning profile ${file}: ${bad.join('; ')}.`, fix: profileFix(kind, opts.teamId, bundleId) });
    else profile = { file, ...info };
  } else if (opts.mode === 'store') {
    // the newest fitting profile Xcode or the Finder installed, if any
    const found = [];
    for (const dir of PROFILE_DIRS) {
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!/\.(provisionprofile|mobileprovision)$/.test(f)) continue;
        const info = decodeProfile(path.join(dir, f), { spawn, plist });
        if (info && !profileProblems(info, { teamId: opts.teamId, bundleId, kind }).length) found.push({ file: path.join(dir, f), ...info });
      }
    }
    found.sort((a, b) => b.expires - a.expires);
    if (found.length) profile = found[0];
    else problems.push({ problem: `no Mac App Store provisioning profile for ${opts.teamId}.${bundleId} (DOKUMENTI_MAS_PROFILE / --profile unset, none in ${PROFILE_DIRS.join(' or ')}).`, fix: profileFix(kind, opts.teamId, bundleId) });
  }
  return { identity, installer, profile, problems };
}

function profileFix(kind, teamId, bundleId) {
  return kind === 'app-store'
    ? `developer.apple.com → Certificates, Identifiers & Profiles: an App ID "${bundleId}" (explicit, platform macOS), then Profiles → + → ` +
      `"Mac App Store Connect" for that App ID with the Apple Distribution certificate; download it and pass its path in DOKUMENTI_MAS_PROFILE (or --profile)`
    : `optional for the sandbox test: Profiles → + → "macOS App Development" for App ID ${teamId}.${bundleId}, this Mac registered under Devices ` +
      '(its Provisioning UDID: System Information → Hardware), the Apple Development certificate; pass its path in DOKUMENTI_MAS_DEV_PROFILE';
}

async function loadOsxSign(root) {
  const req = createRequire(path.join(root, 'package.json'));
  return import(pathToFileURL(req.resolve('@electron/osx-sign')).href); // ESM-only; @electron/packager's own dependency
}

// run({ appName, fileBase, root, pkg, packageApp, argv, env }) -> exit code. packageApp({ arch, platform: 'mas',
// extendInfo, publicRelease }) -> path of the packaged, unsigned App.app.
async function run({ appName, fileBase = appName, root, pkg, packageApp, argv = process.argv, env = process.env, spawn = spawnSync }) {
  const opts = options({ argv, env });
  const plist = createRequire(path.join(root, 'package.json'))('plist');
  const label = opts.mode === 'store' ? 'Mac App Store build' : 'sandbox test build';
  try {
    if (process.platform !== 'darwin') fail('the Mac App Store build needs macOS (codesign, productbuild)');
    const base = path.join(root, 'build', 'entitlements.mas.plist');
    const inherit = path.join(root, 'build', 'entitlements.mas.inherit.plist');
    for (const f of [base, inherit]) if (!fs.existsSync(f)) fail(`entitlements file missing: ${f}`);
    const inh = plist.parse(fs.readFileSync(inherit, 'utf8'));
    if (Object.keys(inh).sort().join() !== 'com.apple.security.app-sandbox,com.apple.security.inherit' || !inh['com.apple.security.app-sandbox'] || !inh['com.apple.security.inherit']) {
      fail(`${inherit} must hold exactly com.apple.security.app-sandbox and com.apple.security.inherit, both true`);
    }

    // 1. preflight
    console.log(`store-mac: ${label} of ${appName} ${pkg.version} (${opts.arch}, team ${opts.teamId}, bundle id ${pkg.bundleId})`);
    const pf = preflight({ opts, bundleId: pkg.bundleId, root, spawn, plist });
    if (pf.problems.length) {
      const lines = pf.problems.map(p => `  missing: ${p.problem}\n      fix: ${p.fix}`).join('\n');
      if (!opts.dryRun) { console.error(`store-mac: preflight failed, nothing was built.\n${lines}`); return 1; }
      console.log(`store-mac: preflight would fail (continuing because of --dry-run):\n${lines}`);
    }
    // the identifier keys: always in a store build (its profile is required), in a sandbox test only with a profile
    const restricted = opts.mode === 'store' || !!pf.profile;
    const ent = appEntitlements(plist.parse(fs.readFileSync(base, 'utf8')), { teamId: opts.teamId, bundleId: pkg.bundleId, restricted });
    const extendInfo = infoPlist({ teamId: opts.teamId });
    console.log(`store-mac: signing identity ${pf.identity ? `${pf.identity.hash} "${pf.identity.name}"` : '(none)'}` +
      (opts.mode === 'store' ? `; installer identity ${pf.installer ? `${pf.installer.hash} "${pf.installer.name}"` : '(none)'}` : '') +
      `; profile ${pf.profile ? `"${pf.profile.name}" (${pf.profile.uuid}, ${pf.profile.kind}, until ${pf.profile.expires.toISOString().slice(0, 10)})` : '(none)'}`);
    if (opts.mode === 'sandbox-test' && !restricted) {
      console.log('store-mac: no development profile: com.apple.application-identifier and com.apple.developer.team-identifier are left out ' +
        '(only a profile can grant them); the sandbox, the application group and the other entitlements are as in the store build');
    }
    if (opts.dryRun) {
      console.log(`[dry-run] Info.plist additions: ${JSON.stringify(extendInfo)}`);
      console.log(`[dry-run] app entitlements:\n${plist.build(ent)}`);
      console.log(`[dry-run] would package ${appName}.app (mas-${opts.arch}), sign it with @electron/osx-sign (platform mas, type ${opts.mode === 'store' ? 'distribution' : 'development'}, ` +
        `no hardened runtime${pf.profile ? ', profile embedded' : ''})${opts.mode === 'store' ? `, and build dist/${pkgName(fileBase, pkg.version, opts.arch)} with productbuild` : ''}`);
      return pf.problems.length ? 1 : 0;
    }

    // 2. package (Electron's MAS variant, unsigned)
    const app = await packageApp({ arch: opts.arch, platform: 'mas', extendInfo, publicRelease: opts.mode === 'store' });
    if (!app || !fs.existsSync(app)) fail('packaging did not produce an app bundle');

    // 3. entitlements for this run, kept next to the build for review
    const masDir = path.join(root, 'dist', 'mas');
    fs.mkdirSync(masDir, { recursive: true });
    const appEnt = path.join(masDir, 'entitlements.app.plist');
    fs.writeFileSync(appEnt, plist.build(ent));
    // the profile is embedded by copying, which keeps its mode: a downloaded profile kept 0600 would land in the app
    // readable only by its owner, and App Store Connect rejects such a package (90255, files only root can read)
    let profileFile = pf.profile ? pf.profile.file : undefined;
    if (profileFile) {
      profileFile = path.join(masDir, 'embedded.provisionprofile');
      fs.copyFileSync(pf.profile.file, profileFile);
      fs.chmodSync(profileFile, 0o644);
    }

    // 4. sign: inherit entitlements for everything inside, the app's own for the bundle
    const { sign, flat } = await loadOsxSign(root);
    const appResolved = path.resolve(app);
    console.log(`store-mac: signing ${path.basename(app)} (platform mas, ${opts.mode === 'store' ? 'distribution' : 'development'})…`);
    await sign({
      app,
      platform: 'mas',
      type: opts.mode === 'store' ? 'distribution' : 'development',
      identity: pf.identity.hash,
      provisioningProfile: profileFile,
      preEmbedProvisioningProfile: !!pf.profile,
      preAutoEntitlements: false, // entitlements and ElectronTeamID are set above, explicitly
      optionsForFile: file => ({
        entitlements: path.resolve(file) === appResolved ? appEnt : inherit,
        hardenedRuntime: false,
        ...(opts.mode === 'sandbox-test' ? { timestamp: 'none' } : {}),
      }),
    });

    // 5. checks
    sh('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], 'codesign verification', { spawn });
    const got = sh('codesign', ['--display', '--entitlements', '-', '--xml', app], 'reading the app entitlements', { spawn });
    const signed = plist.parse(got.stdout);
    for (const [k, v] of Object.entries(ent)) {
      if (JSON.stringify(signed[k]) !== JSON.stringify(v)) fail(`the signed app's entitlement ${k} is ${JSON.stringify(signed[k])}, expected ${JSON.stringify(v)}`);
    }
    const helpers = fs.readdirSync(path.join(app, 'Contents', 'Frameworks')).filter(n => n.endsWith('.app'));
    for (const h of helpers) {
      const e = plist.parse(sh('codesign', ['--display', '--entitlements', '-', '--xml', path.join(app, 'Contents', 'Frameworks', h)], `entitlements of ${h}`, { spawn }).stdout || '<plist><dict/></plist>');
      if (e['com.apple.security.inherit'] !== true || e['com.apple.security.app-sandbox'] !== true) fail(`${h} is not signed with app-sandbox + inherit`);
    }
    const embedded = path.join(app, 'Contents', 'embedded.provisionprofile');
    if (pf.profile && !fs.existsSync(embedded)) fail('the provisioning profile was not embedded');
    const unreadable = ownerOnlyFiles(app);
    if (unreadable.length) fail(`files in the app that other users cannot read (App Store Connect rejects them, 90255): ${unreadable.map(f => path.relative(app, f)).join(', ')}`);
    const archs = { arm64: 'arm64', universal: 'arm64 x86_64' }[opts.arch];
    const release = require('./release');
    for (const bin of release.archTargets(app)) {
      const r = sh('lipo', ['-archs', bin], `architectures of ${path.relative(app, bin)}`, { spawn });
      if (r.stdout.trim().split(/\s+/).sort().join(' ') !== archs) fail(`${path.relative(app, bin)} has architectures ${r.stdout.trim()}, expected ${archs}`);
    }
    console.log(`store-mac: signed and verified ${app}\n  entitlements ${appEnt}\n  helpers: ${helpers.length} with app-sandbox + inherit; architectures ${archs}`);

    if (opts.mode === 'sandbox-test') {
      console.log(`store-mac: sandbox test build ready. Its data lives in ~/Library/Containers/${pkg.bundleId}/ (remove that folder to start afresh).\n` +
        `  run it once:   open -n "${app}"`);
      return 0;
    }

    // 6. the installer package for App Store Connect
    const out = path.join(root, 'dist', pkgName(fileBase, pkg.version, opts.arch));
    fs.rmSync(out, { force: true });
    console.log(`store-mac: productbuild ${path.basename(out)} (installer identity "${pf.installer.name}")…`);
    // identityValidation off: osx-sign looks only at code-signing identities, and the installer one is not (preflight
    // found it with -p basic)
    await flat({ app, platform: 'mas', identity: pf.installer.name, identityValidation: false, pkg: out, install: '/Applications' });
    sh('pkgutil', ['--check-signature', out], 'pkgutil --check-signature', { spawn });
    const bytes = fs.readFileSync(out);
    console.log(`\nstore-mac: ${out}\n  ${(bytes.length / 1048576).toFixed(1)} MB, sha256 ${crypto.createHash('sha256').update(bytes).digest('hex')}\n` +
      '  next (by hand, docs/RELEASING.md "Mac App Store"): upload with Transporter, then pick the build in App Store Connect');
    return 0;
  } catch (e) {
    if (e instanceof MasError) { console.error(`store-mac: FAILED: ${e.message}`); return 1; }
    throw e;
  }
}

module.exports = {
  run, options, parseIdentities, pickIdentity, profileInfo, profileProblems, appEntitlements, infoPlist, pkgName, preflight, ownerOnlyFiles,
  provisioningUdid, PROFILE_DIRS, ROLES, DEFAULT_TEAM_ID, MasError,
};
