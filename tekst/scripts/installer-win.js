'use strict';
// Per-user Windows installer for Slova (formerly Tekst): dist/<productName>-<version>-win-x64-setup.exe (UNSIGNED), from
// the folder that `node scripts/build.js --win` packaged (dist/<productName>-win32-x64). Names follow package.json
// productName; appId stays app.omnitask.Tekst, so the uninstall GUID is Tekst 1.0.x's and the setup upgrades an
// installed Tekst in place (the upgrade details are in scripts/installer-win.nsh).
// Run as `node scripts/build.js --win --installer` (npm run installer:win). Adapted from the sibling app Tabele (scripts/installer-win.js); not shared code.
//
// electron-builder (devDependency, MIT, pinned 26.18.1) is used ONLY for its NSIS target, on the already packaged app
// (`prepackaged`): it does not repackage, re-sign or edit Slova.exe. On first use it downloads its own NSIS and 7-Zip
// builds into its cache (~/Library/Caches/electron-builder, %LOCALAPPDATA%\electron-builder\Cache): nothing is
// installed system-wide, and it works on macOS (Apple Silicon included) without wine, and on a Windows CI runner.
//
// The installer: one-click, per user (no admin rights, %LOCALAPPDATA%\Programs\Slova), Start-menu and desktop
// shortcuts (AppUserModelID = package.json bundleId, the same id main.js sets), an uninstaller in Settings > Apps
// (with InstallLocation), starts Slova when done, keeps settings (%APPDATA%\Tekst) on uninstall. "Open with"
// registration for .docx only, without taking over the default app: scripts/installer-win.nsh. (.doc/.rtf/.odt are not
// registered: Slova for Windows opens .docx files only.)
const fs = require('fs');
const path = require('path');

// the file types the installer offers Slova for ("Open with" candidate, never the default handler)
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
      signAndEditExecutable: false, // the exe already has its icon + version resource (@electron/packager)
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
  // installer-win.nsh registers Slova.exe; electron-builder's APP_EXECUTABLE_FILENAME is <productName>.exe
  if (!fs.existsSync(path.join(appDir, `${pkg.productName}.exe`))) throw new Error(`no ${pkg.productName}.exe in ${appDir} (run node scripts/build.js --win)`);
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
