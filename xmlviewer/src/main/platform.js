'use strict';
// Platform helpers of the main process that do not need Electron (unit-tested in plain Node, test/run.js).
// Every function takes `platform` (process.platform) so the Windows behaviour can be tested on a Mac.
const path = require('path');

const isMac = platform => platform === 'darwin';
const pathFor = platform => (platform === 'win32' ? path.win32 : path.posix);

/** `--name value` or `--name=value` from an argv array; null when absent. */
function argValue(argv, name) {
  const eq = argv.find(a => typeof a === 'string' && a.startsWith(name + '='));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

/**
 * The files named on a command line, as absolute paths. argv[0] is the executable; switches (`--smoke-test`,
 * Chromium's `--allow-file-access-from-files`, …), the value of `--result` and anything that is not an existing file
 * (`.` of `electron .`, a folder) are skipped. On Windows this is how a file reaches the app at all: Explorer's
 * "Open with" / a double-click starts `Skripta.exe "C:\path\script.fountain"` (macOS uses the open-file event instead), and
 * a second start forwards its argv to the running instance (second-instance).
 *   isFile(absPath) -> boolean (fs.statSync(p).isFile() in the app; injected for tests)
 */
function argvFiles(argv, { cwd, isFile, platform = process.platform }) {
  const p = pathFor(platform);
  const resultFile = argValue(argv, '--result');
  return argv.slice(1)
    .filter(a => typeof a === 'string' && a && !a.startsWith('-') && a !== resultFile)
    .map(a => p.resolve(cwd, a))
    .filter(f => { try { return isFile(f); } catch (e) { return false; } });
}

/**
 * Whether to take Electron's single-instance lock. Not in a Mac App Store copy (mas: process.mas === true): on macOS
 * LaunchServices already keeps one instance for every Finder, Dock and `open` start and hands further files to it
 * (open-file), and in the App Sandbox the lock's socket lives in the container's temporary folder, where a lock that
 * cannot be taken would make every start exit at once. Everywhere else the lock forwards a second start's files
 * (Windows "Open with", a second `electron .`) to the running instance.
 */
const useSingleInstanceLock = ({ mas = false } = {}) => mas !== true;

/** macOS apps keep running without windows; on Windows/Linux closing the last window quits. */
const quitWhenAllWindowsClosed = platform => !isMac(platform);

/** Native menu labels: on Windows/Linux "&" marks the mnemonic letter, so a literal "&" must be doubled. */
const menuLabel = (label, platform) => (isMac(platform) || typeof label !== 'string' ? label : label.replace(/&/g, '&&'));

// The window title. macOS: "name — Edited" (the close-button dot and proxy icon come from setDocumentEdited and
// setRepresentedFilename); Windows and Linux: "name.fountain - Skripta", with a leading "*" while there are unsaved
// changes, as Windows editors do. The page's own <title> never replaces it (page-title-updated is prevented).
function windowTitle({ platform = process.platform, name, dirty = false, appName = 'Skripta', edited = 'Edited' } = {}) {
  if (isMac(platform)) return name + (dirty ? ' — ' + edited : '');
  return (dirty ? '*' : '') + name + ' - ' + appName;
}

module.exports = { isMac, argValue, argvFiles, useSingleInstanceLock, quitWhenAllWindowsClosed, menuLabel, windowTitle };
