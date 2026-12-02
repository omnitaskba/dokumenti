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
 * "Open with" / a double-click starts `Tabele.exe "C:\path\file.xlsx"` (macOS uses the open-file event instead), and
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

/** macOS apps keep running without windows; on Windows/Linux closing the last window quits. */
const quitWhenAllWindowsClosed = platform => !isMac(platform);

/** Native menu labels: on Windows/Linux "&" marks the mnemonic letter, so a literal "&" must be doubled. */
const menuLabel = (label, platform) => (isMac(platform) || typeof label !== 'string' ? label : label.replace(/&/g, '&&'));

/**
 * A document's name: the file name, or the localised "Untitled" ("Untitled 2", … for later ones).
 *   { filePath, untitledN, untitledLabel, platform }
 */
function docDisplayName({ filePath, untitledN = 0, untitledLabel, platform = process.platform }) {
  if (filePath) return pathFor(platform).basename(filePath);
  return untitledLabel + (untitledN > 1 ? ' ' + untitledN : '');
}

/**
 * The document window's native title. macOS: "book.xlsx", "book.xlsx — Edited" (the close button's dot and the
 * proxy icon come from setDocumentEdited / setRepresentedFilename). Windows/Linux convention: "book.xlsx - Tabele",
 * "*book.xlsx - Tabele" with unsaved changes (as Notepad, Paint).
 *   { name (docDisplayName), dirty, editedLabel (t('window.edited')), appName, platform }
 */
function windowTitle({ name, dirty, editedLabel, appName = 'Tabele', platform = process.platform }) {
  if (isMac(platform)) return name + (dirty ? ' — ' + editedLabel : '');
  return (dirty ? '*' : '') + name + ' - ' + appName;
}

module.exports = { isMac, argValue, argvFiles, quitWhenAllWindowsClosed, menuLabel, docDisplayName, windowTitle };
