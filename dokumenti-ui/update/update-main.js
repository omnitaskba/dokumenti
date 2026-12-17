'use strict';
// Dokumenti in-app updater, main-process side. Shared; copied with update-core.js, win-installer.js,
// update-preload.js, update-strings.json, update-stub-server.js and update-smoke.js into each app's src/main/generated/
// by its scripts/sync-ui.js (do not edit the copies). Needs support-server.js there too (the support module's).
// Renderer side: update.html + update.js (the window) and update-settings.js (Settings "Updates" block) in
// src/renderer/generated/. Strings are shared (update-strings.json, en + bs). Server contract: dokumenti/server/API.md §4, §5.
//
//   const updater = require('./generated/update-main')({
//     app: 'tabele', pkg, lang: () => i18n.language(), dataApp: '', testMode: SMOKE,
//     settings: { get: () => settings.get('updates'), set: u => settings.set('updates', u) },
//     saveAll: async () => ({ errors: [] }),   // the app's --save-all-and-quit saving, WITHOUT quitting
//     prepareQuit: () => { … },                // let every window close without a prompt (forceClose, quitting = true)
//     isDirty: () => boolean | Promise<boolean>, // optional: any unsaved changes now? Checked after saveAll, right
//                                              // before the restart; dirty again -> saveAll once more; still dirty -> no restart
//   });
//   updater.menuItem()        { id: 'checkForUpdates', label, click }: macOS app menu under About; Windows Help menu
//   updater.afterLaunch(getWindow)  once, after the first window: automatic checks (20 s, then every 6 h) unless switched
//                             off in Settings; never in test mode. getWindow() (optional): the focused or first document
//                             window, which an automatic prompt opens over
//   updater.checkNow(anchor)  a manual check: the window shows the result (also "up to date" and errors), over `anchor`
//                             (a BrowserWindow; default the focused window)
// The update window opens centred over the app window it belongs to, on that window's display (never parentless on the
// primary display); an open one is brought there instead of opening another.
//   updater.refresh()         after a language change
// afterLaunch also (not in test mode): if the last session started the Windows installer and this is still the old
// version, shows "The update was not installed" with Try Again (reportInstallOutcome; never after a successful update
// or a postponed one, since `pending` is only written right before the installer starts), and a minute later removes
// old installer downloads from the temp folder (cleanupDownloads; win-installer.js) unless an update is running.
// The app's Settings window talks to it through its own invoke bridge (channels update:settings:*, see update-settings.js).
// Network: main-process fetch with only app, version, platform, arch and UI language in the URL, plus the anonymous count flags
// first=1 / daily=1 (update-core countFlags: once per copy, once per UTC day; no identifier); never in test mode unless
// DOKUMENTI_SERVER points at a local stub. macOS installs through Electron's autoUpdater (Squirrel.Mac), which only works
// in a packaged app signed with a Developer ID; anything else gets "Download…" only. Windows downloads the setup .exe
// (sha256 required) and runs it after saving and quitting.
//
// Store copies (update-core isStoreCopy: process.windowsStore, set by Electron in an MSIX/AppX package from the
// Microsoft Store, or process.mas, set by Electron's Mac App Store build) get their updates from the store, so there the
// updater is off entirely (a MAS build has no autoUpdater module at all): menuItem() is null, afterLaunch() starts nothing
// (no automatic checks, no "update was not installed" message, no cleanup of installer downloads), checkNow() /
// autoCheck() / install() never send a request or open a window, no count flags are sent or stored, Settings gets
// { store: true } (update-settings.js then shows no Updates block) and the renderer's synchronous 'update:in-app'
// answers false (the Help tab then has no "Check for updates…"). opts.proc (tests only) replaces `process` there.
const electron = require('electron');
const { app: electronApp, autoUpdater, BrowserWindow, ipcMain, shell } = electron;
const path = require('path');
const server = require('./support-server');
const core = require('./update-core');
const winInstaller = require('./win-installer');
const STRINGS = require('./update-strings.json');

const WIDTH = 480;
const CLEANUP_AFTER_MS = 60 * 1000; // old installer downloads are removed this long after the start
const TEAM_ID = process.env.DOKUMENTI_TEAM_ID || '22FX9VSZ3M';

