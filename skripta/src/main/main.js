'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const i18n = require('../i18n');
const settings = require('./settings');
const { saveTarget } = require('./save-target');
const { saveDialogOptions, withExtension } = require('./save-dialog');
const recent = require('./recent');
const platform = require('./platform');
const { menuTemplate } = require('./menu');

const textfile = require('../shared/textfile');
const fountain = require('../shared/fountain');
const lifecycle = require('./lifecycle');
const saveError = require('./save-error');
const { writerFor } = require('./write-file');
const openFile = require('./open-file');
const ai = require('./ai');
const masFiles = require('./generated/mas-files');

const { t } = i18n;
app.setName('Skripta');
// Windows: the taskbar groups windows and the installer's shortcuts by this id (package.json bundleId)
// Not in a Microsoft Store copy: there Windows gives the app its identity from the package (an own id would split it
// from its Start-menu entry and taskbar pin).
if (process.platform === 'win32' && !require('./generated/update-core').isStoreCopy()) app.setAppUserModelId(require('../../package.json').bundleId);

const FOUNTAIN = ['fountain', 'spmd', 'txt']; // all read and written as Fountain
const FDX = ['fdx']; // Final Draft: imported, saved as .fountain unless the user keeps .fdx
const OPENABLE = [...FOUNTAIN, ...FDX];
// A Mac App Store copy: Electron's MAS build (process.mas), running in the App Sandbox. It may read and write a file
// outside its container only once the user picked it (Open / Save dialog) or opened it from the Finder, the Dock or by
// dropping it, and only that file, not its folder. So there: Save and Export as PDF write in place (writeOut, the
// finished bytes over the target, no temporary file next to it); the Open and Save dialogs ask for security-scoped
// bookmarks, kept for Open Recent (settings `bookmarks`) and held while the script is open (`access`, stopped when its
// window closes); no single-instance lock and no --save-all-and-quit (the installer's and updater's path; the store
// updates the app); untitled scripts are never saved without a dialog, and the Save dialog never starts in the
// container. The shared updater is off (update-core.js isStoreCopy); everything else behaves as in the direct-download
// app. ../dokumenti-ui/mas/mas-files.js has the rules.
const MAS = masFiles.isMas();
const access = masFiles.createAccess({ start: MAS ? bm => app.startAccessingSecurityScopedResource(bm) : null });
const writeOut = writerFor({ mas: MAS });
const STORE_SHOTS = process.argv.includes('--store-shots'); // the store screenshots (src/main/store-shots.js)
const SMOKE = process.argv.includes('--smoke-test') || STORE_SHOTS;
// `--save-all-and-quit [--result <json>]`: ask the running instance to save everything and quit.
// Not in a Mac App Store copy (no installer or updater there to send it).
const SAVE_ALL = !MAS && process.argv.includes('--save-all-and-quit');
// Smoke-harness host for the save-all test (see smoke.js runSaveAllHost); needs SKRIPTA_USER_DATA.
const QUIT_HOST = process.argv.includes('--smoke-quit-host'); // the all-or-nothing quit test (smoke.js runQuitHost)
const SMOKE_HOST = process.argv.includes('--smoke-saveall-host') || QUIT_HOST;
const TEST_MODE = SMOKE || SMOKE_HOST;
// The smoke test must never touch the user's real settings: give it a throwaway profile.
if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(process.env.SKRIPTA_TMP || os.tmpdir(), 'skripta-smoke-profile-')));
// Test isolation: a separate profile (and with it a separate single-instance lock) and Documents folder.
if (process.env.SKRIPTA_USER_DATA) app.setPath('userData', path.resolve(process.env.SKRIPTA_USER_DATA));
if (process.env.SKRIPTA_DOCUMENTS_DIR) app.setPath('documents', path.resolve(process.env.SKRIPTA_DOCUMENTS_DIR));
// --save-all-and-quit is the macOS installer's path (scripts/build.js --install): not available elsewhere.
if (SAVE_ALL && process.platform !== 'darwin') { console.error('--save-all-and-quit is only available on macOS'); process.exit(2); }
if (SMOKE_HOST && !process.env.SKRIPTA_USER_DATA) { console.error('--smoke-saveall-host / --smoke-quit-host need SKRIPTA_USER_DATA'); process.exit(2); }
// Test runs work in fully transparent windows that let clicks through: shown (inactive, so Chromium
// paints) but never over the user's work, never catching a click or taking focus (test input goes to their
// webContents directly). SKRIPTA_TEST_VISIBLE=1 shows them.
if (TEST_MODE && !process.env.SKRIPTA_TEST_VISIBLE) app.on('browser-window-created', (_e, w) => { try { w.setOpacity(0); w.setIgnoreMouseEvents(true); } catch (err) { /* ignore */ } });
const docs = new Map(); // webContents.id -> doc
let pendingOpen = [];
let appReady = false;
let quitConfirmed = false; // every dirty window resolved (or saved by save-all / the updater): windows may close
let resolvingQuit = false;
let untitledCounter = 0;
let secondary = false; // this process only forwarded its request to the running instance
// Report a problem / request a feature, and opt-in diagnostics (shared Dokumenti code, copied by scripts/sync-ui.js).
// Never reaches the network in test runs unless DOKUMENTI_SERVER points at a local stub. File events carry only
// action, format, ok, error class and a size bucket; usage ids are fixed strings (never names, paths or text).
const support = require('./generated/support-main')({
  app: 'skripta', pkg: require('../../package.json'), dataApp: 'skripta', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().diagnostics, set: d => settings.update({ diagnostics: d }) },
  // a page error while its document loads gets that file's structural fingerprint (never its name or content)
  docFile: wc => { const d = docs.get(wc.id); return (d && d.filePath) || null; },
  // the OFFERED report only (sent when the user presses Send report): settings as booleans and enums
  reportSettings: () => { const s = settings.load(); return { language: i18n.getLanguage(), spelling: s.spelling !== false }; },
});
// In-app updater (shared Dokumenti code, copied by scripts/sync-ui.js): "Check for Updates…", the update window, the
// Settings "Updates" block; installs by saving every script like --save-all-and-quit (saveAllDocs), then restarting.
const updater = require('./generated/update-main')({
  app: 'skripta', pkg: require('../../package.json'), dataApp: 'skripta', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().updates, set: u => settings.update({ updates: u }) },
  saveAll: () => saveAllDocs(),
  isDirty: () => anyDirty(), // re-checked right before the restart: edited again -> saved again, or no restart
  prepareQuit: () => { quitConfirmed = true; for (const d of docs.values()) d.forceClose = true; },
});
// About window + licence / third-party notices viewer (shared Dokumenti code, copied by scripts/sync-ui.js)
const about = require('./generated/about-main')({
  t: Object.assign((key, vars) => t(key, vars), { lang: () => i18n.getLanguage() }),
  pkg: require('../../package.json'), root: path.join(__dirname, '..', '..'), dataApp: 'skripta', smoke: TEST_MODE,
  report: support.aboutReport(),
});

