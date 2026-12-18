'use strict';
// Bundles the renderer, packages Skripta.app for darwin-arm64 and ad-hoc signs it.
// Usage: node scripts/build.js [--install]   (--install copies to /Applications/Skripta.app)
//        node scripts/build.js --universal   ad-hoc arm64 + x86_64 app in dist/Skripta-darwin-universal (local Intel test)
//        node scripts/build.js --win [--installer]   (npm run build:win / installer:win): UNSIGNED Windows x64 build,
//        cross-packaged from macOS: dist/Skripta-win32-x64/, dist/Skripta-<version>-win-x64.zip and, with --installer,
//        the per-user NSIS installer dist/Skripta-<version>-win-x64-setup.exe (scripts/installer-win.js)
//        node scripts/build.js --win --store [--dry-run]   (npm run store:win): the Microsoft Store package
//        dist/Skripta-<version>-win-x64-store.appx (UNSIGNED, the Store signs it; Windows only; --dry-run checks the
//        identity values on any OS), via ../dokumenti-ui/scripts/store-win.js (RELEASING.md "Microsoft Store").
//        node scripts/build.js --release [--skip-notarize] [--dry-run] [--universal]   (npm run release): Developer ID
//        signature + hardened runtime, signed DMG, notarised and stapled, via ../dokumenti-ui/scripts/release.js
//        (see the README). No ad-hoc signature, never installs.
//        node scripts/build.js --mas [--arm64] [--profile <path>] [--dry-run]   (npm run store:mac): the Mac App Store
//        build: Electron's MAS variant, universal, sandboxed (build/entitlements.mas*.plist), signed with Apple
//        Distribution + the App Store provisioning profile, and dist/Skripta-<version>-mas.pkg signed with the Mac
//        Installer Distribution identity, via ../dokumenti-ui/scripts/store-mac.js (../dokumenti-ui/docs/RELEASING.md
//        "Mac App Store").
//        node scripts/build.js --mas --sandbox-test [--universal] [--dry-run]   (npm run store:mac:sandbox-test): the
//        same, signed with Apple Development, arm64, no .pkg: a sandboxed copy that runs on this Mac.
// --install: if the installed Skripta is running, it is asked to save all unsaved documents and quit
// (`Skripta --save-all-and-quit`), the copy is replaced, and Skripta is reopened with those documents.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { packager } = require('@electron/packager');
const { bundle } = require('./bundle');

const root = path.join(__dirname, '..');
const icns = path.join(root, 'build', 'icon.icns');

// .fountain and .fdx get exported type declarations (UTExportedTypeDeclarations / imported for .fdx) so
// Finder can associate them; Skripta is the owner (Default) of .fountain and an Alternate for .fdx and .spmd.
const docTypes = [
  { CFBundleTypeName: 'Fountain Screenplay', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Default',
    LSItemContentTypes: ['io.fountain.screenplay'], CFBundleTypeExtensions: ['fountain', 'spmd'] },
  { CFBundleTypeName: 'Final Draft Document', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['com.finaldraft.fdx'], CFBundleTypeExtensions: ['fdx'] },
];
const utTypes = {
  UTExportedTypeDeclarations: [{
    UTTypeIdentifier: 'io.fountain.screenplay', UTTypeDescription: 'Fountain Screenplay',
    UTTypeConformsTo: ['public.plain-text'], UTTypeTagSpecification: { 'public.filename-extension': ['fountain', 'spmd'] },
  }],
  UTImportedTypeDeclarations: [{
    UTTypeIdentifier: 'com.finaldraft.fdx', UTTypeDescription: 'Final Draft Document',
    UTTypeConformsTo: ['public.xml'], UTTypeTagSpecification: { 'public.filename-extension': ['fdx'] },
  }],
};

