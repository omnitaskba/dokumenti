'use strict';
// Smoke check of the shared support windows inside a running app (its --smoke-test mode). Input goes only to the
// windows' own webContents (sendInputEvent / executeJavaScript), never to the OS. Starts the local stub server
// (stub-server.js) on 127.0.0.1 and points DOKUMENTI_SERVER at it, so nothing reaches the real server.
// Shared; copied into each app's src/main/generated/.
//
//   const res = await require('./generated/support-smoke')(support, {
//     viaMenu: () => Menu.getApplicationMenu().getMenuItemById('reportProblem').click(),
//     setLanguage: async lang => applySettings({ language: lang }), parent: docWindow,
//     shot: async (webContents, name) => …save capturePage() … });
//   -> { ok, report, stub }   (diagnostics are left ON with a queued batch; the caller turns them off after its own
//                              Settings checks with support.client.optOut())
const stubServer = require('./stub-server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (e) { /* not yet */ } await sleep(50); }
  return null;
}

module.exports = async function supportSmoke(support, { viaMenu, setLanguage, shot = async () => {}, parent, langs = ['en', 'bs'] } = {}) {
  const fails = [];
  const notes = [];
  const stub = await stubServer.start();
  const prevServer = process.env.DOKUMENTI_SERVER;
  process.env.DOKUMENTI_SERVER = stub.base;
  const js = (w, code) => w.webContents.executeJavaScript(code);
  const loaded = w => until(() => !w.isDestroyed() && !w.webContents.isLoading() && js(w, 'document.body && document.body.dataset.ready === "1"'));
  async function click(w, selector) {
    const p = await js(w, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const b = el.getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)]; })()`);
    if (!p) throw new Error('no ' + selector);
    const [x, y] = p;
    w.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    w.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    w.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  const type = (w, selector, text) => js(w, `(() => { const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('blur')); return el.value; })()`);
  const text = (w, selector) => js(w, `(document.querySelector(${JSON.stringify(selector)}) || {}).textContent || ''`);

  try {
    // ---------------------------------------------------------------- report form, in every language
    for (const lang of langs) {
      if (setLanguage) await setLanguage(lang);
      await sleep(150);
      if (viaMenu) viaMenu(); else support.openFeedback();
      const w = await until(() => support.windows.feedback);
      if (!w || !(await loaded(w))) { fails.push(`feedback window did not load (${lang})`); continue; }
      await sleep(200);
      const dom = await js(w, `(() => ({ title: document.title, lang: document.documentElement.lang, attached: document.getElementById('fb-attached').textContent,
        pub: document.getElementById('fb-public').textContent, honeypot: getComputedStyle(document.querySelector('.hp')).position,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        radios: [...document.querySelectorAll('[data-type]')].map(b => b.textContent), height: document.documentElement.scrollHeight, inner: innerHeight }))()`);
      if (dom.lang !== lang) fails.push(`feedback lang ${dom.lang} != ${lang}`);
      if (dom.title !== support.t('feedback.title')) fails.push('feedback title ' + dom.title);
      if (!dom.attached.includes(support.details())) fails.push('attached line ' + dom.attached);
      if (!/GitHub/.test(dom.pub)) fails.push('public note ' + dom.pub);
      if (dom.honeypot !== 'absolute') fails.push('honeypot visible');
      if (dom.height > dom.inner + 2) fails.push(`feedback window cut off (${dom.height} > ${dom.inner})`);
      await shot(w.webContents, 'feedback-' + lang);
      // inline validation on an empty form
      await click(w, '#fb-send');
      await sleep(200);
      const msgs = [await text(w, '#fb-title-msg'), await text(w, '#fb-description-msg')];
      if (!msgs[0] || !msgs[1]) fails.push('no inline validation messages ' + JSON.stringify(msgs));
      if (lang === langs[0]) await shot(w.webContents, 'feedback-invalid-' + lang);
      w.close();
      await until(() => !support.windows.feedback);
      notes.push(`${lang}: "${dom.title}", attached "${dom.attached}", validation "${msgs[0]}" / "${msgs[1]}"`);
    }

    // ---------------------------------------------------------------- send: server down -> browser fallback, then success
    support.openFeedback();
    let w = await until(() => support.windows.feedback);
    if (!w || !(await loaded(w))) throw new Error('feedback window did not load');
    await click(w, '#fb-type-request');
    await sleep(100);
    await type(w, '#fb-title', 'Smoke test: dark mode');
    await type(w, '#fb-description', 'Smoke test request from the app’s own smoke run. čćžšđ');
    stub.next.feedback = 503;
    await click(w, '#fb-send');
    const browserBtn = await until(() => js(w, '!!document.getElementById("fb-browser")'), 20000);
    if (!browserBtn) fails.push('no "open in browser" after 503');
    const kept = await js(w, '[document.getElementById("fb-title").value, document.getElementById("fb-description").value]');
    if (kept[0] !== 'Smoke test: dark mode' || !kept[1].includes('čćžšđ')) fails.push('text lost after failure ' + JSON.stringify(kept));
    await shot(w.webContents, 'feedback-unavailable');
    const openedBefore = support.opened.length;
    await click(w, '#fb-browser');
    const fallback = await until(() => support.opened[openedBefore]);
    if (!fallback || !fallback.startsWith('https://github.com/omnitaskba/dokumenti/issues/new?title=') || !/&labels=request,/.test(fallback)) fails.push('fallback url ' + fallback);
    stub.next.feedback = 429;
    await click(w, '#fb-send');
    const rateText = support.t('feedback.error.rateLimited');
    const rate = await until(async () => (await text(w, '#fb-status')) === rateText && rateText, 20000);
    if (!rate) fails.push('429 message ' + await text(w, '#fb-status'));
    // close and reopen: the draft survives
    w.close();
    await until(() => !support.windows.feedback);
    support.openFeedback();
    w = await until(() => support.windows.feedback);
    if (!w || !(await loaded(w))) throw new Error('feedback window did not reload');
    const restored = await js(w, 'document.getElementById("fb-title").value');
    if (restored !== 'Smoke test: dark mode') fails.push('draft not restored: ' + restored);
    const before = stub.requests.length;
    await click(w, '#fb-send');
    const done = await until(() => js(w, 'document.getElementById("fb-done-text") && document.getElementById("fb-done-text").textContent'), 20000);
    const req = stub.requests.slice(before).find(r => r.path === '/api/feedback');
    if (!done || !/#\d+/.test(done)) fails.push('no success view: ' + done);
    if (!req || req.body.website !== '' || req.body.type !== 'request' || !req.body.app || !req.body.appVersion) fails.push('request body ' + JSON.stringify(req && req.body));
    await shot(w.webContents, 'feedback-sent');
    const n = support.opened.length;
    await click(w, '#fb-open-issue');
    const issueUrl = await until(() => support.opened[n]);
    if (!issueUrl || !/^https:\/\/github\.com\/omnitaskba\/dokumenti\/issues\/\d+$/.test(issueUrl)) fails.push('issue link ' + issueUrl);
    await click(w, '#fb-close');
    await until(() => !support.windows.feedback);
    notes.push(`sent: "${done}" (${req && JSON.stringify(req.body).length} bytes, honeypot empty), 503 -> browser fallback ${fallback ? fallback.length + ' chars' : 'none'}, 429 -> "${rate}", draft kept across close`);

    // ---------------------------------------------------------------- first-run prompt, in every language; last one: "Send diagnostics"
    for (const lang of langs) {
      if (setLanguage) await setLanguage(lang);
      await sleep(150);
      support.openConsent(parent);
      const c = await until(() => support.windows.consent);
      if (!c || !(await loaded(c))) { fails.push('consent window did not load ' + lang); continue; }
      await sleep(200);
      const cd = await js(c, `(() => ({ title: document.getElementById('consent-title').textContent, lang: document.documentElement.lang,
        buttons: [...document.querySelectorAll('.dk-btn')].map(b => b.textContent), height: document.documentElement.scrollHeight, inner: innerHeight }))()`);
      if (cd.lang !== lang || cd.buttons.length !== 2 || cd.title !== support.t('consent.title')) fails.push('consent ' + JSON.stringify(cd));
      if (cd.height > cd.inner + 2) fails.push(`consent window cut off (${cd.height} > ${cd.inner})`);
      await shot(c.webContents, 'consent-' + lang);
      const o = support.opened.length;
      await click(c, '#consent-link');
      const priv = await until(() => support.opened[o]);
      if (priv !== `${stub.base}/privacy?lang=${lang}`) fails.push('privacy link ' + priv);
      if (lang !== langs[langs.length - 1]) { c.close(); await until(() => !support.windows.consent); continue; }
      if (support.client.enabled()) fails.push('diagnostics on before consent');
      await click(c, '#consent-yes');
      await until(() => !support.windows.consent);
      notes.push(`prompt ${lang}: "${cd.title}" [${cd.buttons.join(' | ')}]`);
    }
    const st = support.client.state();
    if (!st.enabled || !st.asked || !/^[0-9a-f-]{36}$/.test(st.installId || '')) fails.push('consent not stored ' + JSON.stringify(st));
    support.track('smoke.check');
    support.fileEvent({ action: 'save', format: 'docx', ok: false, error: Object.assign(new Error('x'), { code: 'EACCES' }), size: 10 });
    const before2 = stub.requests.length;
    const fl = await support.client.flush({ timeoutMs: 5000 });
    const batch = stub.requests.slice(before2).find(r => r.path === '/api/diagnostics');
    const check = batch && stubServer.checkDiagnostics(batch.body);
    if (!fl.sent || !check || check.field || check.dropped) fails.push('diagnostics flush ' + JSON.stringify({ fl, check }));
    notes.push(`diagnostics on (installId v4), flushed ${batch ? batch.body.events.map(e => e.kind).join('+') : 'nothing'} -> stub ${JSON.stringify(check)}`);
    support.track('smoke.pending'); // something for the Settings section to show
  } catch (e) {
    fails.push('exception ' + (e && e.stack || e));
  } finally {
    for (const w of Object.values(support.windows)) if (w && !w.isDestroyed()) w.close();
  }
  const restore = async () => { await stub.close(); if (prevServer === undefined) delete process.env.DOKUMENTI_SERVER; else process.env.DOKUMENTI_SERVER = prevServer; };
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok'), stub, restore };
};
