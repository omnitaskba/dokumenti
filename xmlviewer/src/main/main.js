'use strict';
// XML Prikaz, main process: one window per file (as Skripta: src/main/main.js there), view only. The page parses the
// file in a worker (src/renderer/src/parse-worker.js); main only reads the bytes (open-file.js) and hands them over.
const { app, BrowserWindow, Menu, dialog, ipcMain, session, clipboard, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const i18n = require('../i18n');
const settings = require('./settings');
const recent = require('./recent');
const bookmarks = require('./bookmarks');
const platform = require('./platform');
const openFile = require('./open-file');
const { menuTemplate } = require('./menu');

const { t } = i18n;
const pkg = require('../../package.json');
app.setName('XML Prikaz');
// Windows: the taskbar groups windows and the installer's shortcuts by this id (package.json bundleId); not in a
// Microsoft Store copy (the package gives the identity there)
if (process.platform === 'win32' && !require('./generated/update-core').isStoreCopy()) app.setAppUserModelId(pkg.bundleId);

const OPENABLE = ['xml']; // the Open dialog's filter; any file can still be opened ("All Files", drag and drop, Open With)
// A Mac App Store copy: Electron's MAS build (process.mas), running in the App Sandbox. It may read a file outside its
// container only once the user picked, dropped or opened it; Open Recent keeps security-scoped bookmarks for after a
// restart (bookmarks.js). Everything else behaves as in the direct-download app; the shared updater is off
// (update-core.js isStoreCopy).
const MAS = process.mas === true;
const STORE_SHOTS = process.argv.includes('--store-shots'); // the Microsoft Store screenshots (src/main/store-shots.js)
const SMOKE = process.argv.includes('--smoke-test') || STORE_SHOTS;
const TEST_MODE = SMOKE;
// The smoke test must never touch the user's real settings: a throwaway profile (and with it its own single-instance lock)
if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(process.env.XMLVIEWER_TMP || os.tmpdir(), 'xmlviewer-smoke-profile-')));
if (process.env.XMLVIEWER_USER_DATA) app.setPath('userData', path.resolve(process.env.XMLVIEWER_USER_DATA));
// Test runs work in fully transparent windows that let clicks through: shown (inactive, so Chromium paints) but never
// over the user's work, never catching a click or taking focus (test input goes to their webContents directly).
// XMLVIEWER_TEST_VISIBLE=1 shows them.
if (TEST_MODE && !process.env.XMLVIEWER_TEST_VISIBLE) app.on('browser-window-created', (_e, w) => { try { w.setOpacity(0); w.setIgnoreMouseEvents(true); } catch (err) { /* ignore */ } });

const docs = new Map(); // webContents.id -> doc
let pendingOpen = [];
let appReady = false;
let secondary = false;

// Report a problem / request a feature, and opt-in diagnostics (shared Dokumenti code, copied by scripts/sync-ui.js).
// Never reaches the network in test runs unless DOKUMENTI_SERVER points at a local stub. File events carry only
// action, format, ok, error class and a size bucket; usage ids are fixed strings (never names, paths or text).
const support = require('./generated/support-main')({
  app: 'xmlviewer', pkg, dataApp: 'xmlviewer', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().diagnostics, set: d => settings.update({ diagnostics: d }) },
  // a page error while its document loads gets that file's structural fingerprint (never its name or content)
  docFile: wc => { const d = docs.get(wc.id); return (d && d.filePath) || null; },
});
// In-app updater (shared Dokumenti code): "Check for Updates…", the update window, the Settings "Updates" block. XML
// Viewer never has unsaved work: nothing to save before a restart.
const updater = require('./generated/update-main')({
  app: 'xmlviewer', pkg, dataApp: 'xmlviewer', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().updates, set: u => settings.update({ updates: u }) },
  saveAll: async () => ({ saved: [], open: openFiles(), errors: [] }),
  isDirty: () => false,
  prepareQuit: () => {},
});
// About window + licence / third-party notices viewer (shared Dokumenti code)
const about = require('./generated/about-main')({
  t: Object.assign((key, vars) => t(key, vars), { lang: () => i18n.getLanguage() }),
  pkg, root: path.join(__dirname, '..', '..'), dataApp: 'xmlviewer', smoke: TEST_MODE,
  report: support.aboutReport(),
});

