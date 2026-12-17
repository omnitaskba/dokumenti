'use strict';
/* Dokumenti updater, renderer side for the app's Settings (shared; copied into each app's src/renderer/generated/ by
   its scripts/sync-ui.js). Global DokumentiUpdate:

     const block = DokumentiUpdate.mountUpdates(el, invoke)   the Settings "Updates" block in `el`: the installed
                                                              version, "Check for updates automatically" (default on)
                                                              and "Check Now"; block.refresh() after a language change.
                                                              A Microsoft Store or Mac App Store copy (update:settings:get -> store: true,
                                                              update-main.js) gets no block: `el` is emptied and hidden

   `invoke(channel, ...args)` is the app's own ipcRenderer.invoke bridge (channels update:*, handled by update-main.js).
   Styles are injected once (class prefix dk-upd; same look as the Diagnostics section, dk-diag). */
(() => {
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);
  const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? String(vars[n]) : m));

  const CSS = `
.dk-upd { margin-top: var(--space-5); padding-top: var(--space-4); border-top: 1px solid var(--line-control); text-align: left; }
.dk-upd h3 { margin: 0 0 var(--space-3); font-size: 13px; line-height: 18px; font-weight: 600; }
.dk-upd__switch { display: flex; align-items: center; gap: var(--space-3); cursor: pointer; }
.dk-upd__switch input { appearance: none; -webkit-appearance: none; flex: none; width: 34px; height: 20px; margin: 0; border-radius: 10px;
  background: var(--line-control); position: relative; cursor: pointer; transition: background .15s; }
.dk-upd__switch input::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--surface-content); box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: left .15s; }
.dk-upd__switch input:checked { background: var(--accent); }
.dk-upd__switch input:checked::after { left: 16px; }
.dk-upd__switch input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.dk-upd__hint { margin: var(--space-2) 0 var(--space-3); font-size: 12px; line-height: 16px; color: var(--ink-muted); }
.dk-upd__row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.dk-upd__version { font-size: 12px; color: var(--ink-muted); font-variant-numeric: tabular-nums; user-select: text; -webkit-user-select: text; }`;

  function injectStyle() {
    if (document.getElementById('dk-upd-style')) return;
    const st = document.createElement('style');
    st.id = 'dk-upd-style';
    st.textContent = CSS;
    document.head.append(st);
  }

  function mountUpdates(el, invoke) {
    injectStyle();
    let d = null;

    function render() {
      if (!d) return;
      el.hidden = !!d.store; // the Store delivers the updates: no switch, no Check Now
      if (d.store) { el.innerHTML = ''; return; }
      const s = d.s;
      el.innerHTML = `<section class="dk-upd" aria-labelledby="dk-upd-heading">
        <h3 id="dk-upd-heading">${esc(s['settings.heading'])}</h3>
        <label class="dk-upd__switch"><input type="checkbox" role="switch" id="dk-upd-switch"${d.auto ? ' checked' : ''}><span>${esc(s['settings.switch'])}</span></label>
        <p class="dk-upd__hint" id="dk-upd-hint">${esc(s['settings.hint'])}</p>
        <div class="dk-upd__row">
          <span class="dk-upd__version" id="dk-upd-version">${esc(fill(s['settings.version'], { version: d.version, app: d.name }))}</span>
          <button type="button" class="dk-btn" id="dk-upd-check">${esc(s['settings.check'])}</button>
        </div>
      </section>`;
      el.querySelector('#dk-upd-switch').addEventListener('change', async e => {
        d = await invoke('update:settings:set', e.target.checked);
        render();
      });
      el.querySelector('#dk-upd-check').addEventListener('click', () => { invoke('update:check-now'); });
    }

    async function refresh() {
      d = await invoke('update:settings:get');
      render();
      return d;
    }
    refresh();
    return { refresh, element: el, state: () => d };
  }

  window.DokumentiUpdate = { mountUpdates };
})();