const pkg = require('../package.json');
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
    name: 'Skripta',
    platform,
    arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true, // ProseMirror and the font are devDependencies: they ship only inside the esbuild bundle
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, ...utTypes, NSHighResolutionCapable: true, ...extendInfo },
    ignore: [
      /^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build\/icon\.png$/, /^\/build\/entitlements\.[\w.]+\.plist$/, /^\/src\/renderer\/src($|\/)/,
      /^\/sample\.fountain$/, /^\/README\.md$/, /^\/\.DS_Store$/,
    ],
  });
  const app = path.join(outDir, 'Skripta.app');
  // LICENSE, THIRD-PARTY-NOTICES.txt, SOURCE.txt, Electron's LICENSE + LICENSES.chromium.html -> Contents/Resources
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root); // any package inside app.asar must be in the notices
  console.log(`packaged ${app} (${platform}-${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

// ---------------------------------------------------------------- Windows (x64, unsigned)

const WIN_ARCH = 'x64';
const winZip = () => path.join(root, 'dist', `Skripta-${pkg.version}-win-${WIN_ARCH}.zip`);

/**
 * dist/Skripta-win32-x64/Skripta.exe + resources/app.asar, as Tabele's: @electron/packager writes the exe's icon and
 * version resource itself (resedit, pure JS, works from macOS); the Windows Electron comes from @electron/get's cache.
 * Legal files go into resources/ (where the About window reads them); Electron's LICENSE + LICENSES.chromium.html,
 * which packager leaves next to the exe, move there too.
 */
async function packageWin() {
  const bundled = await bundle();
  const legal = require('./notices').build({ bundle: bundled, platform: 'win32' });
  for (const w of legal.warnings) console.warn('notices: WARNING ' + w);
  const ico = path.join(root, 'build', 'icon.ico');
  if (!fs.existsSync(ico)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js'), '--ico'], { stdio: 'inherit' });
  const buildNumber = release().buildNumber(root); // YYYYMMDDHHmm, shown in About (resources/build-number.txt)
  const [outDir] = await packager({
    dir: root,
    name: 'Skripta',
    executableName: 'Skripta',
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
    win32metadata: { CompanyName: pkg.author, ProductName: pkg.productName, FileDescription: pkg.productName, InternalName: pkg.productName, OriginalFilename: 'Skripta.exe' },
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build($|\/)/, /^\/docs($|\/)/, /^\/samples($|\/)/, /^\/src\/renderer\/src($|\/)/,
      /^\/sample\.fountain$/, /^\/README\.md$/, /^\/\.DS_Store$/],
  });
  const tmpLegal = fs.mkdtempSync(path.join(os.tmpdir(), 'skripta-win-legal-'));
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

/** dist/Skripta-<version>-win-x64.zip with a top folder Skripta\ (unzip anywhere, run Skripta\Skripta.exe). */
function zipWin(dir) {
  const zip = winZip();
  fs.rmSync(zip, { force: true });
  if (process.platform !== 'darwin') throw new Error('zipping the Windows build uses macOS ditto; on Windows zip dist\\Skripta-win32-x64 yourself');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'skripta-win-zip-'));
  execFileSync('ditto', [dir, path.join(stage, 'Skripta')]);
  execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', path.join(stage, 'Skripta'), zip]);
  fs.rmSync(stage, { recursive: true, force: true });
  return zip;
}

(async () => {
  if (process.argv.includes('--win')) {
    // --store (npm run store:win): the identity values and version are checked before anything is packaged
    const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;
    if (store && process.argv.includes('--dry-run')) { storeWin().dryRun({ root, pkg, pre: store }); return; }
    if (store && process.platform !== 'win32') throw new Error('the Store package (AppX) can only be built on Windows 10 or 11; here use npm run store:win -- --dry-run');
    const dir = await packageWin();
    if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }
    const zip = zipWin(dir);
    console.log(`portable zip ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB): unzip, run Skripta\\Skripta.exe`);
    if (process.argv.includes('--installer')) await require('./installer-win').build({ root, pkg, appDir: dir });
    return;
  }
  if (process.platform !== 'darwin') throw new Error('the macOS build, --release and --install need macOS; on Windows use --win');
  if (process.argv.includes('--mas')) {
    process.exitCode = await storeMac().run({ appName: 'Skripta', fileBase: 'Skripta', root, pkg, packageApp });
    return;
  }
  if (process.argv.includes('--release')) {
    process.exitCode = await release().run({
      appName: 'Skripta', version: pkg.version, root,
      entitlements: path.join(root, 'build', 'entitlements.mac.plist'), packageApp,
    });
    return;
  }
  // --universal (local test of the Intel path): an ad-hoc signed arm64 + x86_64 app in dist/Skripta-darwin-universal;
  // the default arm64 build in dist/Skripta-darwin-arm64 is left as it is. Releases: npm run release -- --universal.
  const universal = process.argv.includes('--universal');
  if (universal && process.argv.includes('--install')) throw new Error('--install takes the arm64 build only');
  const app = await packageApp({ arch: universal ? 'universal' : 'arm64' });
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['-v', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('ad-hoc signed and verified', app);
  if (process.argv.includes('--install')) install(app);
})().catch(e => { console.error(e); process.exit(1); });

const DEST = '/Applications/Skripta.app';
const DEST_BIN = path.join(DEST, 'Contents', 'MacOS', 'Skripta');

function runningPids() {
  try {
    return execFileSync('pgrep', ['-f', '^/Applications/Skripta\\.app/Contents/MacOS/Skripta( |$)'], { encoding: 'utf8' })
      .split('\n').filter(Boolean).map(Number);
  } catch (e) { return []; } // pgrep exits 1 when nothing matches
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };

function abort(msg, app) {
  console.error(`\nINSTALL ABORTED: ${msg}\nThe running Skripta was left as it is; the new build is at ${app}`);
  process.exit(1);
}

function install(app) {
  const pids = runningPids();
  let reopen = null;
  if (pids.length) {
    const asar = path.join(DEST, 'Contents', 'Resources', 'app.asar');
    if (!fs.existsSync(asar) || !fs.readFileSync(asar).includes('--save-all-and-quit')) {
      abort('Skripta is running and the installed build does not support --save-all-and-quit. Quit Skripta yourself (saving your work) and run the install again.', app);
    }
    console.log(`Skripta is running (pid ${pids.join(', ')}): asking it to save all documents and quit…`);
    const resultPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skripta-install-')), 'save-all.json');
    const r = spawnSync(DEST_BIN, ['--save-all-and-quit', '--result', resultPath], { encoding: 'utf8', timeout: 130000 }); // it gives up itself after 120 s
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* handled below */ }
    if (!result) abort(`no result from --save-all-and-quit (exit ${r.status}${r.error ? ', ' + r.error.message : ''}).`, app);
    for (const s of result.saved) console.log(`  saved ${s.from || '(untitled)'} -> ${s.to}`);
    if (!result.saved.length) console.log('  nothing needed saving');
    if (result.errors.length || r.status !== 0) {
      // builds before the background-save fix stall while their windows are hidden, minimised or covered
      const hint = result.errors.some(e => /timed out/.test(e))
        ? '\nIf this keeps happening: bring the Skripta window to the front (not minimised or covered) and run the install again, or save in Skripta yourself and quit it.'
        : '';
      abort('Skripta reported errors and stays open:\n  ' + result.errors.join('\n  ') + hint, app);
    }
    const deadline = Date.now() + 30000;
    while (pids.some(alive) && Date.now() < deadline) spawnSync('sleep', ['0.2']);
    if (pids.some(alive)) abort('Skripta saved its documents but did not exit within 30 s.', app);
    reopen = result.open;
  }
  const staging = DEST + '.installing';
  fs.rmSync(staging, { recursive: true, force: true });
  execFileSync('ditto', [app, staging], { stdio: 'inherit' });
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.renameSync(staging, DEST);
  execFileSync('codesign', ['-v', '--deep', '--strict', DEST], { stdio: 'inherit' });
  console.log('installed and verified', DEST);
  if (reopen) {
    execFileSync('open', ['-a', DEST, ...reopen], { stdio: 'inherit' });
    console.log('relaunched Skripta' + (reopen.length ? ' with:\n  ' + reopen.join('\n  ') : ''));
  }
}
