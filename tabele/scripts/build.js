'use strict';
// Packages Tabele.app for darwin-arm64 and ad-hoc signs it.
// Usage: node scripts/build.js [--install] | --release [--skip-notarize] [--dry-run] [--universal] | --win [--installer | --store [--dry-run]]
//        | --mas [--arm64] [--profile <path>] [--dry-run] | --mas --sandbox-test [--universal] [--dry-run]
//   --win (npm run build:win): UNSIGNED Windows x64 build, cross-packaged from macOS (or built on Windows):
//   dist/Tabele-win32-x64/ and the portable dist/Tabele-<version>-win-x64.zip (see packageWin below).
//   --win --installer (npm run installer:win): also the per-user NSIS installer dist/Tabele-<version>-win-x64-setup.exe
//   (scripts/installer-win.js).
//   --win --store (npm run store:win): the Microsoft Store package dist/Tabele-<version>-win-x64-store.appx (UNSIGNED, the
//   Store signs it; Windows only; `-- --dry-run` checks the identity values anywhere), via
//   ../dokumenti-ui/scripts/store-win.js. See ../dokumenti-ui/docs/RELEASING.md "Microsoft Store".
//   --release (npm run release): Developer ID signature + hardened runtime, signed DMG, notarised and stapled,
//   via ../dokumenti-ui/scripts/release.js (see the README). No ad-hoc signature, never installs.
//   --mas (npm run store:mac): the Mac App Store build: Electron's MAS variant, universal, sandboxed
//   (build/entitlements.mas*.plist), signed with Apple Distribution + the App Store provisioning profile, and
//   dist/Tabele-<version>-mas.pkg signed with the Mac Installer Distribution identity, via
//   ../dokumenti-ui/scripts/store-mac.js (../dokumenti-ui/docs/RELEASING.md "Mac App Store").
//   --mas --sandbox-test (npm run store:mac:sandbox-test): the same, signed with Apple Development, arm64, no .pkg: a
//   sandboxed copy that runs on this Mac.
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
const storeWin = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-win.js'));
const storeMac = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-mac.js'));

