'use strict';
// Per-user Windows installer for Tekst: dist/Tekst-<version>-win-x64-setup.exe (UNSIGNED), from the folder that
// `node scripts/build.js --win` packaged (dist/Tekst-win32-x64). Run as `node scripts/build.js --win --installer`
// (npm run installer:win). Adapted from the sibling app Tabele (scripts/installer-win.js); not shared code.
//
// electron-builder (devDependency, MIT, pinned 26.18.1) is used ONLY for its NSIS target, on the already packaged app
// (`prepackaged`): it does not repackage, re-sign or edit Tekst.exe. On first use it downloads its own NSIS and 7-Zip
// builds into its cache (~/Library/Caches/electron-builder, %LOCALAPPDATA%\electron-builder\Cache): nothing is
// installed system-wide, and it works on macOS (Apple Silicon included) without wine, and on a Windows CI runner.
//
// The installer: one-click, per user (no admin rights, %LOCALAPPDATA%\Programs\Tekst), Start-menu and desktop
// shortcuts (AppUserModelID = package.json bundleId, the same id main.js sets), an uninstaller in Settings > Apps
// (with InstallLocation), starts Tekst when done, keeps settings on uninstall. "Open with" registration for .docx
// only, without taking over the default app: scripts/installer-win.nsh. (.doc/.rtf/.odt are not registered: Tekst for
// Windows opens .docx files only.)
const fs = require('fs');
const path = require('path');

// the file types the installer offers Tekst for ("Open with" candidate, never the default handler)
const WIN_FILE_TYPES = [{ ext: 'docx', description: 'Word Document' }];

function config({ root, pkg, outDir }) {
  return {
    appId: pkg.bundleId,
    productName: pkg.productName,
    copyright: pkg.copyright,
    directories: { output: outDir },
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: path.join(root, 'build', 'icon.ico'),
      signAndEditExecutable: false, // Tekst.exe already has its icon + version resource (@electron/packager)
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      createStartMenuShortcut: true,
      createDesktopShortcut: true,
      shortcutName: pkg.productName,
      runAfterFinish: true,
      deleteAppDataOnUninstall: false,
      packElevateHelper: false, // elevate.exe is only for electron-updater; it would also be added to the packaged folder
      installerIcon: path.join(root, 'build', 'icon.ico'),
      uninstallerIcon: path.join(root, 'build', 'icon.ico'),
      uninstallDisplayName: pkg.productName,
      include: path.join(__dirname, 'installer-win.nsh'),
      artifactName: `${pkg.productName}-${pkg.version}-win-x64-setup.\${ext}`,
    },
    publish: null,
  };
}

async function build({ root, pkg, appDir }) {
  if (!fs.existsSync(path.join(appDir, 'Tekst.exe'))) throw new Error(`no packaged Windows app in ${appDir} (run node scripts/build.js --win)`);
  const builder = require('electron-builder');
  const outDir = path.join(root, 'dist', 'win-installer');
  fs.rmSync(outDir, { recursive: true, force: true });
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
    projectDir: root,
    prepackaged: appDir,
    config: config({ root, pkg, outDir }),
    publish: 'never',
  });
  const name = `${pkg.productName}-${pkg.version}-win-x64-setup.exe`;
  const setup = path.join(root, 'dist', name);
  fs.rmSync(setup, { force: true });
  fs.renameSync(path.join(outDir, name), setup); // dist/win-installer keeps electron-builder's blockmap + debug log
  console.log(`installer ${setup} (${(fs.statSync(setup).size / 1048576).toFixed(1)} MB, unsigned, per user)`);
  return setup;
}

module.exports = { build, config, WIN_FILE_TYPES };
