'use strict';
// Platform helpers of the main process that do not need Electron (unit-tested in plain Node, test/run.js).
// Every function takes `platform` (process.platform) so the Windows behaviour can be tested on a Mac.
// Adapted from the sibling app Tabele (src/main/platform.js); not shared code.
const path = require('path');

const isMac = platform => platform === 'darwin';
const pathFor = platform => (platform === 'win32' ? path.win32 : path.posix);

/** The extension of a file name, lower case, without the dot ('' when none). */
const extOf = (file, platform = process.platform) => pathFor(platform).extname(String(file || '')).slice(1).toLowerCase();

/**
 * Which formats Tekst opens on a platform.
 *   docx:      opened directly
 *   converted: .doc/.rtf/.odt, converted to .docx with macOS `textutil` on open (macOS only)
 *   refused:   recognised but not opened, with a clear message (Windows: there is no textutil; owner's decision
 *              "drop .doc": Tekst for Windows opens .docx files only)
 */
function formats(platform) {
  const mac = isMac(platform);
  return {
    docx: ['docx'],
    converted: mac ? ['doc', 'rtf', 'odt'] : [],
    refused: mac ? [] : ['doc', 'rtf', 'odt'],
    get openable() { return [...this.docx, ...this.converted]; },
  };
}

/** The Open dialog's filters: the openable formats first, then All Files. */
function openDialogFilters(platform, t) {
  return [{ name: t('filter.word'), extensions: formats(platform).openable }, { name: t('filter.all'), extensions: ['*'] }];
}

/** `--name value` or `--name=value` from an argv array; null when absent. */
function argValue(argv, name) {
  const eq = argv.find(a => typeof a === 'string' && a.startsWith(name + '='));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

// switches whose next argument is their value, never a document
const VALUE_FLAGS = ['--result', '--smoke-out'];

/**
 * The documents named on a command line, as absolute paths. argv[0] is the executable; switches (`--smoke-test`,
 * Chromium's `--allow-file-access-from-files`, …), the values of `--result` / `--smoke-out`, anything that is not an
 * existing file (`.` of `electron .`, a folder) and files of other types are skipped. The refused formats (Windows:
 * .doc/.rtf/.odt) ARE returned, so the app can say why it does not open them. On Windows this is how a file reaches
 * the app at all: Explorer's "Open with" / a double-click starts `Tekst.exe "C:\path\file.docx"` (macOS uses the
 * open-file event instead), and a second start forwards its argv to the running instance (second-instance).
 *   isFile(absPath) -> boolean (fs.statSync(p).isFile() in the app; injected for tests)
 */
function argvFiles(argv, { cwd, isFile, platform = process.platform }) {
  const p = pathFor(platform);
  const f = formats(platform);
  const wanted = [...f.openable, ...f.refused];
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== 'string' || !a) continue;
    if (a.startsWith('-')) { if (VALUE_FLAGS.includes(a)) i++; continue; }
    const abs = p.resolve(cwd, a);
    let ok = false;
    try { ok = isFile(abs); } catch (e) { ok = false; }
    if (ok && wanted.includes(extOf(abs, platform))) out.push(abs);
  }
  return out;
}

/** Two paths name the same file: case-insensitive on Windows (NTFS), exact elsewhere. */
function sameFile(a, b, platform = process.platform) {
  if (!a || !b) return false;
  const p = pathFor(platform);
  const x = p.resolve(a), y = p.resolve(b);
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** macOS apps keep running without windows; on Windows/Linux closing the last window quits. */
const quitWhenAllWindowsClosed = platform => !isMac(platform);

/** Native menu labels: on Windows/Linux "&" marks the mnemonic letter, so a literal "&" must be doubled. */
const menuLabel = (label, platform) => (isMac(platform) || typeof label !== 'string' ? label : label.replace(/&/g, '&&'));

/**
 * The document window's native title. macOS: "Report.docx", "Report.docx — Edited" (the close button's dot and the
 * proxy icon come from setDocumentEdited / setRepresentedFilename). Windows/Linux convention (Notepad, Paint, the
 * sibling app Tabele): "Report.docx - Tekst", "*Report.docx - Tekst" with unsaved changes.
 *   { name (the file name or "Untitled 2"), dirty, editedLabel (t('doc.edited')), appName, platform }
 */
function windowTitle({ name, dirty, editedLabel, appName = 'Tekst', platform = process.platform }) {
  if (isMac(platform)) return name + (dirty ? ' — ' + editedLabel : '');
  return (dirty ? '*' : '') + name + ' - ' + appName;
}

/**
 * Spell-checker languages for Electron's Hunspell checker (Windows/Linux; on macOS the system checker picks its own
 * and setSpellCheckerLanguages is a no-op). English (US) plus the closest dictionary for Bosnian/Croatian/Serbian
 * when the interface or the system is in one of them; only codes Electron lists as available
 * (session.availableSpellCheckerLanguages: an unknown code throws).
 *   { ui: 'en' | 'bs', system: ['bs-BA', 'en-US', …], available: [...] } -> ['en-US', 'hr'] …
 */
function spellCheckerLanguages({ ui, system = [], available = [] }) {
  const has = code => available.includes(code);
  const out = [];
  const add = code => { if (code && has(code) && !out.includes(code)) out.push(code); };
  const tags = [ui, ...system].filter(Boolean).map(s => String(s).replace('_', '-'));
  for (const tag of tags) {
    const lang = tag.split('-')[0].toLowerCase();
    if (['bs', 'hr', 'sr', 'sh'].includes(lang)) {
      // Chromium has no Bosnian dictionary; Croatian (Latin script, closest), else Serbo-Croatian
      ['bs', 'hr', 'sh'].some(c => { if (has(c)) { add(c); return true; } return false; });
    } else if (lang === 'en') {
      add(has(tag) ? tag : 'en-US');
    } else {
      add(has(tag) ? tag : has(lang) ? lang : null);
    }
  }
  add('en-US');
  return out.slice(0, 3);
}

/**
 * Electron's default dictionary download location is Google's CDN. Tekst never contacts the network, so on
 * Windows/Linux the download URL points at a closed loopback port: a missing dictionary fails to download at once
 * (nothing leaves the machine; the request, if Electron's webRequest sees it, is also cancelled by blockNetwork) and
 * spelling then simply marks nothing. A dictionary already present in <userData>\Dictionaries is used.
 */
const NO_DICTIONARY_DOWNLOAD_URL = 'http://127.0.0.1:9/tekst-offline-no-dictionary-download/';

module.exports = {
  isMac, extOf, formats, openDialogFilters, argValue, argvFiles, sameFile, quitWhenAllWindowsClosed, menuLabel,
  windowTitle, spellCheckerLanguages, NO_DICTIONARY_DOWNLOAD_URL,
};
