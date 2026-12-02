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
    scrub: { home: os.homedir(), user, fullName: opts.userFullName || '', appPaths: appPaths.filter(p => p && p.length > 3 && p !== os.homedir()) },
    log: m => console.error('[support] ' + m),
  });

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
  process.on('uncaughtExceptionMonitor', err => { try { client.error('main', err); client.persistNow(); } catch (e) { /* never throw here */ } });
  process.on('unhandledRejection', reason => {
    console.error('Unhandled promise rejection:', reason); // what Node would print without a listener
    try { client.error('main', reason instanceof Error ? reason : { name: 'UnhandledRejection', message: String(reason) }); } catch (e) { /* ignore */ }
  });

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
  ipcMain.handle('support:consent', guard((e, yes) => {
    if (yes) { client.optIn(); startTimer(); } else client.optOut();
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.close();
    return client.state();
  }));
  // from any of the app's windows (Settings section, error forwarding, usage, the privacy link, the Help tab's report buttons)
  ipcMain.handle('support:open-external', (_e, url) => openExternal(url));
  ipcMain.handle('support:open-feedback', (e, type) => { openFeedback(BrowserWindow.fromWebContents(e.sender), { type }); return true; });
  ipcMain.handle('support:error', (_e, err) => {
    if (!client.enabled() || !err || typeof err !== 'object') return false;
    const c = v => (typeof v === 'string' ? v.slice(0, 20000) : undefined);
    client.error('renderer', { name: c(err.name) || 'Error', message: c(err.message) || '', stack: c(err.stack) });
    return true;
  });
  ipcMain.handle('support:track', (_e, id) => { client.track(id); return true; });
  ipcMain.handle('support:diag:get', () => diagInfo());
  ipcMain.handle('support:diag:set', (_e, on) => {
    if (on) { client.optIn(); startTimer(); } else { client.optOut(); stopTimer(); }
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

  let launched = false;
  function afterLaunch(getWindow) {
    if (launched) return;
    launched = true;
    client.init();
    if (client.enabled()) { client.start(); startTimer(); }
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
    fileEvent: ev => client.file(ev),
    error: (proc, err) => client.error(proc, err),
    client, windows, opened, details, openExternal,
  };
};
module.exports.STRINGS = STRINGS;
module.exports.translate = translate;