// arch: 'arm64' (default) | 'universal' (npm run release -- --universal). publicRelease: a notarised release or a store
// build, which refuses licences that block one (scripts/licence-review.json). platform: 'darwin' (default) | 'mas'
// (Electron's Mac App Store variant; extendInfo: its Info.plist additions from store-mac.js).
async function packageApp({ arch = 'arm64', publicRelease = false, platform = 'darwin', extendInfo = {} } = {}) {
  require('./sync-ui').sync(); // shared Dokumenti tokens/components/About -> src/renderer/generated/, src/main/generated/
  // THIRD-PARTY-NOTICES.txt + SOURCE.txt first: a licence problem stops the build before packaging
  const legal = require('./notices').build({ publicRelease });
  require('./notices').write(legal);
  if (!fs.existsSync(icns)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js')], { stdio: 'inherit' });
  const meta = release().bundleMetadata(pkg, root); // bundle id, versions, copyright, LSMinimumSystemVersion (package.json)
  const [outDir] = await packager({
    dir: root,
    name: 'Tabele',
    platform,
    arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, NSHighResolutionCapable: true, ...extendInfo },
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build\/icon\.png$/, /^\/build\/icon\.ico$/, /^\/build\/entitlements\.[\w.]+\.plist$/, /^\/ci-windows\.draft\.yml$/, /^\/sample\.xlsx$/, /^\/README\.md$/, /^\/\.DS_Store$/, /^\/--allow-file-access-from-files$/],
  });
  const app = path.join(outDir, 'Tabele.app');
  // LICENSE, THIRD-PARTY-NOTICES.txt, SOURCE.txt, Electron's LICENSE + LICENSES.chromium.html -> Contents/Resources
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root); // every package inside app.asar is in the notices
  console.log(`packaged ${app} (${platform}-${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

// ---------------------------------------------------------------- Windows (x64, unsigned)

const WIN_ARCH = 'x64';
const winDir = () => path.join(root, 'dist', `Tabele-win32-${WIN_ARCH}`);
const winZip = () => path.join(root, 'dist', `Tabele-${pkg.version}-win-${WIN_ARCH}.zip`);

/**
 * dist/Tabele-win32-x64/Tabele.exe + resources/app.asar, then the portable zip. @electron/packager 20 writes the exe's
 * icon and version resource itself with `resedit` (pure JS: no wine, works from macOS); the Windows Electron is
 * downloaded by @electron/get (cached). Legal files go into resources/ (where the About window reads them, as
 * Contents/Resources on the Mac); Electron's own LICENSE + LICENSES.chromium.html, which packager leaves next to the
 * exe, are moved there too (LICENSE.electron.txt).
 */
async function packageWin() {
  require('./sync-ui').sync();
  const legal = require('./notices').build({ platform: 'win32' });
  for (const w of legal.warnings) console.warn('notices: WARNING ' + w);
  const ico = path.join(root, 'build', 'icon.ico');
  if (!fs.existsSync(ico)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js'), '--ico'], { stdio: 'inherit' });
  const buildNumber = release().buildNumber(root); // YYYYMMDDHHmm, shown in About (resources/build-number.txt)
  const [outDir] = await packager({
    dir: root,
    name: 'Tabele',
    executableName: 'Tabele',
    platform: 'win32',
    arch: WIN_ARCH,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    icon: ico,
    appVersion: pkg.version,
    buildVersion: `${pkg.version}.0`, // FileVersion must be a.b.c.d with 16-bit parts (the Mac build number does not fit)
    appCopyright: pkg.copyright,
    win32metadata: {
      CompanyName: pkg.author, // OMNITASK d.o.o. Sarajevo
      ProductName: pkg.productName,
      FileDescription: pkg.productName,
      InternalName: pkg.productName,
      OriginalFilename: 'Tabele.exe',
    },
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build($|\/)/, /^\/sample\.xlsx$/, /^\/README\.md$/,
      /^\/ci-windows\.draft\.yml$/, /^\/\.DS_Store$/, /^\/--allow-file-access-from-files$/],
  });
  const tmpLegal = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-win-legal-'));
  for (const f of ['LICENSE', 'LICENSES.chromium.html']) {
    fs.copyFileSync(path.join(outDir, f), path.join(tmpLegal, f));
    fs.rmSync(path.join(outDir, f));
  }
  notices().installLegal(outDir, { root, noticesText: legal.text, sourceText: legal.source, electronDir: tmpLegal });
  fs.rmSync(tmpLegal, { recursive: true, force: true });
  fs.writeFileSync(path.join(outDir, 'resources', 'build-number.txt'), buildNumber + '\n');
  const v = notices().verifyPackaged(outDir, legal.entries, root);
  console.log(`packaged ${outDir} (win32-${WIN_ARCH}, ${pkg.version} build ${buildNumber}, unsigned); legal files in resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return outDir;
}

/** Zips dist/Tabele-win32-x64 as Tabele/… (unzip anywhere and run Tabele\Tabele.exe). archiver comes with exceljs. */
function zipDir(dir, zipFile, top) {
  const archiver = require('archiver');
  return new Promise((resolve, reject) => {
    fs.rmSync(zipFile, { force: true });
    const out = fs.createWriteStream(zipFile);
    const zip = archiver('zip', { zlib: { level: 9 } });
    out.on('close', () => resolve(zipFile));
    zip.on('error', reject);
    zip.on('warning', reject);
    zip.pipe(out);
    zip.directory(dir, top);
    zip.finalize();
  });
}

(async () => {
  if (process.argv.includes('--win')) {
    // --store (npm run store:win): the identity values and version are checked before anything is packaged
    const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;
    if (store && process.argv.includes('--dry-run')) { storeWin().dryRun({ root, pkg, pre: store }); return; }
    if (store && process.platform !== 'win32') throw new Error('the Store package (AppX) can only be built on Windows 10 or 11; here use npm run store:win -- --dry-run');
    const dir = await packageWin();
    if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }
    const zip = await zipDir(dir, winZip(), 'Tabele');
    console.log(`portable zip ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB): unzip, run Tabele\\Tabele.exe`);
    if (process.argv.includes('--installer')) await require('./installer-win').build({ root, pkg, appDir: dir });
    return;
  }
  if (process.argv.includes('--mas')) {
    process.exitCode = await storeMac().run({ appName: 'Tabele', fileBase: 'Tabele', root, pkg, packageApp });
    return;
  }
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
