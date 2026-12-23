'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, session, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const legacy = require('./legacy');
// The settings folder keeps the app's old name "Tekst" (legacy.js): pinned before anything reads userData (settings,
// the support/update modules below, Chromium's single-instance lock). Test runs override it further down.
// TEKST_APP_DATA (tests only: the rename smoke test) moves appData itself, so the pin is exercised on a throwaway folder.
if (process.env.TEKST_APP_DATA) app.setPath('appData', path.resolve(process.env.TEKST_APP_DATA));
app.setPath('userData', legacy.userDataDir(app.getPath('appData')));
const { execFile } = require('child_process');
const i18n = require('../i18n');
const settings = require('./settings');
const { saveTarget, stalledSaveMessage, writeDocx } = require('./save-target');
const paperLib = require('../shared/paper');
const { saveErrorDetail } = require('./save-error');
const recent = require('./recent');
const platformLib = require('./platform');
const { menuTemplate } = require('./menu');
const masFiles = require('./generated/mas-files');

const { t } = i18n;
const APP_NAME = require('../../package.json').productName; // "Slova" (formerly Tekst)
app.setName(APP_NAME);
const IS_MAC = process.platform === 'darwin';
// A Mac App Store copy: Electron's MAS build (process.mas), running in the App Sandbox. It may read and write a file
// outside its container only once the user picked it (Open / Save dialog) or opened it from the Finder or the Dock, and
// only that file, not its folder. So there: Save writes in place (save-target.js writeDocx); the Open and Save dialogs
// ask for security-scoped bookmarks, kept for Open Recent (settings `bookmarks`) and held while the document is open
// (`access`, stopped when its window closes); no single-instance lock, no --save-all-and-quit (the updaters' path; the
// store updates the app) and no Tekst.app → Slova.app self-rename; untitled documents are never saved without a dialog.
// The shared updater is off (update-core.js isStoreCopy); everything else behaves as in the direct-download app.
// ../dokumenti-ui/mas/mas-files.js has the rules.
const MAS = masFiles.isMas();
const access = masFiles.createAccess({ start: MAS ? bm => app.startAccessingSecurityScopedResource(bm) : null });
// Windows: taskbar grouping / jump list identity; the installer's Start-menu shortcut uses the same id
// Not in a Microsoft Store copy: there Windows gives the app its identity from the package (an own id would split it
// from its Start-menu entry and taskbar pin).
if (process.platform === 'win32' && !require('./generated/update-core').isStoreCopy()) app.setAppUserModelId(require('../../package.json').bundleId);

// macOS: .docx, plus .doc/.rtf/.odt converted with macOS textutil on open. Windows: .docx only; .doc/.rtf/.odt are
// refused with a message (no textutil there). See platform.js formats().
const FORMATS = platformLib.formats(process.platform);
const DOCX = FORMATS.docx;
const CONVERTED = FORMATS.converted;
const STORE_SHOTS = process.argv.includes('--store-shots'); // the store screenshots (src/main/store-shots.js)
const SMOKE = process.argv.includes('--smoke-test') || STORE_SHOTS;
// `--save-all-and-quit [--result <json>]`: ask the running instance to save everything and quit.
// Not in a Mac App Store copy (no updater or installer there to send it).
const SAVE_ALL = !MAS && process.argv.includes('--save-all-and-quit');
// Smoke-harness host for the save-all test (see smoke.js runSaveAllHost); needs TEKST_USER_DATA.
const SMOKE_HOST = process.argv.includes('--smoke-saveall-host');
// Smoke-harness check of the macOS self-rename (test/smoke.js renameTest): `--smoke-rename --result <json>` from a copy
// named Tekst.app renames it and relaunches as `--smoke-rename-done`, which reports its paths and settings and quits.
// No windows; needs TEKST_APP_DATA (a throwaway settings folder).
const SMOKE_RENAME = process.argv.includes('--smoke-rename') ? 'rename' : process.argv.includes('--smoke-rename-done') ? 'done' : null;
const TEST_MODE = SMOKE || SMOKE_HOST || !!SMOKE_RENAME;
// The smoke test must never touch the user's real settings: give it a throwaway profile.
if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-smoke-profile-')));
// Test isolation: a separate profile (and with it a separate single-instance lock) and Documents folder.
if (process.env.TEKST_USER_DATA) app.setPath('userData', path.resolve(process.env.TEKST_USER_DATA));
if (process.env.TEKST_DOCUMENTS_DIR) app.setPath('documents', path.resolve(process.env.TEKST_DOCUMENTS_DIR));
if (SMOKE_HOST && !process.env.TEKST_USER_DATA) { console.error('--smoke-saveall-host needs TEKST_USER_DATA'); process.exit(2); }
if (SMOKE_RENAME && !process.env.TEKST_APP_DATA) { console.error('--smoke-rename needs TEKST_APP_DATA'); process.exit(2); }
// Test runs (smoke, save-all host) work in fully transparent windows that let clicks through: they are
// shown (inactive, so Chromium paints) but never appear over the user's work, catch a click or take focus
// (test input goes to their webContents directly).
// TEKST_TEST_VISIBLE=1 shows them. The save-all host's "covered" case uses its own opaque cover window.
if (TEST_MODE && !process.env.TEKST_TEST_VISIBLE) app.on('browser-window-created', (_e, w) => { try { w.setOpacity(0); w.setIgnoreMouseEvents(true); } catch (err) { /* ignore */ } });
const docs = new Map(); // webContents.id -> doc
let pendingOpen = [];
let appReady = false;
let quitting = false;
let untitledCounter = 0;
let secondary = false; // this process only forwarded its request to the running instance
// Report a problem / request a feature, and opt-in diagnostics (shared Dokumenti code, copied by scripts/sync-ui.js).
// Never reaches the network in test runs unless DOKUMENTI_SERVER points at a local stub.
const support = require('./generated/support-main')({
  app: 'tekst', pkg: require('../../package.json'), dataApp: 'tekst', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().diagnostics, set: d => settings.update({ diagnostics: d }) },
  // a page error while its document loads gets that file's structural fingerprint (never its name or content)
  docFile: wc => { const d = docs.get(wc.id); return (d && d.filePath) || null; },
  // the OFFERED report only (sent when the user presses Send report): settings as booleans and enums
  reportSettings: () => { const s = settings.load(); return { language: i18n.getLanguage(), spelling: s.spelling !== false }; },
});
// In-app updater (shared Dokumenti code, copied by scripts/sync-ui.js): "Check for Updates…", the update window, the
// Settings "Updates" block; installs by saving every document like --save-all-and-quit (saveAllDocs), then restarting.
const updater = require('./generated/update-main')({
  app: 'tekst', pkg: require('../../package.json'), dataApp: 'tekst', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().updates, set: u => settings.update({ updates: u }) },
  saveAll: () => saveAllDocs(),
  // re-checked right before the restart: an edit typed after the save is saved again, or the restart waits
  isDirty: () => anyDocDirty(),
  prepareQuit: () => { quitting = true; for (const d of docs.values()) d.forceClose = true; },
});
// About window + licence / third-party notices viewer (shared Dokumenti code, copied by scripts/sync-ui.js)
const about = require('./generated/about-main')({
  t: Object.assign((key, vars) => t(key, vars), { lang: () => i18n.getLanguage() }),
  pkg: require('../../package.json'), root: path.join(__dirname, '..', '..'), dataApp: 'tekst', smoke: TEST_MODE,
  report: support.aboutReport(),
});

