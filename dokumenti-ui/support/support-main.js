'use strict';
// Dokumenti support, main-process side: the "Report a problem or request a feature" window and the opt-in
// diagnostics (first-run prompt, client, IPC for the app's Settings section). Shared; copied with
// support-preload.js, support-server.js, feedback-core.js, diagnostics-core.js and support-strings.json into each
// app's src/main/generated/ by its scripts/sync-ui.js (do not edit the copies). Renderer side: support.html +
// support.js (the two small windows) and support-settings.js (Settings section, renderer error forwarding) in
// src/renderer/generated/. Strings are shared (support-strings.json, en + bs); the app only says which language.
//
//   const support = require('./generated/support-main')({
//     app: 'tekst', pkg, lang: () => i18n.getLanguage(), dataApp: 'tekst', testMode,
//     settings: { get: () => settings.load().diagnostics, set: d => settings.update({ diagnostics: d }) } });
//   support.menuItem()              Help menu item { id: 'reportProblem', label, click }
//   support.openFeedback(anchor?, { type }?)  the report window (also from About: aboutReport()); type 'problem' or
//                                   'request' (feedback-core TYPES) preselects that kind; without it the form keeps its own
//   support.afterLaunch(getWindow)  once, after the first window is shown: `start` event, flush timer, and (not in
//                                   test mode, a few seconds later) the one-time prompt over getWindow()
//   support.track('file.save')      usage counter (command ids /^[a-z0-9._-]{1,60}$/, never arguments)
//   support.fileEvent({ action: 'open'|'save', format, ok, error, size })   format: 'xlsx', '.xlsx' or the file's path
//                                   (only its extension is kept, never the name)
//   support.refresh()               after a language change
//   opts.docFile(webContents)       optional: the path of the document shown in that window, for a page error that
//                                   happens while the document loads (its structural fingerprint is attached)
//   opts.docContext(wc, pageContext)  optional: structural context the main process holds for that window's document
//   opts.allow                      optional: the app's own identifiers that may stay quoted in error messages
//   support.fileFailure({…}) / support.report(proc, err, { source, context, window })   see below; fileFailure({ box: true })
//                                   when the app shows its own message box for it (with support.failureBox)
//   opts.reportContext(wc, page)    optional: what main knows for the OFFERED report (richer, sent only on Send; Tabele:
//                                   the active cell's formula as a skeleton and its neighbours' kinds); page.cellRef may be read
//   opts.reportSettings()           optional: a few of the app's settings as booleans / short enums for the offered report
//   support.failureBox(win, boxOptions)   the app's message box for a failed open / save / export / print: when an offer
//                                   is due for that failure it gets a "Send a report…" button instead of a second window
// The offer ("Something went wrong in <App>. Send a report to help fix it?"): see "the offer" below and report-core.js.
// The app's renderer windows talk to it through their own invoke bridge (channels support:*, see support-settings.js);
// the Help tab's "Report a problem" / "Request a feature" buttons invoke 'support:open-feedback' with 'problem' /
// 'request' to open the form with that type preselected (the app's renderer counts them as usage `app.report` /
// `app.request-feature`; this module does not count them).
// Network: main-process fetch (Node's, so it is not caught by a session's webRequest blocking), never in test mode
// unless DOKUMENTI_SERVER points at a local stub.
const electron = require('electron');
const { app: electronApp, BrowserWindow, ipcMain, shell } = electron;
const os = require('os');
const path = require('path');
const server = require('./support-server');
const feedback = require('./feedback-core');
const diagnostics = require('./diagnostics-core');
const fileFingerprint = require('./file-fingerprint');
const reportCore = require('./report-core');
const STRINGS = require('./support-strings.json');
// window placement (centred over the app window, on its display) lives in the updater's pure module; without it the
// windows open where Electron puts them
const place = (() => {
  for (const p of ['./update-core', '../update/update-core']) { try { return require(p); } catch (e) { /* next */ } }
  return null;
})();

const WIDTH = { feedback: 520, consent: 440, offer: 460 };
const FLUSH_FIRST_MS = 30 * 1000;
const FLUSH_EVERY_MS = 10 * 60 * 1000;
const PROMPT_DELAY_MS = 4000;
const QUIT_WAIT_MS = 1500;

function translate(lang, key, vars) {
  const dict = STRINGS[lang] || STRINGS.en;
  let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : STRINGS.en[key];
  if (s == null) s = key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? String(vars[n]) : m)) : s;
}

