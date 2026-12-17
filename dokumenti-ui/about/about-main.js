'use strict';
// Dokumenti About window (app menu → About <App>) and the in-app viewer for the bundled LICENSE and
// THIRD-PARTY-NOTICES.txt. Shared; copied into each app's src/main/generated/ by its scripts/sync-ui.js (do not
// edit the copies). The renderer side is about.html/about.js in src/renderer/generated/.
//
//   const about = require('./generated/about-main')({ t, pkg, root, dataApp, smoke, report });
//   report (optional): { label: () => string, open: () => void } adds a "Report a problem…" button (support/support-main.js aboutReport())
//   about.open()           show the About window (the menu item's click)
//   about.refresh()        re-render open windows after a language change
//   about.smokeCheck()     open About + both text views through the app's own webContents, -> { ok, report }
// Strings (src/i18n/<lang>.json): about.title, about.version, about.version.dev, about.licence, about.source.url,
// about.source.offer, about.button.licence, about.button.notices, about.viewer.licence, about.viewer.notices,
// about.viewer.missing. Values: {app}, {version}, {build}, {url}, {file}.
// A store copy (update-core.js storeKind: 'microsoft' or 'mac') also shows its install source under the version
// (INSTALL_SOURCE, kept here rather than in every app's i18n files). Each copy names only its own store: a Mac App
// Store copy never mentions the Microsoft Store (App Review guideline 2.3.10), and the other way round.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
// update-core.js sits next to this file in the apps' generated/ folders, and in ../update/ in dokumenti-ui
const { storeKind } = (() => { try { return require('./update-core'); } catch (e) { return require('../update/update-core'); } })();
const INSTALL_SOURCE = {
  microsoft: { en: 'Installed from the Microsoft Store', bs: 'Instalirano iz trgovine Microsoft Store' },
  mac: { en: 'Installed from the Mac App Store', bs: 'Instalirano iz trgovine Mac App Store' },
};
/** The About line for a store copy, or null; `proc` is injectable for tests. */
function installSource(lang, proc = process) {
  const kind = storeKind(proc);
  return kind ? INSTALL_SOURCE[kind][lang === 'bs' ? 'bs' : 'en'] : null;
}

const WIDTH = 440;
const TEXTS = { licence: 'LICENSE', notices: 'THIRD-PARTY-NOTICES.txt' };

