'use strict';
/* Dokumenti About window and licence/notices viewer (shared, see about.html). Everything it shows comes from the
   main process (about-main.js) through window.dokumentiAbout (about-preload.js): translated strings, version,
   copyright, source line, and the bundled texts. */
(() => {
  const api = window.dokumentiAbout;
  const params = new URLSearchParams(location.search);
  const view = params.get('view') || 'about';
  if (params.get('app')) document.documentElement.dataset.app = params.get('app');
  const root = document.getElementById('root');
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);

  async function renderAbout() {
    const i = await api.info();
    document.documentElement.lang = i.lang;
    document.title = i.s.title;
    root.innerHTML = `<div class="about">
      <div class="about__mark" aria-hidden="true">${esc(i.name.slice(0, 1))}</div>
      <h1 id="about-name">${esc(i.name)}</h1>
      <p id="about-version" class="muted">${esc(i.s.version)}</p>${i.s.installSource ? `
      <p id="about-install-source" class="muted">${esc(i.s.installSource)}</p>` : ''}
      <div class="dk-panel about__card">
        <p id="about-copyright">${esc(i.copyright)}</p>
        <p id="about-licence">${esc(i.s.licence)}</p>
        <p id="about-source" class="about__source muted">${esc(i.s.source)}</p>
      </div>
      <div class="about__buttons">
        <button type="button" class="dk-btn" id="about-open-licence">${esc(i.s.licenceButton)}</button>
        <button type="button" class="dk-btn" id="about-open-notices">${esc(i.s.noticesButton)}</button>
      </div>${i.s.reportButton ? `
      <div class="about__buttons"><button type="button" class="dk-btn" id="about-report">${esc(i.s.reportButton)}</button></div>` : ''}
    </div>`;
    root.querySelector('#about-open-licence').addEventListener('click', () => api.open('licence'));
    root.querySelector('#about-open-notices').addEventListener('click', () => api.open('notices'));
    if (i.s.reportButton) root.querySelector('#about-report').addEventListener('click', () => api.report());
    api.fit(Math.ceil(root.getBoundingClientRect().height));
    document.body.dataset.ready = '1';
  }

  async function renderText() {
    const r = await api.text(view);
    document.documentElement.lang = r.lang;
    document.title = r.title;
    root.innerHTML = '<div class="viewer"><div class="dk-panel" tabindex="0"><pre id="viewer-text"></pre></div></div>';
    root.querySelector('#viewer-text').textContent = r.text;
    document.body.dataset.ready = '1';
  }

  const render = view === 'about' ? renderAbout : renderText;
  api.onChanged(() => { render(); }); // language switched in Settings
  render();
})();