module.exports = function createSupport(opts) {
  const { app: appId, pkg = {}, dataApp = '', testMode = false, env = process.env } = opts;
  const lang = () => (opts.lang && opts.lang() === 'bs' ? 'bs' : 'en');
  const name = pkg.productName || electronApp.getName();
  const t = (key, vars) => translate(lang(), key, { app: name, ...(vars || {}) });
  const windows = { feedback: null, consent: null, offer: null };
  const windowsOf = windows; // the support windows (not counted as app windows in error context)
  const rendererDir = path.join(__dirname, '..', '..', 'renderer', 'generated');
  const preload = path.join(__dirname, 'support-preload.js');
  const opened = []; // test mode: links that would have opened in the browser
  let draft = null; // the report text survives closing the window until it is sent
  let askedType = null; // type preselected by the last openFeedback(…, { type }); handed to the form once, by info()
  const allowNet = () => server.networkAllowed({ testMode, env });

  const osName = () => feedback.osDescription(process.platform, typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : '', os.release());
  let user = '';
  try { user = os.userInfo().username; } catch (e) { /* none */ }
  const appPaths = [];
  try { appPaths.push(electronApp.getAppPath()); } catch (e) { /* none */ }
  if (process.resourcesPath) appPaths.push(process.resourcesPath, path.dirname(path.dirname(process.resourcesPath)));
  if (electronApp.isPackaged) appPaths.push(path.dirname(process.execPath));

  const scrubCtx = { home: os.homedir(), user, fullName: opts.userFullName || '', appPaths: appPaths.filter(p => p && p.length > 3 && p !== os.homedir()), allow: opts.allow || [] };
  // offers on: not "Don't ask again", and not in a test / smoke run unless that run allows them (allowOffersInTest)
  let offerTestAllowed = env.DOKUMENTI_OFFER_TEST === '1' && /^http:\/\/127\.0\.0\.1:/.test(env.DOKUMENTI_SERVER || '');
  const offersOn = () => { try { return !diagnostics.sanitizeState(opts.settings.get()).noOffer && (!testMode || offerTestAllowed); } catch (e) { return false; } };
  const client = diagnostics.createClient({
    app: appId,
    dir: electronApp.getPath('userData'),
    getState: () => opts.settings.get(),
    setState: s => opts.settings.set(diagnostics.sanitizeState(s)),
    info: () => ({ appVersion: electronApp.getVersion(), build: buildNumber() || '', os: osName(), arch: process.arch, locale: lang() }),
    allowNetwork: allowNet,
    env,
    scrub: scrubCtx,
    context: baseContext,
    collect: offersOn, // breadcrumbs stay in memory while offers are on, so an offered report has them (never sent unasked)
    log: m => console.error('[support] ' + m),
  });

  // ---- what every error report carries besides the envelope (version, build, OS, arch, UI language): structural
  // facts about the running app, never anything about the user or the document's content
  const MB = 1024 * 1024;
  const memBucket = b => (b < 512 * MB ? '0-512MB' : b < 2048 * MB ? '512MB-2GB' : b < 8192 * MB ? '2-8GB' : '8GB+');
  const ageBucket = s => (s < 60 ? '0-1min' : s < 600 ? '1-10min' : s < 3600 ? '10-60min' : s < 8 * 3600 ? '1-8h' : '8h+');
  function channel() {
    if (process.mas) return 'mac-app-store';
    if (process.windowsStore) return 'microsoft-store';
    return electronApp.isPackaged ? 'github' : 'dev';
  }
  function baseContext() {
    let windows = 0;
    try { windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && !Object.values(windowsOf).includes(w)).length; } catch (e) { /* none */ }
    let sysLocale = '';
    try { sysLocale = electronApp.getLocale(); } catch (e) { /* none */ }
    return {
      app: {
        channel: channel(), electron: process.versions.electron || '', chrome: process.versions.chrome || '',
        uiLang: lang(), sysLocale: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(sysLocale) ? sysLocale : '',
        windows, sinceLaunch: ageBucket(process.uptime()), freeMem: memBucket(os.freemem()), totalMem: memBucket(os.totalmem()),
      },
    };
  }

  // The renderer's own structural context (DokumentiSupport.snapshot() in support-settings.js: the app's provider,
  // e.g. node types around the cursor), asked for when an error happens in the main process on behalf of a window
  // (a failed open, save or print). At most SNAPSHOT_MS; never throws.
  const SNAPSHOT_MS = 400;
  async function snapshotOf(win) {
    try {
      const w = win && !win.isDestroyed() ? win : BrowserWindow.getFocusedWindow();
      if (!w || w.isDestroyed() || Object.values(windowsOf).includes(w)) return null;
      const js = w.webContents.executeJavaScript('(window.DokumentiSupport && window.DokumentiSupport.snapshot) ? window.DokumentiSupport.snapshot() : null', false);
      return await Promise.race([js.catch(() => null), new Promise(r => { const tm = setTimeout(() => r(null), SNAPSHOT_MS); if (tm.unref) tm.unref(); })]);
    } catch (e) { return null; }
  }

  // report(proc, err, { source, context, file, window }): an error with the renderer's snapshot (when a window is
  // given or focused) and, for a file, its structural fingerprint. Async; never throws; nothing while diagnostics are off.
  async function report(proc, err, extra = {}) {
    try {
      if (!client.enabled()) return false;
      const snap = extra.window === null ? null : await snapshotOf(extra.window);
      let w = extra.window;
      if (w === undefined) { try { w = BrowserWindow.getFocusedWindow(); } catch (e) { w = null; } }
      const context = withDocContext(w && !w.isDestroyed() ? w.webContents : null, { ...(snap && typeof snap === 'object' ? snap : {}), ...(extra.context || {}) });
      return client.error(proc, err, { source: extra.source, context, file: extra.file });
    } catch (e) { return false; }
  }

  // opts.docContext(webContents, pageContext) -> extra structural context the main process knows about that window's
  // document (Tabele: the workbook's shape). pageContext.cellRef = { sheet, row, col } may be read there (e.g. to say
  // what kind of value the active cell holds) and never leaves the process.
  function withDocContext(wc, context) {
    const out = { ...(context || {}) };
    const ref = out.cellRef;
    delete out.cellRef;
    if (wc && typeof opts.docContext === 'function') {
      try { const extra = opts.docContext(wc, { ...out, cellRef: ref }); if (extra && typeof extra === 'object') Object.assign(out, extra); } catch (e) { out.docContextError = String(e && e.name || 'Error').slice(0, 40); }
    }
    return out;
  }

  // fileFailure({ action: 'open'|'save'|'import'|'export'|'print', format, error, stage, path?, bytes?, size?, window? }):
  // a failed file operation as a full error report: message + stack, the stage it failed at and, computed only now
  // and only while diagnostics are on, the file's structural fingerprint (file-fingerprint.js; the path and bytes are
  // used to look and never sent).
  // Whether diagnostics are on or off, the failure may also be OFFERED as a richer report (considerOffer: the file's
  // structure, see report-core.js fileSkeleton), sent only if the user presses Send report.
  function fileFailure(f = {}) {
    if (!f.error) return Promise.resolve(false);
    const fmt = diagnostics.formatOf(f.format || f.path || '');
    let fpCache;
    const fp = () => {
      if (fpCache !== undefined) return fpCache;
      fpCache = null;
      try { if (f.bytes || f.path) fpCache = fileFingerprint.fingerprint(f.bytes || f.path, { format: fmt }); } catch (e) { fpCache = null; }
      return fpCache;
    };
    let size = f.size;
    if (!Number.isFinite(size) && f.bytes) size = f.bytes.length;
    const err = f.error instanceof Error || (f.error && typeof f.error === 'object') ? f.error : new Error(String(f.error));
    const source = f.action === 'print' ? 'print' : f.action === 'export' ? 'export' : 'file';
    const stage = f.stage || (err && err.diagStage);
    considerOffer('main', err, { source, window: f.window, context: f.context, box: f.box === true, fileInfo: { action: f.action, format: fmt, stage, size, fp, path: f.path, bytes: f.bytes } });
    if (!client.enabled()) return Promise.resolve(false);
    return report('main', err, { source, window: f.window, context: f.context, file: { action: f.action, format: fmt, stage, size, fp: fp() } });
  }

  let build;
  function buildNumber() {
    if (build !== undefined) return build;
    build = null;
    if (!electronApp.isPackaged) return build;
    try {
      const fs = require('fs');
      if (process.platform === 'darwin') {
        const m = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(path.join(process.resourcesPath, '..', 'Info.plist'), 'utf8'));
        if (m) build = m[1];
      } else build = fs.readFileSync(path.join(process.resourcesPath, 'build-number.txt'), 'utf8').trim() || null;
    } catch (e) { /* none */ }
    return build;
  }

  // ---- errors in the main process (uncaughtExceptionMonitor leaves Electron's own handling as it is)
  process.on('uncaughtExceptionMonitor', err => {
    const source = /^Dokumenti diagnostics test/.test(String(err && err.message)) ? 'test' : 'uncaught';
    try { client.error('main', err, { source }); client.persistNow(); } catch (e) { /* never throw here */ }
    considerOffer('main', err, { source, persist: true });
  });
  process.on('unhandledRejection', reason => {
    console.error('Unhandled promise rejection:', reason); // what Node would print without a listener
    const err = reason instanceof Error ? reason : { name: 'UnhandledRejection', message: String(reason) };
    try { client.error('main', err, { source: 'rejection' }); } catch (e) { /* ignore */ }
    considerOffer('main', err, { source: 'rejection' });
  });

  // ---- crashes of a renderer or a helper process (GPU, network, utility): no stack, the reason and exit code
  const kindOf = wc => { try { const w = BrowserWindow.fromWebContents(wc); return w && Object.values(windows).includes(w) ? 'support' : 'document'; } catch (e) { return 'unknown'; } };
  electronApp.on('render-process-gone', (_e, wc, d) => {
    try {
      if (!d || d.reason === 'clean-exit') return;
      const err = { name: 'RenderProcessGone', message: `renderer ${d.reason}, exit code ${d.exitCode}` };
      const context = { gone: { reason: String(d.reason), exitCode: Number(d.exitCode) || 0, window: kindOf(wc) } };
      client.error('main', err, { source: 'render-gone', context });
      client.persistNow();
      // offered once the window has recovered (or at the next launch): the page that crashed cannot be asked anything
      if (OFFER_GONE.includes(d.reason) && kindOf(wc) === 'document') {
        let win = null;
        try { win = BrowserWindow.fromWebContents(wc); } catch (x) { /* gone */ }
        considerOffer('main', err, { source: 'render-gone', context, window: win, persist: true, noSnapshot: true });
      }
    } catch (e) { /* ignore */ }
  });
  electronApp.on('child-process-gone', (_e, d) => {
    try {
      if (!d || d.reason === 'clean-exit') return;
      const err = { name: 'ChildProcessGone', message: `${d.type} ${d.reason}, exit code ${d.exitCode}` };
      const context = { gone: { type: String(d.type), reason: String(d.reason), exitCode: Number(d.exitCode) || 0, service: String(d.serviceName || d.name || '').slice(0, 60) } };
      client.error('main', err, { source: 'child-gone', context });
      client.persistNow();
      if (OFFER_GONE.includes(d.reason)) considerOffer('main', err, { source: 'child-gone', context, persist: true, noSnapshot: true });
    } catch (e) { /* ignore */ }
  });

  // ---- a failing IPC handler (registered after this module was created): reported with the main-process stack and
  // the channel name (our own identifier), then rethrown so the renderer sees the same rejection as before
  if (!ipcMain.__dkWrapped) {
    const handle = ipcMain.handle.bind(ipcMain);
    const failed = (channel, e, err) => {
      if (String(channel).startsWith('support:')) return;
      client.crumb('ipc.fail');
      let win = null;
      try { win = BrowserWindow.fromWebContents(e.sender); } catch (x) { /* none */ }
      report('main', err, { source: 'ipc', window: win, context: { ipc: String(channel).slice(0, 60) } });
    };
    // a synchronous handler stays synchronous (same return value), a promise is passed on with the report attached
    ipcMain.handle = (channel, fn) => handle(channel, (e, ...args) => {
      let r;
      try { r = fn(e, ...args); } catch (err) { failed(channel, e, err); throw err; }
      return r && typeof r.then === 'function' ? r.then(v => v, err => { failed(channel, e, err); throw err; }) : r;
    });
    ipcMain.__dkWrapped = true;
  }

  // ---- breadcrumbs from the main process: window focus changes and the system dialogs (open, save, message box)
  electronApp.on('browser-window-focus', (_e, w) => client.crumb(Object.values(windows).includes(w) ? 'window.focus.support' : 'window.focus'));
  electronApp.on('browser-window-blur', () => client.crumb('window.blur'));
  const dialog = electron.dialog;
  if (dialog && !dialog.__dkWrapped) {
    const names = { showOpenDialog: 'dialog.open-file', showSaveDialog: 'dialog.save-file', showMessageBox: 'dialog.message' };
    for (const [m, name] of Object.entries(names)) {
      const orig = dialog[m];
      if (typeof orig !== 'function') continue;
      dialog[m] = function (...args) {
        client.crumb(name);
        const p = orig.apply(this, args);
        if (p && typeof p.then === 'function') p.then(r => client.crumb(name + (r && r.canceled ? '.cancel' : '.close')), () => {});
        return p;
      };
      const sync = m + 'Sync';
      if (typeof dialog[sync] === 'function') {
        const origSync = dialog[sync];
        dialog[sync] = function (...args) { client.crumb(name); const r = origSync.apply(this, args); client.crumb(name + '.close'); return r; };
      }
    }
    dialog.__dkWrapped = true;
  }

  // ---- links
  function openExternal(url) {
    if (!server.isAllowedExternal(url, env)) return false;
    if (testMode) { opened.push(String(url)); return true; }
    shell.openExternal(String(url));
    return true;
  }

  // ---- windows
  const ours = wc => Object.values(windows).some(w => w && !w.isDestroyed() && w.webContents === wc);
  const guard = fn => (e, ...args) => { if (!ours(e.sender)) throw new Error('not a support window'); return fn(e, ...args); };

  function details() {
    return `${name} ${electronApp.getVersion()} · ${osName()} · ${t('language.' + lang())}`;
  }

  function strings(prefixes) {
    const out = {};
    for (const k of Object.keys(STRINGS.en)) if (prefixes.some(p => k.startsWith(p))) out[k] = t(k);
    return out;
  }

  function info(view) {
    const type = view === 'feedback' ? askedType : null;
    if (view === 'feedback') askedType = null;
    if (view === 'offer') {
      return { view, lang: lang(), name, s: strings(['offer.', 'diag.privacy']), noteMax: reportCore.LIMITS.note, privacyUrl: server.privacyUrl(lang(), env),
        sent: !!(offer.current && offer.current.sent) };
    }
    return {
      view, lang: lang(), name,
      s: strings(view === 'consent' ? ['consent.'] : ['feedback.']),
      attached: t('feedback.attached', { details: details() }),
      limits: feedback.LIMITS,
      draft,
      type,
    };
  }

  // anchor: the app window it belongs to (the prompt's parent; for the report window the window it was asked from,
  // else the focused one). Centred over it on its display, not on the primary display.
  const usable = w => !!w && typeof w.getBounds === 'function' && !w.isDestroyed() && !Object.values(windows).includes(w);
  function anchorFor(w) {
    if (usable(w)) return w;
    let f = null;
    try { f = BrowserWindow.getFocusedWindow(); } catch (e) { /* none */ }
    return usable(f) ? f : null;
  }
  const titleOf = view => (view === 'feedback' ? t('feedback.title') : view === 'offer' ? t('offer.windowTitle') : t('consent.title'));
  function openWindow(view, parent, { focus = false } = {}) {
    const at = anchorFor(parent);
    const existing = windows[view];
    if (existing && !existing.isDestroyed()) {
      if (place && view !== 'offer') place.bringToAnchor(existing, at, electron.screen);
      if (testMode || (view === 'offer' && !focus)) existing.showInactive(); else { existing.show(); existing.focus(); }
      return existing;
    }
    const w = new BrowserWindow({
      width: WIDTH[view],
      height: view === 'feedback' ? 560 : 260,
      useContentSize: true,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      parent: (view === 'consent' || view === 'offer') && at && !at.isDestroyed() ? at : undefined,
      show: false,
      title: titleOf(view),
      backgroundColor: '#cfd8e6', // first paint only; matches --surface-window
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: view === 'feedback' || view === 'offer' },
    });
    windows[view] = w;
    if (process.platform !== 'darwin') w.removeMenu();
    if (view === 'offer') placeCorner(w, at);
    else if (place) place.positionWindow(w, at, electron.screen);
    w.loadFile(path.join(rendererDir, 'support.html'), { query: { view, app: dataApp } });
    // the prompt and the offer never take the focus from the document the user may be typing in (the offer does only
    // when the user asked for it from a message box's "Send a report…" button)
    w.once('ready-to-show', () => (testMode || view === 'consent' || (view === 'offer' && !focus) ? w.showInactive() : w.show()));
    w.on('closed', () => {
      if (windows[view] === w) windows[view] = null;
      if (view === 'consent' && !client.state().asked) client.optOut(); // closed without an answer counts as "No thanks"
      if (view === 'offer') offerClosed();
    });
    return w;
  }
  // the offer sits in the lower right corner of its app window (inside the window's display's work area)
  function placeCorner(w, at) {
    try {
      const size = w.getBounds();
      const ref = at && !at.isDestroyed() ? at.getBounds() : null;
      const area = (ref ? electron.screen.getDisplayMatching(ref) : electron.screen.getPrimaryDisplay()).workArea;
      const r = ref || area;
      let x = r.x + r.width - size.width - 24, y = r.y + r.height - size.height - 24;
      x = Math.max(area.x, Math.min(x, area.x + area.width - size.width));
      y = Math.max(area.y, Math.min(y, area.y + area.height - size.height));
      w.setPosition(Math.round(x), Math.round(y));
    } catch (e) { /* where Electron put it */ }
  }

  ipcMain.handle('support:info', guard(e => info(Object.keys(windows).find(k => windows[k] && windows[k].webContents === e.sender))));
  ipcMain.handle('support:fit', guard((e, height) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const view = Object.keys(windows).find(k => windows[k] === w);
    if (w && view && Number.isFinite(height)) {
      const before = w.getBounds();
      w.setContentSize(WIDTH[view], Math.max(160, Math.min(900, Math.round(height))));
      if (view === 'offer') placeCorner(w, w.getParentWindow ? w.getParentWindow() : null);
      else if (place) place.resizeKeepingCentre(w, before, electron.screen);
    }
    return true;
  }));
  ipcMain.handle('support:close', guard(e => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close(); return true; }));
  ipcMain.handle('support:draft', guard((_e, d) => { draft = sanitizeForm(d); return true; }));
  ipcMain.handle('support:feedback:send', guard((_e, form) => sendFeedback(form)));
  ipcMain.handle('support:feedback:browser', guard((_e, form) => {
    const url = feedback.fallbackUrl({ ...payloadOf(sanitizeForm(form)), appName: name });
    return { ok: openExternal(url), url };
  }));
  // the app's pages start or stop sending breadcrumbs at once (they otherwise ask again when their window is focused)
  function tellPages() {
    const on = collecting();
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || Object.values(windows).includes(w)) continue;
      try { w.webContents.executeJavaScript(`window.DokumentiSupport && window.DokumentiSupport._diagOn && window.DokumentiSupport._diagOn(${on})`, false).catch(() => {}); } catch (e) { /* ignore */ }
    }
  }
  ipcMain.handle('support:consent', guard((e, yes) => {
    if (yes) { client.optIn(); startTimer(); } else client.optOut();
    tellPages();
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.close();
    return client.state();
  }));
  // from any of the app's windows (Settings section, error forwarding, usage, the privacy link, the Help tab's report buttons)
  ipcMain.handle('support:open-external', (_e, url) => openExternal(url));
  ipcMain.handle('support:open-feedback', (e, type) => { openFeedback(BrowserWindow.fromWebContents(e.sender), { type }); return true; });
  // A page error. When the page says it happened while its document was still loading (context.loading === true: the
  // file is parsed in the page, e.g. Slova's docx import), the app's opts.docFile(webContents) names that window's
  // file and its structural fingerprint goes with the report (the path is only used to look).
  ipcMain.handle('support:error', (e, err) => {
    if (!err || typeof err !== 'object') return false;
    const c = v => (typeof v === 'string' ? v.slice(0, 20000) : undefined);
    const source = ['uncaught', 'rejection', 'caught', 'test'].includes(err.source) ? err.source : undefined;
    const pageContext = err.context && typeof err.context === 'object' ? err.context : {};
    const errObj = { name: c(err.name) || 'Error', message: c(err.message) || '', stack: c(err.stack) };
    let win = null;
    try { win = BrowserWindow.fromWebContents(e.sender); } catch (x) { /* none */ }
    if (win && !Object.values(windows).includes(win)) considerOffer('renderer', errObj, { source, window: win, pageContext, docFileOf: pageContext.loading === true ? e.sender : null });
    if (!client.enabled()) return false;
    const context = withDocContext(e.sender, pageContext);
    let file;
    if (context && context.loading === true && typeof opts.docFile === 'function') {
      try {
        const p = opts.docFile(e.sender);
        if (p) {
          const format = diagnostics.formatOf(p);
          let size;
          try { size = require('fs').statSync(p).size; } catch (x) { /* gone */ }
          file = { action: 'open', format, stage: 'load', size, fp: fileFingerprint.fingerprint(p, { format }) };
        }
      } catch (x) { file = undefined; }
    }
    return client.error('renderer', errObj, { source, context, file });
  });
  ipcMain.handle('support:track', (_e, id) => { client.track(id); return true; });
  ipcMain.handle('support:crumb', (_e, name) => { if (typeof name === 'string' && name.startsWith('key.')) lastKeyAt = Date.now(); client.crumb(name); return true; });
  ipcMain.handle('support:diag:on', () => collecting()); // the page keeps sending breadcrumbs while they are kept
  ipcMain.handle('support:offer:set', (_e, on) => { setNoOffer(!on); return diagInfo(); });
  ipcMain.handle('support:diag:get', () => diagInfo());
  ipcMain.handle('support:diag:set', (_e, on) => {
    if (on) { client.optIn(); startTimer(); } else { client.optOut(); stopTimer(); }
    tellPages();
    return diagInfo();
  });
  ipcMain.handle('support:diag:delete', async () => ({ ...diagInfo(), result: await client.deleteData() }));

  function diagInfo() {
    const p = client.pending();
    return {
      lang: lang(), s: strings(['diag.']), enabled: client.enabled(), offer: !client.state().noOffer, privacyUrl: server.privacyUrl(lang(), env),
      pending: p ? JSON.stringify(p.batch, null, 2) : null, batches: p ? p.batches : 0,
    };
  }

  // ---- feedback
  function sanitizeForm(f) {
    const o = f && typeof f === 'object' ? f : {};
    const s = v => (typeof v === 'string' ? v.slice(0, 20000) : '');
    return { type: feedback.TYPES.includes(o.type) ? o.type : 'problem', title: s(o.title), description: s(o.description) };
  }
  function payloadOf(f) {
    return feedback.buildPayload({ app: appId, type: f.type, title: f.title, description: f.description, appVersion: electronApp.getVersion(), os: osName(), locale: lang() });
  }
  async function sendFeedback(form) {
    const f = sanitizeForm(form);
    draft = f;
    const v = feedback.validate(f);
    if (!v.ok) return { kind: 'invalid', errors: v.errors };
    if (!allowNet()) return { kind: 'unavailable' };
    const r = await server.request('POST', server.serverBase(env) + '/api/feedback', payloadOf(f), { timeoutMs: 15000 });
    const o = feedback.outcome(r);
    if (o.kind === 'ok') draft = null;
    if (o.kind === 'invalid') o.errors = { [o.field === 'description' ? 'description' : 'title']: { code: 'invalid' } };
    return o;
  }

  // ---- diagnostics timer and quit
  let timer = null, firstTimer = null;
  function startTimer() {
    if (timer || !client.enabled() || !allowNet()) return;
    firstTimer = setTimeout(() => { firstTimer = null; client.flush().catch(() => {}); }, FLUSH_FIRST_MS);
    timer = setInterval(() => { client.flush().catch(() => {}); }, FLUSH_EVERY_MS);
    if (firstTimer.unref) firstTimer.unref();
    if (timer.unref) timer.unref();
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    if (firstTimer) clearTimeout(firstTimer);
    timer = firstTimer = null;
  }
  let quitDone = false;
  electronApp.on('will-quit', e => {
    if (quitDone || !client.enabled()) return;
    quitDone = true;
    if (!allowNet() || !client.batches().length) { client.persistNow(); return; }
    e.preventDefault(); // one last send, never more than QUIT_WAIT_MS
    Promise.race([client.flush({ timeoutMs: QUIT_WAIT_MS - 100, maxBatches: 1 }).catch(() => {}), new Promise(r => setTimeout(r, QUIT_WAIT_MS))])
      .finally(() => { client.persistNow(); electronApp.quit(); });
  });

  // ---------------------------------------------------------------- the offer
  // When something really goes wrong (an uncaught error or rejection in main or a page, a crashed page or helper
  // process, a failed open / save / import / export / print that is not the file system's doing) the app may ask once:
  // "Something went wrong in <App>. Send a report to help fix it?" in a small window in the corner of its window, shown
  // without taking the focus. Nothing is sent unless the user presses Send report: that is consent for that one report
  // (POST /api/report), whether diagnostics are on or off. "See what is sent" shows the exact body. With diagnostics on
  // the slim error event still goes as before and the report carries the install id (so "Delete my diagnostics data"
  // removes it); with them off it carries no identifier. The server links it to its error group by the error's
  // fingerprint, computed from the same name, message and frames.
  // Never nags: at most one offer per kind of error and OFFER.perSession per session; never in test / smoke runs
  // (unless allowOffersInTest); never over another support window, a message box or a page dialog, never while the user
  // is typing (it waits); a failure whose message box the app shows (failureBox) gets a button there instead.
  const OFFER = { perSession: 2, retryMs: 1500, giveUpMs: 3 * 60 * 1000, typingQuietMs: 1500, boxWaitMs: 1500, autoAfterMs: 1800, boxGraceMs: 15000,
    pendingMaxAgeMs: 7 * 24 * 3600 * 1000, file: 'report-offer.json', snapshotMs: 800, buildMs: 3000 };
  const OFFER_SOURCES = ['uncaught', 'rejection', 'render-gone', 'child-gone', 'file', 'print', 'export'];
  const OFFER_GONE = ['crashed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure'];
  // the file system's own failures (no permission, missing, busy, full, …): the app's message already says what to do
  const FS_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'EISDIR', 'ENOTDIR', 'EROFS', 'ENOSPC', 'EEXIST', 'EMFILE', 'ENFILE',
    'ENAMETOOLONG', 'ELOOP', 'EXDEV', 'ETXTBSY', 'EAGAIN', 'EIO', 'ENOTEMPTY', 'EDQUOT', 'EFBIG', 'ECANCELED', 'ENXIO', 'ENODEV']);
  const offer = { kinds: new Set(), shown: 0, queue: [], current: null, building: [] };
  let lastKeyAt = 0, showTimer = null;
  const collecting = () => client.enabled() || offersOn();
  const pendingFile = () => path.join(electronApp.getPath('userData'), OFFER.file);

  function offerable(source, err, x = {}) {
    if (source === 'test') return offerTestAllowed;
    // an error the app caught while a document loads is a failed open (Slova: the editor's exception on a .docx)
    if (source === 'caught' && x.loading === true && err && !err.unsupported && !err.docxOnly && !err.expected) return true;
    if (!OFFER_SOURCES.includes(source) || !err) return false;
    // an answer the app gives on purpose ("only .docx files", "not a supported file") is not a failure
    if (err.unsupported || err.docxOnly || err.expected || err.diagExpected) return false;
    if ((source === 'file' || source === 'print' || source === 'export') && typeof err.code === 'string' && FS_CODES.has(err.code)) return false;
    return true;
  }
  // the kind of an error: where it came from, its class and its first frame without line numbers or folders
  function offerKind(proc, err, source) {
    const ev = diagnostics.errorEvent(proc, err, scrubCtx, '');
    const frame = ((ev.stack || '').split('\n').find(l => /^\s+at /.test(l)) || '').trim().replace(/:\d+(?::\d+)?\)?$/, '').replace(/\(?[^\s(]*[\\/]/, '');
    return [source, proc, ev.name, frame || ev.message.replace(/\d+/g, '0').slice(0, 80)].join('|');
  }

  // considerOffer(proc, err, { source, window, context, pageContext, fileInfo, docFileOf, persist, noSnapshot }) -> the
  // queued entry or null. Collects the report now (closest to the failure), never throws, never blocks the caller.
  function considerOffer(proc, err, x = {}) {
    try {
      if (!offersOn() || !offerable(x.source, err, { loading: !!(x.pageContext && x.pageContext.loading === true) })) return null;
      const kind = offerKind(proc, err, x.source);
      if (offer.kinds.has(kind) || offer.shown + offer.queue.length + offer.building.length >= OFFER.perSession) return null;
      offer.kinds.add(kind);
      const job = { kind, source: x.source, at: Date.now(), done: null };
      offer.building.push(job);
      job.done = buildOfferReport(proc, err, x).then(report => {
        offer.building.splice(offer.building.indexOf(job), 1);
        if (!report || !offersOn()) return null;
        const entry = { kind, source: x.source, at: job.at, report, window: x.window || null, persisted: false, box: false, notBefore: Date.now() };
        // a failure the app may show its own message box for waits a moment, so failureBox can take it over
        // (box: the app said its box follows, possibly after its window is ready)
        if (['file', 'print', 'export'].includes(x.source)) entry.notBefore = job.at + (x.box ? OFFER.boxGraceMs : OFFER.autoAfterMs);
        offer.queue.push(entry);
        if (x.persist) persistOffer(entry);
        scheduleShow(Math.max(400, entry.notBefore - Date.now()));
        return entry;
      }, () => { offer.building.splice(offer.building.indexOf(job), 1); return null; });
      return job;
    } catch (e) { return null; }
  }

  async function reportSnapshotOf(win) {
    try {
      if (!win || win.isDestroyed() || win.webContents.isCrashed()) return null;
      const js = win.webContents.executeJavaScript('(window.DokumentiSupport && window.DokumentiSupport.reportSnapshot) ? window.DokumentiSupport.reportSnapshot() : null', false);
      return await reportCore.safe(() => js.catch(() => null), OFFER.snapshotMs);
    } catch (e) { return null; }
  }
  const appWindow = w => (w && !w.isDestroyed() && !Object.values(windows).includes(w) ? w : null);
  function anyAppWindow(prefer) {
    const p = appWindow(prefer);
    if (p) return p;
    let f = null;
    try { f = appWindow(BrowserWindow.getFocusedWindow()); } catch (e) { /* none */ }
    if (f) return f;
    try { return BrowserWindow.getAllWindows().find(w => appWindow(w) && w.isVisible()) || null; } catch (e) { return null; }
  }

  // ---- what only this report has (sent only on Send): see report-core.js and the privacy page
  const consoleRing = [];
  function noteConsole(level, proc, text) {
    try {
      if (!collecting()) return;
      consoleRing.push({ l: level, p: proc, t: Date.now(), text: reportCore.consoleLine(text, scrubCtx) });
      if (consoleRing.length > reportCore.LIMITS.console) consoleRing.shift();
    } catch (e) { /* never */ }
  }
  if (!console.__dkSinks) {
    console.__dkSinks = [];
    for (const level of ['error', 'warn']) {
      const orig = console[level].bind(console);
      console[level] = (...args) => {
        try {
          const text = args.map(a => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch (e) { return String(a); } })())).join(' ');
          for (const sink of console.__dkSinks) sink(level, 'main', text);
        } catch (e) { /* never */ }
        return orig(...args);
      };
    }
  }
  console.__dkSinks.push(noteConsole);
  electronApp.on('web-contents-created', (_e, wc) => {
    wc.on('console-message', (ev, levelNum, message) => {
      // Electron 35+: details on the event; older: positional arguments
      const level = typeof ev.level === 'string' ? ev.level : ['verbose', 'info', 'warning', 'error'][levelNum];
      const text = typeof ev.message === 'string' ? ev.message : message;
      if ((level === 'warning' || level === 'error') && kindOf(wc) !== 'support') noteConsole(level === 'warning' ? 'warn' : 'error', 'renderer', text);
    });
  });
  function gpuSummary() {
    const out = { hardwareAcceleration: typeof electronApp.isHardwareAccelerationEnabled === 'function' ? electronApp.isHardwareAccelerationEnabled() : null, features: [] };
    const st = typeof electronApp.getGPUFeatureStatus === 'function' ? electronApp.getGPUFeatureStatus() : {};
    for (const [f, v] of Object.entries(st || {})) if (/^[a-z0-9_]{1,40}$/i.test(f) && /^[a-z0-9_]{1,40}$/i.test(String(v))) out.features.push(`${f}=${v}`);
    return out;
  }
  function displaySummary(win) {
    const all = electron.screen.getAllDisplays();
    const out = { count: all.length, scales: all.map(d => d.scaleFactor) };
    try { if (win && !win.isDestroyed()) { const d = electron.screen.getDisplayMatching(win.getBounds()); out.windowScale = d.scaleFactor; out.windowDisplay = all.findIndex(x => x.id === d.id); } } catch (e) { /* none */ }
    return out;
  }
  const ENUMISH = /^[A-Za-z0-9._-]{1,24}$/;
  function settingsSummary() {
    const out = { diagnostics: client.enabled(), uiLang: lang() };
    let extra = {};
    try { extra = (opts.reportSettings && opts.reportSettings()) || {}; } catch (e) { extra = {}; }
    for (const [k, v] of Object.entries(extra)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) continue;
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || v === null || (typeof v === 'string' && ENUMISH.test(v))) out[k] = v;
    }
    return out;
  }
  function envelope() {
    const VERSION = /^[0-9A-Za-z.+_-]{1,40}$/;
    const v = electronApp.getVersion();
    const b = buildNumber() || '';
    return { app: appId, appVersion: VERSION.test(v) ? v : '0', build: VERSION.test(b) ? b : '', os: String(osName() || 'unknown').slice(0, 80) || 'unknown',
      arch: process.arch === 'arm64' ? 'arm64' : 'x64', locale: lang() };
  }

  async function buildOfferReport(proc, err, x) {
    const build = async () => {
      const win = appWindow(x.window) || null;
      const wc = win ? win.webContents : null;
      const rich = x.noSnapshot ? null : await reportSnapshotOf(win || anyAppWindow(null));
      const richOk = rich && typeof rich === 'object' && !rich.timeout && !rich.error;
      const page = x.pageContext || (richOk ? { ...rich } : {});
      delete page.report;
      const cellRef = page.cellRef || (richOk && rich.cellRef) || undefined;
      const context = withDocContext(wc, { ...page, ...(x.context || {}) });
      let fileInfo = x.fileInfo || null;
      if (!fileInfo && x.docFileOf && typeof opts.docFile === 'function') {
        try { const p = opts.docFile(x.docFileOf); if (p) fileInfo = { action: 'open', format: diagnostics.formatOf(p), stage: 'load', path: p, fp: () => fileFingerprint.fingerprint(p, { format: diagnostics.formatOf(p) }) }; } catch (e) { fileInfo = null; }
      }
      let file;
      if (fileInfo) {
        let size = fileInfo.size;
        if (!Number.isFinite(size) && fileInfo.path) { try { size = require('fs').statSync(fileInfo.path).size; } catch (e) { /* gone */ } }
        file = { action: fileInfo.action, format: fileInfo.format, stage: fileInfo.stage, size, fp: typeof fileInfo.fp === 'function' ? fileInfo.fp() : fileInfo.fp };
      }
      const error = client.eventFor(proc, err, { source: x.source, context, file }, { crumbs: reportCore.LIMITS.crumbs, maxBytes: 64 * 1024 });
      const extra = {};
      if (richOk && rich.report !== undefined) extra.page = rich.report;
      else if (rich && (rich.timeout || rich.error)) extra.page = rich;
      if (typeof opts.reportContext === 'function' && wc) {
        const d = await reportCore.safe(() => opts.reportContext(wc, { ...page, cellRef }));
        if (d) extra.doc = d;
      }
      if (fileInfo && (fileInfo.path || fileInfo.bytes)) {
        extra.file = await reportCore.safe(() => reportCore.fileSkeleton(fileInfo.bytes || fileInfo.path, { format: fileInfo.format, part: err && typeof err.diagPart === 'string' ? err.diagPart : null }), 2500);
      }
      const at = Date.now();
      extra.console = consoleRing.map(c => ({ level: c.l, process: c.p, ms: Math.max(0, at - c.t), text: c.text }));
      extra.gpu = await reportCore.safe(gpuSummary, 300);
      extra.displays = await reportCore.safe(() => displaySummary(win), 300);
      extra.settings = await reportCore.safe(settingsSummary, 300);
      return reportCore.buildReport({ envelope: envelope(), error, extra });
    };
    const r = await reportCore.safe(build, OFFER.buildMs);
    return r && r.schema === 1 ? r : null;
  }

  // the body exactly as it is shown under "See what is sent" and as it is posted
  function finalReport(entry, note) {
    const r = entry.report;
    const body = { schema: r.schema, app: r.app, appVersion: r.appVersion, build: r.build, os: r.os, arch: r.arch, locale: r.locale };
    const st = client.state();
    if (client.enabled() && st.installId) body.installId = st.installId; // diagnostics off: no identifier at all
    const n = reportCore.cleanNote(note, scrubCtx);
    if (n) body.note = n;
    body.error = r.error;
    if (r.extra) body.extra = r.extra;
    return body;
  }

  // ---- pending offers that must survive a crash (a page or helper process gone, an uncaught main error): asked after
  // the window recovered, or at the next launch (at most 7 days later); removed once the user answered
  function persistOffer(entry) {
    try {
      const fs = require('fs');
      fs.mkdirSync(path.dirname(pendingFile()), { recursive: true });
      fs.writeFileSync(pendingFile(), JSON.stringify({ v: 1, at: entry.at, kind: entry.kind, source: entry.source, report: entry.report }));
      entry.persisted = true;
    } catch (e) { /* not kept */ }
  }
  function forgetPersisted() { try { require('fs').rmSync(pendingFile(), { force: true }); } catch (e) { /* ignore */ } }
  function loadPersisted() {
    try {
      const raw = JSON.parse(require('fs').readFileSync(pendingFile(), 'utf8'));
      if (!raw || raw.v !== 1 || !raw.report || raw.report.schema !== 1 || !(Date.now() - raw.at < OFFER.pendingMaxAgeMs) || raw.report.app !== appId) { forgetPersisted(); return; }
      if (!offersOn() || offer.kinds.has(raw.kind)) return;
      offer.kinds.add(raw.kind);
      offer.queue.push({ kind: raw.kind, source: raw.source, at: raw.at, report: raw.report, window: null, persisted: true, box: false, notBefore: Date.now() + 5000 });
      scheduleShow(5000);
    } catch (e) { /* none */ }
  }

  // ---- when to show
  function scheduleShow(delay = OFFER.retryMs) {
    if (showTimer) return;
    showTimer = setTimeout(() => { showTimer = null; tryShow().catch(() => {}); }, delay);
    if (showTimer.unref) showTimer.unref();
  }
  const MODAL_CHECK = `(() => { const vis = el => !el.hidden && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
    return [...document.querySelectorAll('dialog[open], [role=alertdialog], [aria-modal=true], .modal, .dk-menu')].some(vis); })()`;
  // (not every [role=dialog]: Slova's comment threads beside the page are non-modal "dialogs" that stay on screen)
  async function busy(parent) {
    if (Object.values(windows).some(w => w && !w.isDestroyed())) return 'support-window';
    if ((dialog && dialog.__dkOpenBoxes) > 0) return 'message-box';
    if (Date.now() - lastKeyAt < OFFER.typingQuietMs) return 'typing';
    if (!parent) return 'no-window';
    if (parent.isDestroyed() || !parent.isVisible() || (parent.isMinimized && parent.isMinimized())) return 'hidden';
    const wc = parent.webContents;
    if (wc.isCrashed() || wc.isLoading()) return 'loading';
    const modal = await reportCore.safe(() => wc.executeJavaScript(MODAL_CHECK, false).catch(() => true), 400);
    return modal === false ? null : 'page-dialog';
  }
  async function tryShow() {
    if (offer.current || !offer.queue.length) return;
    const t0 = Date.now();
    for (const e of [...offer.queue]) {
      if (e.box) continue;
      if (!e.persisted && t0 - e.at > OFFER.giveUpMs) offer.queue.splice(offer.queue.indexOf(e), 1); // too late now: dropped
    }
    const entry = offer.queue.find(e => !e.box);
    if (!entry) return;
    if (t0 < entry.notBefore) { scheduleShow(entry.notBefore - t0); return; }
    if (!offersOn()) { offer.queue.length = 0; return; }
    const parent = anyAppWindow(entry.window);
    const why = await busy(parent);
    if (why) { entry.waited = why; if (!entry.persisted && Date.now() - entry.at > OFFER.giveUpMs) return; scheduleShow(OFFER.retryMs); return; }
    showOffer(entry, { parent, focus: false });
  }
  function showOffer(entry, { parent, focus }) {
    const i = offer.queue.indexOf(entry);
    if (i >= 0) offer.queue.splice(i, 1);
    if (!entry.counted) { offer.shown++; entry.counted = true; }
    offer.current = entry;
    entry.shownAt = Date.now();
    openWindow('offer', parent, { focus });
  }
  function resolveOffer({ dontAsk = false } = {}) {
    const entry = offer.current;
    if (dontAsk) setNoOffer(true);
    if (entry && entry.persisted) forgetPersisted();
    offer.current = null;
    if (offer.queue.length) scheduleShow(OFFER.retryMs * 2);
  }
  function offerClosed() { if (offer.current) resolveOffer({}); } // closed with the window's own button: "Not now"
  function setNoOffer(on) {
    const cur = diagnostics.sanitizeState(opts.settings.get());
    opts.settings.set(diagnostics.sanitizeState({ ...cur, noOffer: !!on }));
    if (on) {
      offer.queue.length = 0;
      forgetPersisted();
      consoleRing.length = 0;
      if (!client.enabled()) client.clearCrumbs();
    }
    tellPages();
  }

  // failureBox(win, options): the app's own message box for a failed file operation. When an offer is due for that
  // failure (considerOffer just queued or is collecting one), the box gets a "Send a report…" button (its answer
  // maps to the box's cancel / OK answer for the app) and no second window appears; else the plain box.
  async function failureBox(win, options) {
    const w = win && !win.isDestroyed() ? win : null;
    const show = o => (w ? dialog.showMessageBox(w, o) : dialog.showMessageBox(o));
    let entry = null;
    try {
      const since = Date.now() - OFFER.boxGraceMs - 5000;
      const jobs = offer.building.filter(j => ['file', 'print', 'export'].includes(j.source) && j.at >= since);
      if (jobs.length) await reportCore.safe(() => Promise.all(jobs.map(j => j.done)), OFFER.boxWaitMs);
      entry = offer.queue.filter(e => !e.box && ['file', 'print', 'export'].includes(e.source) && e.at >= since).pop() || null;
    } catch (e) { entry = null; }
    if (!entry || !offersOn()) return show(options);
    entry.box = true;
    if (!entry.counted) { offer.shown++; entry.counted = true; }
    const buttons = Array.isArray(options.buttons) && options.buttons.length ? [...options.buttons] : [t('offer.ok')];
    const idx = buttons.length;
    buttons.push(t('offer.boxButton'));
    const back = Number.isInteger(options.cancelId) ? options.cancelId : 0;
    const r = await show({ ...options, buttons, defaultId: Number.isInteger(options.defaultId) ? options.defaultId : 0, cancelId: back, noLink: true });
    const i = offer.queue.indexOf(entry);
    if (i >= 0) offer.queue.splice(i, 1);
    if (r && r.response === idx) {
      offer.current = null;
      entry.box = false;
      showOffer(entry, { parent: anyAppWindow(w), focus: true }); // the user asked for it: this one may take the focus
      return { ...r, response: back };
    }
    return r;
  }

  // ---- the offer window's IPC (guarded: only the offer window may call these)
  ipcMain.handle('support:offer:preview', guard((_e, note) => (offer.current ? JSON.stringify(finalReport(offer.current, note), null, 2) : '')));
  ipcMain.handle('support:offer:send', guard(async (e, a) => {
    const entry = offer.current;
    if (!entry) return { kind: 'gone' };
    const dontAsk = !!(a && a.dontAsk);
    const body = finalReport(entry, a && a.note);
    if (!allowNet()) return { kind: 'unavailable' };
    const r = await server.request('POST', server.serverBase(env) + '/api/report', body, { timeoutMs: 15000 });
    const kind = r.status === 200 ? 'ok' : r.status === 429 ? 'rate_limited' : r.status === 413 ? 'too_large' : r.status === 400 ? 'invalid' : 'unavailable';
    if (kind === 'ok' || kind === 'invalid' || kind === 'too_large') { entry.sent = kind === 'ok'; resolveOffer({ dontAsk }); }
    else if (dontAsk) setNoOffer(true);
    return { kind };
  }));
  ipcMain.handle('support:offer:dismiss', guard((e, a) => {
    resolveOffer({ dontAsk: !!(a && a.dontAsk) });
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.close();
    return true;
  }));
  // message boxes being open (the offer never appears on top of one)
  if (dialog && !dialog.__dkCounted) {
    const orig = dialog.showMessageBox;
    if (typeof orig === 'function') {
      dialog.__dkOpenBoxes = 0;
      dialog.showMessageBox = function (...args) {
        dialog.__dkOpenBoxes++;
        let p;
        try { p = orig.apply(this, args); } catch (err) { dialog.__dkOpenBoxes--; throw err; }
        Promise.resolve(p).finally(() => { dialog.__dkOpenBoxes = Math.max(0, dialog.__dkOpenBoxes - 1); }).catch(() => {});
        return p;
      };
    }
    dialog.__dkCounted = true;
  }

  // ---- the test hook (smoke runs and tests only): DOKUMENTI_DIAG_TEST=1 or testErrors() makes a real uncaught
  // error in the window's page (window 'error' event -> forwardErrors -> support:error) and an error through the
  // main process's own uncaught-exception listener (without Electron's crash dialog). Nothing happens while
  // diagnostics are off: the same code paths simply drop them.
  async function testErrors(win) {
    const w = win && !win.isDestroyed() ? win : BrowserWindow.getAllWindows().find(x => !Object.values(windows).includes(x));
    if (w) {
      try {
        // the page's error listener (forwardErrors) still reports it; preventDefault only keeps the console free of an
        // "Uncaught" line, which smoke runs count as a renderer error
        await w.webContents.executeJavaScript(`(() => {
          const quiet = e => { if (/^Dokumenti diagnostics test/.test(String(e.error && e.error.message))) { e.preventDefault(); removeEventListener('error', quiet); } };
          addEventListener('error', quiet);
          setTimeout(() => { throw new TypeError("Dokumenti diagnostics test (renderer) for 'Ivan Horvat' at /Users/ivan/Documents/Plan 2026.docx"); }, 0);
          return true;
        })()`, false);
      } catch (e) { /* the page may be gone */ }
    }
    const err = new Error("Dokumenti diagnostics test (main) for ivan@example.com in C:\\Users\\ivan\\Desktop\\Budget.xlsx");
    process.emit('uncaughtExceptionMonitor', err, 'uncaughtException');
    await new Promise(r => setTimeout(r, 300));
    return true;
  }

  let launched = false;
  function afterLaunch(getWindow) {
    if (launched) return;
    launched = true;
    client.init();
    if (client.enabled()) { client.start(); startTimer(); }
    loadPersisted(); // an offer left by a crash last time
    if (env.DOKUMENTI_DIAG_TEST === '1' && (testMode || /^http:\/\/127\.0\.0\.1:/.test(env.DOKUMENTI_SERVER || ''))) {
      const tm = setTimeout(() => testErrors(typeof getWindow === 'function' ? getWindow() : null), 3000);
      if (tm.unref) tm.unref();
    }
    if (!testMode && !client.state().asked) {
      const timerPrompt = setTimeout(() => {
        if (client.state().asked) return;
        const w = typeof getWindow === 'function' ? getWindow() : null;
        openWindow('consent', w);
      }, PROMPT_DELAY_MS);
      if (timerPrompt.unref) timerPrompt.unref();
    }
  }

  function refresh() {
    for (const [view, w] of Object.entries(windows)) {
      if (!w || w.isDestroyed()) continue;
      w.setTitle(titleOf(view));
      w.webContents.send('support:changed');
    }
  }

  function openFeedback(anchor, opts) {
    const type = opts && feedback.TYPES.includes(opts.type) ? opts.type : null;
    const existing = windows.feedback && !windows.feedback.isDestroyed() ? windows.feedback : null;
    if (type) askedType = type;
    const w = openWindow('feedback', anchor && typeof anchor.getBounds === 'function' ? anchor : null);
    if (type && existing) w.webContents.send('support:changed'); // an open form switches to the asked type
    return w;
  }
  return {
    t,
    menuItem: () => ({ id: 'reportProblem', label: t('menu.report'), click: (_item, focused) => openFeedback(focused) }),
    aboutReport: () => ({ label: () => t('about.report'), open: () => openFeedback() }), // createAbout({ …, report: support.aboutReport() })
    openFeedback,
    openConsent: parent => openWindow('consent', parent),
    afterLaunch,
    refresh,
    track: id => client.track(id),
    // fileEvent({ action, format, ok, error, size, path?, bytes?, stage?, window? }): the counter as before; a failure
    // also becomes a full error report (fileFailure) when diagnostics are on
    fileEvent: ev => {
      client.file(ev);
      if (ev && !ev.ok && ev.error && ev.report !== false) fileFailure(ev); // report: false when the app reports it itself
    },
    fileFailure,
    failureBox,
    // smoke runs only: let offers appear in this test run (they never do otherwise), and start the session's count over
    allowOffersInTest: on => { offerTestAllowed = !!on; offer.kinds.clear(); offer.shown = 0; offer.queue.length = 0; tellPages(); },
    offers: offer,
    finalReport,
    error: (proc, err, extra) => client.error(proc, err, extra),
    report,
    crumb: name => client.crumb(name),
    testErrors,
    tellPages,
    client, windows, opened, details, openExternal,
  };
};
module.exports.STRINGS = STRINGS;
module.exports.translate = translate;