// macOS may deliver files before 'ready' (Finder "Open With", `open -a`). Windows has no open-file event: Explorer
// starts `Slova.exe <file>`, read from process.argv at startup or forwarded by 'second-instance' below.
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (secondary) return;
  if (appReady) openPath(file);
  else pendingOpen.push(file);
});

function argvFiles(argv, cwd = process.cwd()) {
  return platformLib.argvFiles(argv, { cwd, isFile: f => fs.statSync(f).isFile(), platform: process.platform });
}

const argValue = platformLib.argValue;

/** Brings a window to the front (Windows: also out of the taskbar when minimised). */
function reveal(win) {
  if (TEST_MODE) { win.showInactive(); return; } // test runs never take the focus from the user's own windows
  if (!IS_MAC && win.isMinimized()) win.restore();
  win.show();
  win.focus();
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
// further files (open-file); inside the sandbox a lock that cannot be taken would quit every start.
if (!SMOKE && masFiles.useSingleInstanceLock({ mas: MAS })) {
  const resultPath = SAVE_ALL ? path.resolve(argValue(process.argv, '--result') || path.join(os.tmpdir(), `tekst-save-all-${process.pid}.json`)) : null;
  if (SAVE_ALL) fs.rmSync(resultPath, { force: true });
  // the second instance's own argv and cwd travel as additionalData: on Windows Chromium may add switches to the
  // command line it forwards
  const primary = app.requestSingleInstanceLock(SAVE_ALL ? { saveAllAndQuit: true, result: resultPath } : { argv: process.argv, cwd: process.cwd() });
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
      console.error('[tekst] no answer from the running instance within 120 s');
      return app.exit(3);
    }
    setTimeout(poll, 200);
  };
  poll();
}

app.on('second-instance', (_e, chromiumArgv, chromiumCwd, data) => {
  if (data && data.saveAllAndQuit) { saveAllAndQuit(data.result); return; }
  const argv = data && Array.isArray(data.argv) ? data.argv : chromiumArgv;
  const cwd = data && typeof data.cwd === 'string' ? data.cwd : chromiumCwd;
  const files = argvFiles(argv, cwd);
  if (!appReady) { pendingOpen.push(...files); return; }
  if (files.length) { files.reduce((p, f) => p.then(() => openPath(f)), Promise.resolve()); return; }
  const doc = [...docs.values()][0];
  if (doc) reveal(doc.win); else createWindow();
});

function ext(file) {
  return path.extname(file).slice(1).toLowerCase();
}

// ------------------------------------------------------------------ documents

// macOS textutil converts .doc/.rtf/.odt; the .docx goes to a new folder in the temporary folder. In a Mac App Store
// copy textutil runs inside the app's sandbox (a child process inherits it), and the folder is the container's own
// temporary folder. There the picked file is first copied next to the output (the main process holds its access), so
// textutil never depends on the user's grant reaching a child process.
function textutilToDocx(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-'));
  const out = path.join(dir, path.basename(file, path.extname(file)) + '.docx');
  let src = file;
  if (MAS) {
    src = path.join(dir, 'source' + path.extname(file));
    fs.copyFileSync(file, src);
  }
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/textutil', ['-convert', 'docx', '-output', out, src], (err, _stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(out);
    });
  });
}

async function loadFile(file) {
  const format = ext(file);
  if (DOCX.includes(format)) {
    return { bytes: fs.readFileSync(file), format, canSaveInPlace: true };
  }
  if (CONVERTED.includes(format)) {
    const tmp = await textutilToDocx(file);
    const bytes = fs.readFileSync(tmp);
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    return { bytes, format, canSaveInPlace: false };
  }
  if (FORMATS.refused.includes(format)) throw Object.assign(new Error(t('dialog.docxOnly.detail', { ext: format })), { unsupported: true, docxOnly: true });
  throw Object.assign(new Error(t('dialog.unsupported', { ext: format })), { unsupported: true });
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return undefined; }
}

function displayName(doc) {
  if (doc.filePath) return path.basename(doc.filePath);
  return doc.untitled === 1 ? t('doc.untitled') : t('doc.untitledN', { n: doc.untitled });
}

