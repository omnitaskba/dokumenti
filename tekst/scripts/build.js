'use strict';
// Bundles the renderer, packages Tekst.app for darwin-arm64 and ad-hoc signs it.
// Usage: node scripts/build.js [--install]   (--install copies to /Applications/Tekst.app)
//        node scripts/build.js --release [--skip-notarize] [--dry-run] [--universal]   (npm run release): Developer ID
//        signature + hardened runtime, signed DMG, notarised and stapled, via ../dokumenti-ui/scripts/release.js
//        (see the README). No ad-hoc signature, never installs.
// --install: if the installed Tekst is running, it is asked to save all unsaved documents and quit
// (`Tekst --save-all-and-quit`), the copy is replaced, and Tekst is reopened with those documents.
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
const release = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'release.js'));
const notices = () => require(path.join(root, '..', 'dokumenti-ui', 'scripts', 'notices.js'));

// arch: 'arm64' (default) | 'universal' (npm run release -- --universal). publicRelease: a notarised release,
// which refuses licences that block one (scripts/licence-review.json).
async function packageApp({ arch = 'arm64', publicRelease = false } = {}) {
  if (!fs.existsSync(icns)) execFileSync(process.execPath, [path.join(__dirname, 'make-icon.js')], { stdio: 'inherit' });
  const bundled = await bundle();
  // THIRD-PARTY-NOTICES.txt + SOURCE.txt from what the bundle contains: a licence problem stops the build here
  const legal = require('./notices').build({ bundle: bundled, publicRelease });
  require('./notices').write(legal);
  const meta = release().bundleMetadata(pkg, root); // bundle id, versions, copyright, LSMinimumSystemVersion (package.json)
  const [outDir] = await packager({
    dir: root,
    name: 'Tekst',
    platform: 'darwin',
    arch,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true, // superdoc & co. are devDependencies: they ship only inside the esbuild bundle
    icon: icns,
    ...meta,
    extendInfo: { ...meta.extendInfo, CFBundleDocumentTypes: docTypes, NSHighResolutionCapable: true },
    ignore: [
      /^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/build\/icon\.png$/, /^\/build\/entitlements\.mac\.plist$/, /^\/src\/renderer\/src($|\/)/,
      /^\/sample\.docx$/, /^\/README\.md$/, /^\/\.DS_Store$/,
    ],
  });
  const app = path.join(outDir, 'Tekst.app');
  // LICENSE, THIRD-PARTY-NOTICES.txt, SOURCE.txt, Electron's LICENSE + LICENSES.chromium.html -> Contents/Resources
  notices().installLegal(app, { root, noticesText: legal.text, sourceText: legal.source });
  const v = notices().verifyPackaged(app, legal.entries, root); // any package inside app.asar must be in the notices
  console.log(`packaged ${app} (${arch}, build ${meta.buildVersion}); legal files in Resources, ${v.shipped} packages in app.asar all listed in the notices`);
  return app;
}

(async () => {
  if (process.argv.includes('--release')) {
    process.exitCode = await release().run({
      appName: 'Tekst', version: pkg.version, root,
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

const DEST = '/Applications/Tekst.app';
const DEST_BIN = path.join(DEST, 'Contents', 'MacOS', 'Tekst');

function runningPids() {
  try {
    return execFileSync('pgrep', ['-f', '^/Applications/Tekst\\.app/Contents/MacOS/Tekst( |$)'], { encoding: 'utf8' })
      .split('\n').filter(Boolean).map(Number);
  } catch (e) { return []; } // pgrep exits 1 when nothing matches
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };

function abort(msg, app) {
  console.error(`\nINSTALL ABORTED: ${msg}\nThe running Tekst was left as it is; the new build is at ${app}`);
  process.exit(1);
}

function install(app) {
  const pids = runningPids();
  let reopen = null;
  if (pids.length) {
    const asar = path.join(DEST, 'Contents', 'Resources', 'app.asar');
    if (!fs.existsSync(asar) || !fs.readFileSync(asar).includes('--save-all-and-quit')) {
      abort('Tekst is running and the installed build does not support --save-all-and-quit. Quit Tekst yourself (saving your work) and run the install again.', app);
    }
    console.log(`Tekst is running (pid ${pids.join(', ')}): asking it to save all documents and quit…`);
    const resultPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-install-')), 'save-all.json');
    const r = spawnSync(DEST_BIN, ['--save-all-and-quit', '--result', resultPath], { encoding: 'utf8', timeout: 130000 }); // it gives up itself after 120 s
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* handled below */ }
    if (!result) abort(`no result from --save-all-and-quit (exit ${r.status}${r.error ? ', ' + r.error.message : ''}).`, app);
    for (const s of result.saved) console.log(`  saved ${s.from || '(untitled)'} -> ${s.to}`);
    if (!result.saved.length) console.log('  nothing needed saving');
    if (result.errors.length || r.status !== 0) {
      // builds before the background-save fix stall while their windows are hidden, minimised or covered
      const hint = result.errors.some(e => /timed out/.test(e))
        ? '\nIf this keeps happening: bring the Tekst window to the front (not minimised or covered) and run the install again, or save in Tekst yourself and quit it.'
        : '';
      abort('Tekst reported errors and stays open:\n  ' + result.errors.join('\n  ') + hint, app);
    }
    const deadline = Date.now() + 30000;
    while (pids.some(alive) && Date.now() < deadline) spawnSync('sleep', ['0.2']);
    if (pids.some(alive)) abort('Tekst saved its documents but did not exit within 30 s.', app);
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
    console.log('relaunched Tekst' + (reopen.length ? ' with:\n  ' + reopen.join('\n  ') : ''));
  }
}