// macOS may deliver files before 'ready' (Finder "Open With", `open -a`)
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (secondary) return;
  if (appReady) openFiles([file]);
  else pendingOpen.push(file);
});

function ext(file) {
  return path.extname(file).slice(1).toLowerCase();
}

// The scripts named on a command line (Windows: Explorer's "Open with" / a double-click passes the path; a second
// start forwards its argv to the running instance). src/main/platform.js does the parsing.
function argvFiles(argv, cwd = process.cwd()) {
  const p = process.platform === 'win32' ? path.win32 : path;
  const out = p.resolve(cwd, platform.argValue(argv, '--smoke-out') || '\0');
  return platform.argvFiles(argv, { cwd, isFile: f => fs.statSync(f).isFile(), platform: process.platform })
    .filter(f => OPENABLE.includes(ext(f)) && f !== out);
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// ------------------------------------------------------------------ single instance
// Normal second launches forward their files to the running instance; `--save-all-and-quit`
// forwards a save-all request and waits for the instance to write the result file.
// The --smoke-test run has its own temporary profile and takes no lock, so it never meets a user instance.
// A Mac App Store copy takes no lock (masFiles.useSingleInstanceLock): LaunchServices keeps one instance and hands it
// further files through open-file; inside the sandbox a lock that cannot be taken would quit every start.
const LOCKED = !SMOKE && masFiles.useSingleInstanceLock({ mas: MAS });
if (LOCKED) {
  const resultPath = SAVE_ALL ? path.resolve(argValue(process.argv, '--result') || path.join(os.tmpdir(), `skripta-save-all-${process.pid}.json`)) : null;
  if (SAVE_ALL) fs.rmSync(resultPath, { force: true });
  const primary = app.requestSingleInstanceLock(SAVE_ALL ? { saveAllAndQuit: true, result: resultPath } : {});
  if (!primary) {
    secondary = true;
    if (SAVE_ALL) waitForSaveAllResult(resultPath);
    else app.exit(0);
  } else if (SAVE_ALL) { // nothing running: nothing to save
    const empty = { saved: [], open: [], errors: [] };
    writeJsonAtomic(resultPath, empty);
    console.log(JSON.stringify(empty));
    app.exit(0);
  }
}

function waitForSaveAllResult(resultPath) {
  try { app.dock.hide(); } catch (e) { /* not fatal */ }
  const deadline = Date.now() + 120000;
  const poll = () => {
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* not there yet */ }
    if (result) {
      console.log(JSON.stringify(result));
      return app.exit(result.errors && result.errors.length ? 1 : 0);
    }
    if (Date.now() > deadline) {
      console.error('[skripta] no answer from the running instance within 120 s');
      return app.exit(3);
    }
    setTimeout(poll, 200);
  };
  poll();
}

app.on('second-instance', (_e, argv, cwd, data) => {
  if (data && data.saveAllAndQuit) { saveAllAndQuit(data.result); return; }
  const files = argvFiles(argv, cwd);
  if (!appReady) { pendingOpen.push(...files); return; }
  if (files.length) { openFiles(files); return; }
  const doc = [...docs.values()][0];
  if (doc) reveal(doc.win); else createWindow();
});

// ------------------------------------------------------------------ documents

const formatOf = file => (FDX.includes(ext(file)) ? 'fdx' : 'fountain');

// Reading and checking a script before it opens: src/main/open-file.js readScript, called only from openPath()
const loadFile = file => openFile.readScript(file);

function displayName(doc) {
  if (doc.filePath) return path.basename(doc.filePath);
  return doc.untitled === 1 ? t('doc.untitled') : t('doc.untitledN', { n: doc.untitled });
}

function updateTitle(doc) {
  if (doc.win.isDestroyed()) return;
  doc.win.setTitle(platform.windowTitle({ platform: process.platform, name: displayName(doc), dirty: doc.dirty, appName: 'Skripta', edited: t('doc.edited') }));
  if (process.platform === 'darwin') {
    doc.win.setDocumentEdited(doc.dirty); // the close-button dot and the proxy icon are macOS only
    doc.win.setRepresentedFilename(doc.filePath || '');
  }
}