// Every change of the document's file (new, open via argv / second instance / Open / Open Recent, Save, Save As,
// save-all), its dirty state or the language ends here. Title text: platform.windowTitle (macOS "Name — Edited",
// Windows "*Name - Slova").
function updateTitle(doc) {
  if (doc.win.isDestroyed()) return;
  doc.win.setTitle(platformLib.windowTitle({ name: displayName(doc), dirty: doc.dirty, editedLabel: t('doc.edited'), appName: APP_NAME, platform: process.platform }));
  if (IS_MAC) { // the dot in the close button + the title's proxy icon; macOS only
    doc.win.setDocumentEdited(doc.dirty);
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

function createWindow(file = null, loaded = null) {
  const focused = BrowserWindow.getFocusedWindow();
  const opts = {
    width: 1120,
    height: 860,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: windowGround(),
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // the --smoke-test run keeps painting (and CSS transitions running) behind other windows; the
      // save-all test host keeps the normal setting, so it sees the same throttling as a user's window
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
    format: loaded ? loaded.format : 'docx',
    canSaveInPlace: loaded ? loaded.canSaveInPlace : false,
    bytes: loaded ? loaded.bytes : null,
    dirty: false,
    untitled: null,
    forceClose: false,
    convertedWarned: false,
    throttling: opts.webPreferences.backgroundThrottling,
    awake: 0,
  };
  if (!file) doc.untitled = ++untitledCounter;
  doc.ready = new Promise(resolve => { doc.resolveReady = resolve; });
  const id = win.webContents.id;
  docs.set(id, doc);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => (TEST_MODE ? win.showInactive() : win.show()));
  win.on('page-title-updated', e => e.preventDefault()); // the window title is ours, not the page's
  win.webContents.on('context-menu', (_e, params) => { onContextMenu(doc, params).catch(err => console.error('[tekst] context menu failed', err)); });
  win.on('close', e => onWindowClose(e, doc));
  win.on('closed', () => { docs.delete(id); access.release(doc); }); // Mac App Store copy: the file's access ends with its window
  updateTitle(doc);
  return doc;
}

async function onWindowClose(e, doc) {
  if (doc.forceClose || !doc.dirty || (SMOKE && !doc.smokeClosePrompt)) return;
  e.preventDefault();
  const { response } = await dialog.showMessageBox(doc.win, {
    type: 'warning',
    buttons: [t('dialog.save'), t('dialog.dontSave'), t('dialog.cancel')],
    defaultId: 0,
    cancelId: 2,
    message: t('dialog.savePrompt.message', { name: displayName(doc) }),
    detail: t('dialog.savePrompt.detail'),
  });
  if (response === 2) { quitting = false; return; }
  if (response === 0) {
    let ok = false;
    try { ok = await doc.win.webContents.executeJavaScript('window.__tekst.save(false)'); } catch (err) { ok = false; }
    if (!ok) { quitting = false; return; }
  }
  doc.forceClose = true;
  doc.win.close();
  if (quitting) setImmediate(() => app.quit());
}

function freshUntitled() {
  return [...docs.values()].find(d => !d.filePath && !d.dirty);
}

// bookmark: the Open dialog's security-scoped bookmark for this file (Mac App Store copies only). There the file's
// access (this bookmark, or the one Open Recent kept) starts before reading and is held by the document until its
// window closes, so a later Save may write the file; a file from the Finder or the Dock needs none (granted until quit).
async function openPath(file, { bookmark = null } = {}) {
  file = path.resolve(file);
  for (const d of docs.values()) {
    if (platformLib.sameFile(d.filePath, file, process.platform)) {
      if (MAS && masFiles.isBookmark(bookmark)) noteRecent(file, bookmark);
      reveal(d.win);
      return d;
    }
  }
  const stop = MAS ? access.acquire(masFiles.isBookmark(bookmark) ? bookmark : (settings.load().bookmarks || {})[file]) : null;
  let loaded;
  try {
    loaded = await loadFile(file);
    support.fileEvent({ action: 'open', format: ext(file), ok: true, size: loaded.bytes.length });
  } catch (e) {
    if (stop) stop();
    support.fileEvent({ action: 'open', format: ext(file), ok: false, error: e, errorClass: e.unsupported ? 'Unsupported' : undefined, size: fileSize(file), path: file, stage: e && e.unsupported ? 'type' : 'read', box: !SMOKE });
    if (e.docxOnly) console.warn('[tekst] not opened (Slova for Windows opens .docx files only):', file);
    if (SMOKE) console.error('[tekst] open failed', e.message);
    else if (e.docxOnly) await dialog.showMessageBox({ type: 'info', title: APP_NAME, message: t('dialog.docxOnly.message'), detail: e.message });
    else await support.failureBox(null, { type: 'error', message: t('dialog.openFailed', { name: path.basename(file) }), detail: e.message });
    return null;
  }
  noteRecent(file, bookmark);
  console.log('[tekst] opened', file);
  const reuse = freshUntitled();
  const doc = createWindow(file, loaded);
  access.hold(doc, stop);
  if (reuse) reuse.win.close(); // replace the empty untitled window
  return doc;
}

async function openDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, {
    properties: ['openFile', 'multiSelections'],
    filters: platformLib.openDialogFilters(process.platform, t),
    securityScopedBookmarks: MAS, // Mac App Store copies: one bookmark per path (held while open, Open Recent after a restart)
  });
  if (!r.canceled) for (const [i, f] of r.filePaths.entries()) await openPath(f, { bookmark: (r.bookmarks || [])[i] || null });
}

/** The Save dialog's starting point: next to the document's file, else (untitled) the Documents folder. A Mac App Store
 *  copy's Documents folder is inside its container, where the user would never find the file: there only the name is
 *  given and the dialog opens in the folder it last used. */
function defaultSavePath(doc, name) {
  if (doc.filePath) return path.join(path.dirname(doc.filePath), name);
  return MAS ? name : path.join(app.getPath('documents'), name);
}

