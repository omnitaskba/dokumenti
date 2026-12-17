'use strict';
// Bundles the renderer, packages "XML Prikaz.app" for darwin-arm64 and ad-hoc signs it (as Skripta's scripts/build.js).
// Usage: node scripts/build.js                 dist/XML Prikaz-darwin-arm64/XML Prikaz.app (ad-hoc signed)
//        node scripts/build.js --universal     ad-hoc arm64 + x86_64 app in dist/XML Prikaz-darwin-universal
//        node scripts/build.js --win [--installer]   (npm run build:win / installer:win): UNSIGNED Windows x64 build,
//        cross-packaged from macOS: dist/XML Prikaz-win32-x64/, dist/XMLPrikaz-<version>-win-x64.zip and, with
//        --installer, the per-user NSIS installer dist/XMLPrikaz-<version>-win-x64-setup.exe (scripts/installer-win.js)
//        node scripts/build.js --win --store [--dry-run]   (npm run store:win): the Microsoft Store package
//        dist/XMLPrikaz-<version>-win-x64-store.appx (UNSIGNED, the Store signs it; Windows only; --dry-run checks the
//        identity values on any OS), via ../dokumenti-ui/scripts/store-win.js (RELEASING.md "Microsoft Store").
//        node scripts/build.js --release [--skip-notarize] [--dry-run] [--universal]   (npm run release): Developer ID
//        signature + hardened runtime, signed DMG, notarised and stapled, via ../dokumenti-ui/scripts/release.js
//        (../dokumenti-ui/docs/RELEASING.md): dist/XMLPrikaz-<version>-<arm64|universal>.dmg + .zip, tag xmlviewer-v<version>.
//        node scripts/build.js --mas [--arm64] [--profile <path>] [--dry-run]   (npm run store:mac): the Mac App Store
//        build: Electron's MAS variant, universal, sandboxed (build/entitlements.mas*.plist), signed with Apple
//        Distribution + the App Store provisioning profile, and dist/XMLPrikaz-<version>-mas.pkg signed with the Mac
//        Installer Distribution identity, via ../dokumenti-ui/scripts/store-mac.js (RELEASING.md "Mac App Store").
//        node scripts/build.js --mas --sandbox-test [--universal] [--dry-run]   (npm run store:mac:sandbox-test): the
//        same, signed with Apple Development, arm64, no .pkg: a sandboxed copy that runs on this Mac.
// Download files (dmg, zip, setup.exe, .appx) are named after FILE_BASE, the product name without spaces ("XMLPrikaz"):
// GitHub turns spaces in release asset names into dots. The app itself keeps its name ("XML Prikaz.app",
// "XML Prikaz.exe", the zip's top folder).
// Not wired: --install. The build never installs anything.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { packager } = require('@electron/packager');
const { bundle } = require('./bundle');

const root = path.join(__dirname, '..');
const icns = path.join(root, 'build', 'icon.icns');
const NAME = 'XML Prikaz';
const FILE_BASE = NAME.replace(/\s+/g, ''); // XMLPrikaz: download file names (see the header)

// A viewer for .xml, never the default app: Role Viewer, rank Alternate (public.xml is the system's own type)
const docTypes = [
  { CFBundleTypeName: 'XML Document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['public.xml'], CFBundleTypeExtensions: ['xml'] },
];

const pkg = require('../package.json');
const release = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'));
const notices = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'notices.js'));
const storeWin = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-win.js'));
const storeMac = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-mac.js'));

const IGNORE = [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build($|\/)/, /^\/docs($|\/)/, /^\/samples($|\/)/, /^\/mac-native($|\/)/,
  /^\/src\/renderer\/src($|\/)/, /^\/README\.md$/, /^\/\.DS_Store$/, /^\/\.gitignore$/];

