'use strict';
/* Dokumenti support windows (shared, see support.html): the report form, the one-time diagnostics prompt and the offer
   to send a report when something went wrong (nothing in it takes the focus: the window is shown inactive).
   Strings, limits and the attached details come from support-main.js; sending happens there too. */
(() => {
  const api = window.dokumentiSupport;
  const params = new URLSearchParams(location.search);
  const view = ['consent', 'offer'].includes(params.get('view')) ? params.get('view') : 'feedback';
  if (params.get('app')) document.documentElement.dataset.app = params.get('app');
  const root = document.getElementById('root');
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);
  const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? String(vars[n]) : m));
  const fit = () => api.fit(Math.ceil(root.getBoundingClientRect().height));
  let info = null;

  // ------------------------------------------------------------------ report form
  // same counting as the server: code points; title with control characters and runs of whitespace collapsed
  const cpLen = s => [...s].length;
  // eslint-disable-next-line no-control-regex
  const normTitle = s => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  const normDesc = s => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  const form = { type: 'problem', title: '', description: '' };
  let state = 'edit'; // edit | sending | done
  let touched = { title: false, description: false };
  let serverErrors = {};
  let status = { text: '', error: false, browser: false };
  let result = null;

  function errorFor(field) {
    if (serverErrors[field]) return serverErrors[field];
    const [min, max] = info.limits[field];
    const n = cpLen(field === 'title' ? normTitle(form.title) : normDesc(form.description));
    if (n < min) return { code: 'short', min };
    if (n > max) return { code: 'long', max };
    return null;
  }
  const errorText = e => (!e ? '' : e.code === 'invalid' ? info.s['feedback.error.invalid']
    : fill(info.s['feedback.error.' + e.code] || '', e));

  function renderFeedback() {
    const s = info.s;
    document.title = s['feedback.title'];
    if (state === 'done') {
      root.innerHTML = `<div class="done">
        <h1 id="fb-done-title">${esc(s['feedback.success.title'])}</h1>
        <p id="fb-done-text">${esc(result.number != null ? fill(s['feedback.success.text'], { number: result.number }) : s['feedback.success.textNoNumber'])}</p>
        <div class="buttons" style="justify-content:center">
          ${result.url ? `<button type="button" class="dk-btn" id="fb-open-issue">${esc(s['feedback.success.open'])}</button>` : ''}
          <button type="button" class="dk-btn dk-btn--primary" id="fb-close">${esc(s['feedback.close'])}</button>
        </div></div>`;
      const open = root.querySelector('#fb-open-issue');
      if (open) open.addEventListener('click', () => api.openExternal(result.url));
      root.querySelector('#fb-close').addEventListener('click', () => api.close());
      fit();
      return;
    }
    const busy = state === 'sending';
    root.innerHTML = `<form id="fb-form" novalidate>
      <h1>${esc(s['feedback.title'])}</h1>
      <div class="dk-panel">
        <div class="dk-field">
          <label id="fb-type-label">${esc(s['feedback.type'])}</label>
          <div class="seg" role="radiogroup" aria-labelledby="fb-type-label">
            ${['problem', 'request'].map(ty => `<button type="button" class="dk-btn" role="radio" data-type="${ty}" id="fb-type-${ty}" aria-checked="${form.type === ty}">${esc(s['feedback.type.' + ty])}</button>`).join('')}
          </div>
        </div>
        <div class="dk-field">
          <div class="row"><label for="fb-title">${esc(s['feedback.field.title'])}</label><span class="count" id="fb-title-count"></span></div>
          <input id="fb-title" class="dk-input" type="text" autocomplete="off" placeholder="${esc(s['feedback.field.title.placeholder'])}" aria-describedby="fb-title-msg">
          <div class="msg" id="fb-title-msg" aria-live="polite"></div>
        </div>
        <div class="dk-field">
          <div class="row"><label for="fb-description">${esc(s['feedback.field.description'])}</label><span class="count" id="fb-description-count"></span></div>
          <textarea id="fb-description" class="dk-input" rows="8" aria-describedby="fb-description-msg"></textarea>
          <div class="msg" id="fb-description-msg" aria-live="polite"></div>
        </div>
        <div class="hp" aria-hidden="true"><label for="fb-website">Website</label><input id="fb-website" name="website" type="text" tabindex="-1" autocomplete="off" value=""></div>
      </div>
      <p class="attached" id="fb-attached">${esc(info.attached)}</p>
      <p class="public" id="fb-public" role="note">${esc(s['feedback.public'])}</p>
      <p class="status${status.error ? ' error' : ''}" id="fb-status" role="status" aria-live="polite">${esc(status.text)}</p>
      <div class="buttons">
        ${status.browser ? `<button type="button" class="dk-btn" id="fb-browser">${esc(s['feedback.openInBrowser'])}</button><span class="spacer"></span>` : ''}
        <button type="button" class="dk-btn" id="fb-cancel">${esc(s['feedback.cancel'])}</button>
        <button type="submit" class="dk-btn dk-btn--primary" id="fb-send"${busy ? ' disabled' : ''}>${esc(busy ? s['feedback.sending'] : status.browser ? s['feedback.retry'] : s['feedback.send'])}</button>
      </div>
    </form>`;
    const title = root.querySelector('#fb-title');
    const desc = root.querySelector('#fb-description');
    title.value = form.title;
    desc.value = form.description;
    desc.placeholder = fill(s['feedback.field.description.' + form.type], { app: info.name });
    title.disabled = desc.disabled = busy;
    for (const b of root.querySelectorAll('[data-type]')) {
      b.disabled = busy;
      b.addEventListener('click', () => { form.type = b.dataset.type; saveDraft(); renderFeedback(); });
    }
    const onInput = (field, el) => () => { form[field] = el.value; delete serverErrors[field]; saveDraft(); update(); };
    title.addEventListener('input', onInput('title', title));
    desc.addEventListener('input', onInput('description', desc));
    title.addEventListener('blur', () => { touched.title = true; update(); });
    desc.addEventListener('blur', () => { touched.description = true; update(); });
    root.querySelector('#fb-cancel').addEventListener('click', () => api.close());
    const browser = root.querySelector('#fb-browser');
    if (browser) browser.addEventListener('click', openInBrowser);
    root.querySelector('#fb-form').addEventListener('submit', e => { e.preventDefault(); send(); });
    update();
    fit();
  }

  function update() {
    for (const field of ['title', 'description']) {
      const [, max] = info.limits[field];
      const n = cpLen(field === 'title' ? normTitle(form.title) : normDesc(form.description));
      const count = root.querySelector(`#fb-${field}-count`);
      if (count) { count.textContent = fill(info.s['feedback.counter'], { n, max }); count.classList.toggle('over', n > max); }
      const err = touched[field] ? errorFor(field) : null;
      const msg = root.querySelector(`#fb-${field}-msg`);
      if (msg) msg.textContent = errorText(err);
      const el = root.querySelector('#fb-' + field);
      if (el) el.setAttribute('aria-invalid', err ? 'true' : 'false');
    }
  }

  let draftTimer = null;
  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => api.draft({ ...form }), 300);
  }

  async function send() {
    touched = { title: true, description: true };
    serverErrors = {};
    if (errorFor('title') || errorFor('description')) {
      update();
      const first = root.querySelector('[aria-invalid=true]');
      if (first) first.focus();
      return;
    }
    state = 'sending';
    status = { text: '', error: false, browser: false };
    renderFeedback();
    let r;
    try { r = await api.send({ ...form }); } catch (e) { r = { kind: 'unavailable' }; }
    state = 'edit';
    if (r.kind === 'ok') { state = 'done'; result = r; renderFeedback(); return; }
    if (r.kind === 'invalid') { serverErrors = r.errors || {}; status = { text: '', error: true, browser: false }; }
    else if (r.kind === 'rate_limited') status = { text: info.s['feedback.error.rateLimited'], error: true, browser: false };
    else if (r.kind === 'too_large') status = { text: info.s['feedback.error.tooLarge'], error: true, browser: false };
    else status = { text: info.s['feedback.error.unavailable'], error: true, browser: true };
    renderFeedback(); // the text stays in the form
  }

  async function openInBrowser() {
    const r = await api.openInBrowser({ ...form });
    if (r && r.ok) { status = { text: info.s['feedback.browserOpened'], error: false, browser: true }; renderFeedback(); }
  }

  // ------------------------------------------------------------------ diagnostics prompt
  function renderConsent() {
    const s = info.s;
    document.title = s['consent.title'];
    root.innerHTML = `<h1 id="consent-title">${esc(fill(s['consent.title'], { app: info.name }))}</h1>
      <p id="consent-text1">${esc(s['consent.text1'])}</p>
      <p id="consent-text2">${esc(s['consent.text2'])}</p>
      <p><a href="#" id="consent-link">${esc(s['consent.link'])}</a></p>
      <div class="buttons">
        <button type="button" class="dk-btn" id="consent-no">${esc(s['consent.no'])}</button>
        <button type="button" class="dk-btn dk-btn--primary" id="consent-yes">${esc(s['consent.yes'])}</button>
      </div>`;
    root.querySelector('#consent-link').addEventListener('click', async e => { e.preventDefault(); api.openExternal(await api.privacyUrl()); });
    root.querySelector('#consent-no').addEventListener('click', () => api.consent(false));
    root.querySelector('#consent-yes').addEventListener('click', () => api.consent(true));
    fit();
  }

  // ------------------------------------------------------------------ the offer
  const offerForm = { note: '', dontAsk: false, open: false, state: 'ask', status: '' }; // state: ask | sending | done
  let previewTimer = null;
  async function refreshPreview() {
    const pre = root.querySelector('#offer-payload');
    if (!pre || !offerForm.open) return;
    pre.textContent = await api.offerPreview(offerForm.note);
    fit();
  }
  function renderOffer() {
    const s = info.s;
    document.title = s['offer.windowTitle'];
    root.className = 'sp offer';
    if (offerForm.state === 'done') {
      root.innerHTML = `<h1 id="offer-title">${esc(s['offer.sent.title'])}</h1>
        <p id="offer-done">${esc(s['offer.sent.text'])}</p>
        <div class="buttons"><button type="button" class="dk-btn dk-btn--primary" id="offer-close">${esc(s['offer.close'])}</button></div>`;
      root.querySelector('#offer-close').addEventListener('click', () => api.close());
      fit();
      setTimeout(() => { if (!document.hasFocus()) api.close(); }, 5000);
      return;
    }
    const busy = offerForm.state === 'sending';
    root.innerHTML = `<h1 id="offer-title">${esc(fill(s['offer.title'], { app: info.name }))}</h1>
      <p id="offer-text">${esc(s['offer.text'])}</p>
      <div class="dk-field">
        <label for="offer-note">${esc(s['offer.note'])}</label>
        <textarea id="offer-note" class="dk-input" rows="2" maxlength="${info.noteMax}"${busy ? ' disabled' : ''}></textarea>
        <p class="hint" id="offer-note-hint">${esc(s['offer.noteHint'])}</p>
      </div>
      <details id="offer-details"${offerForm.open ? ' open' : ''}><summary>${esc(s['offer.view'])}</summary>
        <p class="hint" id="offer-what">${esc(s['offer.what'])} <a href="#" id="offer-privacy">${esc(s['diag.privacy'])}</a></p>
        <pre id="offer-payload" tabindex="0"></pre></details>
      <label class="check"><input type="checkbox" id="offer-dontask"${offerForm.dontAsk ? ' checked' : ''}${busy ? ' disabled' : ''}> <span>${esc(s['offer.dontAsk'])}</span></label>
      <p class="status${offerForm.status ? ' error' : ''}" id="offer-status" role="status" aria-live="polite">${esc(offerForm.status)}</p>
      <div class="buttons">
        <button type="button" class="dk-btn" id="offer-notnow"${busy ? ' disabled' : ''}>${esc(s['offer.notNow'])}</button>
        <button type="button" class="dk-btn dk-btn--primary" id="offer-send"${busy ? ' disabled' : ''}>${esc(busy ? s['offer.sending'] : s['offer.send'])}</button>
      </div>`;
    const note = root.querySelector('#offer-note');
    note.value = offerForm.note;
    note.addEventListener('input', () => { offerForm.note = note.value; clearTimeout(previewTimer); previewTimer = setTimeout(refreshPreview, 200); });
    root.querySelector('#offer-dontask').addEventListener('change', e => { offerForm.dontAsk = e.target.checked; });
    root.querySelector('#offer-details').addEventListener('toggle', e => { offerForm.open = e.target.open; if (offerForm.open) refreshPreview(); else fit(); });
    root.querySelector('#offer-privacy').addEventListener('click', async e => { e.preventDefault(); api.openExternal(info.privacyUrl); });
    root.querySelector('#offer-notnow').addEventListener('click', () => api.offerDismiss({ dontAsk: offerForm.dontAsk }));
    root.querySelector('#offer-send').addEventListener('click', sendOffer);
    refreshPreview();
    fit();
  }
  async function sendOffer() {
    offerForm.state = 'sending';
    offerForm.status = '';
    renderOffer();
    let r;
    try { r = await api.offerSend({ note: offerForm.note, dontAsk: offerForm.dontAsk }); } catch (e) { r = { kind: 'unavailable' }; }
    if (r.kind === 'ok') { offerForm.state = 'done'; renderOffer(); return; }
    if (r.kind === 'gone' || r.kind === 'invalid' || r.kind === 'too_large') { api.close(); return; }
    offerForm.state = 'ask';
    offerForm.status = r.kind === 'rate_limited' ? info.s['offer.error.rateLimited'] : info.s['offer.error.unavailable'];
    renderOffer();
  }

  async function render() {
    info = await api.info();
    document.documentElement.lang = info.lang;
    if (view === 'offer') renderOffer();
    else if (view === 'feedback') {
      if (info.draft && !form.title && !form.description) Object.assign(form, info.draft);
      if (info.type) { form.type = info.type; api.draft({ ...form }); } // asked for by openFeedback(…, { type })
      renderFeedback();
    } else renderConsent();
    document.body.dataset.ready = '1';
  }
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || state === 'sending' || offerForm.state === 'sending') return;
    if (view === 'offer' && offerForm.state === 'ask') api.offerDismiss({ dontAsk: offerForm.dontAsk }); else api.close();
  });
  api.onChanged(() => { render(); }); // language switched in Settings
  render();
})();