// Called by the renderer with the exported .docx bytes.
async function saveDoc(doc, bytes, saveAs) {
  let bookmark = null; // the Save dialog's (Mac App Store copies)
  let target = !saveAs && doc.canSaveInPlace ? doc.filePath : null;
  if (SMOKE && doc.smokeTarget) target = doc.smokeTarget;
  if (doc.forcedTarget) target = doc.forcedTarget; // save-all: target chosen by saveTarget(), no dialog
  if (!target) {
    if (doc.format !== 'docx' && !doc.convertedWarned && doc.filePath) {
      doc.convertedWarned = true;
      await dialog.showMessageBox(doc.win, {
        type: 'info',
        message: t('dialog.converted.message'),
        detail: t('dialog.converted.detail', { name: path.basename(doc.filePath) }),
      });
    }
    const base = doc.filePath ? path.basename(doc.filePath, path.extname(doc.filePath)) : displayName(doc);
    const r = await dialog.showSaveDialog(doc.win, {
      defaultPath: defaultSavePath(doc, base + '.docx'),
      filters: [{ name: t('filter.docx'), extensions: ['docx'] }],
      securityScopedBookmarks: MAS, // Mac App Store copies: held while open, Open Recent after a restart
    });
    if (r.canceled || !r.filePath) return false;
    target = r.filePath;
    bookmark = r.bookmark || null;
    if (!/\.docx$/i.test(target)) target += '.docx';
  }
  try {
    // a Mac App Store copy writes in place (the sandbox grants the file, not its folder): see save-target.js writeDocx
    writeDocx(target, Buffer.from(bytes), { inPlace: MAS });
    support.fileEvent({ action: 'save', format: 'docx', ok: true, size: bytes.byteLength || bytes.length });
  } catch (e) {
    support.fileEvent({ action: 'save', format: 'docx', ok: false, error: e, size: bytes.byteLength || bytes.length, stage: 'write', window: doc.win, box: !doc.silent });
    console.error('[tekst] save failed:', target, e && e.code, e && e.message);
    if (doc.silent) doc.silentError = e.message;
    else await support.failureBox(doc.win, { type: 'error', message: t('dialog.saveFailed'), detail: saveErrorDetail(e, path.basename(target), t) });
    return false;
  }
  if (!(SMOKE && doc.smokeTarget)) {
    doc.filePath = target;
    doc.format = 'docx';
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

// SuperDoc's DOCX export waits for animation frames. Chromium stops those (and idle callbacks, and
// slows timers to once a second or less) in a window that is hidden, minimised, fully covered by
// other windows or on another Space, so an export started there never finishes: that is what made
// `--save-all-and-quit` time out while the app was in the background. Every export therefore runs with
// background throttling off for its window (the renderer asks for it around each export, and save-all
// also asks before calling in). Electron then treats the page as shown again: frames run without the
// window appearing or taking focus. Reference-counted; the normal setting comes back afterwards.
function keepAwake(doc, on) {
  if (!doc || doc.win.isDestroyed()) return;
  const before = doc.awake;
  doc.awake = Math.max(0, doc.awake + (on ? 1 : -1));
  if ((before === 0) === (doc.awake === 0)) return;
  try { doc.win.webContents.setBackgroundThrottling(doc.awake > 0 ? false : doc.throttling); } catch (e) { /* window going away */ }
}

// ------------------------------------------------------------------ save all and quit

const SAVE_TIMEOUT = Number(process.env.TEKST_SAVE_TIMEOUT_MS) || 60000;
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_r, reject) => setTimeout(() => reject(new Error(what + ' timed out')), ms))]);
let savingAll = false;

// Unsaved changes in a document: main's flag, or the editor's own (its doc:dirty message may still be on the way); if the
// editor does not answer, main's flag.
async function docDirty(doc) {
  if (doc.dirty) return true;
  try { return !!(await withTimeout(doc.win.webContents.executeJavaScript('window.__tekst && window.__tekst.isDirty()'), 5000, 'dirty check')); } catch (e) { return false; }
}
// Any document with unsaved changes now. The updater asks this after saveAllDocs(), right before it quits to install.
async function anyDocDirty() {
  for (const doc of [...docs.values()]) if (!doc.win.isDestroyed() && (await docDirty(doc))) return true;
  return false;
}

// Saves every document with unsaved changes without any dialog (target from saveTarget()) and returns
// { saved: [{from, to}], open: [paths], errors: [] }. Used by --save-all-and-quit and by the updater before it restarts.
async function saveAllDocs() {
  const result = { saved: [], open: [], errors: [] };
  try {
    for (const doc of [...docs.values()]) {
      if (doc.win.isDestroyed()) continue;
      if (!(await docDirty(doc))) continue;
      const from = doc.filePath || null;
      const label = from || displayName(doc);
      let to;
      keepAwake(doc, true);
      try {
        to = saveTarget(doc, { documentsDir: app.getPath('documents'), mas: MAS });
        // a Mac App Store copy saves only in place without a dialog: the rest stays open and unsaved (an error keeps the
        // caller from quitting); closing the window then asks, with the Save dialog
        if (!to) throw new Error('needs the Save dialog in a Mac App Store copy');
        doc.forcedTarget = to;
        doc.silent = true;
        doc.silentError = null;
        doc.saveStage = 'renderer'; // the renderer moves it to 'export', doc:save to 'write'
        const t0 = Date.now();
        let ok;
        try {
          ok = await withTimeout(doc.win.webContents.executeJavaScript('window.__tekst.save(false)'), SAVE_TIMEOUT, 'save');
        } catch (e) {
          throw new Error(/timed out$/.test(e.message) ? stalledSaveMessage(doc.saveStage, SAVE_TIMEOUT) : `save failed (stage: ${doc.saveStage}): ${e.message}`);
        }
        if (!ok || doc.dirty) {
          const why = doc.silentError || (doc.saveStage === 'renderer' ? 'the editor was not ready' : 'the document was not saved');
          throw new Error(`${why} (stage: ${doc.saveStage})`);
        }
        result.saved.push({ from, to });
        console.log('[tekst] save-all: saved', label, '->', to, `(${Date.now() - t0} ms)`);
      } catch (e) {
        result.errors.push(`${label}: ${e.message}`);
      } finally {
        doc.forcedTarget = null;
        doc.silent = false;
        keepAwake(doc, false);
      }
    }
  } catch (e) {
    result.errors.push(String(e && e.message || e));
  }
  result.open = [...docs.values()].filter(d => !d.win.isDestroyed() && d.filePath).map(d => d.filePath);
  return result;
}