module.exports = function createAbout({ t, pkg, root, dataApp = '', smoke = false, report = null }) {
  const name = pkg.productName || app.getName();
  const windows = { about: null, licence: null, notices: null };
  const rendererDir = path.join(__dirname, '..', '..', 'renderer', 'generated');
  const preload = path.join(__dirname, 'about-preload.js');

  // packaged: Contents/Resources; `npm start`: the repo (LICENSE) and dist/legal (written by scripts/notices.js)
  const legalFile = file => (app.isPackaged ? path.join(process.resourcesPath, file)
    : file === 'LICENSE' ? path.join(root, 'LICENSE') : path.join(root, 'dist', 'legal', file));

  // the build number: CFBundleVersion from the bundle's Info.plist on macOS; on Windows resources/build-number.txt
  // (written by the app's Windows build); null when not packaged
  let build;
  const buildNumber = () => {
    if (build !== undefined) return build;
    build = null;
    if (app.isPackaged && process.platform === 'darwin') {
      try {
        const m = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(path.join(process.resourcesPath, '..', 'Info.plist'), 'utf8'));
        if (m) build = m[1];
      } catch (e) { /* binary plist: no build number shown */ }
    } else if (app.isPackaged) {
      try { build = fs.readFileSync(path.join(process.resourcesPath, 'build-number.txt'), 'utf8').trim() || null; } catch (e) { /* none */ }
    }
    return build;
  };

  const sourceUrl = () => {
    const r = pkg.repository;
    return String((typeof r === 'string' ? r : r && r.url) || '').trim().replace(/^git\+/, '');
  };

  function info() {
    const v = { app: name, version: app.getVersion(), build: buildNumber(), url: sourceUrl() };
    const lang = t.lang ? t.lang() : 'en';
    return {
      name,
      lang,
      copyright: pkg.copyright || '',
      s: {
        title: t('about.title', v),
        version: v.build ? t('about.version', v) : t('about.version.dev', v),
        licence: t('about.licence', v),
        source: v.url ? t('about.source.url', v) : t('about.source.offer', v),
        licenceButton: t('about.button.licence', v),
        noticesButton: t('about.button.notices', v),
        reportButton: report ? report.label() : null,
        installSource: installSource(lang),
      },
    };
  }

  function text(kind) {
    const file = TEXTS[kind];
    if (!file) throw new Error('unknown text ' + kind);
    let body;
    try { body = fs.readFileSync(legalFile(file), 'utf8'); } catch (e) { body = t('about.viewer.missing', { file, app: name }); }
    return { lang: info().lang, title: t('about.viewer.' + kind, { app: name }), text: body };
  }

  const isOurs = wc => Object.values(windows).some(w => w && !w.isDestroyed() && w.webContents === wc);
  const guard = fn => (e, ...args) => { if (!isOurs(e.sender)) throw new Error('not an About window'); return fn(e, ...args); };
  ipcMain.handle('about:info', guard(() => info()));
  ipcMain.handle('about:text', guard((_e, kind) => text(kind)));
  ipcMain.handle('about:open', guard((_e, kind) => { if (TEXTS[kind]) openWindow(kind); return true; }));
  ipcMain.handle('about:report', guard(() => { if (report) report.open(); return true; }));
  ipcMain.handle('about:fit', guard((e, height) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && w === windows.about && Number.isFinite(height)) w.setContentSize(WIDTH, Math.max(200, Math.min(900, Math.round(height))));
    return true;
  }));

  function openWindow(view) {
    const existing = windows[view];
    if (existing && !existing.isDestroyed()) { if (smoke) existing.showInactive(); else { existing.show(); existing.focus(); } return existing; }
    const isAbout = view === 'about';
    const w = new BrowserWindow({
      width: isAbout ? WIDTH : 760,
      height: isAbout ? 380 : 640,
      minWidth: isAbout ? undefined : 420,
      minHeight: isAbout ? undefined : 300,
      useContentSize: true,
      resizable: !isAbout,
      minimizable: !isAbout,
      maximizable: !isAbout,
      fullscreenable: false,
      show: false,
      title: isAbout ? t('about.title', { app: name }) : t('about.viewer.' + view, { app: name }),
      backgroundColor: '#cfd8e6', // first paint only; matches --surface-window
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    });
    windows[view] = w;
    if (process.platform !== 'darwin') w.removeMenu(); // Windows/Linux: no copy of the app's menu bar in these windows
    w.loadFile(path.join(rendererDir, 'about.html'), { query: { view, app: dataApp } });
    w.once('ready-to-show', () => (smoke ? w.showInactive() : w.show()));
    w.on('closed', () => { if (windows[view] === w) windows[view] = null; });
    return w;
  }

  function refresh() {
    for (const [view, w] of Object.entries(windows)) {
      if (!w || w.isDestroyed()) continue;
      w.setTitle(view === 'about' ? t('about.title', { app: name }) : t('about.viewer.' + view, { app: name }));
      w.webContents.send('about:changed');
    }
  }

  // ---- smoke check: input goes only to the About window's own webContents ----
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (e) { /* not loaded yet */ } await sleep(50); }
    return null;
  }
  const loaded = w => until(() => !w.isDestroyed() && !w.webContents.isLoading() && w.webContents.executeJavaScript('document.body && document.body.dataset.ready === "1"'));
  async function click(w, selector) {
    const p = await w.webContents.executeJavaScript(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    const [x, y] = p;
    w.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    w.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    w.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }

  async function smokeCheck({ viaMenu } = {}) {
    const fails = [];
    if (viaMenu) viaMenu(); else openWindow('about');
    const w = await until(() => windows.about);
    if (!w || !(await loaded(w))) return { ok: false, report: 'About window did not load' };
    const dom = await w.webContents.executeJavaScript(`(() => { const g = id => (document.getElementById(id) || {}).textContent || '';
      return { name: g('about-name'), version: g('about-version'), copyright: g('about-copyright'), licence: g('about-licence'), source: g('about-source'),
        buttons: [...document.querySelectorAll('.dk-btn')].map(b => b.textContent), accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        title: document.title, height: document.documentElement.clientHeight }; })()`);
    if (dom.name !== name) fails.push('name ' + dom.name);
    if (!dom.version.includes(app.getVersion())) fails.push('version "' + dom.version + '"');
    if (app.isPackaged && !buildNumber()) fails.push('no CFBundleVersion');
    if (!pkg.copyright || dom.copyright !== pkg.copyright) fails.push('copyright "' + dom.copyright + '"');
    if (!/GNU/.test(dom.licence)) fails.push('licence line "' + dom.licence + '"');
    if (dom.source !== (sourceUrl() ? t('about.source.url', { url: sourceUrl(), app: name }) : t('about.source.offer', { app: name }))) fails.push('source line "' + dom.source + '"');
    if (dom.buttons.length !== (report ? 3 : 2)) fails.push('buttons ' + JSON.stringify(dom.buttons));
    const views = {};
    for (const [kind, expect] of [['licence', /^\s*GNU (AFFERO )?GENERAL PUBLIC LICENSE\s+Version 3/], ['notices', /^THIRD-PARTY SOFTWARE NOTICES/]]) {
      await click(w, '#about-open-' + kind);
      const v = await until(() => windows[kind]);
      if (!v || !(await loaded(v))) { fails.push(kind + ' view did not open'); continue; }
      const r = await v.webContents.executeJavaScript(`(() => { const pre = document.getElementById('viewer-text'); const box = pre.parentElement;
        box.scrollTop = box.scrollHeight; return { len: pre.textContent.length, head: pre.textContent.slice(0, 200), scrolls: box.scrollHeight > box.clientHeight && box.scrollTop > 0, title: document.title }; })()`);
      views[kind] = r;
      if (!expect.test(r.head)) fails.push(`${kind} text starts with ${JSON.stringify(r.head.slice(0, 40))}`);
      if (!r.scrolls) fails.push(kind + ' view does not scroll');
      v.close();
    }
    w.close();
    const summary = `About "${dom.title}": ${dom.version}; ${dom.copyright}; ${dom.licence}; ${dom.source}; accent ${dom.accent}; ` +
      Object.entries(views).map(([k, r]) => `${k} view "${r.title}" ${r.len} chars${r.scrolls ? ', scrolls' : ''}`).join('; ') +
      (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok');
    return { ok: !fails.length, report: summary };
  }

  return { open: () => openWindow('about'), refresh, smokeCheck, info, text, windows };
};
// for tests (plain Node): the store line About shows
module.exports.installSource = installSource;
module.exports.INSTALL_SOURCE = INSTALL_SOURCE;
