'use strict';
// Packages Tabele.app for darwin-arm64 and ad-hoc signs it.
// Usage: node scripts/build.js [--install] | --release [--skip-notarize] [--dry-run] [--universal]
//   --release (npm run release): Developer ID signature + hardened runtime, signed DMG, notarised and stapled,
//   via ../dokumenti-ui/scripts/release.js (see the README). No ad-hoc signature, never installs.
//   --install copies the build to /Applications/Tabele.app. If Tabele is running it is first asked to
//   save every document and quit (`Tabele --save-all-and-quit --result <json>`); after installing it is
//   relaunched with the documents that were open. If a save fails or it does not quit within 30 s,
//   nothing is installed.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const { packager } = require('@electron/packager');

const root = path.join(__dirname, '..');
const icns = path.join(root, 'build', 'icon.icns');

const docTypes = [
  { CFBundleTypeName: 'Excel Workbook', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['org.openxmlformats.spreadsheetml.sheet'], CFBundleTypeExtensions: ['xlsx'] },
  { CFBundleTypeName: 'Excel Macro-Enabled Workbook', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    CFBundleTypeExtensions: ['xlsm'] },
  { CFBundleTypeName: 'Excel 97-2004 Workbook', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    CFBundleTypeExtensions: ['xls'] },
  { CFBundleTypeName: 'CSV Document', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['public.comma-separated-values-text'], CFBundleTypeExtensions: ['csv'] },
  { CFBundleTypeName: 'Tab-Separated Values', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['public.tab-separated-values-text'], CFBundleTypeExtensions: ['tsv'] },
];

const pkg = require('../package.json');
const release = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'));
const notices = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'notices.js'));

// arch: 'arm64' (default) | 'universal' (npm run release -- --universal). publicRelease: a notarised release,
// which refuses licences that block one (scripts/licence-review.json).
async function packageApp({ arch = 'arm64', publicRelease = false } = {}) {
  require('./sync-ui').sync(); // shared Dokumenti tokens/components/About -> src/renderer/generated/, src/main/generated/
  // THIRD-PARTY-NOTICES.txt + SOURCE.txt first: a licence problem stops the build before packaging
  const legal = require('./notices').build({ publicRelease });
  require('./notices').write(legal);
  if (!fs.existsSync(icns)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js')], { stdio: 'inherit' });
  const meta = release().bundleMetadata(pkg, root); // bundle id, versions, copyright, LSMinimumSystemVersion (package.json)
  const [outDir] = await packager({
    dir: root,
    name: 'Tabele',
    platform: 'darwin',
    arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, NSHighResolutionCapable: true },
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build\/icon\.png$/, /^\/build\/entitlements\.mac\.plist$/, /^\/sample\.xlsx$/, /^\/README\.md$/, /^\/\.DS_Store$/, /^\/--allow-file-access-from-files$/],
  });
  const app = path.join(outDir, 'Tabele.app');
  // LICENSE, THIRD-PARTY-NOTICES.txt, SOURCE.txt, Electron's LICENSE + LICENSES.chromium.html -> Contents/Resources
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root); // every package inside app.asar is in the notices
  console.log(`packaged ${app} (${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

(async () => {
  if (process.argv.includes('--release')) {
    process.exitCode = await release().run({
      appName: 'Tabele', version: pkg.version, root,
      entitlements: path.join(root, 'build', 'entitlements.mac.plist'), packageApp,
    });
    return;
  }
  const app = await packageApp();
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['-v', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('ad-hoc signed and verified', app);
  if (process.argv.includes('--install')) install(app);
})().catch(e => { console.error(e); process.exit(1); });

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function install(app) {
  const dest = '/Applications/Tabele.app';
  const bin = dest + '/Contents/MacOS/Tabele';
  const pids = () => {
    try { return execFileSync('pgrep', ['-f', '^' + bin + '( |$)'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); } catch (e) { return []; }
  };
  const abort = msg => {
    console.error(`Not installed: ${msg}\nBuild left in ${app}`);
    process.exit(2);
  };
  const wasRunning = pids().length > 0;
  let reopen = [];
  if (wasRunning) {
    // builds from before --save-all-and-quit would just open another window: never replace those blindly
    let supported = false;
    try { supported = fs.readFileSync(path.join(dest, 'Contents', 'Resources', 'app.asar')).includes('--save-all-and-quit'); } catch (e) { /* unreadable */ }
    if (!supported) abort(`the running Tabele (pid ${pids().join(', ')}) is an old build without --save-all-and-quit; save your work and quit it first.`);
    const resFile = path.join(os.tmpdir(), `tabele-install-${process.pid}.json`);
    fs.rmSync(resFile, { force: true });
    console.log('Tabele is running: asking it to save all documents and quit…');
    try {
      execFileSync(bin, ['--save-all-and-quit', '--result', resFile], { timeout: 30000, stdio: 'ignore' });
    } catch (e) { abort('could not send the save-all request: ' + e.message); }
    const deadline = Date.now() + 30000;
    let res = null;
    while (Date.now() < deadline) {
      if (!res && fs.existsSync(resFile)) {
        try { res = JSON.parse(fs.readFileSync(resFile, 'utf8')); } catch (e) { /* still being written */ }
      }
      if (res && res.errors.length) abort('Tabele could not save everything and is still running:\n  ' + res.errors.join('\n  '));
      if (res && !pids().length) break;
      sleepSync(250);
    }
    fs.rmSync(resFile, { force: true });
    if (!res) abort('Tabele did not answer the save-all request within 30 s (it is still running).');
    if (pids().length) abort('Tabele saved its documents but did not quit within 30 s.');
    for (const { from, to } of res.saved) console.log(`saved ${from || 'untitled document'} -> ${to}`);
    if (!res.saved.length) console.log('no unsaved changes');
    reopen = res.open;
  }
  fs.rmSync(dest, { recursive: true, force: true });
  execFileSync('ditto', [app, dest], { stdio: 'inherit' });
  console.log('installed', dest);
  if (wasRunning) {
    execFileSync('open', ['-a', dest, ...reopen.filter(f => fs.existsSync(f))], { stdio: 'inherit' });
    console.log('relaunched Tabele' + (reopen.length ? ' with ' + reopen.join(', ') : ''));
  }
}