// --save-all-and-quit: saveAllDocs(), writes the result to resultPath and quits. If anything fails it writes the errors
// and stays open.
async function saveAllAndQuit(resultPath) {
  if (savingAll) return;
  savingAll = true;
  const result = await saveAllDocs();
  try {
    if (resultPath) writeJsonAtomic(resultPath, result);
  } catch (e) {
    console.error('[tekst] save-all: could not write result', e.message);
    result.errors.push('result: ' + e.message);
  }
  if (result.errors.length) {
    console.error('[tekst] save-all: not quitting:', result.errors.join('; '));
    savingAll = false;
    return;
  }
  for (const d of docs.values()) d.forceClose = true;
  app.quit();
}

function focusedDoc() {
  const win = BrowserWindow.getFocusedWindow();
  return win ? docs.get(win.webContents.id) : null;
}

// ------------------------------------------------------------------ open recent

// Our own list in settings.json (newest first, max 10, no temp/smoke files) plus macOS's list
// (app.addRecentDocument: Dock menu). The File ▸ Open Recent submenu is built from ours.
// A Mac App Store copy lists only files it can open again after a restart: those with a bookmark from the Open or Save
// dialog (now or earlier), kept in settings `bookmarks`; others go on the system's list only (the Dock menu, which keeps
// its own bookmarks).
function noteRecent(file, bookmark = null) {
  if (TEST_MODE && !process.env.TEKST_TEST_RECENT) return;
  if (MAS) return noteRecentMas(file, bookmark);
  const next = recent.addRecent(settings.load().recent, file, { tmpDirs: [os.tmpdir(), app.getPath('temp')], platform: process.platform });
  if (JSON.stringify(next) === JSON.stringify(settings.load().recent)) return;
  settings.update({ recent: next });
  if (!TEST_MODE) { try { app.addRecentDocument(file); } catch (e) { /* not fatal (Windows: jump list) */ } }
  buildMenu();
}

function noteRecentMas(file, bookmark) {
  const tmpDirs = [os.tmpdir(), app.getPath('temp')];
  if (recent.isTempPath(file, tmpDirs, process.platform)) return;
  if (!TEST_MODE) { try { app.addRecentDocument(file); } catch (e) { /* not fatal */ } }
  const s = settings.load();
  const marks = s.bookmarks || {};
  if (!masFiles.isBookmark(bookmark) && !masFiles.isBookmark(marks[path.resolve(file)])) return;
  const next = recent.addRecent(s.recent, file, { tmpDirs, platform: process.platform });
  const nextMarks = masFiles.remember(marks, path.resolve(file), bookmark, next);
  if (JSON.stringify(next) === JSON.stringify(s.recent) && JSON.stringify(nextMarks) === JSON.stringify(marks)) return;
  settings.update({ recent: next, bookmarks: nextMarks });
  buildMenu();
}

function clearRecent() {
  settings.update(MAS ? { recent: [], bookmarks: {} } : { recent: [] });
  if (!TEST_MODE) { try { app.clearRecentDocuments(); } catch (e) { /* not fatal */ } }
  buildMenu();
}

// Mac App Store copy: Open Recent checks the file inside its bookmark's access (without it the app cannot even see
// whether the file exists after a restart); a missing file leaves the list with its bookmark.
async function openRecentMas(file) {
  const exists = masFiles.withAccess(settings.load().bookmarks, file, () => fs.existsSync(file), bm => app.startAccessingSecurityScopedResource(bm));
  if (!exists) {
    const s = settings.load();
    settings.update({ recent: recent.removeRecent(s.recent, file, process.platform), bookmarks: masFiles.forget(s.bookmarks, file) });
    buildMenu();
    await dialog.showMessageBox({ type: 'error', message: t('dialog.openFailed', { name: path.basename(file) }) });
    return null;
  }
  return openPath(file);
}