function translate(lang, key, vars) {
  const dict = STRINGS[lang] || STRINGS.en;
  let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : STRINGS.en[key];
  if (s == null) s = key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? String(vars[n]) : m)) : s;
}

module.exports = function createUpdater(opts) {
  const { app: appId, pkg = {}, dataApp = '', testMode = false, env = process.env } = opts;
  const lang = () => (opts.lang && opts.lang() === 'bs' ? 'bs' : 'en');
  const name = pkg.productName || electronApp.getName();
  const t = (key, vars) => translate(lang(), key, { app: name, ...(vars || {}) });
  const platform = opts.platform || process.platform;
  const store = core.isStoreCopy(opts.proc || process); // Microsoft Store or Mac App Store copy: no in-app updater (see above)
  const current = () => electronApp.getVersion();
  const allowNet = () => server.networkAllowed({ testMode, env });
  const clock = () => (typeof opts.clock === 'function' ? opts.clock() : Date.now()); // injectable for tests
  const rendererDir = path.join(__dirname, '..', '..', 'renderer', 'generated');
  const preload = path.join(__dirname, 'update-preload.js');
  const windows = { update: null };
  const opened = []; // test mode: links that would have opened in the browser
  const requests = []; // test mode: check URLs asked (for the smoke run)
  let state = { view: 'idle' };
  let busy = null; // a running install (download, save, restart)

  const getState = () => core.sanitizeState(opts.settings.get());
  const setState = patch => { const s = core.sanitizeState({ ...getState(), ...patch }); opts.settings.set(s); return s; };

  // ---- macOS: can Squirrel.Mac update this copy? Packaged + Developer ID signature (codesign; cached).
  let sigPromise = null;
  function signature() {
    if (sigPromise) return sigPromise;
    sigPromise = new Promise(resolve => {
      if (platform !== 'darwin' || !electronApp.isPackaged) return resolve('unpackaged');
      const bundle = path.resolve(process.execPath, '..', '..', '..');
      require('child_process').execFile('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], { timeout: 10000 }, (err, stdout, stderr) => {
        resolve(core.signatureKind(String(stderr || '') + String(stdout || ''), TEAM_ID));
      });
    });
    return sigPromise;
  }
  async function canAuto(res) {
    if (!res || !res.auto || !electronApp.isPackaged) return false;
    if (res.auto.kind === 'squirrel-mac') return platform === 'darwin' && (await signature()) === 'developer-id';
    if (res.auto.kind === 'installer') return platform === 'win32' && !!res.auto.sha256 && !!res.auto.size;
    return false;
  }

  // ---- links
  function openExternal(url) {
    if (!server.isReleaseUrl(url, 'download') && !server.isReleaseUrl(url, 'page')) return false;
    if (testMode) { opened.push(String(url)); return true; }
    shell.openExternal(String(url));
    return true;
  }

  // ---- the check (automatic or manual). The count flags go only on this request (never on the Squirrel feed) and are
  // marked as sent only after a valid answer; a failed check sends them again next time.
  async function fetchCheck(now = clock()) {
    if (store || !allowNet()) return { ok: false, reason: 'unavailable' };
    const count = core.countFlags(getState(), now);
    let url;
    try { url = core.checkUrl({ app: appId, version: current(), platform, arch: process.arch, count, lang: lang() }, env); } catch (e) { return { ok: false, reason: 'invalid' }; }
    requests.push(url);
    const r = await server.request('GET', url, undefined, { timeoutMs: 15000 });
    const res = core.parseResponse(r, { app: appId, current: current(), platform }, env);
    if (res.ok && (count.first || count.daily)) {
      try { setState({ counted: core.countedAfter(getState(), now) }); } catch (e) { /* settings not writable: sent again next time */ }
    }
    return res;
  }

  function dispatch(ev) {
    const next = core.transition(state, ev);
    if (next === state) return state;
    state = next;
    const w = windows.update;
    if (w && !w.isDestroyed()) w.webContents.send('update:state', view());
    return state;
  }
  function view() {
    return { state, buttons: core.buttons(state), platform };
  }

  // the app window an update window belongs to: a usable BrowserWindow that is not the update window itself
  const usable = w => !!w && typeof w.getBounds === 'function' && !(w.isDestroyed && w.isDestroyed()) && w !== windows.update &&
    (!w.isVisible || w.isVisible() || (w.isMinimized && w.isMinimized()));
  let getDocWindow = null;
  function anchorFor(preferred) {
    const cands = [preferred];
    try { cands.push(BrowserWindow.getFocusedWindow()); } catch (e) { /* none */ }
    if (typeof getDocWindow === 'function') { try { cands.push(getDocWindow()); } catch (e) { /* none */ } }
    try { cands.push(...BrowserWindow.getAllWindows()); } catch (e) { /* none */ }
    return cands.find(usable) || null;
  }
  // an automatic prompt: over the focused or first document window
  function autoAnchor() {
    let w = null;
    try { w = BrowserWindow.getFocusedWindow(); } catch (e) { /* none */ }
    if (!usable(w) && typeof getDocWindow === 'function') { try { w = getDocWindow(); } catch (e) { w = null; } }
    return usable(w) ? w : anchorFor(null);
  }

  let manualSeq = 0;
  async function checkNow(anchor) {
    if (store) return state;
    const at = anchorFor(anchor);
    if (busy) { openWindow(true, at); return state; }
    const seq = ++manualSeq;
    state = { view: 'idle' };
    dispatch({ type: 'check' });
    openWindow(true, at);
    const res = await fetchCheck();
    if (seq !== manualSeq) return state;
    dispatch({ type: 'result', res, current: current(), canAuto: await canAuto(res) });
    return state;
  }

  // An automatic check: silent unless there is an update the user has not skipped or seen today.
  let autoRunning = false;
  async function autoCheck({ now = clock() } = {}) {
    if (store) return { shown: false, reason: 'store' };
    if (!getState().auto || !allowNet() || autoRunning || busy) return { shown: false, reason: 'off' };
    autoRunning = true;
    try {
      const res = await fetchCheck(now);
      if (!res.ok || !res.update) return { shown: false, reason: res.ok ? 'uptodate' : res.reason };
      if (!core.shouldPrompt(getState(), res.latest, now)) return { shown: false, reason: 'policy' };
      const w = windows.update;
      if (w && !w.isDestroyed() && state.view !== 'idle') return { shown: false, reason: 'window' }; // the user is looking at it
      setState({ prompted: { version: res.latest, at: now } });
      state = { view: 'idle' };
      dispatch({ type: 'result', res, current: current(), canAuto: await canAuto(res) });
      openWindow(false, autoAnchor());
      return { shown: true };
    } finally { autoRunning = false; }
  }

  // ---- install
  async function install() {
    if (store || busy || state.view !== 'available' || !state.canAuto) return false;
    if (testMode) { opened.push('install:' + state.latest); return true; } // never installs in a test run
    const st = state;
    dispatch({ type: 'install' });
    busy = st.auto.kind === 'squirrel-mac' ? installMac(st) : installWin(st);
    try { await busy; } finally { busy = null; }
    return true;
  }

  let macWired = false;
  let macDone = () => {};
  function installMac(st) {
    return new Promise(resolve => {
      macDone = () => { macDone = () => {}; resolve(); };
      if (!macWired) {
        macWired = true;
        autoUpdater.on('error', err => {
          if (['downloading', 'ready'].includes(state.view)) dispatch({ type: 'failed', message: err && err.message });
          macDone();
        });
        autoUpdater.on('update-not-available', () => { dispatch({ type: 'failed', message: 'no update in the feed' }); macDone(); });
        autoUpdater.on('update-downloaded', () => { saveAndRestart(() => autoUpdater.quitAndInstall()).then(() => macDone()); });
      }
      try {
        autoUpdater.setFeedURL({ url: st.auto.feed });
        autoUpdater.checkForUpdates();
      } catch (e) {
        dispatch({ type: 'failed', message: e && e.message });
        macDone();
      }
    });
  }

  async function installWin(st) {
    let file;
    try {
      ({ file } = await winInstaller.download(st.auto.url, { size: st.auto.size, sha256: st.auto.sha256 }, {
        onProgress: p => dispatch({ type: 'progress', percent: p }),
      }));
    } catch (e) {
      dispatch({ type: 'failed', message: e && (e.code || e.message) });
      return;
    }
    await saveAndRestart(() => {
      // remembered for the next start (reportInstallOutcome): still this version then -> the install did not happen
      try { setState({ pending: { from: current(), to: st.latest, at: clock() } }); } catch (e) { /* settings not writable */ }
      electronApp.once('will-quit', () => { try { winInstaller.launch(file); } catch (e) { console.error('[update] could not start the installer', e.message); } });
      electronApp.quit();
    });
  }

  // update-downloaded / installer ready: save every document like --save-all-and-quit, then (opts.isDirty) re-check
  // right before the restart: edited again -> save once more; still edited, or a save fails -> stay open (macOS:
  // Squirrel installs the downloaded update at the next quit; Windows: the installer is not started).
  async function saveAndRestart(restart) {
    dispatch({ type: 'downloaded' });
    dispatch({ type: 'saving' });
    const r = await core.saveForRestart({ saveAll: () => opts.saveAll(), isDirty: typeof opts.isDirty === 'function' ? () => opts.isDirty() : null });
    if (!r.ok) {
      dispatch({ type: 'saveFailed', errors: r.edited ? [t('deferred.edited')] : r.errors });
      openWindow(true);
      return;
    }
    try { if (opts.prepareQuit) opts.prepareQuit(); } catch (e) { /* ignore */ }
    restart();
  }

  // ---- window
  const ours = wc => { const w = windows.update; return !!w && !w.isDestroyed() && w.webContents === wc; };
  const guard = fn => (e, ...args) => { if (!ours(e.sender)) throw new Error('not the update window'); return fn(e, ...args); };

  function strings(prefixes) {
    const out = {};
    for (const k of Object.keys(STRINGS.en)) if (prefixes.some(p => k.startsWith(p))) out[k] = t(k);
    return out;
  }

  // focus: a manual check comes to the front; an automatic prompt never takes the focus. anchor: the app window it
  // belongs to (centred over it, on its display; core.placeWindow); none -> the display under the cursor.
  function openWindow(focus, anchor) {
    const at = anchor === undefined ? anchorFor(null) : anchor;
    const existing = windows.update;
    if (existing && !existing.isDestroyed()) {
      existing.webContents.send('update:state', view());
      core.bringToAnchor(existing, at, electron.screen);
      if (testMode || !focus) existing.showInactive(); else { existing.show(); existing.focus(); }
      return existing;
    }
    const w = new BrowserWindow({
      width: WIDTH, height: 220, useContentSize: true,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      show: false, title: t('window.title'),
      backgroundColor: '#cfd8e6', // first paint only; matches --surface-window
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
        backgroundThrottling: !testMode }, // test runs: keep painting while covered by the user's windows
    });
    windows.update = w;
    if (process.platform !== 'darwin') w.removeMenu();
    core.positionWindow(w, at, electron.screen);
    w.loadFile(path.join(rendererDir, 'update.html'), { query: { app: dataApp } });
    // an automatic prompt never takes the focus from the document the user may be typing in
    w.once('ready-to-show', () => (testMode || !focus ? w.showInactive() : w.show()));
    w.on('closed', () => {
      if (windows.update === w) windows.update = null;
      if (!busy && !['downloading', 'ready', 'installing'].includes(state.view)) state = { view: 'idle' };
    });
    return w;
  }

  function closeWindow() { const w = windows.update; if (w && !w.isDestroyed()) w.close(); }

  async function action(name) {
    switch (name) {
      case 'install': return install();
      case 'download': {
        const ok = state.download ? openExternal(state.download) : false;
        closeWindow();
        return ok;
      }
      case 'skip':
        if (state.latest) setState({ skipped: state.latest });
        closeWindow();
        return true;
      case 'retry': // "The update was not installed" -> Try Again: a manual check in the same window
        checkNow(null);
        return true;
      case 'later': case 'ok': case 'close': case 'hide':
        closeWindow();
        return true;
      default: return false;
    }
  }

  ipcMain.handle('update:info', guard(() => ({ lang: lang(), name, s: strings(['window.', 'checking.', 'uptodate.', 'error.', 'available.', 'downloading.', 'ready.', 'installing.', 'deferred.', 'failed.', 'notinstalled.', 'button.']), ...view() })));
  ipcMain.handle('update:fit', guard((e, height) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && Number.isFinite(height)) {
      const before = w.getBounds();
      w.setContentSize(WIDTH, Math.max(140, Math.min(640, Math.round(height))));
      core.resizeKeepingCentre(w, before, electron.screen); // grows around its centre and stays on its display
    }
    return true;
  }));
  ipcMain.handle('update:action', guard((_e, a) => action(String(a))));
  // from the app's Settings window
  ipcMain.handle('update:settings:get', () => settingsInfo());
  ipcMain.handle('update:settings:set', (_e, on) => { if (!store) setState({ auto: !!on }); return settingsInfo(); });
  // over the Settings window that asked (or its parent document window)
  ipcMain.handle('update:check-now', e => {
    if (store) return false;
    const w = BrowserWindow.fromWebContents(e.sender);
    checkNow(usable(w) ? w : (w && w.getParentWindow && w.getParentWindow()) || null);
    return true;
  });

  // the app's preloads ask this synchronously, so the first paint of the Help tab is already right: false in a Store copy
  ipcMain.on('update:in-app', e => { e.returnValue = !store; });

  function settingsInfo() {
    return { lang: lang(), s: strings(['settings.']), auto: getState().auto, version: current(), name, store };
  }

  // ---- after an attempted install (Windows): the installer was started last time; is this the new version?
  function reportInstallOutcome({ now = clock(), anchor } = {}) {
    if (store) return 'none';
    let st;
    try { st = getState(); } catch (e) { return 'none'; }
    const outcome = core.installOutcome(st, current(), now);
    if (outcome === 'none') return outcome;
    try { setState({ pending: null }); } catch (e) { /* shown again next time at worst */ }
    if (outcome === 'failed' && !busy) {
      state = { view: 'idle' };
      dispatch({ type: 'notInstalled', current: current(), latest: st.pending.to });
      openWindow(false, anchor === undefined ? autoAnchor() : anchor);
    }
    return outcome;
  }

  // ---- old installer downloads in the temp folder (all platforms; only Windows makes them)
  function cleanupDownloads(o) {
    if (store || busy || ['downloading', 'ready', 'installing'].includes(state.view)) return [];
    try { return winInstaller.cleanupDownloads(o); } catch (e) { return []; }
  }

  // ---- schedule
  const scheduler = core.createScheduler({ check: () => autoCheck(), enabled: () => !store && getState().auto && allowNet() });
  let launched = false;
  function afterLaunch(getWindow) {
    if (typeof getWindow === 'function') getDocWindow = getWindow;
    if (launched || testMode || store) return; // test and smoke runs never check by themselves; Store copies never
    launched = true;
    reportInstallOutcome();
    const timer = setTimeout(() => cleanupDownloads(), CLEANUP_AFTER_MS);
    if (timer && timer.unref) timer.unref();
    scheduler.start();
  }

  function refresh() {
    const w = windows.update;
    if (w && !w.isDestroyed()) { w.setTitle(t('window.title')); w.webContents.send('update:changed'); }
  }

  return {
    t,
    // Electron passes the focused BrowserWindow as the click's second argument
    // null in a Store copy (the menus leave the item out)
    menuItem: () => (store ? null : { id: 'checkForUpdates', label: t('menu.check'), click: (_item, focused) => { checkNow(focused || null); } }),
    store,
    afterLaunch, checkNow, autoCheck, refresh, install, reportInstallOutcome, cleanupDownloads,
    state: () => state, settingsState: getState, setSettings: setState, settingsInfo,
    windows, opened, requests, scheduler, signature,
  };
};
module.exports.STRINGS = STRINGS;
module.exports.translate = translate;
