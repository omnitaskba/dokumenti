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
//   support.fileFailure({…}) / support.report(proc, err, { source, context, window })   see below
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
const STRINGS = require('./support-strings.json');
// window placement (centred over the app window, on its display) lives in the updater's pure module; without it the
// windows open where Electron puts them
const place = (() => {
  for (const p of ['./update-core', '../update/update-core']) { try { return require(p); } catch (e) { /* next */ } }
  return null;
})();

const WIDTH = { feedback: 520, consent: 440 };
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
  const windows = { feedback: null, consent: null };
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

  const client = diagnostics.createClient({
    app: appId,
    dir: electronApp.getPath('userData'),
    getState: () => opts.settings.get(),
    setState: s => opts.settings.set(diagnostics.sanitizeState(s)),
    info: () => ({ appVersion: electronApp.getVersion(), build: buildNumber() || '', os: osName(), arch: process.arch, locale: lang() }),
    allowNetwork: allowNet,
    env,
    scrub: { home: os.homedir(), user, fullName: opts.userFullName || '', appPaths: appPaths.filter(p => p && p.length > 3 && p !== os.homedir()), allow: opts.allow || [] },
    context: baseContext,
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
  function fileFailure(f = {}) {
    if (!client.enabled() || !f.error) return Promise.resolve(false);
    let fp = null;
    const fmt = diagnostics.formatOf(f.format || f.path || '');
    try { if (f.bytes || f.path) fp = fileFingerprint.fingerprint(f.bytes || f.path, { format: fmt }); } catch (e) { fp = null; }
    let size = f.size;
    if (!Number.isFinite(size) && f.bytes) size = f.bytes.length;
    const err = f.error instanceof Error || (f.error && typeof f.error === 'object') ? f.error : new Error(String(f.error));
    const source = f.action === 'print' ? 'print' : f.action === 'export' ? 'export' : 'file';
    return report('main', err, { source, window: f.window, context: f.context, file: { action: f.action, format: fmt, stage: f.stage || (err && err.diagStage), size, fp } });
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
  process.on('uncaughtExceptionMonitor', err => { try { client.error('main', err, { source: /^Dokumenti diagnostics test/.test(String(err && err.message)) ? 'test' : 'uncaught' }); client.persistNow(); } catch (e) { /* never throw here */ } });
  process.on('unhandledRejection', reason => {
    console.error('Unhandled promise rejection:', reason); // what Node would print without a listener
    try { client.error('main', reason instanceof Error ? reason : { name: 'UnhandledRejection', message: String(reason) }, { source: 'rejection' }); } catch (e) { /* ignore */ }
  });

  // ---- crashes of a renderer or a helper process (GPU, network, utility): no stack, the reason and exit code
  const kindOf = wc => { try { const w = BrowserWindow.fromWebContents(wc); return w && Object.values(windows).includes(w) ? 'support' : 'document'; } catch (e) { return 'unknown'; } };
  electronApp.on('render-process-gone', (_e, wc, d) => {
    try {
      if (!d || d.reason === 'clean-exit') return;
      client.error('main', { name: 'RenderProcessGone', message: `renderer ${d.reason}, exit code ${d.exitCode}` },
        { source: 'render-gone', context: { gone: { reason: String(d.reason), exitCode: Number(d.exitCode) || 0, window: kindOf(wc) } } });
      client.persistNow();
    } catch (e) { /* ignore */ }
  });
  electronApp.on('child-process-gone', (_e, d) => {
    try {
      if (!d || d.reason === 'clean-exit') return;
      client.error('main', { name: 'ChildProcessGone', message: `${d.type} ${d.reason}, exit code ${d.exitCode}` },
        { source: 'child-gone', context: { gone: { type: String(d.type), reason: String(d.reason), exitCode: Number(d.exitCode) || 0, service: String(d.serviceName || d.name || '').slice(0, 60) } } });
      client.persistNow();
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
  function openWindow(view, parent) {
    const at = anchorFor(parent);
    const existing = windows[view];
    if (existing && !existing.isDestroyed()) {
      if (place) place.bringToAnchor(existing, at, electron.screen);
      if (testMode) existing.showInactive(); else { existing.show(); existing.focus(); }
      return existing;
    }
    const w = new BrowserWindow({
      width: WIDTH[view],
      height: view === 'feedback' ? 560 : 260,
      useContentSize: true,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      parent: view === 'consent' && parent && !parent.isDestroyed() ? parent : undefined,
      show: false,
      title: view === 'feedback' ? t('feedback.title') : t('consent.title'),
      backgroundColor: '#cfd8e6', // first paint only; matches --surface-window
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: view === 'feedback' },
    });
    windows[view] = w;
    if (process.platform !== 'darwin') w.removeMenu();
    if (place) place.positionWindow(w, at, electron.screen);
    w.loadFile(path.join(rendererDir, 'support.html'), { query: { view, app: dataApp } });
    // the prompt never takes the focus from the document the user may be typing in
    w.once('ready-to-show', () => (testMode || view === 'consent' ? w.showInactive() : w.show()));
    w.on('closed', () => {
      if (windows[view] === w) windows[view] = null;
      if (view === 'consent' && !client.state().asked) client.optOut(); // closed without an answer counts as "No thanks"
    });
    return w;
  }

  ipcMain.handle('support:info', guard(e => info(Object.keys(windows).find(k => windows[k] && windows[k].webContents === e.sender))));
  ipcMain.handle('support:fit', guard((e, height) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const view = Object.keys(windows).find(k => windows[k] === w);
    if (w && view && Number.isFinite(height)) {
      const before = w.getBounds();
      w.setContentSize(WIDTH[view], Math.max(160, Math.min(900, Math.round(height))));
      if (place) place.resizeKeepingCentre(w, before, electron.screen);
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
    const on = client.enabled();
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
    if (!client.enabled() || !err || typeof err !== 'object') return false;
    const c = v => (typeof v === 'string' ? v.slice(0, 20000) : undefined);
    const source = ['uncaught', 'rejection', 'caught', 'test'].includes(err.source) ? err.source : undefined;
    const context = withDocContext(e.sender, err.context && typeof err.context === 'object' ? err.context : {});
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
    return client.error('renderer', { name: c(err.name) || 'Error', message: c(err.message) || '', stack: c(err.stack) }, { source, context, file });
  });
  ipcMain.handle('support:track', (_e, id) => { client.track(id); return true; });
  ipcMain.handle('support:crumb', (_e, name) => { client.crumb(name); return true; });
  ipcMain.handle('support:diag:on', () => client.enabled());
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
      lang: lang(), s: strings(['diag.']), enabled: client.enabled(), privacyUrl: server.privacyUrl(lang(), env),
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
      w.setTitle(view === 'feedback' ? t('feedback.title') : t('consent.title'));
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