function recentSubmenu() {
  // a Mac App Store copy shows only entries it has a bookmark for (masFiles.recentVisible); opening one checks the file
  const list = MAS ? masFiles.recentVisible(settings.load().recent, settings.load().bookmarks, { mas: true }) : recent.existingRecent(settings.load().recent, f => fs.existsSync(f));
  const names = list.map(f => path.basename(f));
  const items = list.map((f, i) => ({
    // same name twice: add the folder, as macOS does
    label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${path.basename(path.dirname(f))}` : names[i],
    click: () => (MAS ? openRecentMas(f) : openPath(f)),
  }));
  if (items.length) items.push({ type: 'separator' });
  items.push({ id: 'clearRecent', label: t('menu.file.clearRecent'), enabled: list.length > 0, click: clearRecent });
  return items;
}

// ------------------------------------------------------------------ print and PDF

const printJobs = new Map(); // webContents.id of a hidden print view -> job

// Renders the given .docx bytes in a hidden window (print view: every page painted, no app chrome),
// then prints it with the system dialog or writes a PDF.
async function printDocument(doc, bytes, kind, target) {
  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 1000,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  const job = { doc, bytes: Buffer.from(bytes) };
  const ready = new Promise((resolve, reject) => {
    job.resolve = resolve;
    setTimeout(() => reject(new Error('the print view did not finish rendering')), 60000);
  });
  printJobs.set(win.webContents.id, job);
  try {
    win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) console.error('[tekst] print view:', e.message); });
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { print: '1' } });
    const report = await ready;
    if (kind === 'pdf') {
      const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: 'none' }, generateDocumentOutline: false });
      fs.writeFileSync(target, pdf);
      return { ok: true, pages: report.pages, bytes: pdf.length, file: target };
    }
    const ok = await new Promise(resolve => win.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
      if (!success && reason && reason !== 'cancelled') {
        console.error('[tekst] print failed:', reason);
        support.fileFailure({ action: 'print', format: 'docx', error: new Error('print failed: ' + String(reason).replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 40)), stage: 'print', window: doc.win });
      }
      resolve(success);
    }));
    return { ok, pages: report.pages };
  } finally {
    printJobs.delete(win.webContents.id);
    if (!win.isDestroyed()) win.destroy();
  }
}

async function exportOrPrint(doc, bytes, kind) {
  let target = null;
  if (kind === 'pdf') {
    if (SMOKE && (doc.smokePdfTarget || process.env.TEKST_PDF_OUT)) target = doc.smokePdfTarget || process.env.TEKST_PDF_OUT;
    else {
      const base = doc.filePath ? path.basename(doc.filePath, path.extname(doc.filePath)) : displayName(doc);
      const r = await dialog.showSaveDialog(doc.win, { defaultPath: defaultSavePath(doc, base + '.pdf'), filters: [{ name: t('filter.pdf'), extensions: ['pdf'] }] });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      target = /\.pdf$/i.test(r.filePath) ? r.filePath : r.filePath + '.pdf';
    }
  }
  try {
    const result = await printDocument(doc, bytes, kind, target);
    doc.lastPrint = result;
    return result;
  } catch (e) {
    console.error('[tekst] ' + kind + ' failed:', e.message);
    // opt-in diagnostics: message + stack, the print/export stage, the page's context (nothing while off)
    support.fileFailure({ action: kind === 'pdf' ? 'export' : 'print', format: kind === 'pdf' ? 'pdf' : 'docx', error: e, stage: kind === 'pdf' ? 'export.pdf' : 'print', size: bytes ? bytes.byteLength || bytes.length : undefined, window: doc.win, box: !SMOKE });
    if (!SMOKE) await support.failureBox(doc.win, { type: 'error', message: t(kind === 'pdf' ? 'dialog.pdfFailed' : 'dialog.printFailed'), detail: e.message });
    doc.lastPrint = { ok: false, error: e.message };
    return doc.lastPrint;
  }
}

// ------------------------------------------------------------------ right-click menu (spelling)

// SuperDoc's own context menu is turned off, so Chromium's context-menu event reaches us. The page
// layout is not an editable text field, so params.misspelledWord stays empty: the renderer reports
// the word under the pointer and the system spellchecker's verdict instead.
async function onContextMenu(doc, params) {
  let info = null;
  try { info = await doc.win.webContents.executeJavaScript('window.__tekst && window.__tekst.contextInfo()'); } catch (e) { info = null; }
  const inEditor = !!info;
  const template = [];
  if (info && info.misspelled) {
    if (info.suggestions.length) {
      for (const s of info.suggestions) {
        template.push({ label: s, click: () => doc.win.webContents.executeJavaScript(`window.__tekst.replaceWordAt(${Number(info.x)}, ${Number(info.y)}, ${JSON.stringify(info.word)}, ${JSON.stringify(s)})`) });
      }
    } else {
      template.push({ label: t('ctx.noGuesses'), enabled: false });
    }
    template.push({ type: 'separator' });
    template.push({ label: t('ctx.addToDictionary'), click: () => {
      doc.win.webContents.session.addWordToSpellCheckerDictionary(info.word);
    } });
    template.push({ type: 'separator' });
  }
  const editable = params.isEditable || (inEditor && info.editable);
  template.push(
    { role: 'cut', label: t('menu.edit.cut'), enabled: editable && (info ? info.hasSelection : params.editFlags.canCut) },
    { role: 'copy', label: t('menu.edit.copy'), enabled: info ? info.hasSelection : params.editFlags.canCopy },
    { role: 'paste', label: t('menu.edit.paste'), enabled: editable },
    inEditor ? { label: t(IS_MAC ? 'menu.edit.pasteMatchStyle' : 'menu.edit.pastePlain'), enabled: editable, click: () => doc.win.webContents.send('menu', 'pastePlain') }
      : { role: 'pasteAndMatchStyle', label: t(IS_MAC ? 'menu.edit.pasteMatchStyle' : 'menu.edit.pastePlain'), enabled: editable },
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

// The template itself (per platform) is src/main/menu.js.
function buildMenu() {
  const template = menuTemplate({
    platform: process.platform,
    t,
    recent: recentSubmenu(),
    spelling: settings.load().spelling,
    report: support.menuItem(),
    updates: updater.menuItem(),
    actions: {
      send: sendMenu,
      about: () => about.open(),
      settings: openSettings,
      newDoc: () => { support.track('file.new'); createWindow(); },
      open: () => { support.track('file.open'); openDialog(BrowserWindow.getFocusedWindow()); },
      close: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); },
      setSpelling: checked => applySettings({ spelling: checked }),
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Applies a settings change everywhere without a restart.
function applySettings(patch) {
  const s = settings.update(patch);
  i18n.setLanguage(s.language);
  setupSpelling(s);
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

// The hidden print view only asks for its document and reports when its pages are painted.
function printViewIpc(job, channel, args) {
  if (channel === 'doc:init') {
    const bytes = job.bytes;
    job.bytes = null;
    return { printView: true, name: displayName(job.doc), fileName: 'document.docx', bytes: new Uint8Array(bytes), userName: fullUserName(), language: i18n.getLanguage(), spelling: false };
  }
  if (channel === 'print:ready') { job.resolve(args[0] || {}); return true; }
  if (channel === 'alert') { console.error('[tekst] print view:', args.join(' ')); return null; }
  return null;
}

// Paper of a new blank document from the system region (not the UI language): app.getLocaleCountryCode() is the
// macOS Region / the Windows regional format's country; when it is empty, the country of the system locale.
// TEKST_REGION overrides it in the smoke harness only.
function systemCountry() {
  if (TEST_MODE && process.env.TEKST_REGION) return process.env.TEKST_REGION;
  let cc = '';
  try { cc = app.getLocaleCountryCode(); } catch (e) { /* unknown */ }
  if (!cc) { try { cc = paperLib.countryOfLocale(app.getSystemLocale()); } catch (e) { /* unknown */ } }
  return cc;
}
function newDocumentPaper() {
  return paperLib.defaultPaper(systemCountry());
}

// The name shown on comments and tracked changes: the macOS full name, else the account name (Windows: the account
// name; /usr/bin/id is macOS only).
let userNameCache = null;
function fullUserName() {
  if (userNameCache) return userNameCache;
  if (STORE_SHOTS) return 'Demo'; // screenshots never show the account's name
  let short = APP_NAME;
  try { short = os.userInfo().username || short; } catch (e) { /* no account info */ }
  if (!IS_MAC) { userNameCache = short; return short; }
  try {
    const full = require('child_process').execFileSync('/usr/bin/id', ['-F', short], { encoding: 'utf8', timeout: 2000 }).trim();
    userNameCache = full || short;
  } catch (e) { userNameCache = short; }
  return userNameCache;
}

function registerIpc() {
  handle('doc:init', doc => {
    const bytes = doc.bytes;
    doc.bytes = null; // the renderer owns the document from here on
    return {
      name: displayName(doc),
      fileName: doc.filePath ? path.basename(doc.filePath, path.extname(doc.filePath)) + '.docx' : null,
      bytes: bytes ? new Uint8Array(bytes) : null,
      paper: bytes ? null : newDocumentPaper(), // only a new blank document gets the region's paper
      userName: fullUserName(),
      language: i18n.getLanguage(),
      spelling: settings.load().spelling,
    };
  });
  handle('doc:print', (doc, bytes, kind) => exportOrPrint(doc, bytes, kind === 'pdf' ? 'pdf' : 'print'));
  handle('doc:dirty', (doc, dirty) => { doc.dirty = !!dirty; updateTitle(doc); return true; });
  handle('doc:save', (doc, bytes, saveAs) => { doc.saveStage = 'write'; return saveDoc(doc, bytes, saveAs); });
  handle('doc:saveStage', (doc, stage) => { doc.saveStage = String(stage); return true; });
  // Paste as plain text (the renderer pastes it into the editor itself); the smoke test sets doc.smokeClipboardText,
  // so tests never touch the system clipboard
  handle('clipboard:text', doc => (SMOKE && typeof doc.smokeClipboardText === 'string' ? doc.smokeClipboardText : clipboard.readText()));
  handle('edit:paste', doc => { doc.win.webContents.paste(); return true; });
  handle('doc:keepAwake', (doc, on) => { keepAwake(doc, !!on); return true; });
  handle('file', async (doc, cmd) => {
    if (cmd === 'new' || cmd === 'open') support.track('file.' + cmd);
    if (cmd === 'new') createWindow();
    else if (cmd === 'open') await openDialog(doc.win);
    return true;
  });
  handle('alert', (doc, message, detail) => {
    if (doc.silent) { doc.silentError = detail ? `${message} ${detail}` : message; return null; }
    return dialog.showMessageBox(doc.win, { type: 'warning', message, detail });
  });
  // pages never see or set the security-scoped bookmarks (settings.forPage / forPagePatch)
  ipcMain.handle('settings:get', () => settings.forPage());
  ipcMain.handle('settings:set', (_e, patch) => settings.forPage(applySettings(settings.forPagePatch(patch))));
  handle('renderer:ready', (doc, report) => { doc.resolveReady(report); return true; });
  handle('print:ready', () => true);
  handle('app:about', () => { about.open(); return true; }); // the Help tab's About button (as the menu item)
}

// Spelling. macOS: the system checker (its own languages; nothing is downloaded). Windows/Linux: Electron's Hunspell
// checker, whose dictionaries Electron would download from Google's CDN by default: Slova points the download URL at
// a closed loopback port instead (platform.NO_DICTIONARY_DOWNLOAD_URL), so nothing leaves the machine. Without a
// dictionary the checker reports no word as misspelt: spelling marks nothing and the right-click menu has no
// suggestions, but everything else works. Languages: English (US) + Croatian for a Bosnian/Croatian/Serbian UI or
// system (platform.spellCheckerLanguages), so a dictionary present in <userData>\Dictionaries is used.
let spellingSetUp = false;
function setupSpelling(s = settings.load()) {
  const ses = session.defaultSession;
  try { ses.setSpellCheckerEnabled(s.spelling); } catch (e) { /* not fatal */ }
  if (IS_MAC) return;
  try {
    if (!spellingSetUp) {
      spellingSetUp = true;
      ses.setSpellCheckerDictionaryDownloadURL(platformLib.NO_DICTIONARY_DOWNLOAD_URL);
      ses.on('spellcheck-dictionary-download-failure', (_e, lang) => console.warn('[tekst] no spelling dictionary for', lang, '(Slova does not download dictionaries)'));
      ses.on('spellcheck-dictionary-initialized', (_e, lang) => console.log('[tekst] spelling dictionary ready:', lang));
    }
    let system = [];
    try { system = app.getPreferredSystemLanguages(); } catch (e) { system = [app.getLocale()]; }
    const langs = platformLib.spellCheckerLanguages({ ui: s.language, system, available: ses.availableSpellCheckerLanguages || [] });
    if (langs.length && JSON.stringify(langs) !== JSON.stringify(ses.getSpellCheckerLanguages())) ses.setSpellCheckerLanguages(langs);
  } catch (e) { console.warn('[tekst] spelling setup failed', e.message); }
}

// Keep the editor fully offline: nothing may leave the machine.
function blockNetwork() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      console.error('[tekst] blocked network request', details.url);
      for (const d of docs.values()) if (d.blocked) d.blocked.push(details.url);
      callback({ cancel: true });
    },
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
}

// ------------------------------------------------------------------ lifecycle

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => access.releaseAll()); // Mac App Store copy: every document's file access ends
// macOS: stay running (the smoke test exits explicitly). Windows/Linux: closing the last window quits (not while the
// second process of --save-all-and-quit only waits for its result).
app.on('window-all-closed', () => { if (!SMOKE && !SMOKE_HOST && !secondary && platformLib.quitWhenAllWindowsClosed(process.platform)) app.quit(); });
app.on('activate', () => { if (appReady && docs.size === 0) createWindow(); });
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
});

// macOS, once after the update from Tekst 1.0.x: Squirrel installed Slova into the old Tekst.app, so the bundle renames
// itself to Slova.app and relaunches from there (legacy.js renamePlan says when). The relaunch is scheduled before the
// rename: Electron starts its relauncher helper right away, from the bundle's current path. Any failure leaves the app
// running as it is; the next launch tries again. Returns true when this process is about to exit.
function selfRename({ pendingFiles, args = [] }) {
  let plan;
  try {
    plan = legacy.renamePlan({ platform: process.platform, packaged: app.isPackaged, execPath: process.execPath, exists: f => fs.existsSync(f), pendingFiles, mas: MAS });
    if (plan.action !== 'rename') return { renamed: false, reason: plan.reason };
    fs.accessSync(path.dirname(plan.from), fs.constants.W_OK); // e.g. a standard user and an admin-owned folder: no relaunch scheduled
  } catch (e) {
    console.warn('[tekst] app rename skipped:', e.message);
    return { renamed: false, reason: e.message };
  }
  try {
    app.relaunch({ execPath: plan.relaunch, args });
    fs.renameSync(plan.from, plan.to);
  } catch (e) {
    // the scheduled relaunch then finds no Slova.app when this process quits, and does nothing
    console.warn('[tekst] app rename failed:', e.message);
    return { renamed: false, reason: e.message };
  }
  console.log('[tekst] renamed', plan.from, '->', plan.to, '; relaunching');
  app.exit(0);
  return { renamed: true, plan };
}

// --smoke-rename / --smoke-rename-done (see SMOKE_RENAME): no windows, no Dock icon
function runSmokeRename() {
  try { app.dock.hide(); } catch (e) { /* not fatal */ }
  const resultPath = path.resolve(argValue(process.argv, '--result'));
  if (SMOKE_RENAME === 'rename') {
    const r = selfRename({ pendingFiles: [], args: ['--smoke-rename-done', '--result', resultPath] });
    if (!r.renamed) { writeJsonAtomic(resultPath, { stage: 'rename', renamed: false, reason: r.reason, execPath: process.execPath }); app.exit(1); }
    return;
  }
  const userData = app.getPath('userData');
  let lock = false;
  try { fs.lstatSync(path.join(userData, 'SingletonLock')); lock = true; } catch (e) { /* none (Windows has no such file) */ }
  const s = settings.load();
  writeJsonAtomic(resultPath, {
    stage: 'done', execPath: process.execPath, name: app.getName(), appData: app.getPath('appData'), userData, lock,
    settings: { language: s.language, spelling: s.spelling, recent: s.recent },
    again: legacy.renamePlan({ platform: process.platform, packaged: app.isPackaged, execPath: process.execPath, exists: f => fs.existsSync(f), pendingFiles: [] }),
  });
  app.exit(0);
}

app.whenReady().then(async () => {
  if (secondary) return;
  if (SMOKE_RENAME) return runSmokeRename();
  if (!TEST_MODE && selfRename({ pendingFiles: [...pendingOpen, ...argvFiles(process.argv)] }).renamed) return;
  blockNetwork();
  i18n.setLanguage(settings.load().language);
  setupSpelling();
  registerIpc();
  buildMenu();
  appReady = true;
  const files = [...pendingOpen, ...argvFiles(process.argv)];
  pendingOpen = [];
  if (STORE_SHOTS) return require('./store-shots').runStoreShots({ files, openPath, applySettings });
  if (SMOKE && MAS) { // a Mac App Store copy's smoke run (smoke-mas.js): what the sandbox changes
    return require('./smoke-mas').runMasSmoke({
      files, openPath, docs, createWindow, fullUserName, access, updater, noLock: !masFiles.useSingleInstanceLock({ mas: MAS }), saveAll: SAVE_ALL,
      renamePlan: () => legacy.renamePlan({ platform: process.platform, packaged: app.isPackaged, execPath: process.execPath, exists: f => fs.existsSync(f), pendingFiles: [], mas: MAS }),
    });
  }
  if (SMOKE) return require('./smoke').runSmoke({ files, openPath, docs, applySettings, about, support, updater });
  if (SMOKE_HOST) return require('./smoke').runSaveAllHost({ files, openPath, docs, createWindow, applySettings });
  for (const f of files) await openPath(f);
  if (docs.size === 0) createWindow();
  // diagnostics: `start` event and send timer when opted in; otherwise, once, the opt-in prompt a few seconds later
  // the focused or first document window: the first-run prompt and an automatic update prompt open over it
  const docWindow = () => { const d = focusedDoc() || [...docs.values()][0]; return d ? d.win : null; };
  support.afterLaunch(docWindow);
  // update checks: 20 s after launch, then every 6 h, unless switched off in Settings
  updater.afterLaunch(docWindow);
});
