'use strict';
/* Settings window. SECTIONS describes the UI; values are read/written via main ('settings:get'/'settings:set'),
   which persists them in <userData>/settings.json and applies them (language: immediately, everywhere). Below them the
   shared Updates block (generated/update-settings.js, channels update:*) and Diagnostics section
   (generated/support-settings.js, channels support:*); the window fits its content. */
(() => {
  const api = window.tabele;
  const root = document.getElementById('root');
  // shared Dokumenti support (generated/support-settings.js): the Diagnostics section, mounted once
  const support = window.DokumentiSupport;
  const diagEl = document.getElementById('settings-diagnostics');
  let diagSection = null;
  // shared Dokumenti updater (generated/update-settings.js): the Updates block (switch, version, Check Now)
  const updEl = document.getElementById('settings-updates');
  let updSection = null;
  if (support) support.forwardErrors(api.invoke);
  let t = window.TabeleI18n.createT(null, null, 'en');
  let state = { values: {}, languages: [] };

  // To add a setting: add it to SCHEMA in src/main/settings.js and an item here.
  const SECTIONS = [
    {
      titleKey: 'settings.section.general',
      items: [
        { key: 'language', type: 'select', labelKey: 'settings.language', hintKey: 'settings.language.hint',
          options: () => state.languages.map(l => ({ value: l.code, label: l.name })) },
        { key: 'currency', type: 'select', labelKey: 'settings.currency', hintKey: 'settings.currency.hint',
          options: () => ['auto', 'BAM', 'EUR', 'USD'].map(v => ({ value: v, label: t('settings.currency.' + v) })) },
        { key: 'quickBar', type: 'checkbox', labelKey: 'settings.quickBar' },
      ],
    },
  ];

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);

  function render() {
    document.title = t('settings.title');
    root.innerHTML = SECTIONS.map(sec => `<section><h2>${esc(t(sec.titleKey))}</h2>${sec.items.map(it => {
      const id = 'set-' + it.key;
      if (it.type === 'checkbox') {
        return `<div class="row"><span></span><label class="check" for="${id}"><input type="checkbox" id="${id}" name="${esc(it.key)}"` +
          `${state.values[it.key] ? ' checked' : ''}><span>${esc(t(it.labelKey))}</span></label></div>`;
      }
      const control = it.type === 'select'
        ? `<select id="${id}" name="${esc(it.key)}">${it.options().map(o =>
          `<option value="${esc(o.value)}"${o.value === state.values[it.key] ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
        : '';
      return `<div class="row"><label for="${id}">${esc(t(it.labelKey))}</label>${control}` +
        (it.hintKey ? `<div class="hint">${esc(t(it.hintKey))}</div>` : '') + '</div>';
    }).join('')}</section>`).join('');
  }

  function setStrings(p) {
    t = window.TabeleI18n.createT(p.strings, p.fallback, p.lang);
    document.documentElement.lang = p.lang;
    render();
  }

  root.addEventListener('change', async e => {
    const el = e.target;
    if (!el.name) return;
    state.values = await api.invoke('settings:set', el.name, el.type === 'checkbox' ? el.checked : el.value);
    // the language change comes back as 'i18n:changed' and re-renders
  });

  api.on('i18n:changed', async p => {
    state = await api.invoke('settings:get');
    setStrings(p);
    if (diagSection) diagSection.refresh();
    if (updSection) updSection.refresh();
  });

  // the window is as tall as its content (the Diagnostics details open and close; labels change length per language)
  let fitted = 0;
  const fit = () => { const h = document.body.offsetHeight; if (h !== fitted) { fitted = h; api.invoke('settings:fit', h); } };
  new ResizeObserver(fit).observe(document.body);

  // a setting changed elsewhere (e.g. View > Show Quick Options): re-render with the new values
  api.on('settings:changed', values => { state.values = values; render(); });

  (async () => {
    state = await api.invoke('settings:get');
    setStrings(api.i18n);
    if (window.DokumentiUpdate && updEl) updSection = window.DokumentiUpdate.mountUpdates(updEl, api.invoke);
    if (support && diagEl) diagSection = support.mountDiagnostics(diagEl, api.invoke);
  })();
})();
