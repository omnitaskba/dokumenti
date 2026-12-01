'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const i18n = require('../i18n');
const settings = require('./settings');
const { saveTarget, stalledSaveMessage } = require('./save-target');
const recent = require('./recent');

const { t } = i18n;
app.setName('Tekst');

const DOCX = ['docx'];
const CONVERTED = ['doc', 'rtf', 'odt']; // converted to .docx with macOS textutil on open
const OPENABLE = [...DOCX, ...CONVERTED];
const SMOKE = process.argv.includes('--smoke-test');
// `--save-all-and-quit [--result <json>]`: ask the running instance to save everything and quit.
const SAVE_ALL = process.argv.includes('--save-all-and-quit');
// Smoke-harness host for the save-all test (see smoke.js runSaveAllHost); needs TEKST_USER_DATA.
const SMOKE_HOST = process.argv.includes('--smoke-saveall-host');
const TEST_MODE = SMOKE || SMOKE_HOST;
// The smoke test must never touch the user's real settings: give it a throwaway profile.
if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-smoke-profile-')));
// Test isolation: a separate profile (and with it a separate single-instance lock) and Documents folder.
if (process.env.TEKST_USER_DATA) app.setPath('userData', path.resolve(process.env.TEKST_USER_DATA));
if (process.env.TEKST_DOCUMENTS_DIR) app.setPath('documents', path.resolve(process.env.TEKST_DOCUMENTS_DIR));
if (SMOKE_HOST && !process.env.TEKST_USER_DATA) { console.error('--smoke-saveall-host needs TEKST_USER_DATA'); process.exit(2); }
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
});
// In-app updater (shared Dokumenti code, copied by scripts/sync-ui.js): "Check for Updates…", the update window, the
// Settings "Updates" block; installs by saving every document like --save-all-and-quit (saveAllDocs), then restarting.
const updater = require('./generated/update-main')({
  app: 'tekst', pkg: require('../../package.json'), dataApp: 'tekst', testMode: TEST_MODE, lang: () => i18n.getLanguage(),
  settings: { get: () => settings.load().updates, set: u => settings.update({ updates: u }) },
  saveAll: () => saveAllDocs(),
  prepareQuit: () => { quitting = true; for (const d of docs.values()) d.forceClose = true; },
});
// About window + licence / third-party notices viewer (shared Dokumenti code, copied by scripts/sync-ui.js)
const about = require('./generated/about-main')({
  t: Object.assign((key, vars) => t(key, vars), { lang: () => i18n.getLanguage() }),
  pkg: require('../../package.json'), root: path.join(__dirname, '..', '..'), dataApp: 'tekst', smoke: TEST_MODE,
  report: support.aboutReport(),
});

// macOS may deliver files before 'ready' (Finder "Open With", `open -a`)
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (secondary) return;
  if (appReady) openPath(file);
  else pendingOpen.push(file);
});

function argvFiles(argv, cwd = process.cwd()) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a || a.startsWith('-')) { if (a === '--smoke-out' || a === '--result') i++; continue; }
    const f = path.resolve(cwd, a);
    try { if (fs.statSync(f).isFile() && OPENABLE.includes(ext(f))) out.push(f); } catch (e) { /* not a file */ }
  }
  return out;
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
if (!SMOKE) {
  const resultPath = SAVE_ALL ? path.resolve(argValue(process.argv, '--result') || path.join(os.tmpdir(), `tekst-save-all-${process.pid}.json`)) : null;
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
      console.error('[tekst] no answer from the running instance within 120 s');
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
  if (files.length) { for (const f of files) openPath(f); return; }
  const doc = [...docs.values()][0];
  if (doc) { doc.win.show(); doc.win.focus(); } else createWindow();
});

function ext(file) {
  return path.extname(file).slice(1).toLowerCase();
}

// ------------------------------------------------------------------ documents

