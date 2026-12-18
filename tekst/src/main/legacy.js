'use strict';
// The app was called "Tekst" up to 1.0.6 and is "Slova" from 1.1.0. Machine identifiers keep the old name (bundle id
// app.omnitask.Tekst, the update key `tekst`); this module holds the two pieces of the rename that need logic.
// Pure functions (no Electron): main.js applies them, test/run.js checks them.
const path = require('path');

// The settings folder keeps its old name: <appData>/Tekst (macOS ~/Library/Application Support/Tekst, Windows
// %APPDATA%\Tekst). Electron would otherwise derive it from productName ("Slova") and start with empty settings.
// The folder also keys Chromium's single-instance lock, so Slova and an old Tekst copy never run side by side.
const USER_DATA_NAME = 'Tekst';
const LEGACY_BUNDLE = 'Tekst.app';
const BUNDLE = 'Slova.app';
const EXECUTABLE = 'Slova';

/** The pinned settings folder inside Electron's appData folder. */
function userDataDir(appData, { platform = process.platform } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(appData, USER_DATA_NAME);
}

/**
 * macOS: Squirrel.Mac installs an update at the running bundle's path, so an updated Tekst keeps the file name
 * Tekst.app (Finder, Launchpad, Spotlight and the Dock show "Tekst"). Once, at launch, the app renames its own bundle
 * to Slova.app and relaunches from there. Returns { action: 'rename', from, to, relaunch } or { action: 'skip', reason }.
 *   platform, packaged (app.isPackaged), execPath (process.execPath), exists(path) -> boolean,
 *   pendingFiles: files the launch should open (open-file / argv): skipped this time, tried again next launch.
 *   mas: a Mac App Store copy (process.mas). Never renamed: the store installs Slova.app itself, updates it, and
 *   the sandbox may not touch the bundle (Tekst.app only ever came from the direct download).
 */
function renamePlan({ platform, packaged, execPath, exists, pendingFiles = [], mas = false }) {
  const skip = reason => ({ action: 'skip', reason });
  if (platform !== 'darwin') return skip('not macOS');
  if (mas) return skip('Mac App Store copy');
  if (!packaged) return skip('not packaged');
  const p = path.posix;
  const macos = p.dirname(execPath || '');
  const contents = p.dirname(macos);
  const bundle = p.dirname(contents);
  if (p.basename(execPath || '') !== EXECUTABLE || p.basename(macos) !== 'MacOS' || p.basename(contents) !== 'Contents') return skip('not a Slova bundle');
  if (p.basename(bundle) !== LEGACY_BUNDLE) return skip('bundle is not named ' + LEGACY_BUNDLE);
  if (/^\/Volumes\//.test(bundle)) return skip('on a mounted volume');
  if (/\/AppTranslocation\//.test(bundle)) return skip('translocated');
  if (pendingFiles && pendingFiles.length) return skip('files to open');
  const to = p.join(p.dirname(bundle), BUNDLE);
  if (exists(to)) return skip(BUNDLE + ' already exists');
  return { action: 'rename', from: bundle, to, relaunch: p.join(to, 'Contents', 'MacOS', EXECUTABLE) };
}

module.exports = { USER_DATA_NAME, userDataDir, renamePlan };
