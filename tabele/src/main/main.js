'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, clipboard, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Book } = require('../core/book');
const i18n = require('../i18n');
const settings = require('./settings');
const { saveAllTarget } = require('../core/savetarget');
const { saveErrorDetail } = require('../core/saveerror');
const { reportableError, isFileSystemError } = require('../core/openreport');
const { bookShape, reportShape } = require('../core/diagshape');
const numfmt = require('../core/numfmt');
const recent = require('../core/recent');
const printer = require('../core/print');
const csvFmt = require('../core/csv');
const platform = require('./platform');
const { menuTemplate } = require('./menu');
const masFiles = require('./generated/mas-files');

const t = (key, vars) => i18n.t(key, vars);
t.lang = () => i18n.language();
app.setName('Tabele');
const IS_MAC = process.platform === 'darwin';
// Windows: taskbar grouping / jump list identity; the installer's Start-menu shortcut uses the same id
// Not in a Microsoft Store copy: there Windows gives the app its identity from the package (an own id would split it
// from its Start-menu entry and taskbar pin).
if (process.platform === 'win32' && !require('./generated/update-core').isStoreCopy()) app.setAppUserModelId(require('../../package.json').bundleId);

const OPENABLE = ['xlsx', 'xlsm', 'xls', 'csv', 'tsv'];
// A Mac App Store copy: Electron's MAS build (process.mas), running in the App Sandbox. It may read and write a file
// outside its container only once the user picked it (Open / Save dialog) or opened it from the Finder or the Dock, and
// only that file, not its folder. So there: Save writes in place (book.save inPlace); the Open and Save dialogs ask for
// security-scoped bookmarks, kept for Open Recent (settings `bookmarks`) and held while the document is open (`access`,
// stopped when its window closes); no single-instance lock and no --save-all-and-quit (the updaters' path; the store
// updates the app); untitled documents are never saved without a dialog. The shared updater is off (update-core.js
// isStoreCopy); everything else behaves as in the direct-download app. ../dokumenti-ui/mas/mas-files.js has the rules.
const MAS = masFiles.isMas();
const access = masFiles.createAccess({ start: MAS ? bm => app.startAccessingSecurityScopedResource(bm) : null });
const STORE_SHOTS = process.argv.includes('--store-shots'); // the store screenshots (src/main/store-shots.js)
const SMOKE = process.argv.includes('--smoke-test') || STORE_SHOTS;
// The smoke test must never touch the user's real settings: give it a throwaway userData dir.
let smokeUserData = null;
if (SMOKE) {
  smokeUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-smoke-userdata-'));
  app.setPath('userData', smokeUserData);
  // untitled documents saved by "save all" land here instead of ~/Documents
  app.setPath('documents', fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-smoke-documents-')));
} else if (process.env.TABELE_USER_DATA) {
  app.setPath('userData', process.env.TABELE_USER_DATA); // lets the smoke test address its own instance
}
// `--save-all-and-quit [--result file.json]`: ask the running instance to save every document and quit
// (used by `scripts/build.js --install`). The single-instance lock lives in the userData directory, so
// smoke runs (temporary userData) never talk to the user's instance.
// Not in a Mac App Store copy (no updater or installer there to send it).
const SAVE_ALL = !MAS && process.argv.includes('--save-all-and-quit');
const argValue = platform.argValue;
// Chromium rewrites the argv it forwards, so the original argv + cwd travel as additionalData. A Mac App Store copy takes
// no lock (masFiles.useSingleInstanceLock): LaunchServices keeps one instance and hands it further files (open-file).
const primary = masFiles.useSingleInstanceLock({ mas: MAS }) ? app.requestSingleInstanceLock({ argv: process.argv, cwd: process.cwd() }) : true;
if (!primary) app.exit(0); // the request (files to open, or save-all) was forwarded to the running instance
let settingsWin = null;
// Report a problem / request a feature, and opt-in diagnostics (shared Dokumenti code, copied by scripts/sync-ui.js).
// Never pass file names, paths, cell values or text into it: usage ids and file events carry only kinds and formats.
const support = require('./generated/support-main')({
  app: 'tabele', pkg: require('../../package.json'), testMode: SMOKE, lang: () => i18n.language(),
  settings: { get: () => settings.get('diagnostics'), set: d => settings.set('diagnostics', d) },
  // with an error report (opt-in): the workbook's shape (src/core/diagshape.js: counts and buckets, the active cell's
  // kind, function names; never values, sheet names or text), and the window's file for its structural fingerprint
  docContext: (wc, page) => { const d = docs.get(wc.id); return d ? bookShape(d.book, page && page.cellRef) : null; },
  docFile: wc => { const d = docs.get(wc.id); return (d && d.book && d.book.filePath) || null; },
  // the OFFERED report only (sent when the user presses Send report): the active cell's formula as a skeleton (function
  // names and operators; every reference, literal, string and name a placeholder) and its neighbours' kinds
  reportContext: (wc, page) => { const d = docs.get(wc.id); return d ? reportShape(d.book, page && page.cellRef) : null; },
  reportSettings: () => ({ language: i18n.language(), quickBar: settings.get('quickBar') !== false, currencySet: !!settings.get('currency') }),
});
// In-app updater (shared Dokumenti code, copied by scripts/sync-ui.js): "Check for Updates…", the update window, the
// Settings "Updates" block; installs by saving every document like --save-all-and-quit, then restarting.
const updater = require('./generated/update-main')({
  app: 'tabele', pkg: require('../../package.json'), testMode: SMOKE, lang: () => i18n.language(),
  settings: { get: () => settings.get('updates'), set: u => settings.set('updates', u) },
  saveAll: () => saveAll(),
  // re-checked right before the restart: an edit typed after the save is saved again, or the restart waits
  isDirty: () => anyDirty(),
  prepareQuit: () => { quitting = true; for (const d of docs.values()) d.forceClose = true; },
});
// About window + licence / third-party notices viewer (shared Dokumenti code, copied by scripts/sync-ui.js)
const about = require('./generated/about-main')({ t, pkg: require('../../package.json'), root: path.join(__dirname, '..', '..'), smoke: SMOKE,
  report: support.aboutReport() });
const docs = new Map(); // webContents.id -> doc
let pendingOpen = [];
let appReady = false;
let quitting = false;
let untitledCounter = 0;
let clip = null; // internal clipboard: {book, ws, r0, c0, r1, c1, text, cut}

// macOS may deliver files before 'ready' (Finder "Open With", `open -a`). Windows has no open-file event: Explorer
// starts `Tabele.exe <file>`, read from process.argv at startup or forwarded by 'second-instance' below.
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (appReady) openPath(file);
  else pendingOpen.push(file);
});

function argvFiles(argv, cwd = process.cwd()) {
  return platform.argvFiles(argv, { cwd, isFile: f => fs.statSync(f).isFile(), platform: process.platform });
}

/** Brings a window to the front (Windows: also out of the taskbar when minimised). */
function reveal(win) {
  if (SMOKE) { win.showInactive(); return; } // the smoke run never takes the focus from the user's own windows
  if (!IS_MAC && win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// a second launch (another `Tabele file.xlsx`, or `--save-all-and-quit`) is handled here
app.on('second-instance', (_e, chromiumArgv, chromiumCwd, data) => {
  const argv = data && Array.isArray(data.argv) ? data.argv : chromiumArgv;
  const cwd = data && typeof data.cwd === 'string' ? data.cwd : chromiumCwd;
  if (argv.includes('--save-all-and-quit')) { saveAllAndQuit(argValue(argv, '--result')); return; }
  if (!appReady) { pendingOpen.push(...argvFiles(argv, cwd)); return; }
  const files = argvFiles(argv, cwd);
  if (files.length) { files.reduce((p, f) => p.then(() => openPath(f)), Promise.resolve()); return; }
  const win = BrowserWindow.getAllWindows().find(w => docs.has(w.webContents.id));
  if (win) reveal(win); else createWindow(newBook());
});

// ------------------------------------------------------------------ save all and quit

let savingAll = false;
let commitSeq = 0;
const commitWaiters = new Map();

/** Asks a document's renderer to commit an in-progress cell edit (resolves false after 3 s). */
function commitRendererEdit(doc) {
  return new Promise(resolve => {
    const token = ++commitSeq;
    commitWaiters.set(token, resolve);
    doc.win.webContents.send('menu', 'commitEdit', token);
    setTimeout(() => { if (commitWaiters.delete(token)) resolve(false); }, 3000);
  });
}

/** Saves every document with unsaved changes without any dialog. Returns { saved: [{from, to}], open, errors }. */
async function saveAll() {
  const saved = [];
  const errors = [];
  for (const doc of [...docs.values()]) {
    if (doc.win.isDestroyed()) continue;
    await commitRendererEdit(doc);
    if (!doc.book.dirty) continue;
    const from = doc.book.filePath || null;
    let to = null;
    try {
      to = saveAllTarget({ filePath: from, sourceFormat: doc.book.sourceFormat }, { documentsDir: app.getPath('documents'), exists: fs.existsSync, mas: MAS });
      // a Mac App Store copy saves only in place without a dialog: the rest stays open and unsaved (an error keeps the
      // caller from quitting); closing the window then asks, with the Save dialog
      if (!to) { errors.push(`${from || displayName(doc)}: needs the Save dialog in a Mac App Store copy`); continue; }
      await doc.book.save(to, { inPlace: MAS });
      doc.untitledN = 0;
      rememberRecent(to);
      updateTitle(doc);
      saved.push({ from, to });
    } catch (e) {
      errors.push(`${from || displayName(doc)}${to ? ' -> ' + to : ''}: ${e.message || e}`);
    }
  }
  const open = [...docs.values()].filter(d => !d.win.isDestroyed() && d.book.filePath).map(d => d.book.filePath);
  return { saved, open, errors };
}

/** Whether any document has unsaved changes now (an in-progress cell edit is committed first, so it counts). The
 *  updater asks this after saveAll(), right before it quits to install. */
async function anyDirty() {
  for (const doc of [...docs.values()]) {
    if (doc.win.isDestroyed()) continue;
    await commitRendererEdit(doc);
    if (doc.book.dirty) return true;
  }
  return false;
}

function writeResult(file, result) {
  if (!file) return;
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(result, null, 2));
    fs.renameSync(file + '.tmp', file);
  } catch (e) { console.error('[tabele] could not write', file, e.message); }
}

/** Saves everything, writes the result file, quits — unless a save failed (then it stays open). */
async function saveAllAndQuit(resultFile) {
  if (savingAll) return null;
  savingAll = true;
  let result;
  try {
    result = await saveAll();
  } catch (e) {
    result = { saved: [], open: [], errors: [String(e && e.message || e)] };
  } finally {
    savingAll = false;
  }
  writeResult(resultFile, result);
  console.log('[tabele] save-all-and-quit', JSON.stringify(result));
  if (result.errors.length || SMOKE) return result; // the smoke test checks the result and keeps running
  quitting = true;
  for (const d of docs.values()) d.forceClose = true;
  app.quit();
  return result;
}

// ------------------------------------------------------------------ windows

function displayName(doc) {
  return platform.docDisplayName({ filePath: doc.book.filePath, untitledN: doc.untitledN, untitledLabel: t('doc.untitled'), platform: process.platform });
}

function newBook() {
  return Book.create({ sheetBase: t('sheet.defaultBase') });
}

function updateTitle(doc) {
  if (doc.win.isDestroyed()) return;
  const dirty = doc.book.dirty;
  // every change of the document's file (new, open via argv / second instance / Open / Open Recent / drop, Save,
  // Save As, save-all), its dirty state or the language ends here
  doc.win.setTitle(platform.windowTitle({ name: displayName(doc), dirty, editedLabel: t('window.edited'), appName: app.getName(), platform: process.platform }));
  if (IS_MAC) { // the dot in the close button + the title's proxy icon; macOS only
    doc.win.setDocumentEdited(dirty);
    doc.win.setRepresentedFilename(doc.book.filePath || '');
  }
}

function createWindow(book) {
  const focused = BrowserWindow.getFocusedWindow();
  const opts = {
    width: 1200,
    height: 800,
    minWidth: 560,
    minHeight: 360,
    show: false,
    backgroundColor: '#cfd8e6', // first paint only; must match --surface-window (src/renderer/generated/tokens.css)
    title: 'Tabele',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // smoke run: its windows are shown inactive, so the user's own windows may cover them; macOS then reports the
      // window occluded, Chromium hides the page and stops requestAnimationFrame, and the grid (drawn in rAF) stops
      // painting mid-check. Keep the page "visible" while occluded, in the smoke run only.
      backgroundThrottling: !SMOKE,
    },
  };
  if (focused) {
    const [x, y] = focused.getPosition();
    opts.x = x + 24;
    opts.y = y + 24;
  }
  const win = new BrowserWindow(opts);
  const doc = { win, book, untitledN: 0, xlsmWarned: false, forceClose: false, ready: null };
  if (!book.filePath) doc.untitledN = ++untitledCounter;
  doc.ready = new Promise(resolve => { doc.resolveReady = resolve; });
  const id = win.webContents.id;
  docs.set(id, doc);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => (SMOKE ? win.showInactive() : win.show()));
  // index.html's <title> would replace the document title once the page has loaded (a file opened at startup or
  // from Explorer showed just "Tabele"): the title is the main process's alone (updateTitle)
  win.on('page-title-updated', e => e.preventDefault());
  win.on('close', e => onWindowClose(e, doc));
  win.on('closed', () => { docs.delete(id); access.release(doc); }); // Mac App Store copy: the file's access ends with its window
  updateTitle(doc);
  return doc;
}

async function onWindowClose(e, doc) {
  if (doc.forceClose || !doc.book.dirty || SMOKE) return;
  e.preventDefault();
  const { response } = await dialog.showMessageBox(doc.win, {
    type: 'warning',
    buttons: [t('dialog.button.save'), t('dialog.button.dontSave'), t('dialog.button.cancel')],
    defaultId: 0,
    cancelId: 2,
    message: t('dialog.save.message', { name: displayName(doc) }),
    detail: t('dialog.save.detail'),
  });
  if (response === 2) { quitting = false; return; }
  if (response === 0 && !(await saveDoc(doc, false))) { quitting = false; return; }
  doc.forceClose = true;
  doc.win.close();
  if (quitting) setImmediate(() => app.quit());
}

function freshUntitled() {
  return [...docs.values()].find(d => !d.book.filePath && !d.book.dirty && d.book.undoStack.length === 0);
}

// bookmark: the Open dialog's security-scoped bookmark for this file (Mac App Store copies only). There the file's
// access (this bookmark, or the one Open Recent kept) starts before reading and is held by the document until its
// window closes, so a later Save may write the file; a file from the Finder or the Dock needs none (granted until quit).
async function openPath(file, { bookmark = null } = {}) {
  file = path.resolve(file);
  for (const d of docs.values()) {
    if (d.book.filePath === file) {
      if (MAS && masFiles.isBookmark(bookmark)) rememberRecent(file, bookmark);
      reveal(d.win);
      return d;
    }
  }
  const stop = MAS ? access.acquire(masFiles.isBookmark(bookmark) ? bookmark : (settings.get('bookmarks') || {})[file]) : null;
  let book;
  try {
    book = await Book.open(file, { sheetBase: t('sheet.defaultBase') }); // a CSV's one sheet: "List1" in Bosnian, as a new book
    support.fileEvent({ action: 'open', format: path.extname(file).slice(1), ok: true, size: fileSize(file) });
    // opened, but only by leaving features out: what made the full read fail goes to the error report
    const fmt = formatOf(file);
    if (book.loadCause) reportFileError(book.loadCause, `open ${fmt}, recovered without ${book.loadWarnings.filter(k => k !== 'formulas').join('+')}`, { action: 'open', format: fmt, path: file, stage: 'parse.xlsx.recovered' });
    if (book.hfError) reportFileError(book.hfError, `open ${fmt}, formulas as saved results`, { action: 'open', format: fmt, path: file, stage: 'formulas' });
  } catch (e) {
    support.fileEvent({ action: 'open', format: path.extname(file).slice(1), ok: false, error: e, size: fileSize(file), report: false });
    reportFileError(e, `open ${formatOf(file)}`, { action: 'open', format: formatOf(file), path: file, size: fileSize(file) });
    if (stop) stop();
    // with a "Send a report…" button when the failure is offered (support.failureBox; never for no permission / missing)
    await support.failureBox(null, { type: 'error', message: t('dialog.openError.message', { name: path.basename(file) }), detail: e.message });
    return null;
  }
  rememberRecent(file, bookmark);
  console.log('[tabele] opened', file);
  const reuse = freshUntitled();
  if (reuse) {
    reuse.book = book;
    reuse.untitledN = 0;
    access.replace(reuse, stop);
    updateTitle(reuse);
    reuse.win.webContents.send('doc:reload');
    reveal(reuse.win);
    notePartialOpen(reuse, file);
    return reuse;
  }
  const doc = createWindow(book);
  access.hold(doc, stop);
  notePartialOpen(doc, file);
  return doc;
}

const formatOf = file => (path.extname(file).slice(1).toLowerCase() || 'none').replace(/[^a-z0-9]/g, '').slice(0, 10) || 'none';

/** A failed open/save that is not the file system's doing (no permission, missing, busy, full): its message and
 *  stack go to the opt-in error report (workbook content removed by reportableError, paths by the shared scrubber). */
// file: { action, format, path?, size?, stage?, window? } -> support.fileFailure adds the stage (else Book.open's
// diagStage), a size bucket and, from the path, the file's structural fingerprint (the path itself is never sent).
function reportFileError(e, context, file = {}) {
  if (isFileSystemError(e)) return;
  try {
    // box: the app shows its own message box for it (support.failureBox puts the offer to send a report there)
    support.fileFailure({ box: true, ...file, error: reportableError(e, context), stage: file.stage || (e && e.diagStage) || undefined });
  } catch (err) { /* never fail the open/save over this */ }
}

/** Features the reader left out to open the file (Book.loadWarnings): said once, when the window is ready. */
function notePartialOpen(doc, file) {
  const left = doc.book.loadWarnings || [];
  if (!left.length || SMOKE) return;
  const features = left.map(k => t('loadFeature.' + k)).join(', ');
  doc.ready.then(() => {
    if (doc.win.isDestroyed()) return;
    // a recovered open is the most useful report: the box offers it (support.failureBox) when it is due
    support.failureBox(doc.win, {
      type: 'info',
      message: t('dialog.partialOpen.message', { name: path.basename(file) }),
      detail: t('dialog.partialOpen.detail', { features }),
    }).catch(() => {});
  });
}

/** Bytes on disk, or undefined (for the diagnostics file event: size only, never the name). */
function fileSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return undefined; }
}

async function openDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('dialog.filter.spreadsheets'), extensions: OPENABLE }, { name: t('dialog.filter.allFiles'), extensions: ['*'] }],
    securityScopedBookmarks: MAS, // Mac App Store copies: one bookmark per path (held while open, Open Recent after a restart)
  });
  if (!r.canceled) for (const [i, f] of r.filePaths.entries()) await openPath(f, { bookmark: (r.bookmarks || [])[i] || null });
}

/** Open Recent: macOS's list plus our own (settings.json `recentFiles`, shown in File > Open Recent).
 *  A Mac App Store copy lists only files it can open again after a restart: those with a bookmark from the Open or Save
 *  dialog (now or earlier); others go on the system's list only (the Dock menu, which keeps its own bookmarks). */
function rememberRecent(file, bookmark = null) {
  const tmpDirs = [os.tmpdir(), app.getPath('temp'), SMOKE ? app.getPath('documents') : null];
  if (recent.isTransient(file, { tmpDirs })) return;
  app.addRecentDocument(file);
  const marks = settings.get('bookmarks') || {};
  if (MAS && !masFiles.isBookmark(bookmark) && !masFiles.isBookmark(marks[file])) return;
  const next = recent.add(settings.get('recentFiles'), file, { tmpDirs });
  const nextMarks = MAS ? masFiles.remember(marks, file, bookmark, next) : marks;
  if (JSON.stringify(nextMarks) !== JSON.stringify(marks)) settings.set('bookmarks', nextMarks);
  if (JSON.stringify(next) !== JSON.stringify(settings.get('recentFiles'))) {
    settings.set('recentFiles', next);
    if (appReady) buildMenu();
  }
}