// The window ground before the page paints: --surface-window from the shared Dokumenti tokens.
let groundColor = null;
function windowGround() {
  if (!groundColor) {
    try {
      const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'generated', 'tokens.css'), 'utf8');
      groundColor = (css.match(/--surface-window:\s*(#[0-9a-fA-F]{6})/) || [])[1];
    } catch (e) { /* fall through */ }
    groundColor = groundColor || '#cfd8e6';
  }
  return groundColor;
}

// Brings a document window forward. In a test run (smoke, save-all and quit hosts) it is only shown, never focused:
// the user works on this Mac while the tests run, and a test window must never take the keyboard or come to the front.
function reveal(win) {
  if (TEST_MODE) { win.showInactive(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(file = null, loaded = null) {
  const focused = BrowserWindow.getFocusedWindow();
  const opts = {
    width: 1240,
    height: 900,
    minWidth: 720,
    minHeight: 420,
    show: false,
    backgroundColor: windowGround(),
    title: 'Skripta',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      backgroundThrottling: !SMOKE,
    },
  };
  if (focused) {
    const [x, y] = focused.getPosition();
    opts.x = x + 24;
    opts.y = y + 24;
  }
  const win = new BrowserWindow(opts);
  const doc = {
    win,
    filePath: file,
    format: loaded ? loaded.format : 'fountain',
    canSaveInPlace: loaded ? loaded.canSaveInPlace : false,
    text: loaded ? loaded.text : null,
    style: loaded ? loaded.style : null, // the opened file's line endings and BOM, kept when saving the same format
    // a Final Draft import with no scene and no text: never saved over its source without the user choosing a file
    emptyImportOf: loaded && loaded.importedEmpty ? file : null,
    dirty: false,
    untitled: null,
    forceClose: false,
    fdxAsked: false,
    touched: false, // ever edited (stays true after undo or save): never replaced as the empty untitled window
    prompting: false, // the Save / Don't Save / Cancel prompt is open
    aiRequests: new Map(), // AI summary requests in flight: request id -> AbortController (aborted when the window closes)
  };
  if (!file) doc.untitled = ++untitledCounter;
  doc.ready = new Promise(resolve => { doc.resolveReady = resolve; });
  const id = win.webContents.id;
  docs.set(id, doc);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => (TEST_MODE ? win.showInactive() : win.show()));
  win.on('page-title-updated', e => e.preventDefault());
  win.webContents.on('context-menu', (_e, params) => onContextMenu(doc, params));
  win.on('close', e => onWindowClose(e, doc));
  // Mac App Store copy: the file's access ends with its window
  win.on('closed', () => { for (const c of doc.aiRequests.values()) c.abort(); docs.delete(id); access.release(doc); });
  updateTitle(doc);
  return doc;
}

// Save / Don't Save / Cancel for one window (the smoke and quit-host runs answer through doc.smokeCloseAnswer)
async function askSave(doc) {
  if (doc.smokeCloseAnswer != null) return doc.smokeCloseAnswer;
  const { response } = await dialog.showMessageBox(doc.win, {
    type: 'warning',
    buttons: [t('dialog.save'), t('dialog.dontSave'), t('dialog.cancel')],
    defaultId: lifecycle.SAVE,
    cancelId: lifecycle.CANCEL,
    message: t('dialog.savePrompt.message', { name: displayName(doc) }),
    detail: t('dialog.savePrompt.detail'),
  });
  return response;
}

// Saves through the page; true only when the file was written (a cancelled Save dialog or a failed write is false)
async function saveForClose(doc) {
  try { return (await doc.win.webContents.executeJavaScript('window.__skripta.save(false)')) === true && !doc.dirty; } catch (err) { return false; }
}

// Closing one window (close button, Ctrl/Cmd+W, replacing the empty untitled window): see lifecycle.js
async function onWindowClose(e, doc) {
  const step = lifecycle.onClose({ forceClose: doc.forceClose, dirty: doc.dirty, prompting: doc.prompting || resolvingQuit, smokeSkip: SMOKE && !doc.smokeClosePrompt });
  if (step === 'close') return;
  e.preventDefault();
  if (step === 'wait') return;
  doc.prompting = true;
  let decision = 'stay';
  try {
    const response = await askSave(doc);
    const saved = response === lifecycle.SAVE ? await saveForClose(doc) : false;
    decision = lifecycle.afterPrompt({ response, saved });
  } catch (err) {
    decision = 'stay';
  } finally {
    doc.prompting = false;
  }
  if (SMOKE || SMOKE_HOST) (doc.closeLog = doc.closeLog || []).push(decision);
  if (decision !== 'close' || doc.win.isDestroyed()) return;
  doc.forceClose = true;
  doc.win.close();
}

// Quit (menu, Cmd+Q, Alt+F4 on the last window's quit, logout): all or nothing (lifecycle.resolveQuit). The first
// before-quit is held; each dirty window is brought forward and asked in turn; only when all are resolved does the
// app quit for real. --save-all-and-quit and the updater have saved everything already and set quitConfirmed.
async function resolveQuitThenQuit() {
  resolvingQuit = true;
  let result;
  try {
    const list = [...docs.values()].filter(d => !d.win.isDestroyed());
    result = await lifecycle.resolveQuit(list, {
      isDirty: d => !d.win.isDestroyed() && d.dirty,
      ask: async d => {
        reveal(d.win);
        d.prompting = true;
        try { return await askSave(d); } finally { d.prompting = false; }
      },
      save: d => saveForClose(d),
    });
  } catch (e) {
    result = { quit: false };
  } finally {
    resolvingQuit = false;
  }
  if (SMOKE_HOST) console.log('QUIT RESOLVED ' + JSON.stringify({ quit: result.quit, saved: (result.saved || []).map(d => d.filePath), discarded: (result.discarded || []).map(d => d.filePath) }));
  if (!result.quit) return;
  quitConfirmed = true;
  for (const d of docs.values()) d.forceClose = true;
  app.quit();
}

// The empty untitled window that a file opened next to it replaces (lifecycle.canReuseUntitled)
async function freshUntitled() {
  for (const d of docs.values()) {
    if (d.filePath || d.dirty || d.touched || d.win.isDestroyed()) continue;
    let pristine = null;
    try { pristine = await withTimeout(d.win.webContents.executeJavaScript('window.__skripta ? window.__skripta.isPristine() : null'), 2000, 'pristine check'); } catch (e) { pristine = null; }
    if (lifecycle.canReuseUntitled({ filePath: d.filePath, dirty: d.dirty, touched: d.touched, pristine })) return d;
  }
  return null;
}

// Several files from one route (command line, second launch, open-file); a refused file opens no window, and the app
// still ends up with a usable window (an untitled script) when nothing else is open
async function openFiles(files) {
  for (const f of files) await openPath(f);
  if (docs.size === 0 && !SMOKE) createWindow();
}

// THE way a script file is opened, for every route (File ▸ Open, command line, second launch, macOS open-file / Dock,
// drag and drop, Open Recent): reads and checks it with open-file.js readScript (loadFile). A refused file shows the
// friendly message with its name only, opens no window, changes nothing on disk and is not added to Open Recent.
// bookmark: the Open dialog's security-scoped bookmark for this file (Mac App Store copies only). There the file's
// access (this bookmark, or the one Open Recent kept) starts before reading and is held by the script's window until it
// closes, so a later Save may write the file; a file from the Finder, the Dock or a drop needs none (granted until quit).
async function openPath(file, { bookmark = null } = {}) {
  file = path.resolve(file);
  for (const d of docs.values()) {
    if (d.filePath === file) {
      if (MAS && masFiles.isBookmark(bookmark)) noteRecent(file, bookmark);
      reveal(d.win);
      return d;
    }
  }
  const stop = MAS ? access.acquire(masFiles.isBookmark(bookmark) ? bookmark : (settings.load().bookmarks || {})[file]) : null;
  let loaded;
  try {
    loaded = loadFile(file);
    support.fileEvent({ action: 'open', format: formatOf(file), ok: true, size: Buffer.byteLength(loaded.text) });
  } catch (e) {
    support.fileEvent({ action: 'open', format: OPENABLE.includes(ext(file)) ? formatOf(file) : 'none', ok: false, error: e, size: fileSize(file), path: file, stage: e && e.diagStage, box: !TEST_MODE || SMOKE });
    console.error('[skripta] open failed:', e.message); // the raw error (with its path) only here
    if (stop) stop();
    // a refused or vanished file leaves Open Recent, said in the same message (no second dialog)
    const forgotten = forgetRecent(file);
    const detail = saveError.openErrorDetail(e, path.basename(file), t) + (forgotten ? '\n\n' + t('dialog.openError.removedFromRecent') : '');
    // (the smoke run shows it too, through its stubbed dialog)
    if (!TEST_MODE || SMOKE) await support.failureBox(null, { type: 'error', message: t('dialog.openFailed', { name: path.basename(file) }), detail });
    return null;
  }
  noteRecent(file, bookmark);
  console.log('[skripta] opened', file);
  const reuse = await freshUntitled();
  const doc = createWindow(file, loaded);
  access.hold(doc, stop);
  if (reuse) reuse.win.close(); // replace the empty untitled window
  return doc;
}

async function openDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('filter.scripts'), extensions: OPENABLE }, { name: t('filter.fountain'), extensions: FOUNTAIN }, { name: t('filter.fdx'), extensions: FDX }, { name: t('filter.all'), extensions: ['*'] }],
    securityScopedBookmarks: MAS, // Mac App Store copies: one bookmark per path (held while open, Open Recent after a restart)
  });
  if (!r.canceled) for (const [i, f] of r.filePaths.entries()) await openPath(f, { bookmark: (r.bookmarks || [])[i] || null });
}

