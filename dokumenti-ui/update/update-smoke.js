'use strict';
// Smoke check of the shared updater inside a running app (its --smoke-test mode). Input goes only to the update
// window's own webContents (sendInputEvent / executeJavaScript), never to the OS. Starts the local update stub
// (update-stub-server.js) on 127.0.0.1 and points DOKUMENTI_SERVER at it, so nothing reaches the real server.
// Shared; copied into each app's src/main/generated/.
//
//   const res = await require('./generated/update-smoke')(updater, {
//     setLanguage: async lang => …, shot: async (webContents, name) => …save capturePage()… });
//   -> { ok, report, stub, restore }   (call restore() after the app's own Settings checks, which may use the stub)
const stubServer = require('./update-stub-server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (e) { /* not yet */ } await sleep(50); }
  return null;
}

const NOTES = 'Faster opening of large files.\nFixes printing.\n<b>not bold</b> & <img src=x onerror=alert(1)> stays text. čćžšđ';

module.exports = async function updateSmoke(updater, { setLanguage, shot = async () => {}, langs = ['en', 'bs'] } = {}) {
  const fails = [];
  const notes = [];
  const stub = await stubServer.start({ latest: '9.9.9', notes: NOTES });
  const prevServer = process.env.DOKUMENTI_SERVER;
  process.env.DOKUMENTI_SERVER = stub.base;
  const before = updater.settingsState();
  updater.setSettings({ auto: true, skipped: null, prompted: null, counted: { first: false, day: null } });
  const js = (w, code) => w.webContents.executeJavaScript(code);
  const win = () => updater.windows.update && !updater.windows.update.isDestroyed() ? updater.windows.update : null;
  const viewIs = async view => { const w = win(); return w && !w.webContents.isLoading() && (await js(w, `document.body.dataset.ready === "1" && document.getElementById('root').dataset.view`)) === view && w; };
  async function click(w, selector) {
    const p = await js(w, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const b = el.getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + selector);
    const [x, y] = p;
    w.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    w.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    w.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  const closed = () => until(() => !win());
  const dom = w => js(w, `(() => ({ lang: document.documentElement.lang, title: document.title, h1: (document.getElementById('up-title') || {}).textContent,
    versions: (document.getElementById('up-versions') || {}).textContent, notes: (document.getElementById('up-notes') || {}).textContent,
    notesElements: document.querySelectorAll('#up-notes *').length, hint: (document.getElementById('up-hint') || {}).textContent,
    text: (document.getElementById('up-text') || {}).textContent, published: (document.getElementById('up-published') || {}).textContent, buttons: [...document.querySelectorAll('#up-buttons button')].map(b => b.id + '=' + b.textContent),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    height: document.documentElement.scrollHeight, inner: innerHeight }))()`);

  try {
    const sig = await updater.signature();
    notes.push(`signature ${sig}`);
    // ---------------------------------------------------------------- "Version X is available", every language (manual check)
    for (const lang of langs) {
      if (setLanguage) await setLanguage(lang);
      await sleep(150);
      updater.checkNow();
      const w = await until(() => viewIs('available'), 15000);
      if (!w) { fails.push(`no "available" window (${lang}) state ${JSON.stringify(updater.state())}`); continue; }
      await sleep(250);
      const d = await dom(w);
      const st = updater.state();
      if (d.lang !== lang) fails.push(`window lang ${d.lang} != ${lang}`);
      if (d.title !== updater.t('window.title')) fails.push('title ' + d.title);
      if (d.h1 !== updater.t('available.title', { latest: '9.9.9' })) fails.push('heading ' + d.h1);
      if (!d.versions.includes(st.current) || !d.versions.includes('9.9.9')) fails.push('versions ' + d.versions);
      if (d.notes !== NOTES || d.notesElements) fails.push('notes not plain text ' + JSON.stringify(d.notes) + ' elements ' + d.notesElements);
      const ids = d.buttons.map(b => b.split('=')[0]);
      const want = [...(st.canAuto ? ['up-install'] : []), 'up-download', 'up-later', 'up-skip'];
      if (want.some(b => !ids.includes(b)) || ids.length !== want.length) fails.push('buttons ' + d.buttons.join(','));
      if (sig !== 'developer-id' && (st.canAuto || ids.includes('up-install'))) fails.push('install offered without a Developer ID signature');
      if (d.hint !== updater.t(st.canAuto ? 'available.auto' : 'available.manual')) fails.push('hint ' + d.hint);
      if (d.height > d.inner + 2) fails.push(`window cut off (${d.height} > ${d.inner})`);
      const pubRe = lang === 'bs' ? /^Objavljeno \d{1,2}\. (januara|februara|marta|aprila|maja|juna|jula|augusta|septembra|oktobra|novembra|decembra) \d{4}\.$/ : /^Published \d{1,2} [A-Z][a-z]+ \d{4}$/;
      if (!pubRe.test(d.published || '')) fails.push('published date ' + d.published);
      await shot(w.webContents, 'update-available-' + lang);
      if (lang === langs[0]) {
        const n = updater.opened.length;
        await click(w, '#up-download');
        const url = await until(() => updater.opened[n]);
        if (!url || !/^https:\/\/github\.com\/omnitaskba\/dokumenti\/releases\/download\/[a-z]+-v9\.9\.9\/.+\.(dmg|exe)$/.test(url)) fails.push('download link ' + url);
        if (!(await closed())) fails.push('window stays open after Download…');
        notes.push(`download -> ${url}`);
      } else {
        await click(w, '#up-later');
        if (!(await closed())) fails.push('window stays open after Later');
      }
      notes.push(`${lang}: "${d.h1}", "${d.versions}", "${d.published}", [${d.buttons.join(' | ')}]`);
    }
    if (updater.settingsState().skipped) fails.push('skipped without Skip');

    // ---------------------------------------------------------------- automatic prompt: once per version per day
    const t0 = Date.now();
    let r = await updater.autoCheck({ now: t0 });
    let w = await until(() => viewIs('available'));
    if (!r.shown || !w) fails.push('automatic check did not prompt ' + JSON.stringify(r));
    else { await click(w, '#up-later'); await closed(); }
    r = await updater.autoCheck({ now: t0 + 60 * 60 * 1000 });
    if (r.shown || win()) fails.push('prompted twice the same day ' + JSON.stringify(r));
    // next day: prompted again; "Skip This Version" persists
    r = await updater.autoCheck({ now: t0 + 25 * 3600 * 1000 });
    w = await until(() => viewIs('available'));
    if (!r.shown || !w) fails.push('not prompted the next day ' + JSON.stringify(r));
    else { await click(w, '#up-skip'); await closed(); }
    const skipped = updater.settingsState().skipped;
    if (skipped !== '9.9.9') fails.push('skip not stored ' + skipped);
    r = await updater.autoCheck({ now: t0 + 50 * 3600 * 1000 });
    if (r.shown || win()) fails.push('skipped version prompted ' + JSON.stringify(r));
    // a manual check still shows a skipped version
    updater.checkNow();
    w = await until(() => viewIs('available'), 15000);
    if (!w) fails.push('manual check hides a skipped version');
    else { await click(w, '#up-later'); await closed(); }
    notes.push(`automatic: prompted once, not again within 24 h, again the next day; "Skip This Version" stored (${skipped}), skipped version not prompted, manual check shows it`);

    // ---------------------------------------------------------------- up to date, errors
    stub.latest = null;
    for (const lang of langs) {
      if (setLanguage) await setLanguage(lang);
      await sleep(100);
      updater.checkNow();
      w = await until(() => viewIs('uptodate'), 15000);
      if (!w) { fails.push('no "up to date" ' + lang); continue; }
      await sleep(150);
      const d = await dom(w);
      const want = updater.t('uptodate.text', { version: updater.state().current });
      if (d.h1 !== updater.t('uptodate.title') || d.text !== want) fails.push(`up to date text "${d.h1}" / "${d.text}"`);
      await shot(w.webContents, 'update-uptodate-' + lang);
      notes.push(`up to date ${lang}: "${d.h1}" "${d.text}"`);
      await click(w, '#up-ok');
      await closed();
    }
    stub.next.updates = 503;
    updater.checkNow();
    w = await until(() => viewIs('error'), 15000);
    if (!w) fails.push('no error view for 503');
    else {
      const d = await dom(w);
      if (d.text !== updater.t('error.server')) fails.push('503 text ' + d.text);
      await shot(w.webContents, 'update-error-' + langs[langs.length - 1]);
      await click(w, '#up-ok');
      await closed();
    }
    // automatic checks are silent on errors and malformed answers
    stub.latest = '9.9.10';
    for (const bad of [503, 429, 'garbage', 'html']) {
      stub.next.updates = bad;
      r = await updater.autoCheck({ now: t0 + 80 * 3600 * 1000 });
      if (r.shown || win()) fails.push(`automatic check showed a window on ${bad}`);
    }
    notes.push('503 manual -> error view; automatic 503/429/garbage/html -> silent');

    // ---------------------------------------------------------------- switched off: no request at all
    updater.setSettings({ auto: false });
    const n = stub.requests.length;
    r = await updater.autoCheck({ now: t0 + 100 * 3600 * 1000 });
    if (r.shown || stub.requests.length !== n) fails.push('a request while switched off');
    updater.setSettings({ auto: true });
    // only app, version, platform, arch (+ on checks: the UI language and the anonymous count flags, value 1) were ever sent
    const checks = stub.requests.filter(q => !q.path.endsWith('/squirrel'));
    const extra = stub.requests.filter(q => Object.keys(q.query).some(k => !['version', 'platform', 'arch', ...(q.path.endsWith('/squirrel') ? [] : ['first', 'daily', 'lang'])].includes(k)) ||
      ['first', 'daily'].some(k => k in q.query && q.query[k] !== '1'));
    if (extra.length) fails.push('unexpected query ' + JSON.stringify(extra[0]));
    const sentLangs = [...new Set(checks.map(q => q.query.lang))];
    if (!sentLangs.length || sentLangs.some(l => !['en', 'bs'].includes(l))) fails.push('checks without the UI language ' + JSON.stringify(sentLangs));
    // counting: the first check carries first=1 and daily=1; first=1 never again once answered
    if (!checks.length || checks[0].query.first !== '1' || checks[0].query.daily !== '1') fails.push('first check without first=1&daily=1 ' + JSON.stringify(checks[0]));
    if (checks.filter(q => q.query.first === '1').length !== 1) fails.push(`first=1 sent ${checks.filter(q => q.query.first === '1').length} times`);
    if (!updater.settingsState().counted || updater.settingsState().counted.first !== true) fails.push('counted.first not stored ' + JSON.stringify(updater.settingsState().counted));
    notes.push(`switched off -> no request; ${stub.requests.length} requests to the stub, query version/platform/arch/lang (+ first=1 once, daily=1 ${checks.filter(q => q.query.daily === '1').length}x) only`);
  } catch (e) {
    fails.push('exception ' + (e && e.stack || e));
  } finally {
    const w = win();
    if (w) w.close();
  }
  const restore = async () => {
    await stub.close();
    if (prevServer === undefined) delete process.env.DOKUMENTI_SERVER; else process.env.DOKUMENTI_SERVER = prevServer;
    updater.setSettings(before);
  };
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok'), stub, restore };
};