// macOS may deliver files before 'ready' (Finder "Open With", `open -a`, a drop on the Dock icon)
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (secondary) return;
  if (appReady) openFilesNow([file]);
  else pendingOpen.push(file);
});

// The files named on a command line (Windows: Explorer's "Open with" / a double-click; a second start forwards its argv)
function argvFiles(argv, cwd = process.cwd()) {
  return platform.argvFiles(argv, { cwd, isFile: f => fs.statSync(f).isFile(), platform: process.platform });
}

// ------------------------------------------------------------------ single instance
// (not in a Mac App Store copy: LaunchServices keeps one instance there, see platform.useSingleInstanceLock)
if (!SMOKE && platform.useSingleInstanceLock({ mas: MAS })) {
  if (!app.requestSingleInstanceLock()) { secondary = true; app.exit(0); }
}
app.on('second-instance', (_e, argv, cwd) => {
  const files = argvFiles(argv, cwd);
  if (!appReady) { pendingOpen.push(...files); return; }
  if (files.length) { openFilesNow(files); return; }
  const doc = [...docs.values()][0];
  if (doc) reveal(doc.win); else createWindow();
});

// ------------------------------------------------------------------ windows

const openFiles = () => [...docs.values()].filter(d => !d.win.isDestroyed() && d.filePath).map(d => d.filePath);

function updateTitle(doc) {
  if (doc.win.isDestroyed()) return;
  const name = doc.filePath ? path.basename(doc.filePath) : t('doc.untitled');
  doc.win.setTitle(doc.filePath ? platform.windowTitle({ platform: process.platform, name, appName: 'XML Prikaz' }) : name);
  if (process.platform === 'darwin') doc.win.setRepresentedFilename(doc.filePath || '');
}

// The window ground before the page paints: --surface-window from the shared Dokumenti tokens (light or dark)
function windowGround() {
  const dark = nativeTheme.shouldUseDarkColors;
  try {
    const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'generated', 'tokens.css'), 'utf8');
    const block = dark ? css.slice(css.indexOf('[data-theme="dark"]')) : css;
    const m = block.match(/--surface-window:\s*(#[0-9a-fA-F]{6})/);
    if (m) return m[1];
  } catch (e) { /* fall through */ }
  return dark ? '#0c111b' : '#cfd8e6';
}