const fileSize = (f) => { try { return fs.statSync(f).size; } catch (e) { return 0; } };

// The Save dialogs' Documents folder (untitled scripts): a Mac App Store copy's is inside its container, where the user
// would never find the file, so there save-dialog.js gets none and the dialog is given only the file name (it opens in
// the folder it last used)
const dialogDocumentsDir = () => (MAS ? '' : app.getPath('documents'));

// Called by the renderer with the script serialised both ways: { fountain, fdx }.
async function saveDoc(doc, payload, saveAs) {
  let bookmark = null; // the Save dialog's (Mac App Store copies)
  let target = !saveAs && doc.canSaveInPlace ? doc.filePath : null;
  if (SMOKE && doc.smokeTarget) target = doc.smokeTarget;
  if (doc.forcedTarget) target = doc.forcedTarget; // save-all: target chosen by saveTarget(), no dialog
  if (!target && !saveAs && doc.format === 'fdx' && doc.filePath && !doc.fdxAsked) {
    // a Final Draft file: save as Fountain (the native format) or keep .fdx
    doc.fdxAsked = true;
    const answer = doc.smokeFdxAnswer != null ? { response: doc.smokeFdxAnswer } : await dialog.showMessageBox(doc.win, {
      type: 'question',
      buttons: [t('dialog.fdx.fountain'), t('dialog.fdx.keep'), t('dialog.cancel')],
      defaultId: 0,
      cancelId: 2,
      message: t('dialog.fdx.message', { name: path.basename(doc.filePath) }),
      detail: t('dialog.fdx.detail'),
    });
    if (answer.response === 2) { doc.fdxAsked = false; return false; }
    if (answer.response === 1) { doc.canSaveInPlace = true; target = doc.filePath; }
  }
  // an empty Final Draft import is never written over its source without a file chosen in the Save dialog
  if (target && lifecycle.blocksEmptyImportOverwrite(doc, target)) {
    if (doc.forcedTarget) {
      target = saveTarget({ filePath: null }, { documentsDir: app.getPath('documents'), mas: MAS }); // save-all: a new file
      // a Mac App Store copy never saves a new file without the dialog: left unsaved, reported by save-all
      if (!target) { doc.silentError = t('dialog.saveError.generic', { name: path.basename(doc.filePath) }); return false; }
    } else target = null; // ask with the Save dialog
  }
  if (!target) {
    // name, folder, extension and filters: save-dialog.js (a kept Final Draft file proposes .fdx)
    const o = saveDialogOptions({ kind: 'script', doc, untitledName: displayName(doc), documentsDir: dialogDocumentsDir(), t });
    const r = await dialog.showSaveDialog(doc.win, {
      defaultPath: o.defaultPath, filters: o.filters,
      securityScopedBookmarks: MAS, // Mac App Store copies: held while open, Open Recent after a restart
    });
    if (r.canceled || !r.filePath) return false;
    target = withExtension(r.filePath, o.ext);
    // the dialog grants (and bookmarks) the path it returned; a name it did not end in is another file, not granted
    bookmark = target === r.filePath ? r.bookmark || null : null;
  }
  const format = formatOf(target);
  // the file keeps its own line endings and BOM when saved in its format; anything new is LF without a BOM
  const style = doc.style && doc.style.format === format ? doc.style : { eol: '\n', bom: false };
  const body = format === 'fdx' ? payload.fdx : fountain.applyFrame(payload.fountain, style.frame);
  const text = textfile.encode(body, style);
  try {
    writeOut(target, text); // in a Mac App Store copy in place (write-file.js writeInPlace), else atomically
    support.fileEvent({ action: 'save', format, ok: true, size: Buffer.byteLength(text) });
  } catch (e) {
    support.fileEvent({ action: 'save', format, ok: false, error: e, size: Buffer.byteLength(text), stage: 'write', window: doc.win, box: !doc.silent });
    // a Mac App Store copy without access to the file (e.g. one dropped on the window, if the sandbox granted it for
    // reading only): the Save dialog grants it, so ask there (once; the same file may be picked again)
    if (MAS && !saveAs && !doc.silent && !doc.forcedTarget && !(SMOKE && doc.smokeTarget) && (e.code === 'EPERM' || e.code === 'EACCES')) {
      console.error('[skripta] save failed, no access; asking with the Save dialog:', e.message);
      return saveDoc(doc, payload, true);
    }
    console.error('[skripta] save failed:', e.message); // the raw error (with its path) only here
    const detail = saveError.saveErrorDetail(e, path.basename(target), t);
    if (doc.silent) doc.silentError = detail;
    else await support.failureBox(doc.win, { type: 'error', message: t('dialog.saveFailed'), detail });
    return false;
  }
  if (!(SMOKE && doc.smokeTarget)) {
    doc.filePath = target;
    doc.format = format;
    doc.canSaveInPlace = true;
    doc.untitled = null;
    if (MAS && bookmark) access.replace(doc, access.acquire(bookmark)); // the new file's access, held from now on
    noteRecent(target, bookmark);
  }
  doc.savedTo = target;
  doc.dirty = false;
  updateTitle(doc);
  return true;
}

