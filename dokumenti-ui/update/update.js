'use strict';
/* Dokumenti update window (shared, see update.html). The state and the buttons come from update-main.js (the state
   machine is update-core.js transition()/buttons()); this file only draws them. Release notes are set as textContent:
   never HTML. */
(() => {
  const api = window.dokumentiUpdate;
  const params = new URLSearchParams(location.search);
  if (params.get('app')) document.documentElement.dataset.app = params.get('app');
  const root = document.getElementById('root');
  const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? String(vars[n]) : m));
  let info = null;

  const el = (tag, attrs, text) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  };

  // Electron's ICU has no Bosnian data ("2026 M11 25"), so Bosnian dates are written out here: "25. novembra 2026."
  const BS_MONTHS = ['januara', 'februara', 'marta', 'aprila', 'maja', 'juna', 'jula', 'augusta', 'septembra', 'oktobra', 'novembra', 'decembra'];
  function date(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    if (info.lang === 'bs') return `${d.getDate()}. ${BS_MONTHS[d.getMonth()]} ${d.getFullYear()}.`;
    try { return new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' }).format(d); } catch (e) { return iso.slice(0, 10); }
  }

  const BUTTON = { install: 'button.install', download: 'button.download', later: 'button.later', skip: 'button.skip',
    ok: 'button.ok', close: 'button.close', hide: 'button.hide', retry: 'button.retry' };

  function render(v) {
    const s = info.s;
    const st = v.state || { view: 'idle' };
    const vars = { app: info.name };
    document.title = s['window.title'];
    root.replaceChildren();
    root.dataset.view = st.view;
    const h1 = (text) => root.append(el('h1', { id: 'up-title' }, text));
    const p = (id, text, cls) => root.append(el('p', { id, ...(cls ? { class: cls } : {}) }, text));
    switch (st.view) {
      case 'checking':
        h1(s['checking.title']);
        root.append(Object.assign(el('div', { class: 'bar indeterminate', id: 'up-bar' }), { innerHTML: '<span></span>' }));
        break;
      case 'uptodate':
        h1(s['uptodate.title']);
        p('up-text', fill(s['uptodate.text'], { ...vars, version: st.current }));
        break;
      case 'error':
        h1(s['error.title']);
        p('up-text', fill(s['error.' + st.reason] || s['error.invalid'], vars));
        break;
      case 'available': {
        h1(fill(s['available.title'], { latest: st.latest }));
        p('up-versions', fill(s['available.versions'], { ...vars, current: st.current, latest: st.latest }), 'versions');
        if (st.published) p('up-published', fill(s['available.published'], { date: date(st.published) }), 'muted');
        root.append(el('h2', { id: 'up-notes-heading' }, s['available.notes']));
        const notes = el('div', { class: 'notes', id: 'up-notes', tabindex: '0', role: 'document', 'aria-labelledby': 'up-notes-heading' });
        notes.textContent = st.notes || s['available.noNotes']; // plain text, never HTML
        root.append(notes);
        p('up-hint', fill(st.canAuto ? s['available.auto'] : s['available.manual'], vars), 'muted');
        break;
      }
      case 'downloading':
      case 'ready':
      case 'installing': {
        h1(st.view === 'downloading' ? fill(s['downloading.title'], { latest: st.latest }) : s['ready.title']);
        const bar = el('div', { class: 'bar' + (st.view === 'downloading' && st.percent == null ? ' indeterminate' : ''), id: 'up-bar' });
        const fillEl = el('span');
        fillEl.style.width = st.view === 'downloading' ? (st.percent == null ? '30%' : st.percent + '%') : '100%';
        bar.append(fillEl);
        root.append(bar);
        if (st.view === 'downloading' && st.percent != null) p('up-percent', fill(s['downloading.percent'], { percent: st.percent }), 'muted');
        p('up-text', st.view === 'downloading' ? fill(s['downloading.hint'], vars) : s['installing.text'], 'muted');
        break;
      }
      case 'deferred':
        h1(s['deferred.title']);
        p('up-text', fill(v.platform === 'win32' ? s['deferred.textWin'] : s['deferred.text'], vars));
        if (st.errors && st.errors.length) p('up-errors', st.errors.join('\n'), 'muted error');
        break;
      case 'notinstalled':
        h1(s['notinstalled.title']);
        p('up-text', fill(s['notinstalled.text'], { ...vars, current: st.current, latest: st.latest }));
        break;
      case 'failed':
        h1(s['failed.title']);
        if (st.message) p('up-message', st.message, 'muted error');
        p('up-text', s['failed.text']);
        break;
      default:
        break;
    }
    const ids = v.buttons || [];
    if (ids.length) {
      const row = el('div', { class: 'buttons', id: 'up-buttons' });
      // secondary actions on the left, the default action last (right)
      const primary = ids.includes('install') ? 'install' : ids.includes('download') && st.view === 'available' ? 'download' : ids[ids.length - 1];
      const order = st.view === 'available' ? ['skip', 'spacer', 'later', 'download', 'install'].filter(b => b === 'spacer' || ids.includes(b)) : ids;
      for (const b of order) {
        if (b === 'spacer') { row.append(el('span', { class: 'spacer' })); continue; }
        const btn = el('button', { type: 'button', class: 'dk-btn' + (b === primary ? ' dk-btn--primary' : ''), id: 'up-' + b, 'data-action': b }, s[BUTTON[b]]);
        btn.addEventListener('click', () => { for (const x of row.querySelectorAll('button')) x.disabled = true; api.action(b); });
        row.append(btn);
      }
      root.append(row);
    }
    api.fit(Math.ceil(root.getBoundingClientRect().height));
    document.body.dataset.ready = '1';
  }

  async function load() {
    info = await api.info();
    document.documentElement.lang = info.lang;
    render(info);
  }
  api.onState(v => { if (info) render(v); });
  api.onChanged(() => { load(); }); // language switched in Settings
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !info) return;
    const b = document.querySelector('#up-later, #up-ok, #up-close, #up-hide');
    if (b) b.click();
  });
  load();
})();