// Brings a window forward. In a test run it is only shown, never focused: the user works on this Mac while the tests
// run, and a test window must never take the keyboard or come to the front.
function reveal(win) {
  if (TEST_MODE) { win.showInactive(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(file = null, bytes = null) {
  const focused = BrowserWindow.getFocusedWindow();
  const opts = {
    width: 1100,
    height: 760,
    minWidth: 560,
    minHeight: 360,
    show: false,
    backgroundColor: windowGround(),
    title: 'XML Prikaz',
    tabbingIdentifier: 'xmlviewer', // macOS: windows join as tabs when the system prefers tabs
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !SMOKE,
    },
  };
  if (focused) {
    const [x, y] = focused.getPosition();
    opts.x = x + 24;
    opts.y = y + 24;
  }
  const win = new BrowserWindow(opts);
  const doc = { win, filePath: file, bytes, failed: false, openedAt: Date.now(), report: null };
  doc.ready = new Promise(resolve => { doc.resolveReady = resolve; });
  const id = win.webContents.id;
  docs.set(id, doc);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => (TEST_MODE ? win.showInactive() : win.show()));
  win.on('page-title-updated', e => e.preventDefault());
  win.on('closed', () => docs.delete(id));
  updateTitle(doc);
  return doc;
}

// A window without a shown file (the empty window, or one whose file was not well-formed): a file opened next to it
// replaces it
const replaceable = () => [...docs.values()].find(d => !d.win.isDestroyed() && (!d.filePath || d.failed));

async function openFilesNow(files) {
  for (const f of files) await openPath(f);
  if (docs.size === 0 && !SMOKE) createWindow();
}

// THE way a file is opened, for every route (File ▸ Open, command line, second launch, macOS open-file / Dock, drag and
// drop, Open Recent): readXml (open-file.js). A file that cannot be read shows the friendly message with its name only,
// opens no window and leaves Open Recent. Whether it is XML the page decides (and shows the reason and line).
// bookmark: the Open dialog's security-scoped bookmark for this file (Mac App Store copies only; kept for Open Recent).
// In a Mac App Store copy a file with a stored bookmark is read inside start/stop access (bookmarks.withAccess).
async function openPath(file, { smokeDialog = null, bookmark = null } = {}) {
  file = path.resolve(file);
  for (const d of docs.values()) {
    if (d.filePath === file && !d.win.isDestroyed()) { reveal(d.win); return d; }
  }
  const t0 = Date.now();
  let bytes;
  try {
    bytes = MAS
      ? bookmarks.withAccess(settings.load().bookmarks, file, () => openFile.readXml(file), bm => app.startAccessingSecurityScopedResource(bm))
      : openFile.readXml(file);
    support.fileEvent({ action: 'open', format: file, ok: true, size: bytes.length });
  } catch (e) {
    support.fileEvent({ action: 'open', format: file, ok: false, error: e, size: 0, path: file, stage: 'read', box: !TEST_MODE });
    console.error('[xmlviewer] open failed:', e.message); // the raw error (with its path) only here
    const forgotten = forgetRecent(file);
    const detail = openFile.openErrorDetail(e, t) + (forgotten ? '\n\n' + t('dialog.openError.removedFromRecent') : '');
    const box = { type: 'error', message: t('dialog.openFailed', { name: path.basename(file) }), detail };
    if (smokeDialog) smokeDialog(box); else if (!TEST_MODE) await support.failureBox(null, box);
    return null;
  }
  noteRecent(file, bookmark);
  console.log('[xmlviewer] opened', file);
  const reuse = replaceable();
  const doc = createWindow(file, bytes);
  doc.openedAt = t0;
  if (reuse) reuse.win.close();
  return doc;
}

async function openDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('filter.xml'), extensions: OPENABLE }, { name: t('filter.all'), extensions: ['*'] }],
    securityScopedBookmarks: MAS, // Mac App Store copies: one bookmark per path, for Open Recent after a restart
  });
  if (!r.canceled) for (const [i, f] of r.filePaths.entries()) await openPath(f, { bookmark: (r.bookmarks || [])[i] || null });
}

function docWindow() {
  const d = focusedDoc() || [...docs.values()].find(x => !x.win.isDestroyed());
  return d && !d.win.isDestroyed() ? d.win : null;
}

function focusedDoc() {
  const win = BrowserWindow.getFocusedWindow();
  return win ? docs.get(win.webContents.id) : null;
}

// ------------------------------------------------------------------ open recent

// A Mac App Store copy lists only files it can open again after a restart: those with a bookmark from the Open dialog
// (now or earlier). A file that came by double-click, drag and drop or open-file still goes on the system's recent list
// (app.addRecentDocument: the Dock menu, which keeps its own bookmarks).
function noteRecent(file, bookmark = null) {
  if (TEST_MODE && !process.env.XMLVIEWER_TEST_RECENT) return;
  const s = settings.load();
  if (MAS && !bookmarks.isBookmark(bookmark) && !bookmarks.isBookmark(s.bookmarks[path.resolve(file)])) {
    if (!TEST_MODE) app.addRecentDocument(file);
    return;
  }
  const next = recent.addRecent(s.recent, file, { tmpDirs: [os.tmpdir(), app.getPath('temp')] });
  const marks = MAS ? bookmarks.remember(s.bookmarks, path.resolve(file), bookmark, next) : s.bookmarks;
  if (JSON.stringify(next) === JSON.stringify(s.recent) && JSON.stringify(marks) === JSON.stringify(s.bookmarks)) return;
  settings.update({ recent: next, bookmarks: marks }); // settings-schema.js drops bookmarks of files no longer listed
  if (!TEST_MODE) app.addRecentDocument(file);
  buildMenu();
}