// ------------------------------------------------------------------ save all and quit

// Any unsaved changes now? Asks every page (lifecycle.anyDirty); for the updater's re-check before a restart
function anyDirty() {
  const live = [...docs.values()].filter(d => !d.win.isDestroyed());
  return lifecycle.anyDirty(live, {
    askPage: d => withTimeout(d.win.webContents.executeJavaScript('window.__skripta ? window.__skripta.isDirty() : null'), 5000, 'dirty check'),
    cached: d => d.dirty,
  });
}

const SAVE_TIMEOUT = Number(process.env.SKRIPTA_SAVE_TIMEOUT_MS) || 60000;
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_r, reject) => setTimeout(() => reject(new Error(what + ' timed out')), ms))]);
let savingAll = false;

// Saves every script with unsaved changes without any dialog (target from saveTarget(): Fountain in place, a Final
// Draft source or an untitled script to a new .fountain; a file keeps its line endings and BOM) and returns
// { saved: [{from, to}], open: [paths], errors: [] }. Never discards anything. Used by --save-all-and-quit and by the
// updater before it restarts. Serialising is synchronous in the page, so this also works while windows are hidden.
async function saveAllDocs() {
  const result = { saved: [], open: [], errors: [] };
  try {
    for (const doc of [...docs.values()]) {
      if (doc.win.isDestroyed()) continue;
      let dirty = doc.dirty;
      try { dirty = dirty || !!(await withTimeout(doc.win.webContents.executeJavaScript('window.__skripta && window.__skripta.isDirty()'), 5000, 'dirty check')); } catch (e) { /* keep main's flag */ }
      if (!dirty) continue;
      const from = doc.filePath || null;
      const label = from || displayName(doc);
      try {
        const to = saveTarget(doc, { documentsDir: app.getPath('documents'), mas: MAS });
        // a Mac App Store copy saves only in place without a dialog: the rest stays open and unsaved (an error keeps
        // the caller from quitting); closing the window then asks, with the Save dialog
        if (!to) throw Object.assign(new Error(t('dialog.saveError.generic', { name: path.basename(label) })), { friendly: true });
        doc.forcedTarget = to;
        doc.silent = true;
        doc.silentError = null;
        let ok;
        try {
          ok = await withTimeout(doc.win.webContents.executeJavaScript('window.__skripta.save(false)'), SAVE_TIMEOUT, 'save');
        } catch (e) {
          console.error('[skripta] save-all: save failed:', e.message);
          throw Object.assign(new Error(t('dialog.saveError.generic', { name: path.basename(label) })), { friendly: true });
        }
        if (!ok || doc.dirty) throw Object.assign(new Error(doc.silentError || t('dialog.saveError.generic', { name: path.basename(label) })), { friendly: true });
        result.saved.push({ from, to });
        console.log('[skripta] save-all: saved', label, '->', to);
      } catch (e) {
        // a friendly line with the file name only (shown by the updater; --save-all-and-quit writes it to its result)
        if (!e.friendly) console.error('[skripta] save-all:', e.message);
        result.errors.push(e.friendly ? e.message : saveError.saveErrorDetail(e, path.basename(label), t));
      } finally {
        doc.forcedTarget = null;
        doc.silent = false;
      }
    }
  } catch (e) {
    console.error('[skripta] save-all:', e && e.message);
    result.errors.push(t('dialog.saveFailed'));
  }
  result.open = [...docs.values()].filter(d => !d.win.isDestroyed() && d.filePath).map(d => d.filePath);
  return result;
}

// --save-all-and-quit: saveAllDocs(), writes the result to resultPath and quits. If anything fails it writes the
// errors and stays open.
async function saveAllAndQuit(resultPath) {
  if (savingAll) return;
  savingAll = true;
  const result = await saveAllDocs();
  try {
    if (resultPath) writeJsonAtomic(resultPath, result);
  } catch (e) {
    console.error('[skripta] save-all: could not write result', e.message);
    result.errors.push('result: ' + e.message);
  }
  if (result.errors.length) {
    console.error('[skripta] save-all: not quitting:', result.errors.join('; '));
    savingAll = false;
    return;
  }
  quitConfirmed = true;
  for (const d of docs.values()) d.forceClose = true;
  app.quit();
}

// The focused or first document window, or null: what the shared report window, first-run prompt and update window
// open over (support.afterLaunch / updater.afterLaunch)
function docWindow() {
  const d = focusedDoc() || [...docs.values()].find(x => !x.win.isDestroyed());
  return d && !d.win.isDestroyed() ? d.win : null;
}

