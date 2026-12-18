'use strict';
// Slova (called Tekst up to 1.0.6; the repo folder, package name and bundle id keep that name).
// Bundles the renderer, packages Slova.app for darwin-arm64 and ad-hoc signs it.
// Usage: node scripts/build.js [--install]   (--install copies to /Applications/Slova.app, replacing an old Tekst.app)
//        node scripts/build.js --win [--installer]   (npm run build:win / npm run installer:win): UNSIGNED Windows x64
//        build, cross-packaged from macOS (or built on Windows): dist/Slova-win32-x64/ and the portable
//        dist/Slova-<version>-win-x64.zip; --installer also the per-user NSIS installer
//        dist/Slova-<version>-win-x64-setup.exe (scripts/installer-win.js). Nothing macOS-specific runs for --win.
//        node scripts/build.js --win --store [--dry-run]   (npm run store:win): the Microsoft Store package
//        dist/Slova-<version>-win-x64-store.appx (UNSIGNED, the Store signs it; Windows only; --dry-run checks the
//        identity values on any OS), via ../dokumenti-ui/scripts/store-win.js (RELEASING.md "Microsoft Store").
//        node scripts/build.js --release [--skip-notarize] [--dry-run] [--universal]   (npm run release): Developer ID
//        signature + hardened runtime, signed DMG, notarised and stapled, via ../dokumenti-ui/scripts/release.js
//        (see the README). No ad-hoc signature, never installs.
//        node scripts/build.js --mas [--arm64] [--profile <path>] [--dry-run]   (npm run store:mac): the Mac App Store
//        build: Electron's MAS variant, universal, sandboxed (build/entitlements.mas*.plist), signed with Apple
//        Distribution + the App Store provisioning profile, and dist/Slova-<version>-mas.pkg signed with the Mac
//        Installer Distribution identity, via ../dokumenti-ui/scripts/store-mac.js (../dokumenti-ui/docs/RELEASING.md
//        "Mac App Store"). Bundle id app.omnitask.Tekst (package.json bundleId, kept from the Tekst days).
//        node scripts/build.js --mas --sandbox-test [--universal] [--dry-run]   (npm run store:mac:sandbox-test): the
//        same, signed with Apple Development, arm64, no .pkg: a sandboxed copy that runs on this Mac.
// --install: if the installed app (Slova.app, or the old Tekst.app) is running, it is asked to save all unsaved
// documents and quit (`--save-all-and-quit`), the copy is replaced (an old Tekst.app is removed), and the app is
// reopened with those documents.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { packager } = require('@electron/packager');
const { bundle } = require('./bundle');

const root = path.join(__dirname, '..');
const icns = path.join(root, 'build', 'icon.icns');