function textutilToDocx(file) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-')), path.basename(file, path.extname(file)) + '.docx');
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/textutil', ['-convert', 'docx', '-output', out, file], (err, _stdout, stderr) => {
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
  throw Object.assign(new Error(t('dialog.unsupported', { ext: format })), { unsupported: true });
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return undefined; }
}

function displayName(doc) {
  if (doc.filePath) return path.basename(doc.filePath);
  return doc.untitled === 1 ? t('doc.untitled') : t('doc.untitledN', { n: doc.untitled });
}

function updateTitle(doc) {
  if (doc.win.isDestroyed()) return;
  doc.win.setTitle(displayName(doc) + (doc.dirty ? ' — ' + t('doc.edited') : ''));
  doc.win.setDocumentEdited(doc.dirty);
  doc.win.setRepresentedFilename(doc.filePath || '');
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
    title: 'Tekst',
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
  win.on('closed', () => docs.delete(id));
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

async function openPath(file) {
  file = path.resolve(file);
  for (const d of docs.values()) {
    if (d.filePath === file) { d.win.show(); d.win.focus(); return d; }
  }
  let loaded;
  try {
    loaded = await loadFile(file);
    support.fileEvent({ action: 'open', format: ext(file), ok: true, size: loaded.bytes.length });
  } catch (e) {
    support.fileEvent({ action: 'open', format: ext(file), ok: false, error: e, errorClass: e.unsupported ? 'Unsupported' : undefined, size: fileSize(file) });
    if (SMOKE) console.error('[tekst] open failed', e.message);
    else await dialog.showMessageBox({ type: 'error', message: t('dialog.openFailed', { name: path.basename(file) }), detail: e.message });
    return null;
  }
  noteRecent(file);
  console.log('[tekst] opened', file);
  const reuse = freshUntitled();
  const doc = createWindow(file, loaded);
  if (reuse) reuse.win.close(); // replace the empty untitled window
  return doc;
}

async function openDialog(win) {
  const r = await dialog.showOpenDialog(win || undefined, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: t('filter.word'), extensions: OPENABLE }, { name: t('filter.all'), extensions: ['*'] }],
  });
  if (!r.canceled) for (const f of r.filePaths) await openPath(f);
}

