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
    // ---------------------------------------------------------------- reproduction data end to end: a real page error
    // and a main-process error (support.testErrors) reach the stub with breadcrumbs, context and scrubbed fields
    if (parent && !parent.isDestroyed()) {
      support.tellPages();
      await sleep(150);
      for (const keyCode of ['Left', 'Left', 'Right']) { // keys that do not change the document, to the page only
        parent.webContents.sendInputEvent({ type: 'keyDown', keyCode });
        parent.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      }
      await sleep(200);
      support.track('smoke.before-error');
      const before3 = stub.requests.length;
      await support.testErrors(parent);
      await sleep(500);
      await support.client.flush({ timeoutMs: 5000 });
      const sent = stub.requests.slice(before3).filter(r => r.path === '/api/diagnostics').flatMap(r => r.body.events).filter(e => e.kind === 'error' && e.source === 'test');
      const page = sent.find(e => e.process === 'renderer'), mainErr = sent.find(e => e.process === 'main');
      const raw = JSON.stringify(sent);
      // DOKUMENTI_DIAG_DUMP=<file>: the error events exactly as the stub received them (to inspect a real payload)
      if (process.env.DOKUMENTI_DIAG_DUMP) { try { require('fs').writeFileSync(process.env.DOKUMENTI_DIAG_DUMP, JSON.stringify(sent, null, 2)); } catch (e) { /* ignore */ } }
      if (!page || !mainErr) fails.push('test errors not sent ' + raw.slice(0, 300));
      else {
        for (const e of sent) { const p = stubServer.errorExtrasProblem(e); if (p) fails.push('test error extras: ' + p); }
        if (!(page.crumbs || []).some(c => c.a === 'key.left' && c.n === 2)) fails.push('no key breadcrumbs ' + JSON.stringify(page.crumbs));
        if (!(page.crumbs || []).some(c => c.a === 'smoke.before-error')) fails.push('no usage breadcrumb');
        if (!page.context || !page.context.app || !page.context.page) fails.push('page context ' + JSON.stringify(page.context));
        if (!mainErr.context || !mainErr.context.app || !mainErr.context.app.electron) fails.push('main context ' + JSON.stringify(mainErr.context));
        if (/Ivan Horvat|\/Users\/ivan|ivan@example|Budget\.xlsx|Plan 2026/i.test(raw)) fails.push('not scrubbed: ' + raw.slice(0, 400));
        const appKeys = Object.keys(page.context).filter(k => !['app', 'page', 'loading'].includes(k));
        console.log(`[support-smoke] test errors: page ${page.crumbs.length} breadcrumbs, context ${Object.keys(page.context).join('+')}; main ${Object.keys(mainErr.context).join('+')}`);
        notes.push(`test errors: page "${page.message}" with ${page.crumbs.length} breadcrumbs and context ${appKeys.join('+') || '(page only)'}; main "${mainErr.message}"`);
      }
      // diagnostics off: the same errors send nothing
      support.client.optOut();
      support.tellPages();
      await sleep(150);
      const before4 = stub.requests.length;
      await support.testErrors(parent);
      await sleep(500);
      await support.client.flush({ timeoutMs: 3000 });
      if (stub.requests.slice(before4).some(r => r.path === '/api/diagnostics')) fails.push('sent while diagnostics are off');
      else notes.push('diagnostics off: test errors sent nothing');
      if (support.windows.offer || stub.requests.some(r => r.path === '/api/report')) fails.push('an offer appeared in a smoke run without the smoke flag');
      // ---------------------------------------------------------------- the offer (diagnostics still off), with the
      // smoke flag: a test error is offered once, in a window that does not take the focus; "See what is sent" is
      // exactly what reaches the stub; Not now sends nothing; the same errors do not bring it back
      if (support.allowOffersInTest) {
        support.allowOffersInTest(true);
        await sleep(200);
        const before5 = stub.requests.length;
        await support.testErrors(parent);
        const ow = await until(() => support.windows.offer, 15000);
        const waited = () => support.offers.queue.map(e => e.waited || 'queued').join('/') || 'none queued';
        if (!ow || !(await loaded(ow))) fails.push('no offer for a test error (' + waited() + ')');
        else {
          await sleep(300);
          const od = await js(ow, `(() => ({ title: document.getElementById('offer-title').textContent, lang: document.documentElement.lang,
            buttons: [...document.querySelectorAll('.buttons .dk-btn')].map(b => b.textContent), note: document.querySelector('label[for=offer-note]').textContent,
            active: document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id : '', hasFocus: document.hasFocus(),
            height: document.documentElement.scrollHeight, inner: innerHeight }))()`);
          if (ow.isFocused() || od.hasFocus) fails.push('the offer took the focus');
          if (od.active !== 'BODY#') fails.push('focus inside the offer: ' + od.active);
          if (od.title !== support.t('offer.title') || od.buttons.join('|') !== [support.t('offer.notNow'), support.t('offer.send')].join('|')) fails.push('offer texts ' + JSON.stringify(od));
          if (od.height > od.inner + 2) fails.push(`offer window cut off (${od.height} > ${od.inner})`);
          await shot(ow.webContents, 'offer-' + od.lang);
          await click(ow, '#offer-details summary');
          const note = 'Smoke: I pressed Bold. Folder /Users/ivan/Documents/Ivan Horvat/Plan.docx, mail ivan@example.com';
          await type(ow, '#offer-note', note);
          const shown = await until(async () => { const t = await text(ow, '#offer-payload'); return /"note": "Smoke: I pressed Bold/.test(t) && t; }, 5000);
          await shot(ow.webContents, 'offer-details-' + od.lang);
          if (!shown) fails.push('"See what is sent" did not show the note');
          await click(ow, '#offer-send');
          const posted = await until(() => stub.requests.slice(before5).find(r => r.path === '/api/report'), 15000);
          if (!posted) fails.push('Send posted nothing');
          else {
            const body = posted.body;
            if (JSON.stringify(body, null, 2) !== shown) fails.push('"See what is sent" differs from what was posted');
            const p = stubServer.checkReport(body);
            if (p) fails.push('report refused by the stub: ' + p);
            if (body.installId !== undefined) fails.push('install id sent while diagnostics are off');
            if (/Ivan Horvat|\/Users\/ivan|ivan@example|Budget\.xlsx|Plan 2026/i.test(JSON.stringify(body))) fails.push('report not scrubbed');
            if (posted.bytes > 128 * 1024) fails.push('report over 128 KB: ' + posted.bytes);
            if (stub.requests.slice(before5).some(r => r.path === '/api/diagnostics')) fails.push('diagnostics sent while off');
            if (process.env.DOKUMENTI_OFFER_DUMP) { try { require('fs').writeFileSync(process.env.DOKUMENTI_OFFER_DUMP, JSON.stringify(body, null, 2)); } catch (e) { /* ignore */ } }
            const done = await until(() => js(ow, 'document.getElementById("offer-done") && document.getElementById("offer-done").textContent'), 5000);
            if (done !== support.t('offer.sent.text')) fails.push('no thank-you text: ' + done);
            notes.push(`offer: "${od.title}" [${od.buttons.join(' | ')}], not focused; sent ${posted.bytes} bytes (${Object.keys(body.extra || {}).join('+')}), equal to "See what is sent", no install id`);
          }
          if (!ow.isDestroyed()) ow.close();
          await until(() => !support.windows.offer);
        }
        // the other test error (main or page) is the session's second offer: Not now sends nothing
        const ow2 = await until(() => support.windows.offer, 15000);
        if (!ow2 || !(await loaded(ow2))) fails.push('no second offer (' + waited() + ')');
        else {
          const n0 = stub.requests.length;
          await click(ow2, '#offer-notnow');
          await until(() => !support.windows.offer);
          await sleep(500);
          if (stub.requests.slice(n0).some(r => r.path === '/api/report')) fails.push('Not now sent a report');
          else notes.push('offer 2: Not now sent nothing');
        }
        // the same errors again: no further offer
        const n1 = stub.requests.length;
        await support.testErrors(parent);
        await sleep(4500);
        if (support.windows.offer) fails.push('the offer appeared twice for the same error');
        else notes.push('same errors again: no offer');
        if (stub.requests.slice(n1).some(r => r.path === '/api/report')) fails.push('a report was sent without Send');
        support.allowOffersInTest(false);
      }
      support.client.optIn();
      support.tellPages();
    }
    support.track('smoke.pending'); // something for the Settings section to show
  } catch (e) {
    fails.push('exception ' + (e && e.stack || e));
  } finally {
    for (const w of Object.values(support.windows)) if (w && !w.isDestroyed()) w.close();
  }
  const restore = async () => { await stub.close(); if (prevServer === undefined) delete process.env.DOKUMENTI_SERVER; else process.env.DOKUMENTI_SERVER = prevServer; };
  return { ok: !fails.length, report: notes.join('; ') + (fails.length ? ' -> FAIL ' + fails.join(', ') : ' -> ok'), stub, restore };
};