const docTypes = [
  { CFBundleTypeName: 'Word Document', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['org.openxmlformats.wordprocessingml.document'], CFBundleTypeExtensions: ['docx'] },
  { CFBundleTypeName: 'Word 97-2004 Document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['com.microsoft.word.doc'], CFBundleTypeExtensions: ['doc'] },
  { CFBundleTypeName: 'Rich Text Document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['public.rtf'], CFBundleTypeExtensions: ['rtf'] },
  { CFBundleTypeName: 'OpenDocument Text', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['org.oasis-open.opendocument.text'], CFBundleTypeExtensions: ['odt'] },
];

const pkg = require('../package.json');
const NAME = pkg.productName; // "Slova": bundle, executable, folder and artifact names
const release = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'));
const notices = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'notices.js'));
const storeWin = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-win.js'));
const storeMac = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-mac.js'));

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
    prune: true, // superdoc & co. are devDependencies: they ship only inside the esbuild bundle
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, NSHighResolutionCapable: true, ...extendInfo },
    ignore: [
      /^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build\/icon\.png$/, /^\/build\/entitlements\.[\w.]+\.plist$/, /^\/src\/renderer\/src($|\/)/,
      /^\/build\/icon\.ico$/, /^\/docs($|\/)/, /^\/sample\.docx$/, /^\/README\.md$/, /^\/\.DS_Store$/,
    ],
  });
  const app = path.join(outDir, `${NAME}.app`);
  // LICENSE, THIRD-PARTY-NOTICES.txt, SOURCE.txt, Electron's LICENSE + LICENSES.chromium.html -> Contents/Resources
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root); // any package inside app.asar must be in the notices
  console.log(`packaged ${app} (${platform}-${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

// ---------------------------------------------------------------- Windows (x64, unsigned)

const WIN_ARCH = 'x64';
const winDir = () => path.join(root, 'dist', `${NAME}-win32-${WIN_ARCH}`);
const winZip = () => path.join(root, 'dist', `${NAME}-${pkg.version}-win-${WIN_ARCH}.zip`);

/**
 * dist/Slova-win32-x64/Slova.exe + resources/app.asar, then the portable zip. @electron/packager 20 writes the exe's
 * icon and version resource itself with `resedit` (pure JS: no wine, works from macOS); the Windows Electron is
 * downloaded by @electron/get (cached). Legal files go into resources/ (where the About window reads them, as
 * Contents/Resources on the Mac); Electron's own LICENSE + LICENSES.chromium.html, which packager leaves next to the
 * exe, are moved there too (LICENSE.electron.txt). resources/build-number.txt: the build number About shows.
 */
async function packageWin() {
  const ico = path.join(root, 'build', 'icon.ico');
  if (!fs.existsSync(ico)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js'), '--ico'], { stdio: 'inherit' });
  const bundled = await bundle();
  const legal = require('./notices').build({ bundle: bundled, platform: 'win32' });
  for (const w of legal.warnings) console.warn('notices: WARNING ' + w);
  const buildNumber = release().buildNumber(root); // YYYYMMDDHHmm, shown in About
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
    buildVersion: `${pkg.version}.0`, // FileVersion must be a.b.c.d with 16-bit parts (the Mac build number does not fit)
    appCopyright: pkg.copyright,
    win32metadata: {
      CompanyName: pkg.author, // OMNITASK d.o.o. Sarajevo
      ProductName: pkg.productName,
      FileDescription: pkg.productName,
      InternalName: pkg.productName,
      OriginalFilename: `${NAME}.exe`,
    },
    ignore: [
      /^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build($|\/)/, /^\/docs($|\/)/, /^\/src\/renderer\/src($|\/)/,
      /^\/sample\.docx$/, /^\/README\.md$/, /^\/\.DS_Store$/,
    ],
  });
  const tmpLegal = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-win-legal-'));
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

/** Zips dist/Slova-win32-x64 as Slova/… (unzip anywhere and run Slova\Slova.exe), with jszip (devDependency). */
async function zipDir(dir, zipFile, top) {
  const JSZip = require('jszip');
  const zip = new JSZip();
  const add = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const a = path.join(abs, e.name), r = rel + '/' + e.name;
      if (e.isDirectory()) add(a, r);
      else zip.file(r, fs.readFileSync(a), { date: fs.statSync(a).mtime });
    }
  };
  add(dir, top);
  fs.rmSync(zipFile, { force: true });
  await new Promise((resolve, reject) => {
    zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'DOS' })
      .pipe(fs.createWriteStream(zipFile)).on('finish', resolve).on('error', reject);
  });
  return zipFile;
}

(async () => {
  if (process.argv.includes('--win')) {
    // --store (npm run store:win): the identity values and version are checked before anything is packaged
    const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;
    if (store && process.argv.includes('--dry-run')) { storeWin().dryRun({ root, pkg, pre: store }); return; }
    if (store && process.platform !== 'win32') throw new Error('the Store package (AppX) can only be built on Windows 10 or 11; here use npm run store:win -- --dry-run');
    const dir = await packageWin();
    if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }
    const zip = await zipDir(dir, winZip(), NAME);
    console.log(`portable zip ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB): unzip, run ${NAME}\\${NAME}.exe`);
    if (process.argv.includes('--installer')) await require('./installer-win').build({ root, pkg, appDir: dir });
    return;
  }
  if (process.argv.includes('--mas')) {
    process.exitCode = await storeMac().run({ appName: NAME, fileBase: NAME, root, pkg, packageApp });
    return;
  }
  if (process.argv.includes('--release')) {
    process.exitCode = await release().run({
      appName: NAME, version: pkg.version, root,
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

const DEST = `/Applications/${NAME}.app`;
// the app as installed up to 1.0.6 (or updated in place from it by Squirrel: Tekst.app/Contents/MacOS/Slova)
const LEGACY_DEST = '/Applications/Tekst.app';
// the installed copy's executable: Slova.app/…/Slova, or the old Tekst.app with …/Tekst or (updated) …/Slova
function installedBin() {
  for (const dir of [DEST, LEGACY_DEST]) for (const exe of [NAME, 'Tekst']) {
    const bin = path.join(dir, 'Contents', 'MacOS', exe);
    if (fs.existsSync(bin)) return { dir, bin };
  }
  return null;
}

function runningPids() {
  try {
    return execFileSync('pgrep', ['-f', '^/Applications/(Slova|Tekst)\\.app/Contents/MacOS/(Slova|Tekst)( |$)'], { encoding: 'utf8' })
      .split('\n').filter(Boolean).map(Number);
  } catch (e) { return []; } // pgrep exits 1 when nothing matches
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };

function abort(msg, app) {
  console.error(`\nINSTALL ABORTED: ${msg}\nThe running app was left as it is; the new build is at ${app}`);
  process.exit(1);
}

function install(app) {
  const pids = runningPids();
  let reopen = null;
  if (pids.length) {
    const installed = installedBin();
    const asar = installed && path.join(installed.dir, 'Contents', 'Resources', 'app.asar');
    if (!asar || !fs.existsSync(asar) || !fs.readFileSync(asar).includes('--save-all-and-quit')) {
      abort(`${NAME} is running and the installed build does not support --save-all-and-quit. Quit it yourself (saving your work) and run the install again.`, app);
    }
    console.log(`${NAME} is running (pid ${pids.join(', ')}): asking it to save all documents and quit…`);
    const resultPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-install-')), 'save-all.json');
    const r = spawnSync(installed.bin, ['--save-all-and-quit', '--result', resultPath], { encoding: 'utf8', timeout: 130000 }); // it gives up itself after 120 s
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* handled below */ }
    if (!result) abort(`no result from --save-all-and-quit (exit ${r.status}${r.error ? ', ' + r.error.message : ''}).`, app);
    for (const s of result.saved) console.log(`  saved ${s.from || '(untitled)'} -> ${s.to}`);
    if (!result.saved.length) console.log('  nothing needed saving');
    if (result.errors.length || r.status !== 0) {
      // builds before the background-save fix stall while their windows are hidden, minimised or covered
      const hint = result.errors.some(e => /timed out/.test(e))
        ? '\nIf this keeps happening: bring its window to the front (not minimised or covered) and run the install again, or save in it yourself and quit it.'
        : '';
      abort('The app reported errors and stays open:\n  ' + result.errors.join('\n  ') + hint, app);
    }
    const deadline = Date.now() + 30000;
    while (pids.some(alive) && Date.now() < deadline) spawnSync('sleep', ['0.2']);
    if (pids.some(alive)) abort('The app saved its documents but did not exit within 30 s.', app);
    reopen = result.open;
  }
  const staging = DEST + '.installing';
  fs.rmSync(staging, { recursive: true, force: true });
  execFileSync('ditto', [app, staging], { stdio: 'inherit' });
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.renameSync(staging, DEST);
  if (fs.existsSync(LEGACY_DEST)) { fs.rmSync(LEGACY_DEST, { recursive: true, force: true }); console.log('removed the old', LEGACY_DEST); }
  execFileSync('codesign', ['-v', '--deep', '--strict', DEST], { stdio: 'inherit' });
  console.log('installed and verified', DEST);
  if (reopen) {
    execFileSync('open', ['-a', DEST, ...reopen], { stdio: 'inherit' });
    console.log(`relaunched ${NAME}` + (reopen.length ? ' with:\n  ' + reopen.join('\n  ') : ''));
  }
}