function focusedDoc() {
  const win = BrowserWindow.getFocusedWindow();
  return win ? docs.get(win.webContents.id) : null;
}

// ------------------------------------------------------------------ open recent

// A Mac App Store copy lists only files it can open again after a restart: those with a bookmark from the Open or Save
// dialog (now or earlier); others go on the system's list only (the Dock menu, which keeps its own bookmarks).
function noteRecent(file, bookmark = null) {
  if (TEST_MODE && !process.env.SKRIPTA_TEST_RECENT) return;
  const cur = settings.load();
  const tmpDirs = [os.tmpdir(), app.getPath('temp')];
  if (MAS && !masFiles.isBookmark(bookmark) && !masFiles.isBookmark((cur.bookmarks || {})[path.resolve(file)])) {
    if (!TEST_MODE && !recent.isTempPath(file, tmpDirs)) app.addRecentDocument(file);
    return;
  }
  const next = recent.addRecent(cur.recent, file, { tmpDirs });
  const marks = MAS ? masFiles.remember(cur.bookmarks, path.resolve(file), bookmark, next) : null;
  if (JSON.stringify(next) === JSON.stringify(cur.recent) && (!MAS || JSON.stringify(marks) === JSON.stringify(cur.bookmarks))) return;
  settings.update(MAS ? { recent: next, bookmarks: marks } : { recent: next });
  if (!TEST_MODE) app.addRecentDocument(file);
  buildMenu();
}

// Removes a file from Open Recent; true when it was listed
function forgetRecent(file) {
  const list = settings.load().recent || [];
  const next = recent.removeRecent(list, file, { pathImpl: process.platform === 'win32' ? path.win32 : path });
  if (next.length === list.length) return false;
  settings.update({ recent: next }); // (its bookmark, in a Mac App Store copy, goes with it: settings-schema.js)
  buildMenu();
  return true;
}

function clearRecent() {
  settings.update(MAS ? { recent: [], bookmarks: {} } : { recent: [] });
  if (!TEST_MODE) app.clearRecentDocuments();
  buildMenu();
}

