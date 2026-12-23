'use strict';
/* Dokumenti support, renderer side for the app's own windows (shared; copied into each app's src/renderer/generated/
   by its scripts/sync-ui.js). Global DokumentiSupport:

     DokumentiSupport.forwardErrors(invoke)            window error / unhandledrejection -> main (dropped there while
                                                       diagnostics are off; at most 20 per page), with the context
                                                       below; also starts the breadcrumbs (keys, dialogs)
     DokumentiSupport.setContext(() => ({ … }))        the app's structural context at the time of an error (node
                                                       types, counts, buckets; never text, values or names). Must be
                                                       cheap and synchronous; errors in it are ignored.
     DokumentiSupport.caught(err)                      an error the app caught and only logged, reported too
     DokumentiSupport.crumb(invoke, 'dialog.find')     an extra breadcrumb (an id /^[a-z0-9._:+-]{1,60}$/)
     DokumentiSupport.snapshot()                       the context now (main asks for it after a failed file operation)
     DokumentiSupport.setReportContext(() => ({ … }))  the richer structure for the OFFERED report (sent only when the
                                                       user presses Send report): e.g. pmTree / pmSequence below. Names
                                                       and kinds only, never text or values. Synchronous, bounded.
     DokumentiSupport.reportSnapshot()                 snapshot() plus { report: <that> } (main asks when it offers)
     DokumentiSupport.pmTree(editorState, { attrs })   the node-type tree around the selection (two levels up, siblings
                                                       ±3): text as lengths, marks as names, attributes as names
                                                       (values only for booleans and `attrs` = { name: [allowed values] })
     DokumentiSupport.pmSequence(editorState, { around }) the top-level element types ±around the cursor with text lengths
     DokumentiSupport.pmShape(editorState)             a ProseMirror state's shape for setContext: selection kind, node
                                                       type names around it, node type counts
     DokumentiSupport.track(invoke, 'format.bold')     a usage counter (fire and forget)
     const section = DokumentiSupport.mountDiagnostics(el, invoke)   the Settings "Diagnostics" section in `el`;
                                                       section.refresh() after a language change

   `invoke(channel, ...args)` is the app's own ipcRenderer.invoke bridge (channels support:*, handled by
   support-main.js). Styles are injected once (class prefix dk-diag). */