function forgetRecent(file) {
  const list = settings.load().recent || [];
  const next = recent.removeRecent(list, file, { pathImpl: process.platform === 'win32' ? path.win32 : path });
  if (next.length === list.length) return false;
  settings.update({ recent: next });
  buildMenu();
  return true;
}

function clearRecent() {
  settings.update({ recent: [] });
  if (!TEST_MODE) app.clearRecentDocuments();
  buildMenu();
}

function recentSubmenu() {
  // a Mac App Store copy cannot even look at a file outside its container without the bookmark's access: an entry with
  // a bookmark is listed, and opening it reports a file that has gone (openPath)
  const s = settings.load();
  const list = recent.existingRecent(s.recent, MAS ? f => bookmarks.isBookmark(s.bookmarks[f]) : f => fs.existsSync(f));
  const names = list.map(f => path.basename(f));
  const items = list.map((f, i) => ({
    label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${path.basename(path.dirname(f))}` : names[i],
    click: () => openPath(f),
  }));
  if (items.length) items.push({ type: 'separator' });
  items.push({ id: 'clearRecent', label: t('menu.file.clearRecent'), enabled: list.length > 0, click: clearRecent });
  return items;
}

// ------------------------------------------------------------------ context menu of a row

// The page asks for it on right-click (with the row it is for); resolves with the chosen command or null.
// Smoke runs answer through doc.smokeContextMenu (never a real menu).
function contextMenu(doc, { hasChildren = false, hasAttributes = false } = {}) {
  const items = [
    { id: 'copyValue', label: t('ctx.copyValue') },
    { id: 'copyXml', label: t('ctx.copyXml') },
    { id: 'copyPath', label: t('ctx.copyPath') },
    { id: 'copyAttributes', label: t('ctx.copyAttributes'), enabled: !!hasAttributes },
    { type: 'separator' },
    { id: 'expandChildren', label: t('ctx.expandChildren'), enabled: !!hasChildren },
    { id: 'collapseChildren', label: t('ctx.collapseChildren'), enabled: !!hasChildren },
  ];
  doc.lastContextMenu = items.map(i => i.label || i.type);
  if (doc.smokeContextMenu) return Promise.resolve(doc.smokeContextMenu(items));
  return new Promise((resolve) => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const menu = Menu.buildFromTemplate(items.map(i => (i.type ? i : { ...i, click: () => finish(i.id) })));
    // the close callback can come before the click: give the click a moment
    menu.popup({ window: doc.win, callback: () => setTimeout(() => finish(null), 100) });
  });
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

function buildMenu() {
  const template = menuTemplate({
    platform: process.platform, t,
    actions: {
      send: sendMenu, about: () => about.open(), settings: openSettings,
      open: () => { support.track('file.open'); openDialog(BrowserWindow.getFocusedWindow()); },
      close: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); },
    },
    recent: recentSubmenu(),
    report: support.menuItem(),
    update: updater.menuItem(),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Applies a settings change everywhere without a restart.
function applySettings(patch) {
  const s = settings.update(patch);
  i18n.setLanguage(s.language);
  buildMenu();
  about.refresh();
  support.refresh();
  updater.refresh();
  for (const d of docs.values()) {
    updateTitle(d);
    if (!d.win.isDestroyed()) d.win.webContents.send('settings:changed', forPage(s));
  }
  return s;
}

// What a page sees of the settings: everything but the security-scoped bookmarks (main.js alone uses those)
function forPage(s) {
  const { bookmarks: _b, ...rest } = s || {};
  return rest;
}

// ------------------------------------------------------------------ IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    const doc = docs.get(e.sender.id);
    if (!doc) return null;
    return fn(doc, ...args);
  });
}

function registerIpc() {
  handle('doc:init', (doc) => {
    const bytes = doc.bytes;
    doc.bytes = null; // the page owns the file's content from here on
    const s = settings.load();
    return {
      name: doc.filePath ? path.basename(doc.filePath) : null, bytes, language: i18n.getLanguage(), nameColumn: s.nameColumn, attrColumns: s.attrColumns,
      smoke: SMOKE,
    };
  });
  // the page has drawn its first rows (or the error / empty state); report: { rows, nodes, parseMs, … } or { error }
  handle('renderer:ready', (doc, report) => {
    doc.report = { ...(report || {}), openMs: Date.now() - doc.openedAt };
    doc.resolveReady(doc.report);
    return true;
  });
  // not well-formed: the page shows the reason and line; the file leaves Open Recent, and the window is replaced by
  // the next file opened
  handle('doc:failed', (doc, why) => {
    doc.failed = true;
    // the parser's reason (its template; element names are replaced by the diagnostics scrubber) and a line bucket
    // (diagExpected: the user's file, not a failure of the app: the slim diagnostics event only, never the offer to send
    // a report)
    const reason = why && typeof why.reason === 'string' ? why.reason.slice(0, 200) : 'malformed';
    const line = why && Number.isFinite(why.line) ? why.line : null;
    support.fileEvent({ action: 'open', format: doc.filePath || 'none', ok: false, error: Object.assign(new Error('XML not well-formed: ' + reason), { code: 'EXML', name: 'XmlError', diagExpected: true }),
      size: 0, path: doc.filePath || undefined, stage: 'parse', window: null,
      context: { xml: { failLine: line === null ? null : line <= 1 ? '1' : line <= 10 ? '2-10' : line <= 1000 ? '11-1000' : '1000+' } } });
    if (doc.filePath) forgetRecent(doc.filePath);
    return true;
  });
  handle('clipboard:write', async (doc, text) => {
    if (typeof text !== 'string') return false;
    await clipboard.writeText(text); // Electron 45: the asynchronous (W3C-style) clipboard
    return true;
  });
  handle('tree:context', (doc, opts) => contextMenu(doc, opts || {}));
  handle('file', async (doc, cmd) => {
    if (cmd === 'open') { support.track('file.open'); await openDialog(doc.win); }
    if (cmd === 'close' && !doc.win.isDestroyed()) doc.win.close();
    return true;
  });
  // the file menu's recent files (only files on the Open Recent list)
  handle('file:open-recent', async (_doc, file) => {
    if (!(settings.load().recent || []).includes(file)) return false;
    return !!(await openPath(file));
  });
  handle('file:open-dropped', async (_doc, paths) => {
    for (const f of (Array.isArray(paths) ? paths : []).filter(x => typeof x === 'string' && x)) await openPath(f);
    return true;
  });
  handle('help:about', () => { about.open(); return true; });
  handle('ui:column', (_doc, px) => { settings.update({ nameColumn: Number(px) }); return true; });
  // the three-column split (documents with attributes): { name, attrs } shares of the width; settings-schema.js checks them
  handle('ui:columns', (_doc, c) => { settings.update({ attrColumns: c && typeof c === 'object' ? { name: Number(c.name), attrs: Number(c.attrs) } : null }); return true; });
  handle('alert', (doc, message, detail) => {
    if (TEST_MODE) { console.error('[xmlviewer] alert:', message, detail || ''); return null; }
    return dialog.showMessageBox(doc.win, { type: 'warning', message, detail });
  });
  ipcMain.handle('settings:get', () => forPage(settings.load()));
  // the page may change its own settings, never the bookmarks
  ipcMain.handle('settings:set', (_e, patch) => { const { bookmarks: _b, ...rest } = patch || {}; return forPage(applySettings(rest)); });
}

// Fully offline in the windows: nothing may leave the machine from a page (the shared support and update modules use
// the main process's own fetch, only when the user asked for it or opted in).
function blockNetwork() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      console.error('[xmlviewer] blocked network request', details.url);
      callback({ cancel: true });
    },
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
}

// ------------------------------------------------------------------ lifecycle

// macOS keeps running without windows; on Windows/Linux closing the last window quits (the smoke test exits itself)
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
  registerIpc();
  buildMenu();
  appReady = true;
  const files = [...pendingOpen, ...argvFiles(process.argv)];
  pendingOpen = [];
  if (STORE_SHOTS) return require('./store-shots').runStoreShots({ files, openPath, applySettings });
  if (SMOKE) return require('./smoke').runSmoke({ files, openPath, docs, createWindow, applySettings, about, support, updater });
  await openFilesNow(files);
  support.afterLaunch(docWindow);
  updater.afterLaunch(docWindow);
});