function clearRecent() {
  app.clearRecentDocuments();
  settings.set('recentFiles', []);
  if (MAS) settings.set('bookmarks', {});
  buildMenu();
}

async function openRecent(file) {
  // a Mac App Store copy cannot even look at the file without its bookmark's access
  const exists = MAS
    ? masFiles.withAccess(settings.get('bookmarks'), file, () => fs.existsSync(file), bm => app.startAccessingSecurityScopedResource(bm))
    : fs.existsSync(file);
  if (!exists) {
    settings.set('recentFiles', (settings.get('recentFiles') || []).filter(f => f !== file));
    if (MAS) settings.set('bookmarks', masFiles.forget(settings.get('bookmarks'), file));
    buildMenu();
    await dialog.showMessageBox({ type: 'error', message: t('dialog.openError.message', { name: path.basename(file) }) });
    return;
  }
  await openPath(file);
}

/**
 * Save / Save As. Save As offers Excel Workbook (.xlsx) and CSV UTF-8 (the active sheet `si` only, with a one-time
 * notice per document); after a CSV save the document stays on the .csv and Save writes it again.
 */
async function saveDoc(doc, saveAs, si = 0) {
  const book = doc.book;
  let bookmark = null; // the Save dialog's (Mac App Store copies)
  let target = !saveAs && book.canSaveInPlace ? book.filePath : null;
  let asCsv = !saveAs && book.canSaveInPlace && book.sourceFormat === 'csv';
  if (!target) {
    if (book.sourceFormat === 'xlsm' && !doc.xlsmWarned) {
      doc.xlsmWarned = true;
      await dialog.showMessageBox(doc.win, {
        type: 'info',
        message: t('dialog.xlsm.message'),
        detail: t('dialog.xlsm.detail'),
      });
    }
    const base = book.filePath ? path.basename(book.filePath, path.extname(book.filePath)) : displayName(doc);
    let file = null;
    if (SMOKE && doc.smokeSaveAs) { file = doc.smokeSaveAs; doc.smokeSaveAs = null; } // the smoke test cannot drive the system panel
    else {
      const r = await dialog.showSaveDialog(doc.win, {
        defaultPath: defaultSavePath(book, base + '.xlsx'),
        filters: [{ name: t('dialog.filter.excelWorkbook'), extensions: ['xlsx'] }, { name: t('dialog.filter.csv'), extensions: ['csv'] }],
        securityScopedBookmarks: MAS, // Mac App Store copies: held while open, Open Recent after a restart
      });
      if (r.canceled || !r.filePath) return false;
      file = r.filePath;
      bookmark = r.bookmark || null;
    }
    target = file;
    asCsv = /\.csv$/i.test(target);
    if (!asCsv && !/\.xlsx$/i.test(target)) target += '.xlsx';
    if (asCsv && !doc.csvWarned) {
      doc.csvWarned = true;
      if (!SMOKE) {
        await dialog.showMessageBox(doc.win, {
          type: 'info',
          message: t('dialog.csv.message'),
          detail: t('dialog.csv.detail', { name: path.basename(target) }),
        });
      } else doc.csvNoticeShown = true;
    }
  }
  try {
    // a Mac App Store copy writes in place (the sandbox grants the file, not its folder): see Book.save
    if (asCsv && (saveAs || !book.csvExport)) await book.saveCSV(target, Math.max(0, Math.min(si | 0, book.sheets.length - 1)), csvFmt.listSeparator(i18n.language()), { inPlace: MAS });
    else await book.save(target, { inPlace: MAS });
    support.fileEvent({ action: 'save', format: asCsv ? 'csv' : 'xlsx', ok: true, size: fileSize(target) });
  } catch (e) {
    support.fileEvent({ action: 'save', format: asCsv ? 'csv' : 'xlsx', ok: false, error: e, report: false });
    reportFileError(e, `save ${asCsv ? 'csv' : 'xlsx'}`, { action: 'save', format: asCsv ? 'csv' : 'xlsx', stage: 'write', window: doc.win });
    console.error('[tabele] save failed:', target, e && e.code, e && e.message);
    await support.failureBox(doc.win, { type: 'error', message: t('dialog.saveError.message'), detail: saveErrorDetail(e, path.basename(target), t) });
    return false;
  }
  doc.untitledN = 0;
  if (MAS && bookmark) access.replace(doc, access.acquire(bookmark)); // the new file's access, held from now on
  rememberRecent(target, bookmark);
  updateTitle(doc);
  return true;
}

/** The Save dialog's starting point: next to the document's file, else (untitled) the Documents folder. A Mac App Store
 *  copy's Documents folder is inside its container, where the user would never find the file: there only the name is
 *  given and the dialog opens in the folder it last used. */
function defaultSavePath(book, name) {
  if (book.filePath) return path.join(path.dirname(book.filePath), name);
  return MAS ? name : path.join(app.getPath('documents'), name);
}

// ------------------------------------------------------------------ print / PDF

/** Renders the print HTML of a sheet into a hidden window; returns {win, pages, cleanup}. */
async function printWindow(doc, si, opts) {
  const out = printer.buildPrintHtml(doc.book, si, Object.assign({}, opts, {
    title: displayName(doc),
    pageLabel: (n, m) => t('print.pageLabel', { n, m }),
  }));
  const file = path.join(app.getPath('temp'), `tabele-print-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(file, out.html, 'utf8');
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, javascript: false, spellcheck: false } });
  await win.loadFile(file);
  const cleanup = () => { if (!win.isDestroyed()) win.destroy(); try { fs.unlinkSync(file); } catch (e) { /* ignore */ } };
  return { win, pages: out.pages, cleanup };
}

/** Print panel options from the renderer -> print.js options. */
function printOpts(doc, si, o) {
  const range = o && o.range === 'selection' && o.sel ? o.sel : null;
  return { range, landscape: !!(o && o.landscape), fitWidth: !!(o && o.fitWidth), gridlines: !(o && o.gridlines === false), headers: !(o && o.headers === false) };
}

async function exportPdf(doc, si, o, file = null) {
  if (!doc.book.usedRange(si) && !(o && o.range === 'selection')) { await dialog.showMessageBox(doc.win, { type: 'info', message: t('print.empty') }); return null; }
  if (!file) {
    if (SMOKE && doc.smokePdf) file = doc.smokePdf;
    else {
      const base = doc.book.filePath ? path.basename(doc.book.filePath, path.extname(doc.book.filePath)) : displayName(doc);
      const r = await dialog.showSaveDialog(doc.win, { defaultPath: defaultSavePath(doc.book, base + '.pdf'), filters: [{ name: t('dialog.filter.pdf'), extensions: ['pdf'] }] });
      if (r.canceled || !r.filePath) return null;
      file = /\.pdf$/i.test(r.filePath) ? r.filePath : r.filePath + '.pdf';
    }
  }
  const opts = printOpts(doc, si, o);
  const pw = await printWindow(doc, si, opts);
  try {
    const data = await pw.win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, landscape: opts.landscape,
      pageSize: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    fs.writeFileSync(file, data);
    return { file, pages: pw.pages };
  } catch (e) {
    reportFileError(e, 'export pdf', { action: 'export', format: 'pdf', stage: 'export.pdf', window: doc.win });
    await support.failureBox(doc.win, { type: 'error', message: t('dialog.pdfError.message'), detail: e.message });
    return null;
  } finally { pw.cleanup(); }
}

async function printSheet(doc, si, o) {
  const opts = printOpts(doc, si, o);
  if (!doc.book.usedRange(si) && !opts.range) { await dialog.showMessageBox(doc.win, { type: 'info', message: t('print.empty') }); return null; }
  const pw = await printWindow(doc, si, opts);
  return new Promise(resolve => {
    pw.win.webContents.print({ silent: false, printBackground: true, landscape: opts.landscape, pageSize: 'A4', margins: { marginType: 'none' } }, (ok, reason) => {
      pw.cleanup();
      if (!ok && reason && !/cancel/i.test(reason)) {
        support.fileFailure({ action: 'print', format: 'xlsx', error: new Error('print failed: ' + String(reason).replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 40)), stage: 'print', window: doc.win, box: true });
        support.failureBox(doc.win, { type: 'error', message: t('dialog.printError.message'), detail: String(reason) }).catch(() => {});
      }
      resolve(ok ? { pages: pw.pages } : null);
    });
  });
}

function focusedDoc() {
  const win = BrowserWindow.getFocusedWindow();
  return win ? docs.get(win.webContents.id) : null;
}

// ------------------------------------------------------------------ menu

function sendMenu(cmd, arg) {
  return () => {
    const doc = focusedDoc();
    if (doc) doc.win.webContents.send('menu', cmd, arg);
  };
}

/** File > Open Recent: our own list (newest first) + Clear Menu. Same base names get their folder added. */
function recentSubmenu() {
  // a Mac App Store copy shows only entries it has a bookmark for (masFiles.recentVisible); opening one checks the file
  const list = MAS ? masFiles.recentVisible(settings.get('recentFiles'), settings.get('bookmarks'), { mas: true }) : settings.get('recentFiles') || [];
  const names = list.map(f => path.basename(f));
  const items = list.map((f, i) => ({
    id: 'recent:' + i,
    label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${path.basename(path.dirname(f))}` : names[i],
    click: () => openRecent(f),
  }));
  return [...items, ...(items.length ? [{ type: 'separator' }] : []),
    { id: 'clearRecent', label: t('menu.file.clearRecent'), enabled: items.length > 0, click: () => clearRecent() }];
}

function buildMenu() {
  // the template itself (per platform) is src/main/menu.js
  const template = menuTemplate({
    platform: process.platform,
    t,
    appName: app.getName(),
    recent: recentSubmenu(),
    quickBar: settings.get('quickBar') !== false,
    report: support.menuItem(),
    updates: updater.menuItem(),
    actions: {
      send: sendMenu,
      about: () => about.open(),
      settings: () => openSettings(),
      newDoc: () => { support.track('file.new'); createWindow(newBook()); },
      open: () => { support.track('file.open'); openDialog(BrowserWindow.getFocusedWindow()); },
      close: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); },
      setQuickBar: checked => setSetting('quickBar', checked),
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ settings & language

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { reveal(settingsWin); return settingsWin; }
  settingsWin = new BrowserWindow({
    width: 460,
    height: 440, // first guess; the page fits it to its content ('settings:fit'), incl. the Diagnostics section
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: t('settings.title'),
    backgroundColor: '#ffffff', // first paint only; matches --surface-chrome
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !SMOKE, // smoke run: fitting (ResizeObserver) must keep working when covered, see createWindow
    },
  });
  if (!IS_MAC) settingsWin.removeMenu(); // Windows: no copy of the menu bar in the Settings window
  settingsWin.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'));
  settingsWin.once('ready-to-show', () => (SMOKE ? settingsWin.showInactive() : settingsWin.show()));
  settingsWin.on('closed', () => { settingsWin = null; });
  return settingsWin;
}

/** Applies the language everywhere: native menu, window titles, every open renderer. */
function applyLanguage(code) {
  i18n.setLanguage(code);
  buildMenu();
  for (const doc of docs.values()) updateTitle(doc);
  const payload = i18n.payload();
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('i18n:changed', payload);
  }
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setTitle(t('settings.title'));
  about.refresh();
  support.refresh();
  updater.refresh();
}

function setSetting(key, value) {
  const changed = settings.set(key, value);
  if (changed && key === 'language') applyLanguage(value);
  if (changed && key !== 'language') {
    if (key === 'quickBar') buildMenu(); // View menu checkbox mirrors the setting
    const all = settings.forPage();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('settings:changed', all);
  }
  return settings.forPage();
}

// ------------------------------------------------------------------ IPC