function recentSubmenu() {
  // a Mac App Store copy cannot even look at a file without its bookmark's access: it shows the entries it has a
  // bookmark for (masFiles.recentVisible); opening one starts that access (openPath), and a vanished file is removed
  const s = settings.load();
  const list = MAS ? masFiles.recentVisible(s.recent, s.bookmarks, { mas: true }) : recent.existingRecent(s.recent, f => fs.existsSync(f));
  const names = list.map(f => path.basename(f));
  const items = list.map((f, i) => ({
    label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${path.basename(path.dirname(f))}` : names[i],
    click: () => openPath(f),
  }));
  if (items.length) items.push({ type: 'separator' });
  items.push({ id: 'clearRecent', label: t('menu.file.clearRecent'), enabled: list.length > 0, click: clearRecent });
  return items;
}

// ------------------------------------------------------------------ print and PDF

const printJobs = new Map(); // webContents.id of a hidden print view -> job

// Draws the paginated script in a hidden window (print.js), then prints it with the system dialog or
// writes a PDF. job = { doc, paper, sceneNumbers (always true), what }.
async function printDocument(doc, job, kind, target) {
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 1200,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  const entry = { doc, job };
  const ready = new Promise((resolve, reject) => {
    entry.resolve = resolve;
    setTimeout(() => reject(new Error('the print view did not finish rendering')), 60000);
  });
  printJobs.set(win.webContents.id, entry);
  try {
    win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) console.error('[skripta] print view:', e.message); });
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { print: '1' } });
    const report = await ready;
    if (kind === 'pdf') {
      const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: 'none' }, generateDocumentOutline: false });
      try { writeOut(target, pdf); } catch (e) { support.fileEvent({ action: 'save', format: 'pdf', ok: false, error: e, size: pdf.length, stage: 'export.write', window: doc.win }); throw e; }
      // script PDF and treatment PDF alike; the renderer's usage ids (file.export-pdf, file.export-treatment-pdf) tell them apart
      support.fileEvent({ action: 'save', format: 'pdf', ok: true, size: pdf.length });
      return { ok: true, ...report, bytes: pdf.length, file: target };
    }
    const ok = await new Promise(resolve => win.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
      if (!success && reason && reason !== 'cancelled') {
        console.error('[skripta] print failed:', reason);
        support.fileFailure({ action: 'print', format: 'pdf', error: new Error('print failed: ' + String(reason).replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 40)), stage: 'print', window: doc.win });
      }
      resolve(success);
    }));
    return { ok, ...report };
  } finally {
    printJobs.delete(win.webContents.id);
    if (!win.isDestroyed()) win.destroy();
  }
}

async function exportOrPrint(doc, job, kind) {
  let target = null;
  if (kind === 'pdf') {
    const treatment = job && job.what === 'treatment';
    if (SMOKE && (treatment ? doc.smokeTreatmentTarget : doc.smokePdfTarget)) target = treatment ? doc.smokeTreatmentTarget : doc.smokePdfTarget;
    else {
      const o = saveDialogOptions({ kind: treatment ? 'treatment' : 'pdf', doc, untitledName: displayName(doc), documentsDir: dialogDocumentsDir(), t });
      const r = await dialog.showSaveDialog(doc.win, { defaultPath: o.defaultPath, filters: o.filters });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      target = withExtension(r.filePath, 'pdf');
    }
  }
  try {
    const result = await printDocument(doc, job, kind, target);
    doc.lastPrint = result;
    return result;
  } catch (e) {
    console.error('[skripta] ' + kind + ' failed:', e.message); // the raw error (with its path) only here
    const detail = target ? saveError.saveErrorDetail(e, path.basename(target), t) : undefined;
    support.fileFailure({ action: kind === 'pdf' ? 'export' : 'print', format: kind === 'pdf' ? 'pdf' : 'fountain', error: e, stage: kind === 'pdf' ? 'export.pdf' : 'print', window: doc.win, box: !TEST_MODE });
    if (!TEST_MODE) await support.failureBox(doc.win, { type: 'error', message: t(kind === 'pdf' ? 'dialog.pdfFailed' : 'dialog.printFailed'), detail });
    doc.lastPrint = { ok: false, error: e.message, detail };
    return doc.lastPrint;
  }
}

// ------------------------------------------------------------------ right-click menu (spelling)

// The script is a real editable text field, so Chromium's spellchecker (the macOS system checker) marks
// misspelt words and reports them here with its suggestions.
function onContextMenu(doc, params) {
  const wc = doc.win.webContents;
  const template = [];
  if (params.misspelledWord) {
    if (params.dictionarySuggestions.length) {
      for (const s of params.dictionarySuggestions.slice(0, 6)) template.push({ label: s, click: () => wc.replaceMisspelling(s) });
    } else template.push({ label: t('ctx.noGuesses'), enabled: false });
    template.push({ type: 'separator' });
    template.push({ label: t('ctx.addToDictionary'), click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    template.push({ type: 'separator' });
  }
  template.push(
    { role: 'cut', label: t('menu.edit.cut'), enabled: params.isEditable && params.editFlags.canCut },
    { role: 'copy', label: t('menu.edit.copy'), enabled: params.editFlags.canCopy },
    { role: 'paste', label: t('menu.edit.paste'), enabled: params.isEditable && params.editFlags.canPaste },
  );
  doc.lastContextMenu = template.map(i => i.label || i.type);
  if (doc.smokeContextMenu) { doc.smokeContextMenu(template); return; }
  Menu.buildFromTemplate(template).popup({ window: doc.win });
}

// ------------------------------------------------------------------ menu

function sendMenu(cmd) {
  return () => {
    const doc = focusedDoc();
    if (doc) doc.win.webContents.send('menu', cmd);
  };
}

function openSettings() {
  let doc = focusedDoc() || [...docs.values()][0];
  if (!doc) doc = createWindow();
  reveal(doc.win);
  doc.win.webContents.send('menu', 'settings');
}

// The template is src/main/menu.js (per platform, unit-tested).
function buildMenu() {
  const s = settings.load();
  const template = menuTemplate({
    platform: process.platform, t,
    actions: {
      send: sendMenu, about: () => about.open(), settings: openSettings,
      newDoc: () => { support.track('file.new'); createWindow(); },
      open: () => { support.track('file.open'); openDialog(BrowserWindow.getFocusedWindow()); },
      close: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); },
      setting: patch => applySettings(patch),
    },
    recent: recentSubmenu(),
    state: { spelling: s.spelling, showTitlePage: s.showTitlePage, treatment: !!(focusedDoc() && focusedDoc().mode === 'treatment') },
    report: support.menuItem(),
    update: updater.menuItem(),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Spell checking: on macOS Electron uses the system checker, which picks the language from the text
// itself (setSpellCheckerLanguages does nothing there); elsewhere it follows the UI language.
function applySpelling(s) {
  try { session.defaultSession.setSpellCheckerEnabled(s.spelling); } catch (e) { /* not fatal */ }
  if (process.platform !== 'darwin') {
    try { session.defaultSession.setSpellCheckerLanguages([s.language === 'bs' ? 'bs' : 'en-US']); } catch (e) { /* language not available */ }
  }
}

// Applies a settings change everywhere without a restart.
function applySettings(patch) {
  const s = settings.update(patch);
  i18n.setLanguage(s.language);
  applySpelling(s);
  buildMenu();
  about.refresh();
  support.refresh();
  updater.refresh();
  for (const d of docs.values()) {
    updateTitle(d);
    if (!d.win.isDestroyed()) d.win.webContents.send('settings:changed', settings.forPage(s));
  }
  return s;
}

// ------------------------------------------------------------------ AI suggestions (ai.js)

// Settings "AI suggestions" and the consent dialog's Enable: the first time it is turned on, a new random install id
// for the AI service (its own, never the diagnostics installId). Turning it off keeps the id and sends nothing.
function setAiEnabled(on) {
  const cur = settings.load().ai;
  const installId = cur.installId || (on ? ai.newInstallId() : null);
  return { enabled: applySettings({ ai: { enabled: !!on, installId } }).ai.enabled };
}

// One scene's summary from the AI service. req (from the page, checked by ai.checkRequest): { id, heading, text }.
// -> the mapped answer { kind, paragraphs?, remaining, limit, resetAt? } (src/shared/ai-summary.js mapResponse)
async function aiSummary(doc, req) {
  const r = ai.checkRequest(req);
  if (!r || doc.aiRequests.has(r.id)) return { kind: 'invalid' };
  const s = settings.load().ai;
  if (!s.enabled) return { kind: 'disabled' };
  if (!ai.networkAllowed({ testMode: TEST_MODE })) return { kind: 'unavailable' };
  const ctrl = new AbortController();
  doc.aiRequests.set(r.id, ctrl);
  try {
    const res = await ai.requestSummary({ appVersion: app.getVersion(), installId: s.installId, locale: i18n.getLanguage(), heading: r.heading, text: r.text, scriptSample: r.scriptSample }, { signal: ctrl.signal });
    // an unexpected answer (not a limit, a refusal or a cancel) as an opt-in diagnostics report: the kind and the
    // text's size as a bucket, never the scene
    if (res && ['unavailable', 'invalid', 'too_large'].includes(res.kind)) {
      support.report('main', Object.assign(new Error('AI suggestion failed: ' + res.kind), { name: 'AiRequestError' }),
        { source: 'ai', window: doc.win, context: { ai: { kind: res.kind, textChars: (r.text || '').length < 2000 ? '0-2000' : (r.text || '').length < 10000 ? '2000-10000' : '10000+' } } });
    }
    return res;
  } finally {
    doc.aiRequests.delete(r.id);
  }
}

// ------------------------------------------------------------------ IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    const job = printJobs.get(e.sender.id);
    if (job) return printViewIpc(job, channel, args);
    const doc = docs.get(e.sender.id);
    if (!doc) return null;
    return fn(doc, ...args);
  });
}

// The hidden print view only asks for its job and reports when its sheets are drawn.
function printViewIpc(entry, channel, args) {
  if (channel === 'doc:init') {
    return { printView: true, job: entry.job, language: i18n.getLanguage(), paper: entry.job.paper, sceneNumbers: entry.job.sceneNumbers, spelling: false, name: displayName(entry.doc) };
  }
  if (channel === 'print:ready') { entry.resolve(args[0] || {}); return true; }
  if (channel === 'alert') { console.error('[skripta] print view:', args.join(' ')); return null; }
  return null;
}

function registerIpc() {
  handle('doc:init', (doc) => {
    const text = doc.text;
    doc.text = null; // the renderer owns the script from here on
    const s = settings.load();
    return { name: displayName(doc), format: doc.format, text, language: i18n.getLanguage(), paper: s.paper, spelling: s.spelling, navigator: s.navigator, showTitlePage: s.showTitlePage, ai: s.ai.enabled, mode: doc.mode || 'script' };
  });
  // AI suggestions: turn on / off (Settings, consent dialog), one scene's summary, cancel this window's requests
  handle('ai:set-enabled', (_doc, on) => setAiEnabled(on === true));
  handle('ai:summary', (doc, req) => aiSummary(doc, req));
  handle('ai:cancel', (doc) => { for (const c of doc.aiRequests.values()) c.abort(); return true; });
  handle('doc:print', (doc, job, kind) => exportOrPrint(doc, job, kind === 'pdf' ? 'pdf' : 'print'));
  handle('doc:dirty', (doc, dirty) => { doc.dirty = !!dirty; if (dirty) doc.touched = true; updateTitle(doc); return true; });
  handle('doc:save', (doc, payload, saveAs) => saveDoc(doc, payload, saveAs));
  handle('ui:navigator', (_doc, on) => { settings.update({ navigator: !!on }); return true; });
  handle('ui:mode', (doc, mode) => { doc.mode = mode === 'treatment' ? 'treatment' : 'script'; buildMenu(); return true; });
  handle('file', async (doc, cmd) => {
    if (cmd === 'new' || cmd === 'open') support.track('file.' + cmd);
    if (cmd === 'new') createWindow();
    else if (cmd === 'open') await openDialog(doc.win);
    return true;
  });
  // drag and drop onto a window (renderer -> preload openDropped): the same openPath as every other route. In a Mac App
  // Store copy the drop itself grants the file until quit (no bookmark, so not on the in-app Open Recent); should the
  // grant not allow writing, Save falls back to the Save dialog (saveDoc)
  handle('file:open-dropped', async (_doc, paths) => {
    for (const f of (Array.isArray(paths) ? paths : []).filter(x => typeof x === 'string' && x)) await openPath(f);
    return true;
  });
  // the Help tab (renderer help-card.js): About, as the native menu item ("Check for updates…" uses the updater's own
  // 'update:check-now')
  handle('help:about', () => { about.open(); return true; });
  handle('alert', (doc, message, detail) => {
    if (doc.silent) { doc.silentError = detail ? `${message} ${detail}` : message; return null; }
    if (TEST_MODE) { console.error('[skripta] alert:', message, detail || ''); return null; }
    return dialog.showMessageBox(doc.win, { type: 'warning', message, detail });
  });
  // pages never see or set the security-scoped bookmarks (Mac App Store copies; settings.forPage)
  ipcMain.handle('settings:get', () => settings.forPage(settings.load()));
  // (the AI switch and its install id only through 'ai:set-enabled')
  ipcMain.handle('settings:set', (_e, patch) => { const p = { ...(patch && typeof patch === 'object' ? patch : {}) }; delete p.ai; delete p.bookmarks; return settings.forPage(applySettings(p)); });
  handle('renderer:ready', (doc, report) => { doc.resolveReady(report); return true; });
  handle('print:ready', () => true);
}

// Fully offline: nothing may leave the machine.
function blockNetwork() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      console.error('[skripta] blocked network request', details.url);
      for (const d of docs.values()) if (d.blocked) d.blocked.push(details.url);
      callback({ cancel: true });
    },
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
}

// ------------------------------------------------------------------ lifecycle

app.on('before-quit', (e) => {
  if (quitConfirmed || secondary || SMOKE) return;
  // nothing unsaved: quit at once; otherwise hold the quit until every dirty window is resolved
  if (![...docs.values()].some(d => !d.win.isDestroyed() && d.dirty)) return;
  e.preventDefault();
  if (!resolvingQuit) resolveQuitThenQuit();
});
// macOS keeps running without windows; on Windows/Linux closing the last window quits (the smoke test exits itself)
app.on('will-quit', () => { access.releaseAll(); }); // Mac App Store copy: every file access still held
app.on('window-all-closed', () => { if (!SMOKE && platform.quitWhenAllWindowsClosed(process.platform)) app.quit(); });
app.on('activate', () => { if (appReady && docs.size === 0) createWindow(); });
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
});

app.whenReady().then(async () => {
  if (secondary) return;
  blockNetwork();
  i18n.setLanguage(settings.load().language);
  applySpelling(settings.load());
  registerIpc();
  buildMenu();
  appReady = true;
  const files = [...pendingOpen, ...argvFiles(process.argv)];
  pendingOpen = [];
  if (STORE_SHOTS) return require('./store-shots').runStoreShots({ files, openPath, applySettings });
  if (SMOKE && MAS) return require('./smoke').runMasSmoke({ files, openPath, docs, createWindow, about, updater, access, locked: LOCKED, saveAll: SAVE_ALL, mas: MAS });
  if (SMOKE) return require('./smoke').runSmoke({ files, openPath, docs, createWindow, applySettings, about, support, updater });
  if (QUIT_HOST) return require('./smoke').runQuitHost({ files, openPath, applySettings });
  if (SMOKE_HOST) return require('./smoke').runSaveAllHost({ files, openPath, docs, createWindow, applySettings });
  await openFiles(files);
  // diagnostics: `start` event and send timer when opted in; otherwise, once, the opt-in prompt a few seconds later
  support.afterLaunch(docWindow);
  // updates: automatic checks 20 s after launch and every 6 h (Settings switch), never in test runs
  updater.afterLaunch(docWindow);
});