function writeAtomic(target, bytes) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tekst-${process.pid}.tmp`);
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, target);
}

// Called by the renderer with the exported .docx bytes.
async function saveDoc(doc, bytes, saveAs) {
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
    const dir = doc.filePath ? path.dirname(doc.filePath) : app.getPath('documents');
    const r = await dialog.showSaveDialog(doc.win, {
      defaultPath: path.join(dir, base + '.docx'),
      filters: [{ name: t('filter.docx'), extensions: ['docx'] }],
    });
    if (r.canceled || !r.filePath) return false;
    target = r.filePath;
    if (!/\.docx$/i.test(target)) target += '.docx';
  }
  try {
    writeAtomic(target, Buffer.from(bytes));
    support.fileEvent({ action: 'save', format: 'docx', ok: true, size: bytes.byteLength || bytes.length });
  } catch (e) {
    support.fileEvent({ action: 'save', format: 'docx', ok: false, error: e, size: bytes.byteLength || bytes.length });
    if (doc.silent) doc.silentError = e.message;
    else await dialog.showMessageBox(doc.win, { type: 'error', message: t('dialog.saveFailed'), detail: e.message });
    return false;
  }
  if (!(SMOKE && doc.smokeTarget)) {
    doc.filePath = target;
    doc.format = 'docx';
    doc.canSaveInPlace = true;
    doc.untitled = null;
    noteRecent(target);
  }
  doc.savedTo = target;
  doc.dirty = false;
  updateTitle(doc);
  return true;
}

// SuperDoc's DOCX export waits for animation frames. Chromium stops those (and idle callbacks, and
// slows timers to once a second or less) in a window that is hidden, minimised, fully covered by
// other windows or on another Space, so an export started there never finishes: that is what made
// `--save-all-and-quit` time out while Tekst was in the background. Every export therefore runs with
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

// Saves every document with unsaved changes without any dialog (target from saveTarget()) and returns
// { saved: [{from, to}], open: [paths], errors: [] }. Used by --save-all-and-quit and by the updater before it restarts.
async function saveAllDocs() {
  const result = { saved: [], open: [], errors: [] };
  try {
    for (const doc of [...docs.values()]) {
      if (doc.win.isDestroyed()) continue;
      let dirty = doc.dirty;
      try { dirty = dirty || !!(await withTimeout(doc.win.webContents.executeJavaScript('window.__tekst && window.__tekst.isDirty()'), 5000, 'dirty check')); } catch (e) { /* keep main's flag */ }
      if (!dirty) continue;
      const from = doc.filePath || null;
      const label = from || displayName(doc);
      let to;
      keepAwake(doc, true);
      try {
        to = saveTarget(doc, { documentsDir: app.getPath('documents') });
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
function noteRecent(file) {
  if (TEST_MODE && !process.env.TEKST_TEST_RECENT) return;
  const next = recent.addRecent(settings.load().recent, file, { tmpDirs: [os.tmpdir(), app.getPath('temp')] });
  if (JSON.stringify(next) === JSON.stringify(settings.load().recent)) return;
  settings.update({ recent: next });
  if (!TEST_MODE) app.addRecentDocument(file);
  buildMenu();
}

function clearRecent() {
  settings.update({ recent: [] });
  if (!TEST_MODE) app.clearRecentDocuments();
  buildMenu();
}

function recentSubmenu() {
  const list = recent.existingRecent(settings.load().recent, f => fs.existsSync(f));
  const names = list.map(f => path.basename(f));
  const items = list.map((f, i) => ({
    // same name twice: add the folder, as macOS does
    label: names.filter(n => n === names[i]).length > 1 ? `${names[i]} — ${path.basename(path.dirname(f))}` : names[i],
    click: () => openPath(f),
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
      if (!success && reason && reason !== 'cancelled') console.error('[tekst] print failed:', reason);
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
      const dir = doc.filePath ? path.dirname(doc.filePath) : app.getPath('documents');
      const r = await dialog.showSaveDialog(doc.win, { defaultPath: path.join(dir, base + '.pdf'), filters: [{ name: t('filter.pdf'), extensions: ['pdf'] }] });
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
    if (!SMOKE) await dialog.showMessageBox(doc.win, { type: 'error', message: t(kind === 'pdf' ? 'dialog.pdfFailed' : 'dialog.printFailed'), detail: e.message });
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

// Editor shortcuts are handled inside the page by SuperDoc itself; the menu only displays them
// (registerAccelerator: false) and runs the same command when picked with the mouse.
function editorItem(label, accelerator, cmd) {
  return { label, accelerator, registerAccelerator: false, click: sendMenu(cmd) };
}

function openSettings() {
  let doc = focusedDoc() || [...docs.values()][0];
  if (!doc) doc = createWindow();
  doc.win.show();
  doc.win.focus();
  doc.win.webContents.send('menu', 'settings');
}

function buildMenu() {
  const template = [
    {
      label: 'Tekst',
      submenu: [
        { id: 'about', label: t('menu.app.about'), click: () => about.open() },
        updater.menuItem(),
        { type: 'separator' },
        { id: 'settings', label: t('menu.app.settings'), accelerator: 'CmdOrCtrl+,', click: openSettings },
        { type: 'separator' },
        { role: 'services', label: t('menu.app.services') },
        { type: 'separator' },
        { role: 'hide', label: t('menu.app.hide') },
        { role: 'hideOthers', label: t('menu.app.hideOthers') },
        { role: 'unhide', label: t('menu.app.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.app.quit') },
      ],
    },
    {
      id: 'file',
      label: t('menu.file'),
      submenu: [
        { id: 'new', label: t('menu.file.new'), accelerator: 'CmdOrCtrl+N', click: () => { support.track('file.new'); createWindow(); } },
        { id: 'open', label: t('menu.file.open'), accelerator: 'CmdOrCtrl+O', click: () => { support.track('file.open'); openDialog(BrowserWindow.getFocusedWindow()); } },
        { id: 'openRecent', label: t('menu.file.openRecent'), submenu: recentSubmenu() },
        { type: 'separator' },
        { id: 'close', label: t('menu.file.close'), accelerator: 'CmdOrCtrl+W', click: () => { const w = BrowserWindow.getFocusedWindow(); if (w) w.close(); } },
        { id: 'save', label: t('menu.file.save'), accelerator: 'CmdOrCtrl+S', click: sendMenu('save') },
        { id: 'saveAs', label: t('menu.file.saveAs'), accelerator: 'Shift+CmdOrCtrl+S', click: sendMenu('saveAs') },
        { type: 'separator' },
        { id: 'exportPdf', label: t('menu.file.exportPdf'), accelerator: 'Shift+CmdOrCtrl+E', click: sendMenu('exportPdf') },
        { id: 'print', label: t('menu.file.print'), accelerator: 'CmdOrCtrl+P', click: sendMenu('print') },
      ],
    },
    {
      id: 'edit',
      label: t('menu.edit'),
      submenu: [
        editorItem(t('menu.edit.undo'), 'CmdOrCtrl+Z', 'undo'),
        editorItem(t('menu.edit.redo'), 'Shift+CmdOrCtrl+Z', 'redo'),
        { type: 'separator' },
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
        { type: 'separator' },
        { id: 'find', ...editorItem(t('menu.edit.find'), 'CmdOrCtrl+F', 'find') },
        { id: 'findReplace', ...editorItem(t('menu.edit.findReplace'), 'Alt+CmdOrCtrl+F', 'findReplace') },
        editorItem(t('menu.edit.findNext'), 'CmdOrCtrl+G', 'findNext'),
        editorItem(t('menu.edit.findPrevious'), 'Shift+CmdOrCtrl+G', 'findPrevious'),
        { type: 'separator' },
        { id: 'spelling', label: t('menu.edit.spelling'), type: 'checkbox', checked: settings.load().spelling, click: (item) => applySettings({ spelling: item.checked }) },
        { id: 'wordCount', label: t('menu.edit.wordCount'), click: sendMenu('wordCount') },
      ],
    },
    {
      id: 'insert',
      label: t('menu.insert'),
      submenu: [
        { id: 'pageBreak', ...editorItem(t('menu.insert.pageBreak'), 'CmdOrCtrl+Enter', 'pageBreak') },
        { id: 'link', ...editorItem(t('menu.insert.link'), 'CmdOrCtrl+K', 'link') },
      ],
    },
    {
      id: 'format',
      label: t('menu.format'),
      submenu: [
        editorItem(t('menu.format.bold'), 'CmdOrCtrl+B', 'bold'),
        editorItem(t('menu.format.italic'), 'CmdOrCtrl+I', 'italic'),
        editorItem(t('menu.format.underline'), 'CmdOrCtrl+U', 'underline'),
        editorItem(t('menu.format.strikethrough'), 'Shift+CmdOrCtrl+X', 'strikethrough'),
        { type: 'separator' },
        editorItem(t('menu.format.alignLeft'), 'CmdOrCtrl+L', 'alignLeft'),
        editorItem(t('menu.format.alignCenter'), 'CmdOrCtrl+E', 'alignCenter'),
        editorItem(t('menu.format.alignRight'), 'CmdOrCtrl+R', 'alignRight'),
        editorItem(t('menu.format.justify'), 'CmdOrCtrl+J', 'justify'),
        { type: 'separator' },
        editorItem(t('menu.format.bulletList'), 'Shift+CmdOrCtrl+8', 'bulletList'),
        editorItem(t('menu.format.numberedList'), 'Shift+CmdOrCtrl+7', 'numberedList'),
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        editorItem(t('menu.view.zoomIn'), 'CmdOrCtrl+=', 'zoomIn'),
        editorItem(t('menu.view.zoomOut'), 'CmdOrCtrl+-', 'zoomOut'),
        editorItem(t('menu.view.actualSize'), 'CmdOrCtrl+0', 'zoomReset'),
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.fullscreen') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: t('menu.view.devtools') },
      ],
    },
    {
      role: 'windowMenu',
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.window.minimize') },
        { role: 'zoom', label: t('menu.window.zoom') },
        { type: 'separator' },
        { role: 'front', label: t('menu.window.front') },
      ],
    },
    {
      id: 'help',
      role: 'help',
      label: t('menu.help'),
      submenu: [support.menuItem()],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Applies a settings change everywhere without a restart.
function applySettings(patch) {
  const s = settings.update(patch);
  i18n.setLanguage(s.language);
  try { session.defaultSession.setSpellCheckerEnabled(s.spelling); } catch (e) { /* not fatal */ }
  buildMenu();
  about.refresh();
  support.refresh();
  updater.refresh();
  for (const d of docs.values()) {
    updateTitle(d);
    if (!d.win.isDestroyed()) d.win.webContents.send('settings:changed', s);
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

// The name shown on comments and tracked changes: the macOS full name, else the account name.
let userNameCache = null;
function fullUserName() {
  if (userNameCache) return userNameCache;
  const short = os.userInfo().username;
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
      userName: fullUserName(),
      language: i18n.getLanguage(),
      spelling: settings.load().spelling,
    };
  });
  handle('doc:print', (doc, bytes, kind) => exportOrPrint(doc, bytes, kind === 'pdf' ? 'pdf' : 'print'));
  handle('doc:dirty', (doc, dirty) => { doc.dirty = !!dirty; updateTitle(doc); return true; });
  handle('doc:save', (doc, bytes, saveAs) => { doc.saveStage = 'write'; return saveDoc(doc, bytes, saveAs); });
  handle('doc:saveStage', (doc, stage) => { doc.saveStage = String(stage); return true; });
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
  ipcMain.handle('settings:get', () => settings.load());
  ipcMain.handle('settings:set', (_e, patch) => applySettings(patch));
  handle('renderer:ready', (doc, report) => { doc.resolveReady(report); return true; });
  handle('print:ready', () => true);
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
app.on('window-all-closed', () => { /* stay running (macOS); the smoke test exits explicitly */ });
app.on('activate', () => { if (appReady && docs.size === 0) createWindow(); });
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
});

app.whenReady().then(async () => {
  if (secondary) return;
  blockNetwork();
  i18n.setLanguage(settings.load().language);
  try { session.defaultSession.setSpellCheckerEnabled(settings.load().spelling); } catch (e) { /* not fatal */ }
  registerIpc();
  buildMenu();
  appReady = true;
  const files = [...pendingOpen, ...argvFiles(process.argv)];
  pendingOpen = [];
  if (SMOKE) return require('./smoke').runSmoke({ files, openPath, docs, applySettings, about, support, updater });
  if (SMOKE_HOST) return require('./smoke').runSaveAllHost({ files, openPath, docs, createWindow, applySettings });
  for (const f of files) await openPath(f);
  if (docs.size === 0) createWindow();
  // diagnostics: `start` event and send timer when opted in; otherwise, once, the opt-in prompt a few seconds later
  support.afterLaunch(() => { const d = focusedDoc() || [...docs.values()][0]; return d ? d.win : null; });
  // update checks: 20 s after launch, then every 6 h, unless switched off in Settings
  updater.afterLaunch();
});