(() => {
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);

  const CSS = `
.dk-diag { margin-top: var(--space-5); padding-top: var(--space-4); border-top: 1px solid var(--line-control); text-align: left; }
.dk-diag h3 { margin: 0 0 var(--space-3); font-size: 13px; line-height: 18px; font-weight: 600; }
.dk-diag__switch { display: flex; align-items: center; gap: var(--space-3); cursor: pointer; }
.dk-diag__switch input { appearance: none; -webkit-appearance: none; flex: none; width: 34px; height: 20px; margin: 0; border-radius: 10px;
  background: var(--line-control); position: relative; cursor: pointer; transition: background .15s; }
.dk-diag__switch input::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--surface-content); box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: left .15s; }
.dk-diag__switch input:checked { background: var(--accent); }
.dk-diag__switch input:checked::after { left: 16px; }
.dk-diag__switch input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.dk-diag__hint { margin: var(--space-2) 0 var(--space-3); font-size: 12px; line-height: 16px; color: var(--ink-muted); }
.dk-diag details { margin: 0 0 var(--space-3); font-size: 12px; }
.dk-diag summary { cursor: pointer; color: var(--accent); }
.dk-diag pre { margin: var(--space-2) 0 0; max-height: 180px; overflow: auto; padding: var(--space-3); border-radius: var(--radius-md);
  background: var(--surface-content); border: 1px solid var(--line-control); font: 11px/15px var(--font-mono); white-space: pre; user-select: text; -webkit-user-select: text; }
.dk-diag__row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.dk-diag__row a { font-size: 12px; color: var(--accent); }
.dk-diag__status { margin: var(--space-2) 0 0; font-size: 12px; line-height: 16px; color: var(--ink-muted); }
.dk-diag__status:empty { display: none; }
.dk-diag__status.error { color: var(--danger); }`;

  function injectStyle() {
    if (document.getElementById('dk-diag-style')) return;
    const st = document.createElement('style');
    st.id = 'dk-diag-style';
    st.textContent = CSS;
    document.head.append(st);
  }

  // ---- the app's structural context at the time of an error
  let provider = null;
  function setContext(fn) { provider = typeof fn === 'function' ? fn : null; }
  function snapshot() {
    const out = { page: { visible: document.visibilityState === 'visible', focused: document.hasFocus(), pixelRatio: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      width: Math.round(window.innerWidth / 100) * 100, height: Math.round(window.innerHeight / 100) * 100 } };
    if (!provider) return out;
    try { const c = provider(); if (c && typeof c === 'object') Object.assign(out, c); } catch (e) { out.contextError = String(e && e.name || 'Error').slice(0, 40); }
    return out;
  }

  // ---- the offered report's richer structure (never sent unless the user presses Send report)
  let reportProvider = null;
  function setReportContext(fn) { reportProvider = typeof fn === 'function' ? fn : null; }
  function reportSnapshot() {
    const out = snapshot();
    if (!reportProvider) return out;
    try { const r = reportProvider(); if (r && typeof r === 'object') out.report = r; } catch (e) { out.report = { error: String(e && e.name || 'Error').slice(0, 40) }; }
    return out;
  }
  const NAME_OK = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
  const nameOf = n => (n && NAME_OK.test(n) ? n : '<type>');
  // a node's attributes: names of those set (not null / '' / an empty object), 'name=true|false' for booleans, and
  // 'name=value' only when the value is in allow[name]
  function attrNames(node, allow) {
    const out = [];
    const a = node && node.attrs;
    if (!a || typeof a !== 'object') return out;
    for (const k of Object.keys(a)) {
      if (out.length >= 30) break;
      const v = a[k];
      if (v === null || v === undefined || v === '' || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) continue;
      const name = NAME_OK.test(k) ? k : '<attr>';
      if (typeof v === 'boolean') out.push(`${name}=${v}`);
      else if (allow && Array.isArray(allow[k]) && allow[k].includes(v) && /^[A-Za-z0-9_-]{1,20}$/.test(String(v))) out.push(`${name}=${v}`);
      else out.push(name);
    }
    return out;
  }
  // pmTree(state, { up = 2, siblings = 3, depth = 8, nodes = 300, attrs }) -> { container, path, from, index, nodes }
  // nodes: the container's children from-…, flat in document order: { d: depth (1 = a child of the container), n: type,
  // a?: [attr names], deeper?: children not listed } or a text node { d, n: 'text', x: length, m?: [mark names] }
  function pmTree(state, { up = 2, siblings = 3, depth = 8, nodes = 300, attrs = null } = {}) {
    if (!state || !state.doc || !state.selection) return {};
    const $from = state.selection.$from;
    let d = $from.depth;
    while (d > 0 && !$from.node(d).isTextblock) d--;
    if (!$from.node(d).isTextblock) d = $from.depth;
    const top = Math.max(0, d - up);
    const container = $from.node(top);
    const index = $from.index(top);
    const toIndex = state.selection.$to && state.selection.$to.depth >= top ? Math.max(index, state.selection.$to.index(top)) : index;
    const from = Math.max(0, index - siblings), to = Math.min(container.childCount - 1, toIndex + siblings);
    let cut = false;
    const flat = [];
    const walk = (node, lvl) => {
      if (flat.length >= nodes) { cut = true; return; }
      if (node.isText) {
        const o = { d: lvl, n: 'text', x: (node.text || '').length };
        const m = (node.marks || []).map(mk => nameOf(mk.type && mk.type.name));
        if (m.length) o.m = m;
        flat.push(o);
        return;
      }
      const o = { d: lvl, n: nameOf(node.type && node.type.name) };
      const a = attrNames(node, attrs);
      if (a.length) o.a = a;
      flat.push(o);
      if (node.childCount) {
        if (lvl >= depth) o.deeper = node.childCount;
        else node.forEach(ch => walk(ch, lvl + 1));
      }
    };
    const out = { container: nameOf(container.type.name), up: d - top, path: [], from, index, nodes: flat };
    for (let i = 0; i <= top && i < 12; i++) out.path.push(nameOf($from.node(i).type.name));
    for (let i = from; i <= to; i++) walk(container.child(i), 1);
    if (cut) out.truncated = true;
    const j = state.selection.toJSON ? state.selection.toJSON() : {};
    out.selection = { kind: typeof j.type === 'string' && NAME_OK.test(j.type) ? j.type : 'unknown', empty: !!state.selection.empty, depth: $from.depth };
    return out;
  }
  // pmSequence(state, { around = 20 }) -> { index, count, from, items: [{ n: type, x: text length }] }
  function pmSequence(state, { around = 20 } = {}) {
    if (!state || !state.doc || !state.selection) return {};
    const doc = state.doc;
    const index = Math.min(state.selection.$from.index(0), Math.max(0, doc.childCount - 1));
    const from = Math.max(0, index - around), to = Math.min(doc.childCount - 1, index + around);
    const items = [];
    for (let i = from; i <= to; i++) { const ch = doc.child(i); items.push({ n: nameOf(ch.type && ch.type.name), x: (ch.textContent || '').length }); }
    return { index, count: doc.childCount, from, items };
  }

  // ---- ProseMirror shape (Slova, Skripta): node TYPE names and counts only, never text, marks' values or attrs.
  // pmShape(state, { countLimit }) -> { selection: { kind, empty, depth, ancestors, before, after, span? }, counts, nodes }
  function pmShape(state, { countLimit = 200000, marks = false } = {}) {
    const out = {};
    if (!state || !state.doc) return out;
    const sel = state.selection;
    try {
      const $from = sel.$from, $to = sel.$to;
      const ancestors = [];
      for (let d = 0; d <= $from.depth && ancestors.length < 12; d++) ancestors.push($from.node(d).type.name);
      const j = sel.toJSON ? sel.toJSON() : {};
      out.selection = {
        kind: typeof j.type === 'string' ? j.type : 'unknown', empty: !!sel.empty, depth: $from.depth, ancestors,
        before: $from.nodeBefore ? $from.nodeBefore.type.name : null, after: $from.nodeAfter ? $from.nodeAfter.type.name : null,
        atStart: $from.parentOffset === 0, atEnd: $from.parentOffset === $from.parent.content.size,
      };
      if (!sel.empty) out.selection.span = $from.sameParent($to) ? 'same-block' : 'multi-block';
      if (j.type === 'node' && sel.node) out.selection.node = sel.node.type.name;
    } catch (e) { out.selection = { error: true }; }
    try {
      const counts = {}, markCounts = {};
      let n = 0;
      state.doc.descendants(node => {
        if (++n > countLimit) return false;
        const k = node.type.name;
        if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) counts[k] = (counts[k] || 0) + 1;
        if (marks && node.marks) for (const mk of node.marks) { const mn = mk.type.name; if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(mn)) markCounts[mn] = (markCounts[mn] || 0) + 1; }
        return true;
      });
      out.counts = counts;
      if (marks) out.marks = markCounts;
      out.nodes = n;
      out.docSize = state.doc.content.size;
    } catch (e) { /* ignore */ }
    return out;
  }

  // ---- breadcrumbs: names of actions, never what was typed. Sent to main only while diagnostics are on (asked at
  // start and whenever the window gets the focus back, e.g. after Settings).
  const KEYS = { Backspace: 'backspace', Delete: 'delete', Enter: 'enter', Tab: 'tab', Escape: 'escape', ArrowLeft: 'left', ArrowRight: 'right',
    ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', Insert: 'insert', ContextMenu: 'menu' };
  // a key as a name: 'key.backspace', 'key.shift+left', 'key.mod+z' (mod = ⌘ or Ctrl), 'key.mod+shift+v', 'key.f5';
  // a character typed without ⌘/Ctrl is only 'key.type' (counted, never which character); IME input 'key.compose'
  function keyName(e) {
    if (e.isComposing || e.keyCode === 229) return 'key.compose';
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Dead', 'Unidentified', 'AltGraph'].includes(e.key)) return null;
    const mod = e.metaKey || e.ctrlKey;
    const mods = [mod && 'mod', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean);
    let k = KEYS[e.key] || (/^F\d{1,2}$/.test(e.key) ? e.key.toLowerCase() : null);
    if (!k) {
      if (!mod) return 'key.type';
      const c = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code || '');
      k = c ? (c[1] || c[2]).toLowerCase() : ({ Minus: 'minus', Equal: 'equal', Comma: 'comma', Period: 'period', Slash: 'slash', BracketLeft: 'bracketleft', BracketRight: 'bracketright', Backslash: 'backslash', Semicolon: 'semicolon', Quote: 'quote', Backquote: 'backquote', Space: 'space' })[e.code] || 'other';
    }
    return 'key.' + (mods.length ? mods.join('+') + '+' : '') + k;
  }
  let crumbsOn = false, crumbsStarted = false;
  function crumb(invoke, name) {
    if (!crumbsOn || typeof name !== 'string' || !/^[a-z0-9._:+-]{1,60}$/.test(name)) return;
    try { Promise.resolve(invoke('support:crumb', name)).catch(() => {}); } catch (e) { /* ignore */ }
  }
  const dialogId = el => String(el.id || el.getAttribute('aria-label') && 'unnamed' || el.className || 'dialog').toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'dialog';
  function startCrumbs(invoke) {
    if (crumbsStarted) return;
    crumbsStarted = true;
    const ask = () => { try { Promise.resolve(invoke('support:diag:on')).then(on => { crumbsOn = on === true; }, () => {}); } catch (e) { /* ignore */ } };
    ask();
    window.addEventListener('focus', ask);
    window.addEventListener('keydown', e => { if (crumbsOn) { const n = keyName(e); if (n) crumb(invoke, n); } }, { capture: true, passive: true });
    // in-page dialogs: <dialog>, role=dialog and .modal elements shown or hidden (by the hidden attribute or open)
    const isDialog = el => el && el.nodeType === 1 && (el.tagName === 'DIALOG' || el.getAttribute('role') === 'dialog' || el.getAttribute('role') === 'alertdialog' || el.classList.contains('modal'));
    try {
      new MutationObserver(list => {
        if (!crumbsOn) return;
        for (const m of list) {
          const el = m.target;
          if (!isDialog(el)) continue;
          const shown = el.tagName === 'DIALOG' ? el.open : !el.hidden;
          crumb(invoke, 'dialog.' + dialogId(el) + (shown ? '' : '.close'));
        }
      }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
    } catch (e) { /* ignore */ }
  }

  let sent = 0;
  const sentErrors = new WeakSet();
  let forwardInvoke = null;
  // caught(err): an error the app caught and only logged (a toolbar command, a menu command, an editor exception):
  // reported like an uncaught one, source 'caught'. Needs forwardErrors() first; once per error object.
  function caught(err) {
    const e = err && typeof err === 'object' && err.error && typeof err.error === 'object' ? err.error : err;
    if (!forwardInvoke || !e || typeof e !== 'object' || sentErrors.has(e)) return;
    sentErrors.add(e);
    sendError(forwardInvoke, e.name || 'Error', e.message, e.stack, 'caught');
  }
  function sendError(invoke, name, message, stack, source) {
    if (sent >= 20) return;
    sent++;
    let context;
    try { context = snapshot(); } catch (e) { context = undefined; }
    try { Promise.resolve(invoke('support:error', { name: String(name || 'Error'), message: String(message || ''), stack: stack ? String(stack) : undefined, source, context })).catch(() => {}); } catch (e) { /* ignore */ }
  }

  function forwardErrors(invoke) {
    startCrumbs(invoke);
    forwardInvoke = invoke;
    const send = (name, message, stack, source, err) => {
      if (err && typeof err === 'object') { if (sentErrors.has(err)) return; sentErrors.add(err); }
      return sendError(invoke, name, message, stack, source);
    };
    window.addEventListener('error', e => {
      const err = e.error;
      const test = err && /^Dokumenti diagnostics test/.test(String(err.message || ''));
      if (err && typeof err === 'object') send(err.name, err.message, err.stack, test ? 'test' : 'uncaught', err);
      else if (e.message) send('Error', e.message, '', 'uncaught');
    });
    window.addEventListener('unhandledrejection', e => {
      const r = e.reason;
      if (r && typeof r === 'object') send(r.name || 'UnhandledRejection', r.message, r.stack, 'rejection', r);
      else send('UnhandledRejection', String(r), '', 'rejection');
    });
  }

  function track(invoke, id) { // usage counter; main also keeps it as a breadcrumb
    try { Promise.resolve(invoke('support:track', id)).catch(() => {}); } catch (e) { /* ignore */ }
  }

  function mountDiagnostics(el, invoke) {
    injectStyle();
    let d = null;
    let open = false;
    let status = { text: '', error: false };
    let busy = false;

    function render() {
      if (!d) return;
      const s = d.s;
      el.innerHTML = `<section class="dk-diag" aria-labelledby="dk-diag-heading">
        <h3 id="dk-diag-heading">${esc(s['diag.heading'])}</h3>
        <label class="dk-diag__switch"><input type="checkbox" role="switch" id="dk-diag-switch"${d.enabled ? ' checked' : ''}${busy ? ' disabled' : ''}><span>${esc(s['diag.switch'])}</span></label>
        <p class="dk-diag__hint" id="dk-diag-hint">${esc(s['diag.hint'])}${d.enabled ? ' ' + esc(s['diag.offNote']) : ''}</p>
        <label class="dk-diag__switch"><input type="checkbox" role="switch" id="dk-diag-offer"${d.offer ? ' checked' : ''}${busy ? ' disabled' : ''}><span>${esc(s['diag.offer'])}</span></label>
        <p class="dk-diag__hint" id="dk-diag-offer-hint">${esc(s['diag.offerHint'])}</p>
        <details id="dk-diag-details"${open ? ' open' : ''}><summary>${esc(s['diag.view'])}</summary>
          <pre id="dk-diag-pending" tabindex="0">${esc(d.enabled ? d.pending || '' : s['diag.viewOff'])}</pre></details>
        <div class="dk-diag__row">
          <button type="button" class="dk-btn dk-btn--danger" id="dk-diag-delete"${!d.enabled || busy ? ' disabled' : ''}>${esc(busy ? s['diag.deleting'] : s['diag.delete'])}</button>
          <a href="#" id="dk-diag-privacy">${esc(s['diag.privacy'])}</a>
        </div>
        <p class="dk-diag__status${status.error ? ' error' : ''}" id="dk-diag-status" role="status" aria-live="polite">${esc(status.text)}</p>
      </section>`;
      el.querySelector('#dk-diag-switch').addEventListener('change', async e => {
        status = { text: '', error: false };
        d = await invoke('support:diag:set', e.target.checked);
        render();
      });
      el.querySelector('#dk-diag-offer').addEventListener('change', async e => {
        status = { text: '', error: false };
        d = await invoke('support:offer:set', e.target.checked);
        render();
      });
      el.querySelector('#dk-diag-details').addEventListener('toggle', async e => {
        open = e.target.open;
        if (open) {
          d = await invoke('support:diag:get');
          const pre = el.querySelector('#dk-diag-pending');
          if (pre) {
            pre.textContent = d.enabled ? d.pending || '' : d.s['diag.viewOff'];
            // on a short screen the open details still fit the window (which grows only to the screen's height)
            try {
              pre.style.maxHeight = '';
              const room = window.screen.availHeight - 40 - Math.max(0, window.outerHeight - window.innerHeight);
              const over = document.documentElement.scrollHeight - room;
              if (over > 0) pre.style.maxHeight = Math.max(60, pre.offsetHeight - over) + 'px';
            } catch (x) { /* keep the default */ }
          }
        }
      });
      el.querySelector('#dk-diag-delete').addEventListener('click', async () => {
        busy = true;
        render();
        const r = await invoke('support:diag:delete');
        busy = false;
        d = r;
        status = r.result && r.result.ok ? { text: s['diag.deleted'], error: false } : { text: s['diag.deleteFailed'], error: true };
        render();
      });
      el.querySelector('#dk-diag-privacy').addEventListener('click', e => { e.preventDefault(); invoke('support:open-external', d.privacyUrl); });
    }

    async function refresh() {
      d = await invoke('support:diag:get');
      render();
      return d;
    }
    refresh();
    return { refresh, element: el, state: () => d };
  }

  window.DokumentiSupport = { forwardErrors, caught, track, mountDiagnostics, setContext, snapshot, crumb, keyName, pmShape,
    setReportContext, reportSnapshot, pmTree, pmSequence, attrNames,
    _diagOn: on => { if (crumbsStarted) crumbsOn = on === true; return crumbsOn; } }; // main tells every window on opt-in / opt-out
})();