function parseTSV(text) {
  text = text.replace(/\r\n?/g, '\n');
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"' && field === '') q = true;
    else if (ch === '\t') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

function handle(channel, fn, { mutates = false } = {}) {
  ipcMain.handle(channel, async (e, ...args) => {
    const doc = docs.get(e.sender.id);
    if (!doc) return null;
    try {
      return await fn(doc, ...args);
    } catch (err) {
      if (!mutates) throw err;
      const message = err.i18nKey ? t(err.i18nKey, err.i18nVars) : (err.message || String(err));
      await dialog.showMessageBox(doc.win, { type: 'warning', message });
      return null;
    } finally {
      if (mutates) updateTitle(doc);
    }
  });
}

function registerIpc() {
  // not tied to a document window (the Settings window uses them too)
  ipcMain.on('i18n:sync', e => { e.returnValue = i18n.payload(); });
  // pages never see or set the security-scoped bookmarks (settings.forPage / pageMaySet)
  ipcMain.handle('settings:get', () => ({ values: settings.forPage(), languages: i18n.languages() }));
  ipcMain.handle('settings:set', (_e, key, value) => (settings.pageMaySet(key) ? setSetting(key, value) : settings.forPage()));
  // the Settings window fits its content (it grew a Diagnostics section whose details can be opened): content height in px
  ipcMain.handle('settings:fit', (e, height) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w !== settingsWin || !Number.isFinite(height)) return false;
    const max = screen.getDisplayMatching(w.getBounds()).workAreaSize.height - 40;
    const h = Math.max(200, Math.min(max, Math.ceil(height)));
    const [cw, ch] = w.getContentSize();
    if (Math.abs(ch - h) > 1) w.setContentSize(cw, h);
    return true;
  });
  // the Help tab's "About Tabele" (the native menu calls about.open() directly)
  ipcMain.handle('app:about', () => { about.open(); return true; });
  // the file menu's "Settings…" (the native menu calls openSettings() directly)
  ipcMain.handle('app:settings', () => { openSettings(); return true; });
  // one use of a quick-bar candidate command (any entry point); persisted debounced
  ipcMain.handle('usage:bump', (_e, cmd) => settings.bumpUsage(cmd));
  handle('doc:init', doc => ({ sheets: doc.book.sheetNames(), name: displayName(doc) }));
  handle('sheet:info', (doc, si) => doc.book.getSheetInfo(si));
  handle('sheet:blocks', (doc, si, ranges) => ranges.map(([r0, r1, c0, c1]) => doc.book.getBlock(si, r0, r1, c0, c1)));
  handle('cell:meta', (doc, si, r, c) => doc.book.getCellMeta(si, r, c));
  handle('cell:set', (doc, si, r, c, input) => doc.book.setCellInput(si, r, c, input), { mutates: true });
  handle('range:clear', (doc, si, R) => doc.book.clearRange(si, R.r0, R.c0, R.r1, R.c1), { mutates: true });
  handle('range:font', (doc, si, R, prop, value) => doc.book.setFontProp(si, R.r0, R.c0, R.r1, R.c1, prop, value), { mutates: true });
  // one call for the whole selection: kind 'font' | 'fill', argb 'FFRRGGBB' or null (reset)
  handle('range:color', (doc, si, R, kind, argb, coalesce) => doc.book.setColor(si, R.r0, R.c0, R.r1, R.c1, kind, argb, coalesce), { mutates: true });
  // Home group: one call for the whole selection each
  handle('range:style', (doc, si, R, patch) => doc.book.setStyle(si, R.r0, R.c0, R.r1, R.c1, patch), { mutates: true });
  handle('range:numFmt', (doc, si, R, preset) => {
    const code = numfmt.presetCode(preset, { currency: numfmt.resolveCurrency(settings.get('currency'), i18n.language()), lang: i18n.language() });
    return doc.book.setStyle(si, R.r0, R.c0, R.r1, R.c1, { numFmt: code });
  }, { mutates: true });
  handle('range:numFmtAdjust', (doc, si, R, op) => doc.book.adjustNumFmt(si, R.r0, R.c0, R.r1, R.c1, op), { mutates: true });
  handle('range:borders', (doc, si, R, kind) => doc.book.setBorders(si, R.r0, R.c0, R.r1, R.c1, kind), { mutates: true });
  handle('range:merge', async (doc, si, R, center) => {
    const lost = doc.book.mergeDiscards(si, R.r0, R.c0, R.r1, R.c1);
    if (lost > 0) {
      const { response } = await dialog.showMessageBox(doc.win, {
        type: 'warning',
        buttons: [t('dialog.button.ok'), t('dialog.button.cancel')],
        defaultId: 0,
        cancelId: 1,
        message: t('dialog.merge.message'),
        detail: t('dialog.merge.detail'),
      });
      if (response !== 0) return null;
    }
    return doc.book.mergeCells(si, R.r0, R.c0, R.r1, R.c1, center !== false);
  }, { mutates: true });
  handle('range:unmerge', (doc, si, R) => doc.book.unmergeCells(si, R.r0, R.c0, R.r1, R.c1), { mutates: true });
  handle('range:fill', (doc, si, src, dir, count) => doc.book.fill(si, src, dir, count, { lang: i18n.language() }), { mutates: true });
  handle('range:fillDown', (doc, si, src) => {
    const n = doc.book.fillDownExtent(si, src);
    return n > 0 ? doc.book.fill(si, src, 'down', n, { lang: i18n.language() }) : null;
  }, { mutates: true });
  handle('range:autosum', (doc, si, R, fn) => doc.book.autoSum(si, R, fn), { mutates: true });
  handle('range:stats', (doc, si, R, ar, ac) => doc.book.getStats(si, R.r0, R.c0, R.r1, R.c1, ar, ac));
  handle('fonts:used', doc => doc.book.fontsUsed());
  handle('formula:functions', () => require('hyperformula').HyperFormula.getRegisteredFunctionNames('enGB'));
  handle('clipboard:write', (doc, text) => { clipboard.writeText(String(text)); return true; });
  handle('range:copy', async (doc, si, R, cut) => {
    // a filtered list copies its visible rows only
    const rows = doc.book.copyRows(si, R.r0, R.r1);
    const text = doc.book.getRangeTSV(si, R.r0, R.c0, R.r1, R.c1, rows, process.platform === 'win32' ? '\r\n' : '\n');
    await clipboard.writeText(text); // Promise-based since Electron 4x; await is harmless on older versions
    clip = { book: doc.book, ws: doc.book.sheets[si], ...R, text, cut: !!cut, rows };
    return { rows: rows ? rows.length : R.r1 - R.r0 + 1 };
  });
  handle('range:paste', async (doc, si, r, c) => {
    const text = await clipboard.readText();
    const book = doc.book;
    // Windows: compare without caring whether the clipboard kept \r\n or \n between rows
    const same = IS_MAC ? clip && clip.text === text : clip && clip.text.replace(/\r\n/g, '\n') === String(text).replace(/\r\n/g, '\n');
    if (clip && clip.book === book && same && book.sheets.includes(clip.ws)) {
      const srcSi = book.sheets.indexOf(clip.ws);
      const wasCut = clip.cut;
      book.pasteCells(srcSi, clip.r0, clip.c0, clip.r1, clip.c1, si, r, c, wasCut, clip.rows);
      const res = { r0: r, c0: c, r1: r + (clip.rows ? clip.rows.length - 1 : clip.r1 - clip.r0), c1: c + clip.c1 - clip.c0, cut: wasCut };
      if (wasCut) clip = null;
      return res;
    }
    if (!text) return null;
    const matrix = parseTSV(text);
    book.setInputs(si, r, c, matrix);
    const width = Math.max(...matrix.map(l => l.length));
    return { r0: r, c0: c, r1: r + matrix.length - 1, c1: c + width - 1 };
  }, { mutates: true });
  handle('undo', doc => doc.book.undo(), { mutates: true });
  handle('redo', doc => doc.book.redo(), { mutates: true });
  handle('col:width', (doc, si, c, px) => doc.book.setColumnWidth(si, c, px), { mutates: true });
  handle('col:fitData', (doc, si, c0, c1) => doc.book.getColumnFitData(si, c0, c1));
  handle('col:widths', (doc, si, entries) => doc.book.setColumnWidths(si, entries), { mutates: true });
  handle('struct', (doc, si, op, at, n) => {
    const b = doc.book;
    ({ insertRows: () => b.insertRows(si, at, n), deleteRows: () => b.deleteRows(si, at, n),
      insertColumns: () => b.insertColumns(si, at, n), deleteColumns: () => b.deleteColumns(si, at, n) })[op]();
    return true;
  }, { mutates: true });
  handle('sheet:add', doc => {
    const index = doc.book.addSheet(null, t('sheet.defaultBase'));
    return { sheets: doc.book.sheetNames(), index };
  }, { mutates: true });
  handle('sheet:rename', (doc, si, name) => {
    doc.book.renameSheet(si, name);
    return { sheets: doc.book.sheetNames() };
  }, { mutates: true });
  handle('sheet:delete', async (doc, si) => {
    if (doc.book.sheets.length <= 1) throw new Error(t('error.lastSheet'));
    const { response } = await dialog.showMessageBox(doc.win, {
      type: 'warning',
      buttons: [t('dialog.button.delete'), t('dialog.button.cancel')],
      defaultId: 1,
      cancelId: 1,
      message: t('dialog.deleteSheet.message', { name: doc.book.sheetNames()[si] }),
      detail: t('dialog.deleteSheet.detail'),
    });
    if (response !== 0) return null;
    doc.book.deleteSheet(si);
    return { sheets: doc.book.sheetNames() };
  }, { mutates: true });
  handle('file', async (doc, cmd, si) => {
    // usage: new/open counted here (toolbar) and in the menu actions; save/saveAs by the renderer's dispatcher
    if (cmd === 'new' || cmd === 'open') support.track('file.' + cmd);
    if (cmd === 'new') createWindow(newBook());
    else if (cmd === 'open') await openDialog(doc.win);
    else if (cmd === 'save') await saveDoc(doc, false, si);
    else if (cmd === 'saveAs') await saveDoc(doc, true, si);
    return true;
  });
  // Data: sort, filter
  handle('range:sort', (doc, si, sel, act, dir) => doc.book.sort(si, sel, act, dir), { mutates: true });
  handle('filter:toggle', (doc, si, sel, act) => ({ range: doc.book.toggleFilter(si, sel, act) }), { mutates: true });
  handle('filter:clear', (doc, si) => doc.book.clearFilter(si), { mutates: true });
  handle('filter:remove', (doc, si) => doc.book.removeFilter(si), { mutates: true });
  handle('filter:values', (doc, si, c) => doc.book.filterValues(si, c));
  handle('filter:set', (doc, si, c, texts) => doc.book.setFilterValues(si, c, texts), { mutates: true });
  handle('filter:sort', (doc, si, c, dir) => doc.book.sortFilter(si, c, dir), { mutates: true });
  // find / replace
  handle('find', (doc, si, query, opts) => doc.book.find(si, query, opts));
  handle('replace', (doc, si, query, rep, opts, only) => doc.book.replace(si, query, rep, opts, only), { mutates: true });
  // view: frozen panes + zoom (stored in the worksheet views)
  handle('view:set', (doc, si, v) => doc.book.setView(si, v), { mutates: true });
  // hide / unhide, row heights
  handle('rows:hidden', (doc, si, r0, r1, hidden) => doc.book.setRowsHidden(si, r0, r1, hidden), { mutates: true });
  handle('cols:hidden', (doc, si, c0, c1, hidden) => doc.book.setColsHidden(si, c0, c1, hidden), { mutates: true });
  handle('rows:fitData', (doc, si, r0, r1, onlyAuto) => doc.book.getRowFitData(si, r0, r1, { onlyAuto: !!onlyAuto }));
  handle('rows:heights', (doc, si, entries, opts) => doc.book.setRowHeights(si, entries, opts || {}), { mutates: true });
  handle('rows:heightPt', (doc, si, r) => { const row = doc.book.sheets[si]._rows[r]; return row && row.height != null ? row.height : (doc.book.sheets[si].properties.defaultRowHeight || 15); });
  // print / PDF (options from the print panel)
  handle('print:pages', (doc, si, o) => {
    const opts = printOpts(doc, si, o);
    if (!opts.range && !doc.book.usedRange(si)) return 0;
    return printer.buildPrintHtml(doc.book, si, opts).pages;
  });
  handle('print:run', (doc, si, o, mode) => (mode === 'pdf' ? exportPdf(doc, si, o) : printSheet(doc, si, o)));
  handle('csv:separator', () => csvFmt.listSeparator(i18n.language()));
  handle('alert', (doc, message) => dialog.showMessageBox(doc.win, { type: 'warning', message }));
  handle('native', (doc, cmd) => {
    if (['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].includes(cmd)) doc.win.webContents[cmd]();
    return true;
  });
  handle('popup', (doc, items) => new Promise(resolve => {
    let done = false;
    const menu = Menu.buildFromTemplate(items.map(it => (it.type === 'separator'
      ? { type: 'separator' }
      : { label: platform.menuLabel(it.label, process.platform), enabled: it.enabled !== false, click: () => { done = true; resolve(it.id); } })));
    menu.popup({ window: doc.win, callback: () => setTimeout(() => { if (!done) resolve(null); }, 150) });
  }));
  handle('renderer:ready', (doc, report) => { doc.resolveReady(report); return true; });
  handle('renderer:committed', (doc, token) => {
    const resolve = commitWaiters.get(token);
    if (resolve) { commitWaiters.delete(token); resolve(true); }
    return true;
  });
  handle('smoke:result', (doc, result) => { if (doc.resolveSmoke) doc.resolveSmoke(result); return true; });
}

// ------------------------------------------------------------------ smoke test

// Smoke run of a Mac App Store copy (npm run store:mac:sandbox-test). The file must come through LaunchServices, as from
// the Finder (a path on the command line is not granted in the sandbox):
//   open -n -g -W --stdout <log> --stderr <log> -a "dist/Tabele-mas-arm64/Tabele.app" <dir>/tabele-smoke-mas.xlsx --args --smoke-test
// (a copy of sample.xlsx; "tabele-smoke" keeps it off every recent list). It checks what the sandbox changes: the copy
// is sandboxed, the folder of an opened file is not writable (why Save writes in place), Save writes the file in place
// (same file, edit read back), Export as PDF works, the updater is off, About names the Mac App Store. The full smoke run
// needs local stub servers (incoming connections, not granted) and a second instance (--save-all-and-quit), which a Mac
// App Store copy does not have.
async function runMasSmoke(files) {
  const checks = [];
  const check = (name, ok, info = '') => { checks.push(`${name} ${ok ? 'ok' : 'FAIL'}${info !== '' ? ' (' + info + ')' : ''}`); return ok; };
  const finish = () => {
    const ok = checks.length > 0 && checks.every(c => !/ FAIL( |$)/.test(c));
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + 'Mac App Store copy: ' + checks.join('; '));
    try { fs.rmSync(smokeUserData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    const smokeDocs = app.getPath('documents');
    if (path.basename(smokeDocs).startsWith('tabele-smoke-documents-')) fs.rmSync(smokeDocs, { recursive: true, force: true });
    app.exit(ok ? 0 : 1);
  };
  setTimeout(() => { check('finished in 120 s', false); finish(); }, 120000);
  const container = process.env.APP_SANDBOX_CONTAINER_ID || '';
  check('sandboxed', MAS && (!!container || os.homedir().includes('/Library/Containers/')), container || os.homedir());
  check('no single-instance lock, no save-all', primary === true && !SAVE_ALL);
  check('updater off', updater.menuItem() === null && updater.store === true);
  const source = require('./generated/about-main').installSource('en');
  check('About install source', source === 'Installed from the Mac App Store', source);
  let doc = files[0] ? await openPath(files[0]) : null;
  if (!doc) { await until(() => docs.size > 0, 5000); doc = [...docs.values()][0] || null; } // open-file after 'ready'
  if (!check('open (Finder grant)', !!doc && !!doc.book.filePath, files[0] || 'no file came by open-file')) return finish();
  const input = doc.book.filePath;
  await doc.ready;
  let sibling = 'created';
  const probe = path.join(path.dirname(input), `.tabele-smoke-mas-probe-${process.pid}`);
  try { fs.writeFileSync(probe, 'x'); fs.unlinkSync(probe); } catch (e) { sibling = e.code || String(e); }
  check('folder not writable', sibling === 'EPERM' || sibling === 'EACCES', sibling);
  const ino = fs.statSync(input).ino;
  doc.book.setCellInput(0, 2, 1, '1300'); // B3
  const saved = await saveDoc(doc, false);
  let b3 = null;
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(input);
    b3 = wb.worksheets[0].getCell('B3').value;
  } catch (e) { b3 = 'unreadable: ' + e.message; }
  check('save in place', saved && b3 === 1300 && fs.statSync(input).ino === ino && !doc.book.dirty, `B3 ${JSON.stringify(b3)}`);
  const pdf = path.join(app.getPath('temp'), `tabele-smoke-${process.pid}.pdf`);
  const res = await exportPdf(doc, 0, {}, pdf);
  let size = 0;
  try { size = fs.statSync(pdf).size; fs.unlinkSync(pdf); } catch (e) { /* missing */ }
  check('export as PDF', !!res && size > 1000, size + ' bytes');
  const wcId = doc.win.webContents.id;
  createWindow(newBook()); // so closing the document's window does not end the run (window-all-closed)
  doc.forceClose = true;
  doc.win.close();
  await until(() => !docs.has(wcId), 5000);
  check('access released with the window', access.count(doc) === 0);
  finish();
}

async function runSmoke(files) {
  if (MAS) return runMasSmoke(files);
  const errors = [];
  // window focus changes (the smoke windows never take the focus; the user clicking one does), listed on failure
  const focusLog = [];
  const tFocus = Date.now();
  for (const ev of ['focus', 'blur']) {
    app.on('browser-window-' + ev, (_e, w) => { if (focusLog.length < 40) focusLog.push(`${ev} "${w.isDestroyed() ? '?' : w.getTitle()}"@${Math.round((Date.now() - tFocus) / 1000)}s`); });
  }
  const finish = (ok, msg) => {
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + msg + (ok ? '' : '; window focus changes: ' + (focusLog.join(', ') || 'none')));
    try { fs.rmSync(smokeUserData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    const smokeDocs = app.getPath('documents');
    if (path.basename(smokeDocs).startsWith('tabele-smoke-documents-')) fs.rmSync(smokeDocs, { recursive: true, force: true });
    app.exit(ok ? 0 : 1);
  };
  // stage + elapsed seconds of each feature check, so a timeout says where it stopped
  const t0 = Date.now();
  const stages = [];
  const stage = name => stages.push(`${name}@${Math.round((Date.now() - t0) / 1000)}s`);
  setTimeout(() => finish(false, 'timeout after 300s in ' + stages.join(' > ') + '; errors: ' + JSON.stringify(errors)), 300000);
  const input = files[0];
  if (!input) return finish(false, 'no input file given');
  const doc = await openPath(input);
  if (!doc) return finish(false, 'could not open ' + input);
  const wc = doc.win.webContents;
  wc.on('console-message', e => {
    if (e.level === 'error' || e.level === 3) errors.push(e.message);
  });
  wc.on('render-process-gone', (_e, d) => finish(false, 'renderer gone: ' + d.reason));
  wc.on('preload-error', (_e, p, err) => errors.push('preload: ' + err.message));
  const ready = await doc.ready;
  // the opened file's name stays the window title once index.html has loaded (its <title> must not replace it)
  const loadedTitle = doc.win.getTitle();
  const titleOk = loadedTitle === platform.windowTitle({ name: path.basename(input), dirty: false, editedLabel: t('window.edited'), appName: app.getName(), platform: process.platform });
  const start = { groups: await wc.executeJavaScript("[...document.querySelectorAll('#grouptabs .gtab')].map(e => e.dataset.group + (e.classList.contains('active') ? '*' : '')).join()") };
  const result = await new Promise(resolve => {
    doc.resolveSmoke = resolve;
    wc.send('smoke:run', { address: 'B3', input: '1300', check: 'B6' });
  });
  const watchErrors = (w, tag) => {
    w.on('console-message', e => { if (e.level === 'error' || e.level === 3) errors.push(tag + ': ' + e.message); });
    w.on('preload-error', (_e, p, err) => errors.push(tag + ' preload: ' + err.message));
  };
  let fit, design, chrome, lang, quickRes, home, data, rows, aboutRes, supportRes, updateRes, big = '';
  try {
    // About (app menu item) + the bundled LICENSE / THIRD-PARTY-NOTICES.txt views
    stage('about');
    aboutRes = await about.smokeCheck({ viaMenu: () => Menu.getApplicationMenu().getMenuItemById('about').click() });
    stage('support');
    supportRes = await smokeSupport(doc, watchErrors);
    stage('update');
    updateRes = await smokeUpdate(doc, watchErrors);
    stage('autofit');
    fit = await smokeAutofit(doc);
    stage('design');
    design = await smokeDesign(doc);
    stage('chrome');
    chrome = await smokeChrome(doc);
    stage('language');
    lang = await smokeLanguage(doc, watchErrors);
    stage('quickbar');
    quickRes = await smokeQuickbar(doc);
    stage('home');
    home = await smokeHome(doc, start);
    stage('rows');
    rows = await smokeChromeRows(doc);
    stage('data');
    data = await smokeData(doc);
    stage('after-data');
    if (process.env.TABELE_SMOKE_AUTOFIT_FILE) big = ' ' + await smokeAutofitBig(process.env.TABELE_SMOKE_AUTOFIT_FILE, watchErrors);
  } catch (err) {
    return finish(false, 'feature checks threw in ' + stages.join(' > ') + ': ' + (err && err.stack || err) + '; errors: ' + JSON.stringify(errors));
  }
  let perf = '';
  if (process.env.TABELE_SMOKE_PERF) {
    // scroll through the last sheet frame by frame and report frame times
    perf = await wc.executeJavaScript(`(async () => {
      const tabs = document.querySelectorAll('.tab');
      tabs[tabs.length - 1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await new Promise(r => setTimeout(r, 800));
      const sc = document.getElementById('scroller');
      const times = [];
      let last = performance.now();
      for (let i = 0; i < 240; i++) {
        sc.scrollTop += 900;
        await new Promise(r => requestAnimationFrame(r));
        const now = performance.now(); times.push(now - last); last = now;
      }
      sc.scrollTop = sc.scrollHeight / 2;
      await new Promise(r => setTimeout(r, 600));
      times.sort((a, b) => a - b);
      const rows = [...document.querySelectorAll('.rh')].map(e => +e.textContent);
      return 'perf: 240 frames, median ' + times[120].toFixed(1) + 'ms, p95 ' + times[228].toFixed(1) + 'ms, max ' + times[239].toFixed(1) +
        'ms; mid-sheet rows ' + Math.min(...rows) + '-' + Math.max(...rows) + ', cells drawn ' + document.getElementById('cells').children.length;
    })()`);
  }
  let interactive = '';
  if (process.env.TABELE_SMOKE_INTERACTIVE) interactive = ' ' + await interactiveChecks(doc);
  if (process.env.TABELE_SMOKE_SCREENSHOT) {
    const img = await doc.win.webContents.capturePage();
    fs.writeFileSync(process.env.TABELE_SMOKE_SCREENSHOT, img.toPNG());
  }
  const out = path.join(app.getPath('temp'), `tabele-smoke-${process.pid}.xlsx`);
  await doc.book.save(out);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(out);
  const ws = wb.worksheets[0];
  const b3 = ws.getCell('B3').value;
  const b6 = ws.getCell('B6').value;
  const savedWidths = fit.cols.map((_, i) => ws.getColumn(i + 1).width);
  const savedDesign = design.verifySaved(ws);
  const savedHome = home.verifySaved(ws);
  const savedData = data.verifySaved(wb);
  fs.unlinkSync(out);
  const widthsPersisted = savedWidths.every((w, i) => w === fit.after[i]);
  let saveAllRes;
  stage('save-all');
  try {
    saveAllRes = await smokeSaveAll(doc, watchErrors, input);
  } catch (err) {
    saveAllRes = { ok: false, report: 'FAIL threw ' + (err && err.stack || err) };
  }
  stage('done');
  const summary = perf + interactive + `stages ${stages.join(' > ')}; window title after load "${loadedTitle}" ${titleOk ? 'ok' : 'FAIL'}; rendered ${ready.cells} cells on first paint; edited B3 -> ${JSON.stringify(b3)}; ` +
    `grid shows B6 = "${result.checkText}"; saved B6 = ${JSON.stringify(b6)}; ` +
    `auto-fit all (${fit.ms} ms): ${fit.report} -> ${fit.ok ? 'ok' : 'FAIL'}; widths after save+re-read ${JSON.stringify(savedWidths)} ${widthsPersisted ? 'ok' : 'FAIL'}; ` +
    `design: ${design.report}; saved colours: ${savedDesign.report}; chrome: ${chrome.report}; language: ${lang.report}; quick bar: ${quickRes.report}; home: ${home.report}; saved home: ${savedHome.report}; chrome rows: ${rows.report}; data/view/file: ${data.report}; saved data: ${savedData.report}${big}; save-all-and-quit: ${saveAllRes.report}; about: ${aboutRes.report}; ${supportRes.report}; ${updateRes.report}; renderer errors: ${errors.length}`;
  const ok = errors.length === 0 && titleOk && ready.cells > 0 && b3 === 1300 && result.ok && !interactive.includes('FAIL') &&
    fit.ok && widthsPersisted && design.ok && savedDesign.ok && chrome.ok && lang.ok && quickRes.ok && home.ok && savedHome.ok && rows.ok && data.ok && savedData.ok && !big.includes('FAIL') && saveAllRes.ok && aboutRes.ok && supportRes.ok && updateRes.ok;
  finish(ok, summary + (errors.length ? ' ' + JSON.stringify(errors) : ''));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(30); }
  return false;
}

// Real mouse/key input, delivered only to this webContents (never to whatever app is frontmost).
async function clickEl(wc, selector) {
  const p = await wc.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    const b = el.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  if (!p) throw new Error('smoke: no element ' + selector);
  const [x, y] = p;
  wc.sendInputEvent({ type: 'mouseMove', x, y });
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await sleep(80);
}
async function pressKey(wc, keyCode) {
  wc.sendInputEvent({ type: 'keyDown', keyCode });
  wc.sendInputEvent({ type: 'keyUp', keyCode });
  await sleep(80);
}

// `--save-all-and-quit` sent by a second process (as the installer does), addressed to this smoke
// instance through its temporary userData dir: a dirty .xlsx (plus an uncommitted cell edit), a dirty
// CSV import whose "<name>.xlsx" already exists, and a dirty untitled document. Also checks that a
// second launch with a file opens it here, and that with no instance running the command exits 0.
async function smokeSaveAll(mainDoc, watchErrors, input) {
  const { execFile } = require('child_process');
  const run = (args, userData) => new Promise(resolve => execFile(process.execPath, args,
    { env: Object.assign({}, process.env, { TABELE_USER_DATA: userData }), timeout: 20000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-smoke-saveall-'));
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const readWb = async f => { const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(f); return wb.worksheets[0]; };
  try {
    const xlsx = path.join(dir, 'book.xlsx');
    fs.copyFileSync(input, xlsx);
    const csv = path.join(dir, 'data.csv');
    fs.writeFileSync(csv, 'name,qty\na,1\nb,2\n');
    const blocker = path.join(dir, 'data.xlsx');
    fs.writeFileSync(blocker, 'not a workbook, must stay untouched');
    const other = path.join(dir, 'other.csv');
    fs.writeFileSync(other, 'x\n1\n');

    const dx = await openPath(xlsx);
    const dc = await openPath(csv);
    const du = createWindow(newBook());
    for (const [d, tag] of [[dx, 'xlsx'], [dc, 'csv'], [du, 'untitled']]) watchErrors(d.win.webContents, tag);
    await Promise.all([dx.ready, dc.ready, du.ready]);
    dx.book.setCellInput(0, 9, 0, 'saved by save-all');
    dc.book.setCellInput(0, 3, 0, 'csv edit');
    du.book.setCellInput(0, 0, 0, 'untitled edit');
    // an uncommitted edit typed into A12 of book.xlsx (real key events to that window only)
    const wcx = dx.win.webContents;
    await wcx.executeJavaScript(`(() => { const n = document.getElementById('namebox'); n.focus(); n.value = 'A12'; n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await sleep(200);
    for (const ch of 'typed') {
      wcx.sendInputEvent({ type: 'keyDown', keyCode: ch });
      wcx.sendInputEvent({ type: 'char', keyCode: ch });
      wcx.sendInputEvent({ type: 'keyUp', keyCode: ch });
      await sleep(30);
    }
    await sleep(200);
    check('edit-in-progress', (await wcx.executeJavaScript("document.getElementById('editor').classList.contains('editing')")) && dx.book.getInput(0, 11, 0) === '');
    mainDoc.forceClose = true;
    mainDoc.win.close(); // the sample document must not be saved in place

    // a normal second launch with a file opens it in this instance
    const launch = await run([other], app.getPath('userData'));
    const opened = await until(() => [...docs.values()].some(d => d.book.filePath === other), 8000);
    check('second-launch-opens-file', launch.code === 0 && opened, `code ${launch.code}`);

    const resFile = path.join(dir, 'result.json');
    const t0 = Date.now();
    const child = await run(['--save-all-and-quit', '--result', resFile], app.getPath('userData'));
    await until(() => fs.existsSync(resFile), 15000);
    const res = JSON.parse(fs.readFileSync(resFile, 'utf8'));
    const ms = Date.now() - t0;
    check('child-exit', child.code === 0, String(child.code));
    const by = from => res.saved.find(x => x.from === from);
    const untitled = res.saved.find(x => x.from === null);
    check('no-errors', res.errors.length === 0, res.errors.join('; '));
    check('xlsx-in-place', by(xlsx) && by(xlsx).to === xlsx);
    check('csv-to-xlsx-no-overwrite', by(csv) && by(csv).to === path.join(dir, 'data 2.xlsx') && fs.readFileSync(blocker, 'utf8') === 'not a workbook, must stay untouched');
    check('untitled', untitled && path.dirname(untitled.to) === app.getPath('documents') && /^Untitled \d{4}-\d{2}-\d{2} \d{6}\.xlsx$/.test(path.basename(untitled.to)), JSON.stringify(untitled));
    check('saved-count', res.saved.length === 3, JSON.stringify(res.saved));
    check('open-list', [xlsx, path.join(dir, 'data 2.xlsx'), other, untitled && untitled.to].every(p => res.open.includes(p)), JSON.stringify(res.open));
    const wx = await readWb(xlsx);
    check('xlsx-content', wx.getCell('A10').value === 'saved by save-all' && wx.getCell('A12').value === 'typed', `${wx.getCell('A10').value} / ${wx.getCell('A12').value}`);
    const wcv = await readWb(path.join(dir, 'data 2.xlsx'));
    check('csv-content', wcv.getCell('A4').value === 'csv edit' && wcv.getCell('B2').value === 1);
    const wu = untitled ? await readWb(untitled.to) : null;
    check('untitled-content', wu && wu.getCell('A1').value === 'untitled edit');
    check('docs-clean', [...docs.values()].every(d => !d.book.dirty));

    // no instance running for this userData: exits 0 with empty lists
    const lone = fs.mkdtempSync(path.join(os.tmpdir(), 'tabele-smoke-lone-'));
    const loneRes = path.join(lone, 'r.json');
    const l = await run(['--save-all-and-quit', '--result', loneRes], lone);
    let lr = null;
    try { lr = JSON.parse(fs.readFileSync(loneRes, 'utf8')); } catch (e) { /* missing */ }
    check('no-instance', l.code === 0 && lr && lr.saved.length === 0 && lr.open.length === 0 && lr.errors.length === 0, JSON.stringify(lr));
    fs.rmSync(lone, { recursive: true, force: true });
    if (untitled) fs.rmSync(untitled.to, { force: true });
    const report = results.join(' ') + ` (${ms} ms; saved ${res.saved.map(x => `${x.from ? path.basename(x.from) : 'untitled'} -> ${path.basename(x.to)}`).join(', ')})`;
    return { ok: !report.includes('FAIL'), report };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Design group: select B5:E6 with the mouse, apply a background and a text colour through the palette
// popover, the main button and the menu command, check rendered styles, Escape/outside-click closing, undo.
async function smokeDesign(doc) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const book = doc.book;
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const FILL = 'FFD6E3F8', TEXT = 'FF2F6FD6';
  const rgb = argb => `rgb(${[2, 4, 6].map(i => parseInt(argb.slice(i, i + 2), 16)).join(', ')})`;
  // computed style of the rendered cell div under the centre of each cell
  const cellStyles = addrs => js(`(() => {
    const hdr = {}; for (const el of document.querySelectorAll('.ch')) hdr[el.textContent] = el.getBoundingClientRect();
    const rows = {}; for (const el of document.querySelectorAll('.rh')) rows[el.textContent] = el.getBoundingClientRect();
    return ${JSON.stringify(addrs)}.map(a => {
      const m = /^([A-Z]+)(\\d+)$/.exec(a); const h = hdr[m[1]], r = rows[m[2]];
      const el = document.elementsFromPoint(h.left + h.width / 2, r.top + r.height / 2).find(e => e.classList.contains('c'));
      if (!el) return null; const cs = getComputedStyle(el); return { bg: cs.backgroundColor, color: cs.color, text: el.textContent };
    });
  })()`);
  const RANGE = ['B5', 'C5', 'D5', 'E5', 'B6', 'C6', 'D6', 'E6'];
  const before = await cellStyles(RANGE);
  const center = async (col, row) => js(`(() => { const h = [...document.querySelectorAll('.ch')].find(e => e.textContent === ${JSON.stringify(col)}).getBoundingClientRect();
    const r = [...document.querySelectorAll('.rh')].find(e => e.textContent === ${JSON.stringify(String(row))}).getBoundingClientRect();
    return [Math.round(h.left + h.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  const [x0, y0] = await center('B', 5);
  const [x1, y1] = await center('E', 6);
  wc.sendInputEvent({ type: 'mouseDown', x: x0, y: y0, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseMove', x: x1, y: y1, button: 'left' });
  wc.sendInputEvent({ type: 'mouseUp', x: x1, y: y1, button: 'left', clickCount: 1 });
  await sleep(150);
  check('select', (await js("document.getElementById('namebox').value")) === 'B5:E6');
  await clickEl(wc, '.gtab[data-group=design]');
  check('group', (await js("document.querySelector('.gtab.active').dataset.group + ':' + document.querySelectorAll('#options .split').length")) === 'design:3');
  const popOpen = () => js("!!document.getElementById('colorpop')");
  const focusOk = () => js("document.activeElement === document.getElementById('editor')");
  // background: arrow -> palette -> swatch
  const undoBefore = book.undoStack.length;
  await clickEl(wc, '.split[data-option=fillColor] .split-arrow');
  check('popover-open', await popOpen() && (await js("document.querySelectorAll('#colorpop .cp-sw').length")) === 40 && await focusOk());
  await clickEl(wc, `#colorpop .cp-sw[data-argb="${FILL}"]`);
  const fillShown = await until(async () => (await cellStyles(RANGE)).every(c => c && c.bg === rgb(FILL)), 3000);
  check('fill-rendered', fillShown, JSON.stringify(await cellStyles(['B5', 'E6'])));
  check('popover-closed+focus', !(await popOpen()) && await focusOk());
  // text: Escape closes, outside click closes, then pick a swatch
  await clickEl(wc, '.split[data-option=textColor] .split-arrow');
  const opened = await popOpen();
  await pressKey(wc, 'Escape');
  check('escape-closes', opened && !(await popOpen()) && await focusOk());
  await clickEl(wc, '.split[data-option=textColor] .split-arrow');
  await clickEl(wc, '#tabrow'); // the tab row's empty middle (right of the tabs), not covered by the popover
  check('outside-click-closes', !(await popOpen()));
  await clickEl(wc, '.split[data-option=textColor] .split-arrow');
  await clickEl(wc, `#colorpop .cp-sw[data-argb="${TEXT}"]`);
  const textShown = await until(async () => (await cellStyles(RANGE)).every(c => c && c.color === rgb(TEXT) && c.bg === rgb(FILL)), 3000);
  check('text-rendered', textShown, JSON.stringify(await cellStyles(['B5', 'B6'])));
  check('one-undo-step-each', book.undoStack.length === undoBefore + 2 && book.dirty, `${undoBefore} -> ${book.undoStack.length}: ${book.undoStack.map(r => r.kind || r.cells.map(c => c.r + ',' + c.c).join('/')).join(' | ')}`);
  check('bar-shows-last', (await js(`document.querySelector('.split[data-option=textColor] .dk-icon__swatch').style.fill`)) === rgb(TEXT));
  // main part of the button applies the last-used colour to the new selection (A9)
  const [ax, ay] = await center('A', 9);
  wc.sendInputEvent({ type: 'mouseDown', x: ax, y: ay, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: ax, y: ay, button: 'left', clickCount: 1 });
  await sleep(100);
  await clickEl(wc, '.split[data-option=textColor] .split-main');
  await until(async () => ((await cellStyles(['A9']))[0] || {}).color === rgb(TEXT), 3000);
  const a9 = () => (book.sheets[0].getCell('A9').font || {}).color;
  check('main-button', JSON.stringify(a9()) === JSON.stringify({ argb: TEXT }) && (await cellStyles(['A9']))[0].color === rgb(TEXT));
  // the Format menu's "Automatic" item sends this command; then undo brings the colour back
  wc.send('menu', 'textColor', { argb: null });
  await until(() => !a9(), 3000);
  const resetOk = !a9() && (await until(async () => (await cellStyles(['A9']))[0].color === 'rgb(0, 0, 0)', 3000));
  wc.send('menu', 'undo');
  await until(() => !!a9(), 3000);
  check('menu-reset+undo', resetOk && JSON.stringify(a9()) === JSON.stringify({ argb: TEXT }));
  // B6 keeps bold + number format in the model
  const b6 = book.sheets[0].getCell('B6');
  check('b6-kept', b6.font.bold === true && b6.numFmt === '#,##0.00' && b6.fill.fgColor.argb === FILL && b6.font.color.argb === TEXT);
  await clickEl(wc, '.gtab[data-group=view]');
  const report = results.join(' ') + ` (B5 bg ${before[0] && before[0].bg} -> ${rgb(FILL)}, color -> ${rgb(TEXT)})`;
  return {
    ok: !report.includes('FAIL'),
    report,
    verifySaved: ws => {
      const bad = [];
      for (const a of RANGE) {
        const c = ws.getCell(a);
        if (!c.fill || !c.fill.fgColor || c.fill.fgColor.argb !== FILL) bad.push(a + ' fill ' + JSON.stringify(c.fill));
        if (!c.font || !c.font.color || c.font.color.argb !== TEXT) bad.push(a + ' font ' + JSON.stringify(c.font));
      }
      const b6s = ws.getCell('B6');
      if (!(b6s.font.bold === true && b6s.numFmt === '#,##0.00')) bad.push('B6 bold/numFmt lost');
      if (ws.getCell('E6').value !== null) bad.push('E6 not empty');
      if (!ws.getCell('A9').font || !ws.getCell('A9').font.color || ws.getCell('A9').font.color.argb !== TEXT) bad.push('A9 font');
      const a7 = ws.getCell('A7').fill;
      if (a7 && a7.pattern !== 'none') bad.push('A7 got a fill');
      return { ok: !bad.length, report: bad.length ? 'FAIL ' + bad.join('; ') : `B5:E6 fill ${FILL} + text ${TEXT}, B6 bold + #,##0.00 kept, A9 text ${TEXT} ok` };
    },
  };
}

// Home group, borders, fill handle, formula entry, AutoSum and the status bar, all through the real UI
// (mouse / key events sent to this webContents only). `start` = group tabs right after the first paint.
async function smokeHome(doc, start) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const book = doc.book;
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const shotDir = process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async name => { if (shotDir) { await sleep(250); fs.writeFileSync(path.join(shotDir, name), (await wc.capturePage()).toPNG()); } };
  const A = a => { const m = /^([A-Z]+)(\d+)$/.exec(a); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { r: +m[2] - 1, c: c - 1, col: m[1], row: m[2] }; };
  const center = async a => {
    const { col, row } = A(a);
    return js(`(() => { const h = [...document.querySelectorAll('.ch')].find(e => e.textContent === ${JSON.stringify(col)}).getBoundingClientRect();
      const r = [...document.querySelectorAll('.rh')].find(e => e.textContent === ${JSON.stringify(row)}).getBoundingClientRect();
      return [Math.round(h.left + h.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  };
  const clickCell = async a => {
    const [x, y] = await center(a);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const dragCells = async (a, b) => {
    const [x0, y0] = await center(a);
    const [x1, y1] = await center(b);
    wc.sendInputEvent({ type: 'mouseMove', x: x0, y: y0 });
    wc.sendInputEvent({ type: 'mouseDown', x: x0, y: y0, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), button: 'left' });
    await sleep(40);
    wc.sendInputEvent({ type: 'mouseMove', x: x1, y: y1, button: 'left' });
    await sleep(40);
    wc.sendInputEvent({ type: 'mouseUp', x: x1, y: y1, button: 'left', clickCount: 1 });
    await sleep(200);
  };
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(50);
  };
  const type = async text => { for (const ch of text) await key(ch); };
  const val = a => book.getValue(0, A(a).r, A(a).c);
  const input = a => book.getInput(0, A(a).r, A(a).c);
  const namebox = () => js("document.getElementById('namebox').value");
  const cellCss = async a => {
    const [x, y] = await center(a);
    return js(`(() => { const el = document.elementsFromPoint(${x}, ${y}).find(e => e.classList.contains('c')); if (!el) return null; const s = getComputedStyle(el);
      return { text: el.textContent, fs: s.fontSize, deco: s.textDecorationLine, jc: s.justifyContent, ws: s.whiteSpace, bt: s.borderTopStyle, bl: s.borderLeftStyle,
        br: s.borderRightStyle, bb: s.borderBottomStyle, w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) }; })()`);
  };

  check('home-first-selected', start.groups === 'home*,data,view,design,help', start.groups);
  setSetting('quickBar', false); // keeps the floating bar from covering the cells the mouse aims at
  await clickEl(wc, '.gtab[data-group=home]');
  check('home-options', (await js("document.querySelectorAll('#options .cluster').length")) >= 5);
  await shot('home-wide.png');

  // values typed through the grid
  await clickCell('B14');
  await type('1200'); await key('Tab'); await type('abc'); await key('Return');
  await clickCell('B15'); await type('7'); await key('Return');
  await clickCell('B17'); await type('merged'); await key('Return');
  check('typed', val('B14') === 1200 && val('C14') === 'abc' && val('B17') === 'merged', `${val('B14')} ${val('C14')} ${val('B17')}`);

  // formatting B14:C15: size 16 (type-in), underline, centre, wrap, currency, outside borders
  await dragCells('B14', 'C15');
  check('select-range', (await namebox()) === 'B14:C15', await namebox());
  const undo0 = book.undoStack.length;
  await clickEl(wc, '#fontsize');
  await type('16'); await key('Return');
  await until(() => (book.sheets[0].getCell('B14').font || {}).size === 16, 3000);
  await clickEl(wc, '#options [data-cmd=underline]');
  await clickEl(wc, '#options [data-cmd=alignCenter]');
  await clickEl(wc, '#options [data-cmd=wrap]');
  await clickEl(wc, '#options [data-menu=numFmt]');
  const menuItems = await js("[...document.querySelectorAll('#menupop .mi')].map(e => e.textContent)");
  await shot('home-menu-open.png');
  await clickEl(wc, '#menupop .mi[data-i="2"]');
  await clickEl(wc, '.gtab[data-group=design]');
  await clickEl(wc, '#options .split[data-option=borders] .split-arrow');
  await clickEl(wc, '#menupop .mi[data-i="1"]');
  await clickEl(wc, '.gtab[data-group=home]');
  await until(async () => ((await cellCss('C15')) || {}).bb === 'solid', 3000);
  const j14 = await cellCss('B14'), k15 = await cellCss('C15');
  check('menu-items', menuItems.length === 8 && menuItems[2].startsWith('Currency'), menuItems.join('|'));
  check('rendered-format', j14 && j14.text === '1,200.00 €' && j14.fs === (16 * 13 / 11).toFixed(1) + 'px' && j14.deco === 'underline' && j14.jc === 'center' &&
    j14.ws === 'pre-wrap' && j14.bt === 'solid' && j14.bl === 'solid' && j14.br !== 'solid' && j14.bb !== 'solid', JSON.stringify(j14));
  check('rendered-borders', k15 && k15.br === 'solid' && k15.bb === 'solid' && k15.bt !== 'solid' && k15.bl !== 'solid', JSON.stringify(k15));
  check('one-undo-step-each', book.undoStack.length === undo0 + 6, `${undo0} -> ${book.undoStack.length}`);
  const pressed = await js("['underline','alignCenter','wrap'].map(c => document.querySelector(`#options [data-cmd=${c}]`).getAttribute('aria-pressed')).join() + '|' + document.getElementById('fontsize').value + '|' + document.querySelector('[data-val=numFmt]').textContent");
  check('controls-reflect', pressed === 'true,true,true|16|Currency', pressed);

  // merge & centre B17:C18
  await dragCells('B17', 'C18');
  await clickEl(wc, '#options [data-cmd=mergeCenter]');
  await until(() => book.getSheetInfo(0).merges.some(m => m.join() === '16,1,17,2'), 3000);
  await sleep(300);
  const merged = await cellCss('B17');
  const colW = await js("Math.round([...document.querySelectorAll('.ch')].filter(e => e.textContent === 'B' || e.textContent === 'C').reduce((s, e) => s + e.getBoundingClientRect().width, 0))");
  check('merge-rendered', merged && merged.text === 'merged' && Math.abs(merged.w - colW) <= 2 && merged.jc === 'center' &&
    (await js("document.querySelector('#options [data-cmd=mergeCenter]').getAttribute('aria-pressed')")) === 'true', JSON.stringify({ merged, colW }));

  // fill handle: 1, 2 -> 1..6, and a formula down
  await clickCell('E14'); await type('1'); await key('Return'); await type('2'); await key('Return');
  await clickCell('F14'); await type('=E14*2'); await key('Return');
  await dragCells('E14', 'E15');
  const dragHandle = async to => {
    const h = await js("(() => { const b = document.getElementById('fillhandle').getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()");
    const [x, y] = await center(to);
    wc.sendInputEvent({ type: 'mouseMove', x: h[0], y: h[1] });
    wc.sendInputEvent({ type: 'mouseDown', x: h[0], y: h[1], button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseMove', x: h[0], y: Math.round((h[1] + y) / 2), button: 'left' });
    await sleep(40);
    wc.sendInputEvent({ type: 'mouseMove', x: h[0], y, button: 'left' });
    await sleep(60);
    const preview = await js("!document.getElementById('fillrect').hidden");
    wc.sendInputEvent({ type: 'mouseUp', x: h[0], y, button: 'left', clickCount: 1 });
    await sleep(300);
    return preview;
  };
  const undo1 = book.undoStack.length;
  const preview = await dragHandle('E19');
  await until(() => val('E19') === 6, 3000);
  check('fill-series', preview && [14, 15, 16, 17, 18, 19].map(r => val('E' + r)).join() === '1,2,3,4,5,6' && book.undoStack.length === undo1 + 1 && (await namebox()) === 'E14:E19',
    [14, 15, 16, 17, 18, 19].map(r => val('E' + r)).join() + ' ' + (await namebox()));
  await clickCell('F14');
  await dragHandle('F17');
  await until(() => input('F17') === '=E17*2', 3000);
  check('fill-formula', input('F15') === '=E15*2' && input('F17') === '=E17*2' && val('F17') === 8, `${input('F17')} = ${val('F17')}`);

  // formula entry: =SU -> autocomplete -> Tab -> drag a range -> ) Return
  await clickCell('G14');
  await type('=SU');
  await sleep(150);
  const acList = await js("document.getElementById('aclist').hidden ? null : [...document.querySelectorAll('#aclist .ac-item b')].map(e => e.textContent)");
  await shot('formula-autocomplete.png');
  await key('Tab');
  const afterTab = await js("document.getElementById('editor').value");
  await dragCells('E14', 'E19');
  const pointed = await js(`({ text: document.getElementById('editor').value, bar: document.getElementById('formula').value, rects: document.querySelectorAll('#refrects .refrect').length,
    tokens: [...document.querySelectorAll('#edhl .rc')].map(e => e.textContent + ':' + getComputedStyle(e).color), hint: document.getElementById('arghint').hidden ? '' : document.getElementById('arghint').textContent,
    editing: document.getElementById('editor').classList.contains('editing') })`);
  await shot('formula-point-mode.png');
  await type(')'); await key('Return');
  await until(() => val('G14') === 21, 3000);
  check('autocomplete', acList && acList[0] === 'SUM' && afterTab === '=SUM(', JSON.stringify({ acList, afterTab }));
  check('point-mode', pointed.editing && pointed.text === '=SUM(E14:E19' && pointed.bar === pointed.text && pointed.rects === 1 && pointed.tokens.length === 1 &&
    pointed.tokens[0].startsWith('E14:E19:rgb(') && pointed.hint.startsWith('SUM('), JSON.stringify(pointed));
  check('formula-committed', input('G14') === '=SUM(E14:E19)' && val('G14') === 21, `${input('G14')} = ${val('G14')}`);

  // AutoSum under the column block; the status bar sums the selection
  await dragCells('E14', 'E19');
  const status = await until(async () => (await js("document.getElementById('status').dataset.sum")) === '21', 3000);
  const statusText = await js("document.getElementById('status').textContent");
  check('status-bar', status && /Sum: 21/.test(statusText) && /Count: 6/.test(statusText) && /Average: 3\.5/.test(statusText), statusText);
  await clickEl(wc, '#options .split[data-option=autoSum] .split-main');
  await until(() => input('E20') !== '', 3000);
  check('autosum', input('E20') === '=SUM(E14:E19)' && val('E20') === 21 && (await namebox()) === 'E20', `${input('E20')} ${await namebox()}`);

  // narrow window: the Home card wraps, nothing clipped
  const [w0, h0] = doc.win.getContentSize();
  doc.win.setContentSize(640, h0);
  await sleep(350);
  const narrow = await js(`(() => { const o = document.getElementById('options'); const r = o.getBoundingClientRect();
    const vis = e => e.getClientRects().length > 0 && !e.closest('.dk-more__pop');
    const out = [...o.querySelectorAll('button, input')].filter(vis).filter(e => { const b = e.getBoundingClientRect(); return b.right > r.right + 0.5 || b.left < r.left - 0.5 || b.bottom > r.bottom + 0.5; }).length;
    return { right: Math.round(r.right), w: window.innerWidth, out, rows: new Set([...o.querySelectorAll('.cluster')].filter(vis).map(c => Math.round(c.getBoundingClientRect().top))).size }; })()`);
  check('narrow-wraps', narrow.right <= narrow.w && narrow.out === 0 && narrow.rows >= 2, JSON.stringify(narrow));
  await shot('home-640.png');
  doc.win.setContentSize(w0, h0);
  await sleep(300);
  setSetting('quickBar', true);
  await clickEl(wc, '.gtab[data-group=view]');
  const report = results.join(' ');
  return {
    ok: !report.includes('FAIL'),
    report,
    verifySaved: ws => {
      const bad = [];
      for (const a of ['B14', 'C14', 'B15', 'C15']) {
        const c = ws.getCell(a);
        if (!(c.font && c.font.size === 16 && c.font.underline === true)) bad.push(a + ' font ' + JSON.stringify(c.font));
        if (!(c.alignment && c.alignment.horizontal === 'center' && c.alignment.wrapText === true)) bad.push(a + ' alignment ' + JSON.stringify(c.alignment));
        if (c.numFmt !== '#,##0.00 "€"') bad.push(a + ' numFmt ' + c.numFmt);
      }
      const sides = a => Object.keys(ws.getCell(a).border || {}).filter(k => ws.getCell(a).border[k] && ws.getCell(a).border[k].style).sort().join(',');
      if (sides('B14') !== 'left,top' || sides('C14') !== 'right,top' || sides('B15') !== 'bottom,left' || sides('C15') !== 'bottom,right') bad.push(`borders ${['B14', 'C14', 'B15', 'C15'].map(sides).join(' / ')}`);
      if (!ws.model.merges.includes('B17:C18')) bad.push('merge ' + ws.model.merges);
      if (ws.getCell('E19').value !== 6) bad.push('E19 ' + ws.getCell('E19').value);
      if (!ws.getCell('F17').value || ws.getCell('F17').value.formula !== 'E17*2') bad.push('F17 ' + JSON.stringify(ws.getCell('F17').value));
      if (!ws.getCell('G14').value || ws.getCell('G14').value.formula !== 'SUM(E14:E19)' || ws.getCell('G14').value.result !== 21) bad.push('G14 ' + JSON.stringify(ws.getCell('G14').value));
      if (!ws.getCell('E20').value || ws.getCell('E20').value.formula !== 'SUM(E14:E19)') bad.push('E20 ' + JSON.stringify(ws.getCell('E20').value));
      return { ok: !bad.length, report: bad.length ? 'FAIL ' + bad.join('; ') : 'B14:C15 size 16 + underline + centre + wrap + #,##0.00 "€" + outside borders, B17:C18 merged, E14:E19 1..6, F17 =E17*2, G14 =SUM(E14:E19) 21, E20 AutoSum ok' };
    },
  };
}

// Phase B features through the real UI (mouse / key events sent to this webContents only) on the sample's "Data"
// sheet (A1:C11: Value 1..10, Double =A2*2…, From Budget): sort both ways, filter, find + replace all, freeze top
// row + scroll + click, zoom 150 % + click, hide / unhide a column, wrap grows a row, export PDF, Save As CSV.
async function smokeData(doc) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const book = doc.book;
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const shotDir = process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async name => { if (shotDir) { await sleep(250); fs.writeFileSync(path.join(shotDir, name), (await wc.capturePage()).toPNG()); } };
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(50);
  };
  const type = async text => { for (const ch of text) await key(ch); };
  // centre of a cell on screen from the (scrolling or frozen) header cells
  const center = async a => {
    const m = /^([A-Z]+)(\d+)$/.exec(a);
    return js(`(() => { const h = [...document.querySelectorAll('.ch')].filter(e => e.textContent === ${JSON.stringify(m[1])}).map(e => e.getBoundingClientRect()).filter(b => b.width).pop();
      const r = [...document.querySelectorAll('.rh')].filter(e => e.textContent === ${JSON.stringify(m[2])}).map(e => e.getBoundingClientRect()).filter(b => b.height).pop();
      return h && r ? [Math.round(h.left + h.width / 2), Math.round(r.top + r.height / 2)] : null; })()`);
  };
  const clickAt = async (x, y, modifiers = []) => {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers });
    await sleep(150);
  };
  const clickCell = async (a, modifiers) => { const p = await center(a); if (!p) throw new Error('smoke: cell not on screen ' + a); await clickAt(p[0], p[1], modifiers); };
  const namebox = () => js("document.getElementById('namebox').value");
  // the texts drawn in a column, rows r0..r1 (hidden rows -> null)
  const shown = (col, r0, r1) => js(`(() => { const out = []; const h = [...document.querySelectorAll('#colhdr-inner .ch')].find(e => e.textContent === ${JSON.stringify(col)}).getBoundingClientRect();
    for (let r = ${r0}; r <= ${r1}; r++) { const rh = [...document.querySelectorAll('#rowhdr-inner .rh')].find(e => e.textContent === String(r));
      if (!rh) { out.push(null); continue; } const b = rh.getBoundingClientRect();
      const el = document.elementsFromPoint(h.left + h.width / 2, b.top + b.height / 2).find(e => e.classList.contains('c')); out.push(el ? el.textContent : ''); }
    return out; })()`);
  const sheetIdx = book.sheetNames().indexOf('Data');
  setSetting('quickBar', false); // keeps the floating bar off the cells the mouse aims at
  await js(`document.querySelectorAll('.tab')[${sheetIdx}].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
  await sleep(500);

  // ---- sort: Data group, by column A (Value) descending then ascending; formulas follow their rows
  await clickEl(wc, '.gtab[data-group=data]');
  check('data-group', (await js("[...document.querySelectorAll('#options button')].map(e => e.textContent.trim()).join('|')")) === 'Sort A→Z|Sort Z→A|Filter|Clear filter|Find');
  await shot('data-group.png');
  await clickCell('A4');
  await clickEl(wc, '#options [data-cmd=sortDesc]');
  await until(() => book.getValue(sheetIdx, 1, 0) === 10, 3000);
  await sleep(300);
  const desc = await shown('A', 1, 11), descB = await shown('B', 2, 4);
  check('sort-desc', desc.join() === 'Value,10,9,8,7,6,5,4,3,2,1' && descB.join() === '20,18,16' && book.getInput(sheetIdx, 1, 1) === '=A2*2', desc.join() + ' / ' + descB.join());
  await clickEl(wc, '#options [data-cmd=sortAsc]');
  await until(() => book.getValue(sheetIdx, 1, 0) === 1, 3000);
  await sleep(300);
  const asc = await shown('A', 1, 11);
  check('sort-asc', asc.join() === 'Value,1,2,3,4,5,6,7,8,9,10' && book.getInput(sheetIdx, 1, 2) === '=Budget!B6*2', asc.join());

  // ---- filter: dropdowns on the header row, untick "3", hidden row + active state, then clear
  await clickCell('A3');
  await clickEl(wc, '#options [data-cmd=filter]');
  await until(() => js("document.querySelectorAll('#cells .fbtn').length === 3"), 3000);
  check('filter-on', (await js("document.querySelectorAll('#cells .fbtn').length")) === 3 && (await js("document.querySelector('#options [data-cmd=filter]').getAttribute('aria-pressed')")) === 'true');
  await clickEl(wc, '#cells .fbtn[data-fcol="0"]');
  await until(() => js("!!document.querySelector('#filterpop .fp-list label')"), 3000);
  const items = await js("[...document.querySelectorAll('#filterpop .fp-list label')].map(e => e.textContent).join()");
  await js("[...document.querySelectorAll('#filterpop .fp-list label')].find(l => l.textContent === '3').querySelector('input').id = 'smk-cb3'");
  await shot('filter-dropdown.png');
  await clickEl(wc, '#smk-cb3');
  await clickEl(wc, '#filterpop [data-act=ok]');
  await until(() => js("!!document.querySelector('#cells .fbtn.on')"), 3000);
  await sleep(200);
  const rowsShown = await js("[...document.querySelectorAll('#rowhdr-inner .rh')].slice(0, 6).map(e => e.textContent).join()");
  const info1 = book.getSheetInfo(sheetIdx);
  check('filter-hides', items === '1,2,3,4,5,6,7,8,9,10' && rowsShown === '1,2,3,5,6,7' && info1.filter && info1.filter.hidden === 1 && info1.rowHeights[3] === 0 &&
    (await js("document.querySelector('#cells .fbtn[data-fcol=\"0\"]').classList.contains('on')")), `${items} / ${rowsShown} / ${JSON.stringify(info1.filter)}`);
  await clickEl(wc, '#options [data-cmd=clearFilter]');
  await until(() => book.getSheetInfo(sheetIdx).filter.hidden === 0, 3000);
  await sleep(200);
  check('filter-cleared', (await js("[...document.querySelectorAll('#rowhdr-inner .rh')].slice(0, 6).map(e => e.textContent).join()")) === '1,2,3,4,5,6' &&
    !(await js("!!document.querySelector('#cells .fbtn.on')")));
  await clickEl(wc, '#options [data-cmd=filter]'); // off again
  await until(() => !book.getSheetInfo(sheetIdx).filter, 3000);

  // ---- find + replace all (in formulas): "*2" -> "*3", one undo step
  wc.send('menu', 'replace');
  await until(() => js("!document.getElementById('findpanel').hidden"), 3000);
  await type('*2');
  await js("document.querySelector('#findpanel [data-opt=lookIn]').value = 'formulas'; document.querySelector('#findpanel [data-opt=lookIn]').dispatchEvent(new Event('change', { bubbles: true }))");
  // B2:B11 (=A2*2 …) and C2 (=Budget!B6*2)
  await until(() => js("/of 11|11 matches/.test(document.querySelector('#findpanel .fp-count').textContent)"), 3000);
  await key('Return');
  await sleep(250);
  const found = { nb: await namebox(), count: await js("document.querySelector('#findpanel .fp-count').textContent") };
  await clickEl(wc, '#findpanel [data-role=rep]');
  await type('*3');
  await shot('find-replace.png');
  const undo0 = book.undoStack.length;
  await clickEl(wc, '#findpanel [data-act=replaceAll]');
  await until(() => js("document.getElementById('findpanel').dataset.replaced === '11'"), 3000);
  const msg = await js("document.querySelector('#findpanel .fp-msg').textContent");
  check('replace-all', /^B\d+$/.test(found.nb) && / of 11$/.test(found.count) && msg === '11 cells replaced' && book.getInput(sheetIdx, 1, 2) === '=Budget!B6*3' && book.getInput(sheetIdx, 1, 1) === '=A2*3' && book.getValue(sheetIdx, 10, 1) === 30 &&
    book.undoStack.length === undo0 + 1, JSON.stringify({ found, msg, b2: book.getInput(sheetIdx, 1, 1) }));
  await key('Escape');
  await sleep(150);
  check('find-escape', (await js("document.getElementById('findpanel').hidden && document.activeElement === document.getElementById('editor')")));
  wc.send('menu', 'undo');
  await until(() => book.getInput(sheetIdx, 1, 1) === '=A2*2', 3000);
  check('replace-undo', book.getInput(sheetIdx, 10, 1) === '=A11*2' && book.getInput(sheetIdx, 1, 2) === '=Budget!B6*2');

  // ---- freeze top row (View group dropdown), scroll, row 1 stays, a click lands on the right cell
  await clickEl(wc, '.gtab[data-group=view]');
  await clickEl(wc, '#options [data-menu=freeze]');
  await clickEl(wc, '#menupop .mi[data-i="0"]');
  await until(() => book.getView(sheetIdx).freeze.rows === 1, 3000);
  await js("document.getElementById('scroller').scrollTop = 600");
  await sleep(400);
  const frozenTop = await js(`(() => { const s = document.getElementById('scroller').getBoundingClientRect(); const h = [...document.querySelectorAll('#colhdr-inner .ch')].find(e => e.textContent === 'A').getBoundingClientRect();
    const el = document.elementsFromPoint(h.left + h.width / 2, s.top + 8).find(e => e.classList.contains('c')); return { text: el ? el.textContent : null, hdr: (document.querySelector('#rowhdr-frz .rh') || {}).textContent }; })()`);
  const firstScrolled = await js("+[...document.querySelectorAll('#rowhdr-inner .rh')].find(e => e.getBoundingClientRect().top >= document.getElementById('scroller').getBoundingClientRect().top + 20).textContent");
  const target = 'B' + (firstScrolled + 3);
  await clickCell(target);
  check('freeze-scroll-click', frozenTop.text === 'Value' && frozenTop.hdr === '1' && firstScrolled > 20 && (await namebox()) === target, JSON.stringify({ frozenTop, firstScrolled, nb: await namebox() }));
  await shot('frozen-scrolled.png');
  // clicking the frozen row selects row 1 even though the sheet is scrolled
  const fz = await js("(() => { const s = document.getElementById('scroller').getBoundingClientRect(); const h = [...document.querySelectorAll('#colhdr-inner .ch')].find(e => e.textContent === 'C').getBoundingClientRect(); return [Math.round(h.left + h.width / 2), Math.round(s.top + 8)]; })()");
  await clickAt(fz[0], fz[1]);
  check('freeze-click-frozen', (await namebox()) === 'C1' && (await js("document.getElementById('scroller').scrollTop")) > 0, await namebox());
  await js("document.getElementById('scroller').scrollTop = 0");
  await sleep(200);

  // ---- zoom 150 % (status bar +), click lands on the intended cell, back to 100 %
  for (let i = 0; i < 3; i++) await clickEl(wc, '#zoomctl [data-zoom=in]');
  await until(() => book.getView(sheetIdx).zoom === 150, 3000);
  await sleep(300);
  const zText = await js("document.getElementById('zoomval').textContent");
  await clickCell('C6');
  const zNb = await namebox();
  const rowPx = await js("Math.round([...document.querySelectorAll('#rowhdr-inner .rh')].find(e => e.textContent === '6').getBoundingClientRect().height)");
  check('zoom-150', zText === '150%' && zNb === 'C6' && rowPx === 30, JSON.stringify({ zText, zNb, rowPx }));
  await shot('zoom-150.png');
  await clickEl(wc, '#zoomval');
  await until(() => book.getView(sheetIdx).zoom === 100, 3000);

  // ---- hide column C, unhide by selecting B:D
  const hdrClick = async (col, modifiers = []) => {
    const p = await js(`(() => { const b = [...document.querySelectorAll('#colhdr-inner .ch')].find(e => e.textContent === ${JSON.stringify(col)}).getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    await clickAt(p[0], p[1], modifiers);
  };
  await hdrClick('C');
  await clickEl(wc, '#options [data-menu=hide]');
  await clickEl(wc, '#menupop .mi[data-i="1"]');
  await until(() => book.getSheetInfo(sheetIdx).colWidths[2] === 0, 3000);
  await sleep(200);
  const hidden = await js("[...document.querySelectorAll('#colhdr-inner .ch')].slice(0, 4).map(e => e.textContent + (e.classList.contains('gap') ? '*' : '')).join()");
  await hdrClick('B');
  await hdrClick('D', ['shift']);
  await clickEl(wc, '#options [data-menu=hide]');
  await clickEl(wc, '#menupop .mi[data-i="3"]');
  await until(() => book.getSheetInfo(sheetIdx).colWidths[2] !== 0, 3000);
  await sleep(200);
  check('hide-unhide-column', hidden === 'A,B,D*,E' && (await js("[...document.querySelectorAll('#colhdr-inner .ch')].slice(0, 4).map(e => e.textContent).join()")) === 'A,B,C,D', hidden);

  // ---- wrap text grows the row (no height set by hand)
  await clickCell('E5');
  await type('a long note that needs several lines');
  await key('Return');
  await clickCell('E5');
  const h0 = await js("Math.round([...document.querySelectorAll('#rowhdr-inner .rh')].find(e => e.textContent === '5').getBoundingClientRect().height)");
  await clickEl(wc, '.gtab[data-group=home]');
  await clickEl(wc, '#options [data-cmd=wrap]');
  await until(() => book.getSheetInfo(sheetIdx).rowHeights[4] > 20, 3000);
  await sleep(300);
  const h1 = await js("Math.round([...document.querySelectorAll('#rowhdr-inner .rh')].find(e => e.textContent === '5').getBoundingClientRect().height)");
  check('wrap-grows-row', h0 === 20 && h1 >= 60 && book.rowHeightIsAuto(sheetIdx, 4), `${h0} -> ${h1}`);

  // ---- export as PDF through the print panel (the save panel is skipped in the smoke run)
  const pdf = path.join(app.getPath('temp'), `tabele-smoke-${process.pid}.pdf`);
  doc.smokePdf = pdf;
  wc.send('menu', 'exportPdf');
  await until(() => js("!!document.querySelector('.dlg [data-role=pages]') && document.querySelector('.dlg').dataset.pages !== undefined"), 3000);
  await clickEl(wc, '.dlg input[name=orient][value=landscape]');
  await sleep(300);
  await shot('print-panel.png');
  const panelPages = await js("document.querySelector('.dlg').dataset.pages");
  await clickEl(wc, '.dlg [data-act=ok]');
  await until(() => fs.existsSync(pdf) && fs.statSync(pdf).size > 1000, 15000);
  await sleep(300);
  const pdfcheck = require('../core/pdfcheck');
  const buf = fs.existsSync(pdf) ? fs.readFileSync(pdf) : Buffer.alloc(0);
  const pages = pdfcheck.pageCount(buf);
  const texts = ['Value', 'Double', 'From Budget', book.getText(sheetIdx, 1, 2), 'Page 1 of 1'].map(w => [w, pdfcheck.hasText(buf, w)]);
  check('export-pdf', pages === 1 && +panelPages === 1 && texts.every(x => x[1]) && !pdfcheck.hasText(buf, 'Household'), JSON.stringify({ pages, panelPages, texts }));
  doc.smokePdf = null;
  const pdfReport = `pdf ${buf.length} bytes, ${pages} page(s), text ${texts.filter(x => x[1]).map(x => x[0]).join('/')}`;
  try { fs.unlinkSync(pdf); } catch (e) { /* ignore */ }

  // ---- Save As CSV (active sheet, comma for English, BOM); the document then stays on the CSV
  const csvFile = path.join(app.getPath('temp'), `tabele-smoke-${process.pid}.csv`);
  doc.smokeSaveAs = csvFile;
  wc.send('menu', 'saveAs');
  await until(() => fs.existsSync(csvFile), 5000);
  const raw = fs.existsSync(csvFile) ? fs.readFileSync(csvFile) : Buffer.alloc(0);
  const text = raw.toString('utf8');
  check('save-as-csv', raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf && text.slice(1).startsWith('Value,Double,From Budget,,\r\n1,2,' + book.getText(sheetIdx, 1, 2) + ',,\r\n') &&
    /\r\n4,8,,,a long note that needs several lines\r\n/.test(text) && book.filePath === csvFile && book.canSaveInPlace && doc.csvNoticeShown === true,
    JSON.stringify(text.slice(0, 80)));
  try { fs.unlinkSync(csvFile); } catch (e) { /* ignore */ }

  setSetting('quickBar', true);
  await clickEl(wc, '.gtab[data-group=view]');
  await js("document.querySelectorAll('.tab')[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))");
  await sleep(400);
  const report = results.join(' ') + ` (${pdfReport})`;
  return {
    ok: !report.includes('FAIL'),
    report,
    verifySaved: wb => {
      const ws = wb.getWorksheet('Data');
      const bad = [];
      if (!ws) return { ok: false, report: 'FAIL no Data sheet' };
      const v = ws.views && ws.views[0];
      if (!(v && v.state === 'frozen' && v.ySplit === 1)) bad.push('views ' + JSON.stringify(ws.views));
      if (ws.autoFilter) bad.push('autoFilter ' + ws.autoFilter);
      if (ws.getColumn(3).hidden) bad.push('C hidden');
      if (!(ws.getRow(5).height > 15)) bad.push('row 5 height ' + ws.getRow(5).height);
      if (!(ws.getCell('E5').alignment && ws.getCell('E5').alignment.wrapText)) bad.push('E5 wrap');
      if (!ws.getCell('B11').value || ws.getCell('B11').value.formula !== 'A11*2') bad.push('B11 ' + JSON.stringify(ws.getCell('B11').value));
      if (ws.getCell('A2').value !== 1 || ws.getCell('A11').value !== 10) bad.push('order');
      return { ok: !bad.length, report: bad.length ? 'FAIL ' + bad.join('; ') : 'Data: frozen top row, no filter, C visible, row 5 grown + wrapped, formulas =A*2, sorted 1..10 ok' };
    },
  };
}

// The primary menu per tab: the strip's height follows the selected tab (one to three rows), but the File button and
// the tabs never move, the strip's top never moves, groups never split across rows, no fourth
// row, separators only between groups on a row, the sheet (formula bar, grid) starts right below the strip and the grid
// is drawn to its bottom after every switch, and nothing changes from frame to frame within a tab. The quick bar keeps
// its place over the selection when a switch moves the grid. Screenshots (TABELE_TOOLBAR_SHOTS or
// TABELE_SMOKE_SCREENSHOT_DIR): <w>-home.png, <w>-help.png, <w>-filemenu.png at 1200 / 830 / 620 px (+ 830-filemenu-dark.png).
async function smokeChromeRows(doc) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const shotDir = process.env.TABELE_TOOLBAR_SHOTS || process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async name => { if (shotDir) { await sleep(200); fs.writeFileSync(path.join(shotDir, name), (await wc.capturePage()).toPNG()); } };
  const [w0, h0] = doc.win.getContentSize();
  const GROUPS = ['home', 'data', 'view', 'design', 'help'];
  const STATE = `(() => {
    const R = el => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v)); };
    const o = document.getElementById('options');
    const shown = e => e.getClientRects().length > 0;
    const clusters = [...o.querySelectorAll(':scope > .dk-cluster')].filter(shown);
    const ctl = [...o.querySelectorAll('button, input')].filter(shown).filter(e => o.contains(e) && !e.closest('.dk-more__pop'));
    // rows by the controls' tops; a group is on one row when all its controls share a top
    // (controls of one row differ in height, 30 vs 34 px, so their tops differ by a few px: a new row starts 12 px lower)
    const tops = []; for (const t of ctl.map(e => e.getBoundingClientRect().top).sort((a, b) => a - b)) if (!tops.length || t > tops[tops.length - 1] + 12) tops.push(t);
    const rowOf = e => { const t = e.getBoundingClientRect().top; let k = 0; while (k + 1 < tops.length && t > tops[k + 1] - 0.5) k++; return k; };
    const split = clusters.filter(k => new Set([...k.querySelectorAll('button, input')].filter(shown).map(rowOf)).size > 1).length;
    const rowW = tops.map((_, k) => { const rs = ctl.filter(e => rowOf(e) === k).map(e => e.getBoundingClientRect()); return Math.round(Math.max(...rs.map(r => r.right)) - Math.min(...rs.map(r => r.left))); });
    const sepOk = clusters.every(k => {
      const n = k.nextElementSibling; const a = getComputedStyle(k, '::after');
      const visible = a.content !== 'none' && a.content !== 'normal' && a.display !== 'none' && a.backgroundColor !== 'rgba(0, 0, 0, 0)';
      if (!n || !shown(n) || n.classList.contains('dk-more')) return !visible;
      const sameRow = n.getBoundingClientRect().left > k.getBoundingClientRect().left;
      return sameRow === visible;
    });
    const rh = [...document.querySelectorAll('#rowhdr .rh')].map(e => e.getBoundingClientRect().bottom);
    const sc = document.getElementById('scroller').getBoundingClientRect();
    return { file: R(document.getElementById('filebtn')), tabs: R(document.getElementById('grouptabs')), quick: !!document.querySelector('#quick, .dk-quick, [data-dk-quick]'),
      strip: R(o), sheet: R(document.getElementById('sheet')), fbar: R(document.getElementById('fbar')), rows: tops.length, dataRows: +o.dataset.rows || 0,
      more: !!o.querySelector('.dk-more'), split, rowW, sepOk, gridFilled: rh.length > 0 && Math.max(...rh) >= sc.bottom - 2 - 17,
      tabsOverflow: document.getElementById('grouptabs').scrollWidth > document.getElementById('grouptabs').clientWidth };
  })()`;
  // the strip's height must hold still within a tab: sampled over 20 frames (no frames within 5 s: FAIL, not a hang)
  const stable = () => js(`new Promise(res => { const seen = new Set(); let n = 0; setTimeout(() => res(false), 5000);
    const tick = () => { seen.add(Math.round(document.getElementById('options').getBoundingClientRect().height) + '/' + document.getElementById('options').style.paddingRight); if (++n < 20) requestAnimationFrame(tick); else res(seen.size === 1); };
    requestAnimationFrame(tick); })`);
  const summary = [];
  for (const w of [1200, 830, 620]) {
    doc.win.setContentSize(w, h0);
    await sleep(500);
    const seen = {};
    for (const g of GROUPS) {
      await js(`document.querySelector('.gtab[data-group=${g}]').click()`);
      await sleep(250);
      const s = await js(STATE);
      s.stable = await stable();
      seen[g] = s;
      if (g === 'home' || g === 'help') await shot(`${w}-${g}.png`);
    }
    const all = Object.values(seen);
    const ref = seen.home;
    const tabRow = s => JSON.stringify([s.file, s.tabs]);
    check(`${w}-tab-row-still`, all.every(s => tabRow(s) === tabRow(ref)), JSON.stringify(all.map(tabRow)));
    check(`${w}-strip-top-still`, all.every(s => s.strip[1] === ref.strip[1] && s.strip[0] === ref.strip[0] && s.strip[2] === ref.strip[2]), JSON.stringify(all.map(s => s.strip)));
    check(`${w}-rows`, all.every(s => s.rows >= 1 && s.rows <= 3 && s.dataRows === s.rows && !s.split && s.sepOk && s.stable),
      JSON.stringify(Object.entries(seen).map(([g, s]) => [g, s.rows, s.dataRows, s.split, s.sepOk, s.stable])));
    // balanced rows: no row is a stray remnant next to the others
    check(`${w}-balanced`, all.every(s => s.rows === 1 || Math.min(...s.rowW) >= 0.25 * Math.max(...s.rowW)), JSON.stringify(all.map(s => s.rowW)));
    const gap = ref.sheet[1] - ref.strip[3];
    check(`${w}-sheet-follows`, all.every(s => s.sheet[1] - s.strip[3] === gap && s.fbar[1] === s.sheet[1] && s.gridFilled), JSON.stringify(all.map(s => [s.strip[3], s.sheet[1], s.fbar[1], s.gridFilled])));
    check(`${w}-no-overlap`, ref.file[2] <= ref.tabs[0] && ref.tabs[2] <= w && !ref.quick, JSON.stringify([ref.file, ref.tabs, ref.quick]));
    summary.push(`${w}px rows ${GROUPS.map(g => g + ' ' + seen[g].rows).join(', ')}`);
    // the File menu open over the Home tab
    await js("document.querySelector('.gtab[data-group=home]').click()");
    await clickEl(wc, '#filebtn');
    const m = await js(`(() => { const m = document.querySelector('.dk-menu'); if (!m) return null; const b = m.getBoundingClientRect();
      return { l: b.left, r: b.right, b: b.bottom, sh: m.scrollHeight, ch: m.clientHeight, vw: innerWidth, vh: innerHeight }; })()`);
    check(`${w}-file-menu-in-window`, m && m.l >= 0 && m.r <= m.vw && m.b <= m.vh, JSON.stringify(m));
    await shot(`${w}-filemenu.png`);
    if (w === 830) {
      await js("document.documentElement.dataset.theme = 'dark'");
      await shot('830-filemenu-dark.png');
      await js("delete document.documentElement.dataset.theme");
    }
    await pressKey(wc, 'Escape');
  }
  // the quick bar over a selection keeps its place when a tab switch moves the grid (830 px: Home has more rows than Help)
  doc.win.setContentSize(830, h0);
  await sleep(400);
  await js("document.querySelector('.gtab[data-group=help]').click()");
  await sleep(250);
  const cell = () => js(`(() => { const h = [...document.querySelectorAll('.ch')].find(e => e.textContent === 'C').getBoundingClientRect();
    const r = [...document.querySelectorAll('.rh')].find(e => e.textContent === '12').getBoundingClientRect();
    const q = document.getElementById('quickbar'), b = q.getBoundingClientRect();
    return { cx: Math.round(h.left + h.width / 2), cy: Math.round(r.top + r.height / 2), top: r.top, shown: !q.hidden, qTop: b.top, qBottom: b.bottom }; })()`);
  let c = await cell();
  wc.sendInputEvent({ type: 'mouseMove', x: c.cx, y: c.cy });
  wc.sendInputEvent({ type: 'mouseDown', x: c.cx, y: c.cy, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x: c.cx, y: c.cy, button: 'left', clickCount: 1 });
  await until(async () => (await cell()).shown, 2000);
  const before = await cell();
  await js("document.querySelector('.gtab[data-group=home]').click()");
  await sleep(400);
  const after = await cell();
  check('quickbar-follows-grid', before.shown && after.shown && after.top !== before.top && Math.abs((after.top - after.qBottom) - (before.top - before.qBottom)) <= 1,
    JSON.stringify({ before, after }));
  await js("document.querySelector('.gtab[data-group=home]').click()");
  doc.win.setContentSize(w0, h0);
  await sleep(300);
  await clickEl(wc, '.gtab[data-group=view]');
  const report = results.join(' ') + ` (${summary.join('; ')})`;
  return { ok: !report.includes('FAIL'), report };
}

// Styled tooltips (renderer #tip): hover an element with a real mouse move to this webContents only.
async function tipText(wc) {
  return wc.executeJavaScript(`(() => { const t = document.getElementById('tip'); return t.hidden ? null : [...t.children].map(e => e.textContent).join(' '); })()`);
}
async function moveAway(wc) {
  wc.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 }); // window corner (chrome padding): no tooltip there
  await sleep(60);
}
async function hoverTip(wc, selector) {
  await moveAway(wc);
  const p = await wc.executeJavaScript(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
  wc.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
  await sleep(150);
  const early = (await tipText(wc)) !== null;
  await until(async () => (await tipText(wc)) !== null, 2000);
  return { early, text: await tipText(wc) };
}

// Window chrome: the tab row (filled File button, tabs; no quick-access icons) above the
// menu strip, no old file panel; the File menu (shared filemenu.js) by mouse and keyboard: ARIA, items with icons and
// shortcuts in three groups, arrows / Home / End, Escape returns focus to the File button, Enter / Space / ArrowDown
// open it, a click outside closes it, an item runs its command (Settings… opens the Settings window, inactive).
async function smokeChrome(doc) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const [w0, h0] = doc.win.getContentSize();
  const row = () => js(`(() => { const R = id => { const b = document.getElementById(id).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
    const f = document.getElementById('filebtn'), cs = getComputedStyle(f), accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const probe = document.createElement('div'); probe.style.color = accent; document.body.appendChild(probe); const accentRgb = getComputedStyle(probe).color; probe.remove();
    return { w: innerWidth, file: R('filebtn'), tabs: R('grouptabs'), strip: R('options'), sheet: R('sheet'), oldPanel: !!document.getElementById('toolbar'),
      label: f.textContent.trim(), filled: cs.backgroundColor === accentRgb, popup: f.getAttribute('aria-haspopup'), expanded: f.getAttribute('aria-expanded'),
      quick: !!document.querySelector('#quick, .dk-quick, [data-dk-quick]') }; })()`);
  await moveAway(wc); // not hovering the File button (its hover colour differs)
  for (const w of [1200, 830, 620, 560]) {
    doc.win.setContentSize(w, h0);
    await sleep(350);
    const r = await row();
    check(`${w}-tab-row`, !r.oldPanel && !r.quick && r.file.r <= r.tabs.l && r.tabs.r <= r.w && Math.abs(r.file.b - r.tabs.b) <= 3 && r.strip.t >= r.tabs.b - 1 && r.strip.t <= r.tabs.b + 1 && r.sheet.t > r.strip.b, JSON.stringify(r));
    if (w === 1200) check('file-button', r.label === 'File' && r.filled && r.popup === 'menu' && r.expanded === 'false', JSON.stringify(r));
  }
  doc.win.setContentSize(1200, h0);
  await sleep(300);
  const menu = () => js(`(() => { const m = document.querySelector('.dk-menu'); const a = document.activeElement;
    return { open: !!m, role: m && m.getAttribute('role'), expanded: document.getElementById('filebtn').getAttribute('aria-expanded'),
      items: m ? [...m.querySelectorAll('[role=menuitem]')].map(e => e.dataset.id).join() : '',
      labels: m ? [...m.querySelectorAll('.dk-menu__label')].map(e => e.textContent).join('|') : '',
      kbd: m ? [...m.querySelectorAll('.dk-menu__item')].map(e => (e.querySelector('kbd') || {}).textContent || '').join('|') : '',
      icons: m ? m.querySelectorAll('.dk-menu__icon svg').length : 0, seps: m ? m.querySelectorAll('.dk-menu__sep').length : 0,
      focus: a === document.getElementById('filebtn') ? 'button' : a && a.classList.contains('dk-menu__item') ? a.dataset.id : a === m ? 'menu' : a && (a.id || a.tagName) }; })()`);
  // mouse
  await clickEl(wc, '#filebtn');
  const m1 = await menu();
  check('menu-opens-on-click', m1.open && m1.role === 'menu' && m1.expanded === 'true' && m1.focus === 'menu' &&
    m1.items === 'new,open,save,saveAs,print,exportPdf,settings' && m1.labels === 'New|Open…|Save|Save As…|Print…|Export as PDF…|Settings…' &&
    m1.kbd === '⌘N|⌘O|⌘S|⇧⌘S|⌘P|⇧⌘E|⌘,' && m1.icons === 7 && m1.seps === 2, JSON.stringify(m1));
  const seq = [];
  for (const k of ['Down', 'Down', 'End', 'Home', 'Up']) { await pressKey(wc, k); seq.push((await menu()).focus); }
  check('menu-arrows', seq.join() === 'new,open,settings,new,settings', seq.join());
  await pressKey(wc, 'Escape');
  const m2 = await menu();
  check('menu-escape', !m2.open && m2.expanded === 'false' && m2.focus === 'button', JSON.stringify(m2));
  // keyboard on the focused File button
  const opened = [];
  for (const k of ['Return', 'Space', 'Down']) {
    await pressKey(wc, k);
    const s = await menu();
    opened.push(`${k}:${s.open && s.focus === 'new' ? 'ok' : JSON.stringify(s)}`);
    await pressKey(wc, 'Escape');
  }
  check('menu-opens-by-key', opened.every(x => x.endsWith(':ok')), opened.join(' '));
  // a click outside closes it
  await clickEl(wc, '#filebtn');
  await clickEl(wc, '#status');
  check('menu-click-outside', !(await menu()).open);
  // an item runs its command: Settings… by keyboard, then by mouse (the Settings window opens without taking the focus)
  const settingsOpen = () => !!(settingsWin && !settingsWin.isDestroyed());
  if (settingsOpen()) settingsWin.close();
  await sleep(200);
  await js("document.getElementById('filebtn').focus()");
  await pressKey(wc, 'Return');
  await pressKey(wc, 'End');
  await pressKey(wc, 'Return');
  const byKey = await until(settingsOpen, 3000);
  const afterKey = await menu();
  if (settingsOpen()) settingsWin.close();
  await until(() => !settingsOpen(), 2000);
  await clickEl(wc, '#filebtn');
  await clickEl(wc, '.dk-menu [data-id=settings]');
  const byMouse = await until(settingsOpen, 3000);
  const afterMouse = await menu();
  const focused = BrowserWindow.getFocusedWindow();
  if (settingsOpen()) settingsWin.close();
  await until(() => !settingsOpen(), 2000);
  check('menu-activates', byKey && byMouse && !afterKey.open && !afterMouse.open && afterKey.focus === 'button' && (!focused || focused !== settingsWin),
    JSON.stringify({ byKey, byMouse, afterKey, afterMouse }));
  doc.win.setContentSize(w0, h0);
  await sleep(300);
  await js("document.getElementById('editor').focus()");
  const report = results.join(' ');
  return { ok: !report.includes('FAIL'), report };
}

// Quick options bar: placement above / flipped below, hidden while editing, Bold from the bar keeps grid
// focus, usage ranking (Copy moves earlier on the next selection change), Escape, and the setting.
async function smokeQuickbar(doc) {
  const wc = doc.win.webContents;
  const js = code => wc.executeJavaScript(code);
  const book = doc.book;
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${name}:${cond ? 'ok' : 'FAIL' + (extra ? ' [' + extra + ']' : '')}`);
  const shotDir = process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async name => { if (shotDir) { await sleep(200); fs.writeFileSync(path.join(shotDir, name), (await doc.win.webContents.capturePage()).toPNG()); } };
  const cellBox = (col, row) => js(`(() => { const h = [...document.querySelectorAll('.ch')].find(e => e.textContent === ${JSON.stringify(col)}).getBoundingClientRect();
    const r = [...document.querySelectorAll('.rh')].find(e => e.textContent === ${JSON.stringify(String(row))}).getBoundingClientRect();
    return { l: h.left, r: h.right, t: r.top, b: r.bottom, cx: Math.round(h.left + h.width / 2), cy: Math.round(r.top + r.height / 2) }; })()`);
  const clickCell = async (col, row) => {
    const c = await cellBox(col, row);
    wc.sendInputEvent({ type: 'mouseMove', x: c.cx, y: c.cy });
    wc.sendInputEvent({ type: 'mouseDown', x: c.cx, y: c.cy, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: c.cx, y: c.cy, button: 'left', clickCount: 1 });
    await sleep(60);
    return c;
  };
  const bar = () => js(`(() => { const q = document.getElementById('quickbar'); const b = q.getBoundingClientRect();
    return { shown: !q.hidden, l: b.left, r: b.right, t: b.top, b: b.bottom, order: q.dataset.order || '', placement: q.dataset.placement,
      buttons: q.querySelectorAll('button').length }; })()`);
  const shown = async (timeout = 1500) => { await until(async () => (await bar()).shown, timeout); return bar(); };
  const typeKey = async ch => {
    wc.sendInputEvent({ type: 'keyDown', keyCode: ch });
    if (ch.length === 1) wc.sendInputEvent({ type: 'char', keyCode: ch });
    wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
    await sleep(60);
  };
  const focusOk = () => js("document.activeElement === document.getElementById('editor')");
  const editingNow = () => js("document.getElementById('editor').classList.contains('editing')");

  // above a cell in the middle of the sheet
  const c12 = await clickCell('C', 12);
  check('not-immediate', !(await bar()).shown);
  let q = await shown();
  const mid = (q.l + q.r) / 2;
  check('above', q.shown && q.placement === 'above' && Math.abs(q.b - (c12.t - 8)) <= 2 && Math.abs(mid - c12.cx) <= 2 && q.buttons === 8, JSON.stringify({ q, c12 }));
  // (the Design checks already applied colours, so this is not the empty-history order; see npm test for that)
  check('six-shown', q.order.split(',').length === 6, q.order);
  // tooltip on a bar button (and screenshot of the bar)
  const tipBold = await hoverTip(wc, '#quickbar [data-cmd=bold]');
  check('bar-tooltip', tipBold.text === 'Bold ⌘B', String(tipBold.text));
  await shot('quickbar.png');
  await moveAway(wc);
  // row 1: flips below
  const h1 = await clickCell('H', 1);
  q = await shown();
  check('flips-below', q.shown && q.placement === 'below' && Math.abs(q.t - (h1.b + 8)) <= 2, JSON.stringify({ q, h1 }));
  await shot('quickbar-row1.png');
  // typing starts an edit: hidden while editing, back after Enter
  await typeKey('q');
  const hiddenWhileEditing = (await editingNow()) && !(await bar()).shown;
  await sleep(400);
  check('hidden-while-editing', hiddenWhileEditing && !(await bar()).shown);
  await typeKey('Return');
  q = await shown();
  check('back-after-edit', q.shown && book.getInput(0, 0, 7) === 'q' && (await js("document.getElementById('namebox').value")) === 'H2', book.getInput(0, 0, 7));
  // Bold from the bar on H1: the grid keeps focus, typing afterwards edits the cell
  await clickCell('H', 1);
  await shown();
  await clickEl(wc, '#quickbar [data-cmd=bold]');
  await until(() => book.getCellMeta(0, 0, 7).bold === true, 2000);
  const boldOn = await until(() => js("!!document.querySelector('#quickbar [data-cmd=bold].on')"), 2000);
  check('bar-bold', book.getCellMeta(0, 0, 7).bold === true && boldOn && await focusOk());
  await typeKey('z');
  const typed = (await editingNow()) && (await js("document.getElementById('editor').value")) === 'z';
  await typeKey('Return');
  await until(() => book.getInput(0, 0, 7) === 'z', 2000);
  check('typing-after-bar-click', typed && book.getInput(0, 0, 7) === 'z' && book.getCellMeta(0, 0, 7).bold === true, book.getInput(0, 0, 7));
  // usage ranking: Copy (via the Edit menu command) several times -> earlier on the next selection change
  await clickCell('C', 12);
  q = await shown();
  const before = q.order.split(',');
  for (let i = 0; i < 4; i++) { wc.send('menu', 'copy'); await sleep(120); }
  const same = (await bar()).order === q.order;
  await clickCell('D', 12);
  q = await shown();
  const after = q.order.split(',');
  const idx = (list, k) => (list.includes(k) ? list.indexOf(k) : 99);
  check('copy-moves-earlier', same && idx(after, 'copy') < idx(before, 'copy'), `${before.join(',')} -> ${after.join(',')}`);
  await sleep(1300); // debounced write
  let stored = null;
  try { stored = JSON.parse(fs.readFileSync(settings.filePath(), 'utf8')).commandUsage; } catch (e) { /* missing */ }
  check('usage-persisted', stored && stored.copy >= 4, JSON.stringify(stored));
  // Escape hides it until the selection changes
  await typeKey('Escape');
  await sleep(400);
  const escHidden = !(await bar()).shown;
  await clickCell('E', 12);
  q = await shown();
  check('escape', escHidden && q.shown);
  // the bar's × (last button): hidden until the selection changes; selection, focus and edit state unchanged
  const lastIsClose = await js("(() => { const b = [...document.querySelectorAll('#quickbar button')].pop(); return b.hasAttribute('data-close') && b.getAttribute('aria-label') === 'Close'; })()");
  const selBefore = await js("document.getElementById('namebox').value");
  await clickEl(wc, '#quickbar [data-close]');
  await sleep(400);
  const closedHidden = !(await bar()).shown;
  const kept = (await js("document.getElementById('namebox').value")) === selBefore && (await focusOk()) && !(await editingNow());
  await clickCell('E', 13);
  q = await shown();
  check('close-button', lastIsClose && closedHidden && kept && q.shown, JSON.stringify({ lastIsClose, closedHidden, kept, selBefore }));
  // the setting (Settings checkbox / View menu) turns it off
  setSetting('quickBar', false);
  await until(async () => !(await bar()).shown, 1500);
  await clickCell('F', 12);
  await sleep(500);
  const offHidden = !(await bar()).shown;
  const menuItem = Menu.getApplicationMenu().getMenuItemById('quickBar');
  check('setting-off', offHidden && menuItem && menuItem.checked === false);
  setSetting('quickBar', true);
  q = await shown();
  check('setting-on', q.shown && Menu.getApplicationMenu().getMenuItemById('quickBar').checked === true);
  const report = results.join(' ') + ` (order ${before.join(',')} -> ${after.join(',')}; usage ${JSON.stringify(stored)})`;
  return { ok: !report.includes('FAIL'), report };
}

// Auto-fit all columns of the first sheet through the renderer (menu command) and compare widths.
async function smokeAutofit(doc) {
  const wc = doc.win.webContents;
  const ws = doc.book.sheets[0];
  const cols = ['A', 'B', 'C', 'D'];
  const width = i => ws.getColumn(i + 1).width;
  const before = cols.map((_, i) => width(i));
  await wc.executeJavaScript('delete document.documentElement.dataset.autofitMs');
  wc.send('menu', 'autofitAll');
  await until(async () => (await wc.executeJavaScript('document.documentElement.dataset.autofitMs || ""')) !== '', 5000);
  const ms = await wc.executeJavaScript('document.documentElement.dataset.autofitMs || "?"');
  const after = cols.map((_, i) => width(i));
  const headerPx = () => wc.executeJavaScript(`[...document.querySelectorAll('.ch')].slice(0, 4).map(e => Math.round(e.getBoundingClientRect().width))`);
  await until(async () => (await headerPx())[1] === Book.charsToPx(after[1]), 3000);
  const gridPx = await headerPx();
  // A holds a wrapped 80-character note (capped at ~60 chars) -> wider; B ("1,300.00") and D (dates) -> narrower
  const ok = after[0] > before[0] + 10 && after[1] < before[1] - 2 && after[3] < before[3] - 2 && doc.book.dirty &&
    gridPx[1] === Book.charsToPx(after[1]);
  const report = cols.map((c, i) => `${c} ${before[i]}->${after[i]}`).join(', ') + ` (grid px ${gridPx.join('/')})`;
  return { ok, ms, report, before, after, cols };
}

// Report form + opt-in diagnostics (shared support module) against a local stub server (DOKUMENTI_SERVER, never the
// real one): the form in en/bs through Help > Report a problem (inline validation, 503 -> open in browser, 429, draft
// kept, success with the issue link), the first-run prompt in en/bs and "Send diagnostics" (one batch to the stub);
// then Settings > Diagnostics in bs/en. Screenshots (<name>.png) go to TABELE_SUPPORT_SHOTS or TABELE_SMOKE_SCREENSHOT_DIR.
async function smokeSupport(doc, watchErrors) {
  const shotDir = process.env.TABELE_SUPPORT_SHOTS || process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async (webContents, name) => {
    if (!shotDir) return;
    fs.mkdirSync(shotDir, { recursive: true });
    fs.writeFileSync(path.join(shotDir, name + '.png'), (await webContents.capturePage()).toPNG());
  };
  const startLang = i18n.language();
  const sup = await require('./generated/support-smoke')(support, {
    viaMenu: () => Menu.getApplicationMenu().getMenuItemById('reportProblem').click(),
    setLanguage: async l => setSetting('language', l), parent: doc.win, shot,
  });
  let diag = null;
  try {
    diag = sup.ok ? await diagnosticsSettingsCheck({ shot, watchErrors }) : null;
  } catch (e) {
    diag = { ok: false, report: 'threw ' + (e && e.stack || e) };
  } finally {
    await sup.restore();
    if (support.client.enabled()) support.client.optOut();
    if (i18n.language() !== startLang) setSetting('language', startLang);
  }
  const ok = sup.ok && !!diag && diag.ok;
  return { ok, report: `support: ${sup.report}; diagnostics settings: ${diag ? diag.report : 'skipped'}` };
}

// In-app updater (shared update module) against a local update stub (DOKUMENTI_SERVER, never the real server): the
// update window in en/bs ("Version 9.9.9 is available", plain-text notes, Download… / Later / Skip This Version; no
// "Install and Restart" in an ad-hoc build), automatic prompt once per day, skip persisted, manual check of a skipped
// version, up to date, 503; then Settings > Updates in en/bs (switch off -> no request, Check Now). Screenshots
// (<name>.png) go to TABELE_UPDATE_SHOTS or TABELE_SMOKE_SCREENSHOT_DIR.
async function smokeUpdate(doc, watchErrors) {
  const shotDir = process.env.TABELE_UPDATE_SHOTS || process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async (webContents, name) => {
    if (!shotDir) return;
    fs.mkdirSync(shotDir, { recursive: true });
    fs.writeFileSync(path.join(shotDir, name + '.png'), (await webContents.capturePage()).toPNG());
  };
  const startLang = i18n.language();
  const upd = await require('./generated/update-smoke')(updater, { setLanguage: async l => setSetting('language', l), shot });
  let set = null;
  try {
    set = upd.ok ? await updateSettingsCheck({ shot, watchErrors, stub: upd.stub }) : null;
  } catch (e) {
    set = { ok: false, report: 'threw ' + (e && e.stack || e) };
  } finally {
    await upd.restore();
    if (i18n.language() !== startLang) setSetting('language', startLang);
  }
  return { ok: upd.ok && !!set && set.ok, report: `update: ${upd.report}; updates settings: ${set ? set.report : 'skipped'}` };
}

// Settings > Updates (shared block in the Settings window): heading, switch (on), installed version, in en and bs
// (screenshots settings-updates-<lang>); switching off is stored and stops automatic requests; Check Now opens the window.
async function updateSettingsCheck({ shot, watchErrors, stub }) {
  const fails = [];
  const notes = [];
  let sw = null;
  const js = code => sw.webContents.executeJavaScript(code);
  const open = async () => {
    sw = openSettings();
    watchErrors(sw.webContents, 'settings');
    await new Promise(r => (sw.webContents.isLoading() ? sw.webContents.once('did-finish-load', r) : r()));
  };
  const close = async () => {
    if (!sw || sw.isDestroyed()) return;
    const closed = new Promise(r => sw.once('closed', r));
    sw.close();
    await Promise.race([closed, sleep(2000)]);
  };
  const click = async sel => {
    const p = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect(); return [Math.round(b.left + Math.min(b.width / 2, 12)), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + sel);
    sw.webContents.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    sw.webContents.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    sw.webContents.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  const poll = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
  for (const lang of ['en', 'bs']) {
    setSetting('language', lang);
    await open();
    const ready = await poll(() => js(`(() => { const h = document.getElementById('dk-upd-heading'); return !!h && h.textContent === ${JSON.stringify(updater.t('settings.heading'))}; })()`));
    if (!ready) { fails.push('updates block not rendered ' + lang); await close(); continue; }
    const d = await js(`({ on: document.getElementById('dk-upd-switch').checked, version: document.getElementById('dk-upd-version').textContent,
      check: document.getElementById('dk-upd-check').textContent, label: document.querySelector('.dk-upd__switch span').textContent })`);
    if (!d.on || d.version !== updater.t('settings.version', { version: app.getVersion() }) || d.check !== updater.t('settings.check') || d.label !== updater.t('settings.switch')) fails.push(`${lang}: ${JSON.stringify(d)}`);
    if (!(await poll(() => js('document.documentElement.scrollHeight <= innerHeight + 1'), 30))) fails.push(`settings window does not fit (${lang})`);
    await sleep(200);
    await shot(sw.webContents, 'settings-updates-' + lang);
    notes.push(`${lang}: "${d.label}", "${d.version}", [${d.check}]`);
    await close();
  }
  await open();
  await poll(() => js("!!document.getElementById('dk-upd-switch')"));
  await click('#dk-upd-switch');
  const off = await poll(() => settings.get('updates').auto === false && js("!document.getElementById('dk-upd-switch').checked"));
  if (!off) fails.push('switch off not stored ' + JSON.stringify(settings.get('updates')));
  const n = stub.requests.length;
  const r = await updater.autoCheck();
  if (r.shown || stub.requests.length !== n) fails.push('automatic check while switched off ' + JSON.stringify(r));
  await click('#dk-upd-check');
  const w = await poll(async () => { const u = updater.windows.update; return u && !u.isDestroyed() && !u.webContents.isLoading() &&
    (await u.webContents.executeJavaScript("document.body.dataset.ready === '1' && document.getElementById('root').dataset.view")) === 'available' && u; });
  if (!w) fails.push('Check Now did not show the update window ' + JSON.stringify(updater.state()));
  else { w.close(); await poll(() => !updater.windows.update, 30); }
  if (stub.requests.length !== n + 1) fails.push(`Check Now: ${stub.requests.length - n} requests`);
  await click('#dk-upd-switch');
  if (!(await poll(() => settings.get('updates').auto === true))) fails.push('switch on again not stored');
  await close();
  notes.push('switched off -> stored, automatic check sends nothing; Check Now -> one request, window shows the update; switched on again');
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// Settings > Diagnostics (shared section in the Settings window) with diagnostics on: switch, the pending batch as JSON,
// the window grown to fit the open details, in Bosnian and English (screenshots settings-diagnostics-<lang>); then
// "Delete my diagnostics data" (stub: 200 -> new installId) and switching off (no installId, no queue file, inert).
async function diagnosticsSettingsCheck({ shot, watchErrors }) {
  const fails = [];
  const notes = [];
  let sw = null;
  const js = code => sw.webContents.executeJavaScript(code);
  const open = async () => {
    sw = openSettings();
    watchErrors(sw.webContents, 'settings');
    await new Promise(r => (sw.webContents.isLoading() ? sw.webContents.once('did-finish-load', r) : r()));
  };
  const close = async () => {
    if (!sw || sw.isDestroyed()) return;
    const closed = new Promise(r => sw.once('closed', r));
    sw.close();
    await Promise.race([closed, sleep(2000)]);
  };
  const click = async sel => {
    const p = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect(); return [Math.round(b.left + Math.min(b.width / 2, 12)), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + sel);
    sw.webContents.sendInputEvent({ type: 'mouseMove', x: p[0], y: p[1] });
    sw.webContents.sendInputEvent({ type: 'mouseDown', x: p[0], y: p[1], button: 'left', clickCount: 1 });
    sw.webContents.sendInputEvent({ type: 'mouseUp', x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  const poll = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
  const fits = () => js('document.documentElement.scrollHeight <= innerHeight + 1 && document.body.offsetHeight <= innerHeight + 1');
  for (const lang of ['bs', 'en']) {
    setSetting('language', lang);
    await open();
    const ready = await poll(() => js(`(() => { const h = document.getElementById('dk-diag-heading'); return !!h && h.textContent === ${JSON.stringify(support.t('diag.heading'))}; })()`));
    if (!ready) { fails.push('section not rendered ' + lang); await close(); continue; }
    const closedH = sw.getContentSize()[1];
    if (!(await poll(fits, 30))) fails.push(`window does not fit its content (${lang}, closed details)`);
    if (!(await js("!!document.getElementById('dk-diag-details').open"))) await click('#dk-diag-details summary');
    const pending = await poll(() => js("(() => { const t = document.getElementById('dk-diag-pending').textContent; return t.includes('\"schema\": 1') && t; })()"));
    let batch = null;
    try { batch = JSON.parse(pending); } catch (e) { fails.push('pending is not JSON ' + lang); }
    if (!(await js("document.getElementById('dk-diag-switch').checked"))) fails.push('switch off while diagnostics are on');
    if (batch && !(batch.app === 'tabele' && /^[0-9a-f-]{36}$/.test(batch.installId) && batch.events.some(e => e.kind === 'usage' && e.counts['smoke.pending']))) fails.push('pending batch ' + String(pending).slice(0, 200));
    const grown = await poll(async () => (await fits()) && sw.getContentSize()[1] > closedH && sw.getContentSize()[1], 30);
    if (!grown) fails.push(`window did not grow for the open details (${lang})`);
    await js("document.getElementById('dk-diag-pending').scrollTop = 0");
    await sleep(300);
    await shot(sw.webContents, 'settings-diagnostics-' + lang);
    notes.push(`${lang}: "${await js("document.getElementById('dk-diag-heading').textContent")}", pending ${batch ? batch.events.length : 0} events, window ${closedH}->${grown}px`);
    await close();
  }
  await open();
  await poll(() => js("!!document.getElementById('dk-diag-delete')"));
  const id1 = support.client.state().installId;
  await click('#dk-diag-delete');
  const status = await poll(() => js("(() => { const s = document.getElementById('dk-diag-status'); return s && s.textContent; })()"));
  const id2 = support.client.state().installId;
  if (status !== support.t('diag.deleted') || !id2 || id2 === id1) fails.push(`delete: "${status}" ${id1} -> ${id2}`);
  await click('#dk-diag-switch');
  const off = await poll(() => js("(() => { const s = document.getElementById('dk-diag-switch'); return s && !s.checked && document.getElementById('dk-diag-delete').disabled; })()"));
  const st = support.client.state();
  if (!off || st.enabled || st.installId || fs.existsSync(support.client.queueFile)) fails.push('switch off: ' + JSON.stringify(st));
  if (JSON.stringify(settings.get('diagnostics')) !== JSON.stringify(st)) fails.push('settings.json diagnostics ' + JSON.stringify(settings.get('diagnostics')));
  await sleep(200);
  await shot(sw.webContents, 'settings-diagnostics-off-en');
  support.track('file.save');
  support.client.persistNow();
  if (fs.existsSync(support.client.queueFile) || support.client.batches().length) fails.push('not inert after switching off');
  await close();
  notes.push(`delete -> "${status}" (new installId), switched off -> no installId, no queue file, inert`);
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok') };
}

// Switch the language through the real Settings window, check menu + renderer labels, switch back.
async function smokeLanguage(doc, watchErrors) {
  const wc = doc.win.webContents;
  const sw = openSettings();
  watchErrors(sw.webContents, 'settings');
  await new Promise(r => (sw.webContents.isLoading() ? sw.webContents.once('did-finish-load', r) : r()));
  await until(() => sw.webContents.executeJavaScript('!!document.querySelector("select[name=language]")'), 5000);
  const shotDir = process.env.TABELE_SMOKE_SCREENSHOT_DIR;
  const shot = async (w, name) => {
    if (!shotDir) return;
    await sleep(300);
    fs.writeFileSync(path.join(shotDir, name), (await w.webContents.capturePage()).toPNG());
  };
  const menuLabels = () => {
    const m = Menu.getApplicationMenu();
    const view = m.getMenuItemById('view');
    return {
      top: m.items.map(i => i.label),
      view: view ? view.submenu.items.filter(i => i.type !== 'separator').map(i => i.label) : [],
      format: ['textColor', 'fillColor', 'textColor:reset', 'fillColor:reset', 'fillColor:more'].map(id => (m.getMenuItemById(id) || {}).label),
      home: ['underline', 'strike', 'mergeCenter', 'borders', 'autoSum'].map(id => (m.getMenuItemById(id) || {}).label),
      settings: (m.getMenuItemById('settings') || {}).label,
    };
  };
  const uiLabels = () => wc.executeJavaScript(`({
    zoomInBtn: document.querySelector('#zoomctl [data-zoom=in]').getAttribute('aria-label'),
    fileBtn: document.getElementById('filebtn').textContent.trim(),
    group: [...document.querySelectorAll('#grouptabs .gtab')].map(e => e.textContent),
    options: [...document.querySelectorAll('#options button')].map(e => e.textContent.trim()),
    htmlLang: document.documentElement.lang,
  })`);
  const choose = async code => {
    await sw.webContents.executeJavaScript(`(() => { const s = document.querySelector('select[name=language]'); s.value = ${JSON.stringify(code)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(async () => (await uiLabels()).htmlLang === code, 5000);
    await sleep(100);
    const ui = await uiLabels();
    const menu = menuLabels();
    const settingsLabel = await sw.webContents.executeJavaScript(`document.querySelector('label[for=set-language]').textContent`);
    let stored = null;
    try { stored = JSON.parse(fs.readFileSync(settings.filePath(), 'utf8')).language; } catch (e) { /* missing */ }
    // the Home group's labels (tooltips / aria) in this language, then back to the View group
    // (a scripted click: the pointer stays where it is, over the toolbar tooltip checked below)
    await wc.executeJavaScript("document.querySelector('.gtab[data-group=home]').click()");
    const homeLabels = await wc.executeJavaScript(`['#fontsize', '#options [data-cmd=underline]', '#options [data-menu=numFmt]', '#options .split[data-option=autoSum] .split-main']
      .map(s => document.querySelector(s).getAttribute('aria-label')).join('|')`);
    await shot(doc.win, `main-${code}-home.png`);
    // the Data group (Podaci) in this language
    await wc.executeJavaScript("document.querySelector('.gtab[data-group=data]').click()");
    const dataLabels = await wc.executeJavaScript("[...document.querySelectorAll('#options button')].map(e => e.textContent.trim()).join('|')");
    await shot(doc.win, `main-${code}-data.png`);
    await wc.executeJavaScript("document.querySelector('.gtab[data-group=view]').click()");
    // the File menu's items in this language (opened and closed by script: the pointer stays put)
    const fileItems = await wc.executeJavaScript(`(() => { const b = document.getElementById('filebtn'); b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      const m = document.querySelector('.dk-menu'); const r = m ? [...m.querySelectorAll('.dk-menu__label')].map(e => e.textContent).join('|') + '#' + m.getAttribute('aria-label') : '';
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); return r + (document.querySelector('.dk-menu') ? ' (still open)' : ''); })()`);
    // native title bar: file name + edited state, translated
    return { ui, menu, settingsLabel, stored, title: sw.getTitle(), sheet1: newBook().sheetNames()[0], homeLabels, dataLabels, fileItems, docTitle: doc.win.getTitle() };
  };
  const startLang = i18n.language();
  // Design group with the background palette open (layout check), then back to the View group
  const shotPalette = async name => {
    if (!shotDir) return;
    await clickEl(wc, '.gtab[data-group=design]');
    await clickEl(wc, '.split[data-option=fillColor] .split-arrow');
    await shot(doc.win, name);
    await pressKey(wc, 'Escape');
    await clickEl(wc, '.gtab[data-group=view]');
  };
  const bs = await choose('bs');
  // styled tooltip: name + shortcut after the hover delay, and it follows a live language switch
  const tipBs = await hoverTip(wc, '#zoomctl [data-zoom=in]');
  await shot(doc.win, 'main-bs-tooltip.png');
  await shot(doc.win, 'main-bs.png');
  await shotPalette('main-bs-design.png');
  await shot(sw, 'settings-bs.png');
  if (shotDir) { // narrowest window: group strip, options and toolbar must still fit
    const [w0, h0] = doc.win.getSize();
    doc.win.setSize(560, 420);
    await shot(doc.win, 'main-bs-narrow.png');
    doc.win.setSize(w0, h0);
  }
  const bsOk = bs.ui.zoomInBtn === 'Uvećaj' && bs.ui.fileBtn === 'Datoteka' && bs.fileItems === 'Novo|Otvori…|Sačuvaj|Sačuvaj kao…|Štampaj…|Izvezi kao PDF…|Postavke…#Datoteka' && tipBs.early === false && tipBs.text === 'Uvećaj ⌘=' && bs.ui.group.join() === 'Početna,Podaci,Prikaz,Dizajn,Pomoć' &&
    bs.menu.format.join('|') === 'Boja teksta|Boja pozadine|Automatski|Bez boje|Više boja…' && bs.docTitle.includes('Izmijenjeno') &&
    bs.menu.home.join('|') === 'Podvučeno|Precrtano|Spoji i centriraj|Ivice|Automatski zbir' && bs.homeLabels === 'Veličina fonta|Podvučeno|Format broja|Automatski zbir' &&
    bs.ui.options.slice(0, 5).join('|') === 'Automatska širina odabranih kolona|Automatska širina svih kolona|Zamrzni okna|Sakrij|Visina reda' &&
    bs.dataLabels === 'Sortiraj A→Ž|Sortiraj Ž→A|Filter|Očisti filter|Pronađi' &&
    ['Datoteka', 'Uredi', 'Format', 'Podaci', 'Prikaz', 'Prozor'].every(l => bs.menu.top.includes(l)) &&
    bs.menu.view[0] === 'Automatska širina odabranih kolona' && bs.menu.view[1] === 'Automatska širina svih kolona' &&
    bs.menu.settings === 'Postavke…' && bs.settingsLabel === 'Jezik' && bs.stored === 'bs' && bs.title === 'Postavke' && bs.sheet1 === 'List1';
  // the tooltip is still under the pointer: switch back to English and read it again without moving
  await hoverTip(wc, '#zoomctl [data-zoom=in]');
  const en = await choose('en');
  const tipEnLive = await tipText(wc);
  await moveAway(wc);
  await shot(doc.win, 'main-en.png');
  await shotPalette('main-en-design.png');
  await shot(sw, 'settings-en.png');
  const enOk = en.ui.zoomInBtn === 'Zoom in' && en.ui.fileBtn === 'File' && en.fileItems === 'New|Open…|Save|Save As…|Print…|Export as PDF…|Settings…#File' && tipEnLive === 'Zoom in ⌘=' && en.ui.group.join() === 'Home,Data,View,Design,Help' &&
    en.menu.format.join('|') === 'Text Colour|Background Colour|Automatic|No fill|More colours…' && en.docTitle.includes('Edited') &&
    en.menu.home.join('|') === 'Underline|Strikethrough|Merge & centre|Borders|AutoSum' && en.homeLabels === 'Font size|Underline|Number format|AutoSum' &&
    en.ui.options.slice(0, 5).join('|') === 'Auto-fit selected columns|Auto-fit all columns|Freeze panes|Hide|Row height' &&
    en.dataLabels === 'Sort A→Z|Sort Z→A|Filter|Clear filter|Find' &&
    ['File', 'Edit', 'Format', 'Data', 'View', 'Window'].every(l => en.menu.top.includes(l)) &&
    en.menu.view[1] === 'Auto-fit All Columns' && en.menu.settings === 'Settings…' && en.settingsLabel === 'Language' &&
    en.stored === 'en' && en.title === 'Settings' && en.sheet1 === 'Sheet1';
  sw.close();
  const fmt = (code, r) => `${code}: zoom-in aria "${r.ui.zoomInBtn}", tooltip "${code === 'bs' ? tipBs.text : tipEnLive}", groups "${r.ui.group.join(' / ')}", format menu "${r.menu.format.join(' / ')}", options "${r.ui.options.join(' / ')}", ` +
    `menu [${r.menu.top.slice(1).join(', ')}], view menu "${r.menu.view.slice(0, 2).join(' / ')}", settings.json language=${r.stored}, new sheet "${r.sheet1}"`;
  return {
    ok: bsOk && enOk,
    report: `start=${startLang}; ${fmt('bs', bs)} ${bsOk ? 'ok' : 'FAIL'}; ${fmt('en', en)} ${enOk ? 'ok' : 'FAIL'}; settings file ${settings.filePath()}`,
  };
}

// Optional (TABELE_SMOKE_AUTOFIT_FILE=big.xlsx): time auto-fit of all columns on the file's last sheet.
async function smokeAutofitBig(file, watchErrors) {
  const doc = await openPath(file);
  if (!doc) return 'big: FAIL (could not open)';
  watchErrors(doc.win.webContents, 'big');
  await doc.ready;
  const wc = doc.win.webContents;
  const last = doc.book.sheets.length - 1;
  await wc.executeJavaScript(`(async () => {
    const tabs = document.querySelectorAll('.tab');
    tabs[tabs.length - 1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    await new Promise(r => setTimeout(r, 500));
    delete document.documentElement.dataset.autofitMs;
  })()`);
  const t0 = Date.now();
  wc.send('menu', 'autofitAll');
  await until(async () => (await wc.executeJavaScript('document.documentElement.dataset.autofitMs || ""')) !== '', 20000);
  const wall = Date.now() - t0;
  const ms = await wc.executeJavaScript('document.documentElement.dataset.autofitMs || "?"');
  const ws = doc.book.sheets[last];
  const rows = ws.rowCount;
  const widths = [1, 2, 3, 4].map(i => ws.getColumn(i).width);
  return `big: auto-fit all on "${ws.name}" (${rows} rows) took ${ms} ms in renderer, ${wall} ms wall; widths ${JSON.stringify(widths)} ${+ms < 1000 ? 'ok' : 'FAIL'}`;
}

// Drives the renderer with real input events (dev check, enabled with TABELE_SMOKE_INTERACTIVE=1).
async function interactiveChecks(doc) {
  const wc = doc.win.webContents;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const trace = [];
  const where = async label => trace.push(label + '@' + await wc.executeJavaScript("document.getElementById('namebox').value"));
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await wait(40);
  };
  const type = async text => { for (const ch of text) await key(ch); };
  const b = doc.book;
  const results = [];
  const dump = () => [10, 11, 12, 13].map(r => [0, 1, 2, 3, 4].map(c => b.getInput(0, r, c) || '.').join('|')).join(' / ');
  const check = (name, cond) => results.push(`${name}:${cond ? 'ok' : 'FAIL [' + dump() + ']'}`);
  // active cell is B4 after the scripted edit; go to B12
  for (let i = 0; i < 8; i++) await key('Down');
  await type('=B6+1');
  await key('Enter');
  await wait(300);
  check('formula-typed', b.getInput(0, 11, 1) === '=B6+1' && Math.abs(b.getValue(0, 11, 1) - 1841.49) < 1e-9);
  // now at B13: type text, Tab moves right
  await type('hello');
  await key('Tab');
  await type('12.5');
  await key('Enter');
  await wait(300);
  check('text+tab', b.getValue(0, 12, 1) === 'hello' && b.getValue(0, 12, 2) === 12.5);
  // copy B12 (formula) to D12 via menu commands
  await key('Up'); await key('Left'); // C14 -> C13 -> B13
  await key('Up'); // B12
  await where('beforecopy');
  wc.send('menu', 'copy'); await wait(200);
  await key('Right'); await key('Right'); // D12
  await where('beforepaste');
  wc.send('menu', 'paste'); await wait(300);
  await where('afterpaste');
  check('paste-translates', b.getInput(0, 11, 3) === '=D6+1');
  wc.send('menu', 'undo'); await wait(300);
  check('undo', b.getInput(0, 11, 3) === '');
  wc.send('menu', 'redo'); await wait(300);
  check('redo', b.getInput(0, 11, 3) === '=D6+1');
  // escape cancels an edit
  await type('zzz'); await key('Escape'); await wait(150);
  check('esc-cancels', b.getInput(0, 11, 3) === '=D6+1');
  // F2 edit appends
  await key('F2'); await wait(150); await type('*2'); await key('Enter'); await wait(300);
  check('f2-edit', b.getInput(0, 11, 3) === '=D6+1*2');
  // shift-select D12:E12 and delete
  await key('Up'); await key('Right', ['shift']);
  await key('Backspace'); await wait(300);
  check('delete-range', b.getInput(0, 11, 3) === '');
  // bold toggle on B13
  await key('Left'); await key('Left'); await key('Down');
  wc.send('menu', 'bold'); await wait(300);
  check('bold', b.getCellMeta(0, 12, 1).bold === true);
  // external-style paste: TSV text that did not come from Tabele
  await clipboard.writeText('x1\t2\n3\t=A15&"!"');
  for (let i = 0; i < 2; i++) await key('Down');
  await key('Left');
  await where('beforeTSV');
  wc.send('menu', 'paste'); await wait(300);
  check('tsv-paste', b.getValue(0, 14, 0) === 'x1' && b.getValue(0, 14, 1) === 2 && b.getValue(0, 15, 1) === 'x1!');
  // mouse: click, drag-select, double-click edit, column resize
  const js = code => wc.executeJavaScript(code);
  const mouse = async (type, x, y, extra = {}) => { wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra }); await wait(40); };
  const hdr = await js(`(() => { const out = {}; for (const el of document.querySelectorAll('.ch')) { const r = el.getBoundingClientRect(); out[el.textContent] = [r.left, r.right, r.top]; } const rows = {}; for (const el of document.querySelectorAll('.rh')) { const r = el.getBoundingClientRect(); rows[el.textContent] = [r.top, r.bottom]; } return { out, rows }; })()`);
  const cx = col => (hdr.out[col][0] + hdr.out[col][1]) / 2;
  const cy = row => (hdr.rows[row][0] + hdr.rows[row][1]) / 2;
  await mouse('mouseDown', cx('A'), cy('20')); await mouse('mouseUp', cx('A'), cy('20'));
  check('click', (await js("document.getElementById('namebox').value")) === 'A20');
  await mouse('mouseDown', cx('A'), cy('20')); await mouse('mouseMove', cx('B'), cy('21')); await mouse('mouseMove', cx('C'), cy('22')); await mouse('mouseUp', cx('C'), cy('22'));
  check('drag-select', (await js("document.getElementById('namebox').value")) === 'A20:C22');
  await mouse('mouseDown', cx('E'), cy('20'), { clickCount: 1 }); await mouse('mouseUp', cx('E'), cy('20'), { clickCount: 1 });
  await mouse('mouseDown', cx('E'), cy('20'), { clickCount: 2 }); await mouse('mouseUp', cx('E'), cy('20'), { clickCount: 2 });
  await wait(200);
  await type('dbl'); await key('Enter'); await wait(300);
  check('dblclick-edit', b.getValue(0, 19, 4) === 'dbl');
  const before = b.sheets[0].getColumn(2).width;
  const edge = hdr.out.B[1] - 1;
  const hy = hdr.out.B[2] + 8;
  await mouse('mouseMove', edge, hy); await mouse('mouseDown', edge, hy); await mouse('mouseMove', edge + 20, hy); await mouse('mouseMove', edge + 42, hy); await mouse('mouseUp', edge + 42, hy);
  await wait(300);
  const after = b.sheets[0].getColumn(2).width;
  check(`col-resize(${before}->${after})`, after > before + 4);
  // double-click on B's (moved) resize edge auto-fits it again
  const hdr2 = await js(`(() => { const r = [...document.querySelectorAll('.ch')].find(e => e.textContent === 'B').getBoundingClientRect(); return [r.right, r.top]; })()`);
  const ex = hdr2[0] - 1, ey = hdr2[1] + 8;
  await mouse('mouseMove', ex, ey);
  await mouse('mouseDown', ex, ey, { clickCount: 1 }); await mouse('mouseUp', ex, ey, { clickCount: 1 });
  await mouse('mouseDown', ex, ey, { clickCount: 2 }); await mouse('mouseUp', ex, ey, { clickCount: 2 });
  await wait(400);
  const refit = b.sheets[0].getColumn(2).width;
  check(`dblclick-edge-autofit(${after}->${refit})`, refit < after - 4);
  return results.join(' ') + ' TRACE ' + trace.join(' ');
}

// ------------------------------------------------------------------ lifecycle

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { settings.flush(); access.releaseAll(); });
// macOS keeps running without windows (Dock, menu bar); Windows/Linux quit with the last window
app.on('window-all-closed', () => { if (SMOKE || platform.quitWhenAllWindowsClosed(process.platform)) app.quit(); });
app.on('activate', () => { if (appReady && docs.size === 0) createWindow(newBook()); });

if (primary && SAVE_ALL && !SMOKE) {
  // nothing is running (we got the lock): nothing to save
  writeResult(argValue(process.argv, '--result'), { saved: [], open: [], errors: [] });
  app.exit(0);
} else if (primary) app.whenReady().then(async () => {
  let locales = [];
  try { locales = app.getPreferredSystemLanguages(); } catch (e) { /* older Electron */ }
  if (!locales.length) locales = [app.getLocale()];
  settings.load(app.getPath('userData'), { locales });
  i18n.setLanguage(settings.get('language'));
  registerIpc();
  buildMenu();
  appReady = true;
  const files = [...pendingOpen, ...argvFiles(process.argv)];
  pendingOpen = [];
  if (STORE_SHOTS) return require('./store-shots').runStoreShots({ openPath, setSetting, clickEl, sleep, until });
  if (SMOKE) return runSmoke(files);
  for (const f of files) await openPath(f);
  if (docs.size === 0) createWindow(newBook());
  // diagnostics: `start` event and send timer when opted in; otherwise, once, the opt-in prompt a few seconds later
  // the focused or first document window: the first-run prompt and an automatic update prompt open over it
  const docWindow = () => {
    const w = BrowserWindow.getFocusedWindow();
    const doc = (w && [...docs.values()].find(d => d.win === w)) || [...docs.values()][0];
    return doc ? doc.win : null;
  };
  support.afterLaunch(docWindow);
  // update checks: 20 s after launch, then every 6 h, unless switched off in Settings
  updater.afterLaunch(docWindow);
});