// arch: 'arm64' (default) | 'universal' (npm run release -- --universal). publicRelease: a notarised release or a store
// build, which refuses licences that block one (scripts/licence-review.json). platform: 'darwin' (default) | 'mas'
// (Electron's Mac App Store variant; extendInfo: its Info.plist additions from store-mac.js).
async function packageApp({ arch = 'arm64', publicRelease = false, platform = 'darwin', extendInfo = {} } = {}) {
  if (!fs.existsSync(icns)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js')], { stdio: 'inherit' });
  const bundled = await bundle();
  // THIRD-PARTY-NOTICES.txt + SOURCE.txt from what the bundle contains: a licence problem stops the build here
  const legal = require('./notices').build({ bundle: bundled, publicRelease });
  require('./notices').write(legal);
  const meta = release().bundleMetadata(pkg, root); // bundle id, versions, copyright, LSMinimumSystemVersion (package.json)
  const [outDir] = await packager({
    dir: root,
    name: NAME,
    platform,
    arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, NSHighResolutionCapable: true, ...extendInfo },
    ignore: IGNORE,
  });
  const app = path.join(outDir, NAME + '.app');
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root);
  console.log(`packaged ${app} (${platform}-${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

// ---------------------------------------------------------------- Windows (x64, unsigned)

const WIN_ARCH = 'x64';
const winZip = () => path.join(root, 'dist', `${FILE_BASE}-${pkg.version}-win-${WIN_ARCH}.zip`);

async function packageWin() {
  const bundled = await bundle();
  const legal = require('./notices').build({ bundle: bundled, platform: 'win32' });
  for (const w of legal.warnings) console.warn('notices: WARNING ' + w);
  const ico = path.join(root, 'build', 'icon.ico');
  if (!fs.existsSync(ico)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js'), '--ico'], { stdio: 'inherit' });
  const buildNumber = release().buildNumber(root);
  const [outDir] = await packager({
    dir: root,
    name: NAME,
    executableName: NAME,
    platform: 'win32',
    arch: WIN_ARCH,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    icon: ico,
    appVersion: pkg.version,
    buildVersion: `${pkg.version}.0`, // FileVersion must be a.b.c.d with 16-bit parts
    appCopyright: pkg.copyright,
    win32metadata: { CompanyName: pkg.author, ProductName: pkg.productName, FileDescription: pkg.productName, InternalName: pkg.productName, OriginalFilename: NAME + '.exe' },
    ignore: IGNORE,
  });
  const tmpLegal = fs.mkdtempSync(path.join(os.tmpdir(), 'xmlviewer-win-legal-'));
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

/** dist/XMLPrikaz-<version>-win-x64.zip with a top folder "XML Prikaz\" (unzip anywhere, run "XML Prikaz\XML Prikaz.exe"). */
function zipWin(dir) {
  const zip = winZip();
  fs.rmSync(zip, { force: true });
  if (process.platform !== 'darwin') throw new Error('zipping the Windows build uses macOS ditto; on Windows zip the packaged folder yourself');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'xmlviewer-win-zip-'));
  execFileSync('ditto', [dir, path.join(stage, NAME)]);
  execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', path.join(stage, NAME), zip]);
  fs.rmSync(stage, { recursive: true, force: true });
  return zip;
}

(async () => {
  if (process.argv.includes('--install')) throw new Error('--install is not wired for XML Prikaz (see the header of scripts/build.js)');
  if (process.argv.includes('--win')) {
    // --store (npm run store:win): the identity values and version are checked before anything is packaged
    const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;
    if (store && process.argv.includes('--dry-run')) { storeWin().dryRun({ root, pkg, pre: store }); return; }
    if (store && process.platform !== 'win32') throw new Error('the Store package (AppX) can only be built on Windows 10 or 11; here use npm run store:win -- --dry-run');
    const dir = await packageWin();
    if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }
    const zip = zipWin(dir);
    console.log(`portable zip ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB): unzip, run "XML Prikaz\\XML Prikaz.exe"`);
    if (process.argv.includes('--installer')) await require('./installer-win').build({ root, pkg, appDir: dir });
    return;
  }
  if (process.platform !== 'darwin') throw new Error('the macOS build and --release need macOS; on Windows use --win');
  if (process.argv.includes('--mas')) {
    process.exitCode = await storeMac().run({ appName: NAME, fileBase: FILE_BASE, root, pkg, packageApp });
    return;
  }
  if (process.argv.includes('--release')) {
    process.exitCode = await release().run({
      appName: NAME, fileBase: FILE_BASE, tag: pkg.name, version: pkg.version, root,
      entitlements: path.join(root, 'build', 'entitlements.mac.plist'), packageApp,
    });
    return;
  }
  const universal = process.argv.includes('--universal');
  const app = await packageApp({ arch: universal ? 'universal' : 'arm64' });
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['-v', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('ad-hoc signed and verified', app);
})().catch(e => { console.error(e); process.exit(1); });
