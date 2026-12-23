'use strict';
/* Tabele renderer: virtualised grid. All workbook logic lives in the main process (src/core). */
(() => {
  const api = window.tabele;
  // shortcuts are written with macOS glyphs (data-kbd="⇧⌘S"); Windows shows "Ctrl+Shift+S" (src/core/shortcuts.js)
  const kbdLabel = mac => window.TabeleShortcuts.label(mac, api.platform);
  const cmdKey = e => (api.platform === 'darwin' ? e.metaKey : e.ctrlKey); // ⌘ on the Mac, Ctrl elsewhere
  const $ = id => document.getElementById(id);
  const scroller = $('scroller');
  const spacer = $('spacer');
  const linesEl = $('lines');
  const cellsEl = $('cells');
  const selrect = $('selrect');
  const activerect = $('activerect');
  const copyrect = $('copyrect');
  const editor = $('editor');
  const colhdr = $('colhdr');
  const colhdrInner = $('colhdr-inner');
  const rowhdr = $('rowhdr');
  const rowhdrInner = $('rowhdr-inner');
  const namebox = $('namebox');
  const formula = $('formula');
  const tablist = $('tablist');
  const grouptabs = $('grouptabs');
  const optionsEl = $('options');
  const quickbar = $('quickbar');
  const tipEl = $('tip');
  const frz = { top: $('frz-top'), left: $('frz-left'), corner: $('frz-corner') };
  const colhdrFrz = $('colhdr-frz');
  const rowhdrFrz = $('rowhdr-frz');
  const gridEl = $('grid');
  const RH = window.TabeleRowHeight;
  // shared Dokumenti support (generated/support-settings.js): renderer errors go to the opt-in diagnostics (dropped in
  // main while they are off), and each command counts once by its id (area + kebab-cased command, never its argument)
  const support = window.DokumentiSupport;
  if (support) support.forwardErrors(api.invoke);

  const BR = 64; // block rows
  const BC = 16; // block cols
  const MAXC = 16384;
  const MAX_ROWS = 1048576;
  const FONT_SCALE = 13 / 11;
  const K = (r, c) => r * MAXC + c;

  let sheets = [];
  let si = 0;
  let info = null;
  let rowsTotal = 0, colsTotal = 0;
  let rowH, rowY, colW, colX;
  let rowHdrW = 48;
  let blocks = new Map();
  const pending = new Set();
  let gen = 0;
  let sheetToken = 0;
  let styles = { 0: {} };
  let styleCache = new Map();
  let merges = [];
  let mergeAt = new Map();
  let act = { r: 0, c: 0 };
  let anchor = { r: 0, c: 0 };
  let focus = { r: 0, c: 0 };
  let selMode = 'cells';
  let editing = null;
  let meta = null;
  let metaTok = 0;
  let copyRange = null;
  let lastWin = '';
  let renderQueued = false;
  let forceRender = true;
  let headersDirty = true;
  let selBySheet = new Map();
  let drag = null;
  // frozen panes (rows / columns kept in place) and zoom of the sheet on screen; geometry arrays are zoomed px
  let fr = 0, fc = 0;
  let Z = 1;

  // ------------------------------------------------------------ i18n

  let t = window.TabeleI18n.createT(null, null, 'en');
  function setStrings(p) {
    if (!p) return;
    t = window.TabeleI18n.createT(p.strings, p.fallback, p.lang);
    document.documentElement.lang = p.lang;
    applyI18n();
  }
  function applyI18n() {
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
    for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
    renderGroups();
    if (fileMenu.isOpen) fileMenu.refresh(); // an open file menu switches language live
    if (findpanel.innerHTML) buildFindPanel();
    if (quick.order) renderQuick(); // labels only: the order is kept
    if (stats) renderStats();
    if (tip.el) showTip(tip.el);   // a visible tooltip switches language live
  }

  // ------------------------------------------------------------ option groups
  // Each group is a tab in the strip above the options row. To add a group, add an entry here
  // (id, label key, options). An option's `type` picks its renderer in OPTION_TYPES:
  //   'button' (default): calls command(cmd) like the toolbar and native menu do;
  //   'color': split button; the main part calls command(cmd) with the last-used colour, the arrow
  //            opens the palette popover. `target` is the style part written ('font' | 'fill').

  const P = window.TabelePalette;
  const I = window.DokumentiIcons; // the shared Dokumenti icon pack (generated/icons.js): icons by name only
  const NF = window.TabeleNumFmt;
  const FX = window.TabeleFormula;
  const icon = name => I.svg(name);

  // Common fonts offered in the font dropdown when installed (plus every font the workbook uses)
  const COMMON_FONTS = ['Calibri', 'Aptos', 'Arial', 'Helvetica', 'Helvetica Neue', 'Times New Roman', 'Georgia', 'Verdana',
    'Tahoma', 'Trebuchet MS', 'Courier New', 'Cambria', 'Candara', 'Consolas', 'Garamond', 'Palatino', 'Gill Sans', 'Futura',
    'Avenir', 'Avenir Next', 'Optima', 'Baskerville', 'Didot', 'American Typewriter', 'Menlo', 'Monaco', 'Lucida Grande',
    'Segoe UI', 'Comic Sans MS', 'Impact'];
  const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
  const BORDER_KINDS = ['all', 'outside', 'thickOutside', 'bottom', 'top', 'left', 'right', 'none'];
  const BORDER_ICON = { all: 'borders-all', outside: 'borders-outside', thickOutside: 'borders-thick-outside', bottom: 'border-bottom',
    top: 'border-top', left: 'border-left', right: 'border-right', none: 'borders-none' };
  const AUTOSUM_FUNCS = ['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX'];
  const ZOOMS = [50, 75, 90, 100, 110, 125, 150, 175, 200];

  // Option types: 'button' (icon + label), 'label' (icon + label as the shared .dk-labelbtn, for a group with few
  // items), 'icon' (icon only, styled tooltip; `pressed` names the
  // cell-meta state that shows it as on), 'color' (split button + palette), 'menu' (split button: the main
  // part repeats the last choice, the arrow opens a list), 'select' (dropdown showing the current value),
  // 'fontSize' (type-in box + list). Options in the same `cluster` stay together when the card wraps.
  const OPTION_GROUPS = [
    {
      id: 'home',
      labelKey: 'group.home',
      // priority for the strip's "More" (only when a tab would need more than three rows): higher leaves first
      drop: { valign: 4, number: 3, wrap: 2, sum: 1 },
      // undo / redo and bold / italic came from the old file panel: editing actions belong in the strip, not the file menu
      options: [
        { type: 'icon', cmd: 'undo', icon: 'undo', labelKey: 'toolbar.undo', kbd: '⌘Z', cluster: 'history' },
        { type: 'icon', cmd: 'redo', icon: 'redo', labelKey: 'toolbar.redo', kbd: '⇧⌘Z', cluster: 'history' },
        { type: 'select', cmd: 'fontName', labelKey: 'option.fontName', cluster: 'font' },
        { type: 'fontSize', cmd: 'fontSize', labelKey: 'option.fontSize', cluster: 'font' },
        { type: 'icon', cmd: 'bold', icon: 'bold', labelKey: 'toolbar.bold', kbd: '⌘B', pressed: 'bold', cluster: 'font' },
        { type: 'icon', cmd: 'italic', icon: 'italic', labelKey: 'toolbar.italic', kbd: '⌘I', pressed: 'italic', cluster: 'font' },
        { type: 'icon', cmd: 'underline', icon: 'underline', labelKey: 'option.underline', kbd: '⌘U', pressed: 'underline', cluster: 'font' },
        { type: 'icon', cmd: 'strike', icon: 'strikethrough', labelKey: 'option.strike', kbd: '⇧⌘X', pressed: 'strike', cluster: 'font' },
        { type: 'icon', cmd: 'alignLeft', icon: 'align-left', labelKey: 'option.alignLeft', kbd: '⌘L', pressed: 'alignLeft', cluster: 'align' },
        { type: 'icon', cmd: 'alignCenter', icon: 'align-center', labelKey: 'option.alignCenter', kbd: '⌘E', pressed: 'alignCenter', cluster: 'align' },
        { type: 'icon', cmd: 'alignRight', icon: 'align-right', labelKey: 'option.alignRight', kbd: '⌘R', pressed: 'alignRight', cluster: 'align' },
        { type: 'icon', cmd: 'alignTop', icon: 'align-top', labelKey: 'option.alignTop', pressed: 'alignTop', cluster: 'valign' },
        { type: 'icon', cmd: 'alignMiddle', icon: 'align-middle', labelKey: 'option.alignMiddle', pressed: 'alignMiddle', cluster: 'valign' },
        { type: 'icon', cmd: 'alignBottom', icon: 'align-bottom', labelKey: 'option.alignBottom', pressed: 'alignBottom', cluster: 'valign' },
        { type: 'icon', cmd: 'wrap', icon: 'wrap-text', labelKey: 'option.wrap', pressed: 'wrap', cluster: 'wrap' },
        { type: 'menu', cmd: 'mergeCenter', icon: 'merge-cells', labelKey: 'option.mergeCenter', chooseKey: 'option.merge.choose', pressed: 'merged', cluster: 'wrap' },
        { type: 'select', cmd: 'numFmt', labelKey: 'option.numFmt', cluster: 'number' },
        { type: 'icon', cmd: 'decimalsUp', icon: 'decimals-increase', labelKey: 'option.decimalsUp', cluster: 'number' },
        { type: 'icon', cmd: 'decimalsDown', icon: 'decimals-decrease', labelKey: 'option.decimalsDown', cluster: 'number' },
        { type: 'icon', cmd: 'thousands', icon: 'thousands', labelKey: 'option.thousands', pressed: 'thousands', cluster: 'number' },
        { type: 'menu', cmd: 'autoSum', icon: 'autosum', labelKey: 'option.autoSum', tooltipKey: 'option.autoSum.tooltip', chooseKey: 'option.autoSum.choose', label: true, cluster: 'sum' },
      ],
    },
    {
      id: 'data',
      labelKey: 'group.data',
      options: [
        { cmd: 'sortAsc', labelKey: 'option.sortAsc', tooltipKey: 'option.sortAsc.tooltip', icon: 'sort-asc', cluster: 'sort' },
        { cmd: 'sortDesc', labelKey: 'option.sortDesc', tooltipKey: 'option.sortDesc.tooltip', icon: 'sort-desc', cluster: 'sort' },
        { cmd: 'filter', labelKey: 'option.filter', tooltipKey: 'option.filter.tooltip', icon: 'filter', kbd: '⇧⌘L', pressed: 'filter', cluster: 'filter' },
        { cmd: 'clearFilter', labelKey: 'option.clearFilter', tooltipKey: 'option.clearFilter.tooltip', icon: 'clear', cluster: 'filter' },
        { cmd: 'find', labelKey: 'option.find', tooltipKey: 'option.find.tooltip', icon: 'find', kbd: '⌘F', cluster: 'find' },
      ],
    },
    {
      id: 'view',
      labelKey: 'group.view',
      options: [
        { cmd: 'autofitSelected', labelKey: 'option.autofitSelected', tooltipKey: 'option.autofitSelected.tooltip', icon: 'autofit-columns', cluster: 'fit' },
        { cmd: 'autofitAll', labelKey: 'option.autofitAll', tooltipKey: 'option.autofitAll.tooltip', icon: 'autofit-all-columns', cluster: 'fit' },
        { type: 'dropdown', cmd: 'freeze', labelKey: 'option.freeze', tooltipKey: 'option.freeze.tooltip', icon: 'freeze-panes', pressed: 'frozen', cluster: 'freeze' },
        { type: 'dropdown', cmd: 'hide', labelKey: 'option.hide', tooltipKey: 'option.hide.tooltip', icon: 'hide', cluster: 'rows' },
        { type: 'dropdown', cmd: 'rowHeight', labelKey: 'option.rowHeight', tooltipKey: 'option.rowHeight.tooltip', icon: 'row-height', cluster: 'rows' },
        { type: 'icon', cmd: 'zoomOut', icon: 'zoom-out', labelKey: 'option.zoomOut', kbd: '⌘−', cluster: 'zoom' },
        { type: 'select', cmd: 'zoom', labelKey: 'option.zoom', cls: 'zoomval', cluster: 'zoom' },
        { type: 'icon', cmd: 'zoomIn', icon: 'zoom-in', labelKey: 'option.zoomIn', kbd: '⌘=', cluster: 'zoom' },
      ],
    },
    {
      id: 'design',
      labelKey: 'group.design',
      options: [
        { type: 'color', cmd: 'textColor', target: 'font', icon: 'text-color', labelKey: 'option.textColor',
          tooltipKey: 'option.textColor.tooltip', chooseKey: 'option.textColor.choose', resetKey: 'color.automatic', cluster: 'colors' },
        { type: 'color', cmd: 'fillColor', target: 'fill', icon: 'fill-color', labelKey: 'option.fillColor',
          tooltipKey: 'option.fillColor.tooltip', chooseKey: 'option.fillColor.choose', resetKey: 'color.noFill', cluster: 'colors' },
        { type: 'menu', cmd: 'borders', icon: 'borders-outside', labelKey: 'option.borders', tooltipKey: 'option.borders.tooltip', chooseKey: 'option.borders.choose', label: true, cluster: 'borders' },
      ],
    },
    {
      // always the last tab. Few items, so icon + visible text (shared .dk-labelbtn); the cluster break is the separator
      id: 'help',
      labelKey: 'group.help',
      options: [
        { type: 'label', cmd: 'report', icon: 'report', labelKey: 'option.report', tooltipKey: 'option.report.tooltip', cluster: 'feedback' },
        { type: 'label', cmd: 'requestFeature', icon: 'idea', labelKey: 'option.requestFeature', tooltipKey: 'option.requestFeature.tooltip', cluster: 'feedback' },
        // not in a Microsoft Store copy (the Store updates it; preload updatesInApp)
        ...(api.updatesInApp === false ? [] : [{ type: 'label', cmd: 'checkUpdates', icon: 'update', labelKey: 'option.checkUpdates', tooltipKey: 'option.checkUpdates.tooltip', cluster: 'app' }]),
        { type: 'label', cmd: 'about', icon: 'info', labelKey: 'option.about', tooltipKey: 'option.about.tooltip', cluster: 'app' },
      ],
    },
  ];
  const OPTIONS = new Map(OPTION_GROUPS.flatMap(g => g.options.map(o => [o.cmd, Object.assign({ group: g.id }, o)])));
  let activeGroup = OPTION_GROUPS[0].id;

  // last-used colour per colour option (per window; remembered in localStorage when available)
  const lastColor = {};
  for (const o of OPTIONS.values()) {
    if (o.type !== 'color') continue;
    let v = null;
    try { v = localStorage.getItem('tabele.lastColor.' + o.cmd); } catch (e) { /* storage unavailable */ }
    lastColor[o.cmd] = P.isArgb(v) ? v : P.DEFAULTS[o.target];
  }
  function setLastColor(cmd, argb) {
    if (!P.isArgb(argb) || lastColor[cmd] === argb) return;
    lastColor[cmd] = argb;
    try { localStorage.setItem('tabele.lastColor.' + cmd, argb); } catch (e) { /* storage unavailable */ }
    for (const bar of document.querySelectorAll(`[data-cmd="${cmd}"] .dk-icon__swatch`)) bar.style.fill = P.argbToCss(argb);
  }
  const colorIcon = o => I.svg(o.icon, { swatch: P.argbToCss(lastColor[o.cmd]) });

  // last-used border kind and AutoSum function (the main part of their split buttons repeats it)
  let lastBorder = 'outside';
  let lastSum = 'SUM';
  try {
    const b = localStorage.getItem('tabele.lastBorder');
    if (BORDER_KINDS.includes(b)) lastBorder = b;
  } catch (e) { /* storage unavailable */ }
  function setLastBorder(kind) {
    if (!BORDER_KINDS.includes(kind) || kind === lastBorder) return;
    lastBorder = kind;
    try { localStorage.setItem('tabele.lastBorder', kind); } catch (e) { /* storage unavailable */ }
    for (const el of document.querySelectorAll('[data-cmd=borders] .ico')) el.innerHTML = icon(BORDER_ICON[kind]);
  }
  const menuIcon = o => (o.cmd === 'borders' ? icon(BORDER_ICON[lastBorder]) : icon(o.icon));

  // tooltips are the styled #tip (data-tip = i18n key, data-kbd = shortcut), never the native title
  const tipAttrs = o => `data-tip="${esc(o.tooltipKey || o.labelKey)}"${o.kbd ? ` data-kbd="${esc(o.kbd)}"` : ''}`;
  const OPTION_TYPES = {
    button: o => `<button data-cmd="${esc(o.cmd)}" ${tipAttrs(o)}${o.pressed ? ' aria-pressed="false"' : ''}>${icon(o.icon)}<span>${esc(t(o.labelKey))}</span></button>`,
    label: o => `<button class="dk-labelbtn" data-cmd="${esc(o.cmd)}" ${tipAttrs(o)}>${icon(o.icon)}<span>${esc(t(o.labelKey))}</span></button>`,
    // icon + label + chevron: the whole button opens a menu (freeze panes, hide / unhide, row height)
    dropdown: o => `<button class="ddb" data-menu="${esc(o.cmd)}" data-cmd="${esc(o.cmd)}" ${tipAttrs(o)} aria-haspopup="menu" aria-expanded="false"${o.pressed ? ' aria-pressed="false"' : ''}>` +
      `${icon(o.icon)}<span>${esc(t(o.labelKey))}</span><span class="chev">${icon('chevron-down')}</span></button>`,
    icon: o => `<button class="ib" data-cmd="${esc(o.cmd)}" ${tipAttrs(o)} aria-label="${esc(t(o.labelKey))}"${o.pressed ? ' aria-pressed="false"' : ''}>${icon(o.icon)}</button>`,
    color: o => `<div class="split" data-option="${esc(o.cmd)}">` +
      `<button class="split-main" data-cmd="${esc(o.cmd)}" ${tipAttrs(o)}>${colorIcon(o)}<span>${esc(t(o.labelKey))}</span></button>` +
      `<button class="split-arrow" data-palette="${esc(o.cmd)}" data-tip="${esc(o.chooseKey)}" aria-label="${esc(t(o.chooseKey))}" aria-haspopup="dialog" aria-expanded="false">${icon('chevron-down')}</button></div>`,
    menu: o => `<div class="split" data-option="${esc(o.cmd)}">` +
      `<button class="split-main${o.label ? '' : ' ib'}" data-cmd="${esc(o.cmd)}" ${tipAttrs(o)} aria-label="${esc(t(o.labelKey))}"${o.pressed ? ' aria-pressed="false"' : ''}><span class="ico">${menuIcon(o)}</span>${o.label ? `<span>${esc(t(o.labelKey))}</span>` : ''}</button>` +
      `<button class="split-arrow" data-menu="${esc(o.cmd)}" data-tip="${esc(o.chooseKey)}" aria-label="${esc(t(o.chooseKey))}" aria-haspopup="menu" aria-expanded="false">${icon('chevron-down')}</button></div>`,
    select: o => `<button class="dd${o.cls ? ' ' + o.cls : ''}" data-menu="${esc(o.cmd)}" data-tip="${esc(o.labelKey)}" aria-label="${esc(t(o.labelKey))}" aria-haspopup="menu" aria-expanded="false">` +
      `<span class="dd-val" data-val="${esc(o.cmd)}"></span>${icon('chevron-down')}</button>`,
    fontSize: o => `<div class="combo" data-option="fontSize"><input id="fontsize" inputmode="decimal" spellcheck="false" autocomplete="off" data-tip="${esc(o.labelKey)}" aria-label="${esc(t(o.labelKey))}">` +
      `<button class="split-arrow" data-menu="fontSize" data-tip="${esc(o.labelKey)}" aria-label="${esc(t(o.labelKey))}" aria-haspopup="menu" aria-expanded="false">${icon('chevron-down')}</button></div>`,
  };

  // one group's options: every option sits in a cluster (shared .dk-cluster): the separator is drawn at the END
  // of a cluster, so a wrapped row never starts with one, and a cluster never breaks in the middle
  function groupHtml(g) {
    let html = '';
    let cluster;
    for (const o of g.options) {
      const name = o.cluster || o.cmd;
      if (name !== cluster) {
        if (cluster !== undefined) html += '</span>';
        cluster = name;
        const drop = g.drop && g.drop[cluster];
        html += `<span class="cluster dk-cluster" data-cluster="${esc(cluster)}"${drop ? ` data-dk-drop="${drop}"` : ''}>`;
      }
      html += OPTION_TYPES[o.type || 'button'](o);
    }
    if (cluster !== undefined) html += '</span>';
    return html;
  }

  function renderGroups() {
    closePopovers(false);
    if (tip.el && optionsEl.contains(tip.el)) hideTip();
    chromeLayout.closeMore();
    grouptabs.innerHTML = OPTION_GROUPS.map(g =>
      `<button class="gtab dk-tab${g.id === activeGroup ? ' active' : ''}" role="tab" aria-selected="${g.id === activeGroup}" data-group="${esc(g.id)}">${esc(t(g.labelKey))}</button>`).join('');
    optionsEl.innerHTML = groupHtml(OPTION_GROUPS.find(x => x.id === activeGroup) || OPTION_GROUPS[0]);
    optionsEl.classList.add('clustered');
    updateOptionState();
    chromeLayout.refresh();
    // the tabs scroll sideways when the row is narrow: keep the selected one in view (without scrolling the page)
    const on = grouptabs.querySelector('.gtab.active');
    if (on && grouptabs.scrollWidth > grouptabs.clientWidth) {
      const l = on.offsetLeft - grouptabs.offsetLeft, r = l + on.offsetWidth;
      if (l < grouptabs.scrollLeft) grouptabs.scrollLeft = l;
      else if (r > grouptabs.scrollLeft + grouptabs.clientWidth) grouptabs.scrollLeft = r - grouptabs.clientWidth;
    }
  }

  // ------------------------------------------------------------ primary menu
  // The menu strip (#options) shows the selected tab's groups; its height follows the tab (one to three rows, balanced,
  // groups never split; beyond three rows the lowest-priority groups go into "More"). Shared: generated/toolbar.js.
  const chromeLayout = DokumentiToolbar.attach(optionsEl, { moreLabel: () => t('toolbar.more'), icon });

  // The file menu: the File button's dropdown (shared generated/filemenu.js). Every file action of the old file panel
  // and the native File menu's print / export, plus Settings; shortcuts in macOS glyphs (Windows: Ctrl+…).
  const FILE_MENU = [
    { id: 'new', icon: 'new', labelKey: 'menu.file.new', shortcut: '⌘N' },
    { id: 'open', icon: 'open', labelKey: 'menu.file.open', shortcut: '⌘O' },
    { id: 'save', icon: 'save', labelKey: 'menu.file.save', shortcut: '⌘S' },
    { id: 'saveAs', icon: 'save-as', labelKey: 'menu.file.saveAs', shortcut: '⇧⌘S' }, // also "save as CSV" (file type)
    { id: 'print', icon: 'print', labelKey: 'menu.file.print', shortcut: '⌘P', separatorBefore: true },
    { id: 'exportPdf', icon: 'export-pdf', labelKey: 'menu.file.exportPdf', shortcut: '⇧⌘E' }, // as in Tekst and Skripta
    { id: 'settings', icon: 'settings', labelKey: 'menu.app.settings', shortcut: '⌘,', separatorBefore: true },
  ];
  const fileMenu = DokumentiFileMenu.attach($('filebtn'), {
    items: FILE_MENU, t: k => t(k), icon, shortcutLabel: kbdLabel,
    onSelect: id => { hideTip(); command(id); },
  });
  $('filebtn').addEventListener('mousedown', () => { closePopovers(false); hideQuick(); });

  function showGroup(id) {
    if (activeGroup === id) return;
    activeGroup = id;
    renderGroups();
  }

  // ------------------------------------------------------------ option state (active cell)

  const PRESSED = {
    bold: m => m.bold, italic: m => m.italic, underline: m => m.underline, strike: m => m.strike,
    alignLeft: m => m.hAlign === 'left', alignCenter: m => m.hAlign === 'center' || m.hAlign === 'centerContinuous', alignRight: m => m.hAlign === 'right',
    alignTop: m => m.vAlign === 'top', alignMiddle: m => m.vAlign === 'middle' || m.vAlign === 'center', alignBottom: m => m.vAlign === 'bottom',
    wrap: m => m.wrap, merged: m => m.merged, mergeCenter: m => m.merged, thousands: m => m.thousands,
    // sheet state, not cell state
    filter: () => !!(info && info.filter), frozen: () => fr > 0 || fc > 0,
  };
  const numFmtLabel = preset => t('numfmt.' + preset);

  /** Reflects the active cell's formatting in the Home controls, the toolbar and the quick bar. */
  function updateOptionState() {
    const m = meta || {};
    for (const el of document.querySelectorAll('#options [aria-pressed], #quickbar [aria-pressed]')) {
      const o = OPTIONS.get(el.dataset.cmd);
      const key = (o && o.pressed) || el.dataset.cmd;
      const on = !!(PRESSED[key] && (meta || key === 'filter' || key === 'frozen') && PRESSED[key](m));
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', String(on));
    }
    const fn = optionsEl.querySelector('[data-val=fontName]');
    if (fn) { fn.textContent = m.fontName || 'Calibri'; fn.style.fontFamily = `"${String(m.fontName || 'Calibri').replace(/["\\]/g, '')}", var(--font-ui)`; }
    const nf = optionsEl.querySelector('[data-val=numFmt]');
    if (nf) nf.textContent = numFmtLabel(m.numPreset || 'general');
    const fs = $('fontsize');
    if (fs && document.activeElement !== fs) fs.value = String(m.fontSize || 11);
    const zv = optionsEl.querySelector('[data-val=zoom]');
    if (zv) zv.textContent = Math.round(Z * 100) + '%';
    const zs = $('zoomval');
    if (zs) zs.textContent = Math.round(Z * 100) + '%';
  }

  // ------------------------------------------------------------ colour palette popover
  // Focus never moves into the popover (mousedown is prevented), so the grid keeps the keyboard.

  let palette = null; // { el, cmd, anchor } (anchor: a quick-bar button, or null for the options card)
  const colorInput = document.createElement('input'); // native picker behind "More colours…"
  colorInput.type = 'color';
  colorInput.className = 'cp-input';
  colorInput.tabIndex = -1;
  let picking = null; // { cmd, token, timer, applied }

  function openPalette(cmd, anchor = null) {
    const o = OPTIONS.get(cmd);
    if (!o || o.type !== 'color') return;
    if (!anchor) showGroup(o.group);
    closePopovers(false);
    hideTip();
    const split = anchor ? null : optionsEl.querySelector(`.split[data-option="${cmd}"]`);
    if (!split && !anchor) return;
    if (!anchor) hideQuick(); // another popover is open: the quick bar steps aside
    const cur = lastColor[cmd];
    const el = document.createElement('div');
    el.id = 'colorpop';
    el.dataset.option = cmd;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', t(o.labelKey));
    el.innerHTML =
      `<button class="cp-item cp-reset" data-argb=""><span class="cp-none ${o.target}"></span><span>${esc(t(o.resetKey))}</span></button>` +
      `<div class="cp-grid">${P.GRID.map(row => row.map(a =>
        `<button class="cp-sw${a === cur ? ' on' : ''}" data-argb="${a}" title="${P.argbToCss(a)}" aria-label="${P.argbToCss(a)}" style="background:${P.argbToCss(a)}"></button>`).join('')).join('')}</div>` +
      `<button class="cp-item cp-more"><span class="cp-rainbow"></span><span>${esc(t('color.more'))}</span></button>`;
    document.body.appendChild(el);
    const r = (anchor || split).getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(r.left, window.innerWidth - el.offsetWidth - 4)) + 'px';
    // from the quick bar: open away from the selection (above the bar when the bar sits above it)
    const below = r.bottom + 3, above = r.top - 3 - el.offsetHeight;
    const wantAbove = anchor && quick.placement === 'above' && above >= 4;
    el.style.top = (wantAbove || below + el.offsetHeight > window.innerHeight - 4 && above >= 4 ? above : below) + 'px';
    if (split) {
      split.querySelector('.split-arrow').setAttribute('aria-expanded', 'true');
      split.classList.add('open');
    } else {
      anchor.setAttribute('aria-expanded', 'true');
      anchor.classList.add('open');
    }
    palette = { el, cmd, anchor };
    el.addEventListener('mousedown', e => e.preventDefault());
    el.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.classList.contains('cp-more')) return pickCustom(cmd);
      closePalette(true);
      command(cmd, { argb: b.dataset.argb || null });
    });
  }

  function closePalette(refocus) {
    if (!palette) return;
    palette.el.remove();
    if (palette.anchor) {
      palette.anchor.classList.remove('open');
      palette.anchor.setAttribute('aria-expanded', 'false');
    }
    const split = optionsEl.querySelector(`.split[data-option="${palette.cmd}"]`);
    if (split) {
      split.classList.remove('open');
      split.querySelector('.split-arrow').setAttribute('aria-expanded', 'false');
    }
    palette = null;
    if (refocus) editor.focus();
    scheduleQuick();
  }

  // "More colours…": the native colour panel. Live changes are applied (debounced) and coalesced
  // into one undo step per pick session.
  function pickCustom(cmd) {
    closePalette(true);
    if (!colorInput.isConnected) document.body.appendChild(colorInput);
    if (picking) clearTimeout(picking.timer);
    picking = { cmd, token: 'pick-' + Date.now() + '-' + Math.random().toString(36).slice(2), timer: 0, applied: null };
    colorInput.value = P.argbToCss(lastColor[cmd]).toLowerCase();
    colorInput.click();
  }
  function applyPicked() {
    if (!picking) return;
    clearTimeout(picking.timer);
    const argb = P.cssToArgb(colorInput.value);
    if (!argb || argb === picking.applied) return;
    picking.applied = argb;
    command(picking.cmd, { argb, coalesce: picking.token }).then(() => editor.focus());
  }
  colorInput.addEventListener('input', () => {
    if (!picking) return;
    clearTimeout(picking.timer);
    picking.timer = setTimeout(applyPicked, 350);
  });
  colorInput.addEventListener('change', applyPicked);

  window.addEventListener('keydown', e => {
    if (palette && e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closePalette(true);
    }
  }, true);
  document.addEventListener('mousedown', e => {
    if (palette && !palette.el.contains(e.target) && !(e.target.closest && e.target.closest('[data-palette]'))) closePalette(false);
  }, true);
  window.addEventListener('resize', () => closePopovers(false));
  optionsEl.addEventListener('scroll', () => closePopovers(false));

  function closePopovers(refocus) {
    closePalette(refocus);
    closeMenu(refocus);
  }

  // ------------------------------------------------------------ dropdown menus (fonts, sizes, number formats,
  // borders, merge, AutoSum). Like the palette: focus stays in the grid, arrows / Return / Escape work.

  let menu = null; // { el, cmd, anchor, items, index }
  let appSettings = {};
  let fontCache = null;

  const fontProbe = document.createElement('canvas').getContext('2d');
  function fontInstalled(name) {
    const sample = 'mmmmmmmmmmlliWW@#0';
    return ['monospace', 'serif', 'sans-serif'].some(base => {
      fontProbe.font = `40px ${base}`;
      const w0 = fontProbe.measureText(sample).width;
      fontProbe.font = `40px "${name}", ${base}`;
      return fontProbe.measureText(sample).width !== w0;
    });
  }

  async function menuItems(cmd) {
    const m = meta || {};
    switch (cmd) {
      case 'fontName': {
        if (!fontCache) fontCache = COMMON_FONTS.filter(f => f === 'Calibri' || fontInstalled(f));
        let used = [];
        try { used = await api.invoke('fonts:used') || []; } catch (e) { /* ignore */ }
        const names = [...new Set([...used, ...fontCache, ...(m.fontName ? [m.fontName] : [])])].sort((a, b) => a.localeCompare(b));
        return names.map(n => ({ id: n, label: n, font: n, checked: n === (m.fontName || 'Calibri') }));
      }
      case 'fontSize':
        return FONT_SIZES.map(n => ({ id: String(n), label: String(n), checked: n === (m.fontSize || 11) }));
      case 'numFmt': {
        const cur = NF.resolveCurrency(appSettings.currency, document.documentElement.lang);
        const sym = { BAM: 'KM', EUR: '€', USD: '$' }[cur];
        return NF.PRESETS.map(p => ({ id: p, label: numFmtLabel(p) + (p === 'currency' ? ` (${sym})` : ''), checked: p === m.numPreset }));
      }
      case 'borders':
        return BORDER_KINDS.map(k => ({ id: k, label: t('border.' + k), icon: BORDER_ICON[k] }));
      case 'autoSum':
        return AUTOSUM_FUNCS.map(fn => ({ id: fn, label: t('autosum.' + fn), icon: fn === 'SUM' ? 'autosum' : null }));
      case 'mergeCenter':
        return [{ id: 'mergeCenter', label: t('option.mergeCenter'), icon: 'merge-cells' }, { id: 'merge', label: t('option.merge'), icon: 'merge-cells' },
          { id: 'unmerge', label: t('option.unmerge'), icon: 'unmerge-cells' }];
      case 'freeze':
        return [{ id: 'topRow', label: t('freeze.topRow'), icon: 'freeze-panes', checked: fr === 1 && fc === 0 },
          { id: 'firstCol', label: t('freeze.firstCol'), icon: 'freeze-panes', checked: fr === 0 && fc === 1 },
          { id: 'selection', label: t('freeze.selection'), icon: 'freeze-panes', checked: (fr > 0 || fc > 0) && !(fr + fc === 1) },
          { id: 'unfreeze', label: t('freeze.unfreeze'), icon: 'close' }];
      case 'hide':
        return [{ id: 'hideRow', label: t('option.hideRow'), icon: 'hide' }, { id: 'hideColumn', label: t('option.hideColumn'), icon: 'hide' },
          { id: 'unhideRows', label: t('option.unhideRows'), icon: 'unhide' }, { id: 'unhideColumns', label: t('option.unhideColumns'), icon: 'unhide' }];
      case 'rowHeight':
        return [{ id: 'rowHeight', label: t('rowHeight.set'), icon: 'row-height' }, { id: 'rowAuto', label: t('rowHeight.auto'), icon: 'row-height' }];
      case 'zoom':
        return ZOOMS.map(z => ({ id: String(z), label: z + '%', checked: Math.round(Z * 100) === z }));
      default: return [];
    }
  }

  function pickMenu(cmd, id) {
    switch (cmd) {
      case 'fontName': return command('fontName', { name: id });
      case 'fontSize': return command('fontSize', { size: +id });
      case 'numFmt': return command('numFmt', { preset: id });
      case 'borders': return command('borders', { kind: id });
      case 'autoSum': return command('autoSum', { fn: id });
      case 'mergeCenter': return command(id);
      case 'freeze': return command('freeze', { kind: id });
      case 'hide': case 'rowHeight': return command(id);
      case 'zoom': return command('zoom', { value: +id });
      default: return null;
    }
  }

  async function openMenu(cmd, anchor) {
    closePopovers(false);
    hideTip();
    if (!quickbar.contains(anchor)) hideQuick();
    const items = await menuItems(cmd);
    if (!items.length || !anchor.isConnected) return;
    const el = document.createElement('div');
    el.id = 'menupop';
    el.dataset.menu = cmd;
    el.setAttribute('role', 'menu');
    el.innerHTML = items.map((it, i) => `<button class="mi${it.checked ? ' checked' : ''}" role="menuitem" data-i="${i}">` +
      `<span class="mi-ico">${it.icon ? icon(it.icon) : it.checked ? icon('check') : ''}</span>` +
      `<span class="mi-label"${it.font ? ` style="font-family:&quot;${esc(it.font.replace(/["\\]/g, ''))}&quot;, var(--font-ui)"` : ''}>${esc(it.label)}</span></button>`).join('');
    document.body.appendChild(el);
    const r = anchor.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(r.left, window.innerWidth - el.offsetWidth - 4)) + 'px';
    const below = r.bottom + 3, above = r.top - 3 - el.offsetHeight;
    const wantAbove = quickbar.contains(anchor) && quick.placement === 'above' && above >= 4;
    el.style.top = (wantAbove || (below + el.offsetHeight > window.innerHeight - 4 && above >= 4) ? above : below) + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    const holder = anchor.closest('.split, .combo') || anchor;
    holder.classList.add('open');
    const index = Math.max(0, items.findIndex(it => it.checked));
    menu = { el, cmd, anchor, holder, items, index: -1 };
    setMenuIndex(index, items.some(it => it.checked));
    el.addEventListener('mousedown', e => e.preventDefault());
    el.addEventListener('click', e => {
      const b = e.target.closest('button.mi');
      if (!b) return;
      const it = items[+b.dataset.i];
      closeMenu(true);
      pickMenu(cmd, it.id);
    });
    el.addEventListener('mousemove', e => { const b = e.target.closest('button.mi'); if (b) setMenuIndex(+b.dataset.i, false); });
  }

  function setMenuIndex(i, scroll) {
    if (!menu) return;
    menu.index = i;
    [...menu.el.children].forEach((b, k) => b.classList.toggle('active', k === i));
    if (scroll && menu.el.children[i]) menu.el.children[i].scrollIntoView({ block: 'nearest' });
  }

  function closeMenu(refocus) {
    if (!menu) return;
    menu.el.remove();
    menu.anchor.setAttribute('aria-expanded', 'false');
    menu.holder.classList.remove('open');
    menu = null;
    if (refocus && document.activeElement !== $('fontsize')) editor.focus();
    scheduleQuick();
  }

  window.addEventListener('keydown', e => {
    if (!menu) return;
    const n = menu.items.length;
    if (e.key === 'Escape') closeMenu(true);
    else if (e.key === 'ArrowDown') setMenuIndex((menu.index + 1) % n, true);
    else if (e.key === 'ArrowUp') setMenuIndex((menu.index - 1 + n) % n, true);
    else if (e.key === 'Enter' && menu.index >= 0) {
      const { cmd, items, index } = menu;
      closeMenu(true);
      pickMenu(cmd, items[index].id);
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('mousedown', e => {
    if (menu && !menu.el.contains(e.target) && !(e.target.closest && e.target.closest('[data-menu]') === menu.anchor)) closeMenu(false);
  }, true);


  // ------------------------------------------------------------ styled tooltips
  // Any element with data-tip (an i18n key) gets the #tip bubble after 0.4 s of hover or keyboard focus,
  // showing the translated name plus data-kbd (shortcut), e.g. "Sačuvaj ⌘S" ("Sačuvaj Ctrl+S" on Windows).

  const TIP_DELAY = 400;
  const tip = { el: null, pending: null, timer: 0 };

  function showTip(el) {
    clearTimeout(tip.timer);
    tip.pending = null;
    if (!el.isConnected) { hideTip(); return; }
    tip.el = el;
    tipEl.innerHTML = `<span>${esc(t(el.dataset.tip))}</span>` + (el.dataset.kbd && kbdLabel(el.dataset.kbd) ? `<span class="kbd">${esc(kbdLabel(el.dataset.kbd))}</span>` : '');
    tipEl.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    // quick-bar buttons: show the tooltip on the side away from the selection
    const preferAbove = quickbar.contains(el) && quick.placement === 'above';
    let top = preferAbove ? r.top - 6 - h : r.bottom + 6;
    if (top + h > window.innerHeight - 4 || top < 4) top = preferAbove ? r.bottom + 6 : r.top - 6 - h;
    tipEl.style.left = Math.max(4, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 4)) + 'px';
    tipEl.style.top = Math.max(4, top) + 'px';
  }
  function hideTip() {
    clearTimeout(tip.timer);
    tip.el = null;
    tip.pending = null;
    tipEl.hidden = true;
  }
  function queueTip(el) {
    if (el === tip.el || el === tip.pending) return;
    hideTip();
    if (!el) return;
    tip.pending = el;
    tip.timer = setTimeout(() => showTip(el), TIP_DELAY);
  }
  document.addEventListener('mouseover', e => queueTip(e.target.closest ? e.target.closest('[data-tip]') : null));
  document.addEventListener('mouseout', e => { if (!e.relatedTarget) hideTip(); });
  document.addEventListener('focusin', e => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (el && el.matches(':focus-visible')) queueTip(el);
  });
  document.addEventListener('focusout', e => { if (e.target === tip.el || e.target === tip.pending) hideTip(); });
  document.addEventListener('mousedown', hideTip, true);
  window.addEventListener('blur', hideTip);
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && tip.el) hideTip(); }, true);

  // ------------------------------------------------------------ quick options bar
  // A floating bar above the selection with the 6 most-used cell commands (src/core/quickbar.js ranks
  // them; usage counts come from every entry point and persist in settings.json) plus "…" for the rest.
  // It never takes keyboard focus: mousedown is prevented and the grid's editor keeps focus.

  const Q = window.TabeleQuickbar;
  const QUICK = {
    bold: { labelKey: 'toolbar.bold', kbd: '⌘B', icon: 'bold', pressed: true },
    italic: { labelKey: 'toolbar.italic', kbd: '⌘I', icon: 'italic', pressed: true },
    textColor: { labelKey: 'option.textColor', color: true },
    fillColor: { labelKey: 'option.fillColor', color: true },
    autofitSelected: { labelKey: 'option.autofitSelected', icon: 'autofit-columns' },
    copy: { labelKey: 'quick.copy', kbd: '⌘C', icon: 'copy' },
    cut: { labelKey: 'quick.cut', kbd: '⌘X', icon: 'cut' },
    paste: { labelKey: 'quick.paste', kbd: '⌘V', icon: 'paste' },
    clear: { labelKey: 'quick.clear', kbd: '⌫', icon: 'clear' },
    insertRow: { labelKey: 'quick.insertRow', icon: 'insert-row' },
    insertColumn: { labelKey: 'quick.insertColumn', icon: 'insert-column' },
    deleteRow: { labelKey: 'quick.deleteRow', icon: 'delete-row' },
    deleteColumn: { labelKey: 'quick.deleteColumn', icon: 'delete-column' },
    underline: { labelKey: 'option.underline', kbd: '⌘U', icon: 'underline', pressed: true },
    alignLeft: { labelKey: 'option.alignLeft', kbd: '⌘L', icon: 'align-left', pressed: true },
    alignCenter: { labelKey: 'option.alignCenter', kbd: '⌘E', icon: 'align-center', pressed: true },
    alignRight: { labelKey: 'option.alignRight', kbd: '⌘R', icon: 'align-right', pressed: true },
    wrap: { labelKey: 'option.wrap', icon: 'wrap-text', pressed: true },
    mergeCenter: { labelKey: 'option.mergeCenter', icon: 'merge-cells', pressed: true },
    borders: { labelKey: 'option.borders.choose', icon: 'borders-outside', menu: true },
    numFmtCurrency: { labelKey: 'option.currency', icon: 'currency' },
    numFmtPercent: { labelKey: 'option.percent', icon: 'percent' },
    autoSum: { labelKey: 'option.autoSum', kbd: '⇧⌘T', icon: 'autosum' },
    sortAsc: { labelKey: 'quick.sortAsc', icon: 'sort-asc' },
    sortDesc: { labelKey: 'quick.sortDesc', icon: 'sort-desc' },
    filter: { labelKey: 'quick.filter', kbd: '⇧⌘L', icon: 'filter', pressed: true },
    find: { labelKey: 'quick.find', kbd: '⌘F', icon: 'find' },
    freezeTopRow: { labelKey: 'quick.freezeTopRow', icon: 'freeze-panes' },
    hideRow: { labelKey: 'quick.hideRow', kbd: '⌃9', icon: 'hide' },
    hideColumn: { labelKey: 'quick.hideColumn', kbd: '⌃0', icon: 'hide' },
  };
  const QUICK_DELAY = 150; // after the selection settles
  const QUICK_GAP = 8;
  const quick = {
    enabled: true,
    usage: {},       // {cmd: count}, mirrored from settings.json
    order: null,     // {shown, more}: recomputed only when the selection changes
    stale: true,
    visible: false,
    timer: 0,
    escHidden: false, // Escape: hidden until the selection changes
    menuOpen: false,  // a context menu is open
    scrolling: false,
    scrollTimer: 0,
    blurred: false,
    placement: 'above',
  };

  /** Counts one use of a quick-bar candidate (any entry point) and persists it through main. */
  function noteUse(cmd) {
    if (!Q.isCandidate(cmd)) return;
    quick.usage[cmd] = (quick.usage[cmd] || 0) + 1;
    api.invoke('usage:bump', cmd).catch(() => {});
  }

  function renderQuick() {
    const o = quick.order;
    const btn = cmd => {
      const q = QUICK[cmd];
      const glyph = q.color ? colorIcon(OPTIONS.get(cmd)) : cmd === 'borders' ? icon(BORDER_ICON[lastBorder]) : icon(q.icon);
      const extra = q.color ? ` data-palette="${cmd}" aria-haspopup="dialog" aria-expanded="false"` : q.menu ? ` data-menu="${cmd}" aria-haspopup="menu" aria-expanded="false"` : '';
      const pressed = q.pressed ? ' aria-pressed="false"' : '';
      return `<button tabindex="-1" data-cmd="${cmd}" data-tip="${q.labelKey}"${q.kbd ? ` data-kbd="${esc(q.kbd)}"` : ''} aria-label="${esc(t(q.labelKey))}"${extra}${pressed}>${cmd === 'borders' ? `<span class="ico">${glyph}</span>` : glyph}</button>`;
    };
    // "…" (the rest), then "×" at the end: closes the bar until the selection changes (like Escape)
    quickbar.innerHTML = o.shown.map(btn).join('') + '<div class="sep"></div>' + (o.more.length
      ? `<button tabindex="-1" data-more data-tip="quick.more" aria-label="${esc(t('quick.more'))}" aria-haspopup="menu">${icon('more')}</button>` : '') +
      `<button tabindex="-1" data-close data-tip="quick.close" aria-label="${esc(t('quick.close'))}">${icon('x')}</button>`;
    quickbar.dataset.order = o.shown.join(',');
    updateOptionState();
  }

  function quickAllowed() {
    return quick.enabled && !!info && !editing && !drag && !(palette && !palette.anchor) && !(menu && !quickbar.contains(menu.anchor)) && !quick.menuOpen && !filterPop && !dlg &&
      !quick.scrolling && !quick.blurred && !quick.escHidden && !inTextField();
  }

  function hideQuick() {
    clearTimeout(quick.timer);
    quick.timer = 0;
    if (!quick.visible) return;
    quick.visible = false;
    quickbar.hidden = true;
    if (tip.el && quickbar.contains(tip.el)) hideTip();
    if (palette && palette.anchor) closePalette(false);
    if (menu && quickbar.contains(menu.anchor)) closeMenu(false);
  }

  /** Escape or the bar's "×": hidden until the selection changes (onSelChange clears it). Selection, focus and an
   *  edit in progress are left alone (the bar never takes focus: its mousedown is prevented). */
  function dismissQuick() {
    if (!quick.visible && !quick.timer) return false;
    quick.escHidden = true;
    hideQuick();
    return true;
  }

  function scheduleQuick(delay = QUICK_DELAY) {
    clearTimeout(quick.timer);
    quick.timer = setTimeout(showQuick, delay);
  }

  function showQuick() {
    quick.timer = 0;
    if (!quickAllowed()) { hideQuick(); return; }
    if (quick.stale || !quick.order) {
      quick.order = Q.rank(quick.usage);
      quick.stale = false;
      renderQuick();
    }
    quickbar.hidden = false;
    quick.visible = true;
    if (!positionQuick()) hideQuick();
  }

  /** Places the bar centred above the selection's top edge (below it when there is no room), inside the
   *  visible cell area and never over the active cell. Returns false when the selection is out of view. */
  function positionQuick() {
    const vx0 = scroller.offsetLeft, vy0 = scroller.offsetTop;
    const vx1 = vx0 + scroller.clientWidth, vy1 = vy0 + scroller.clientHeight;
    const view = v => ({ x0: v.x0 + vx0, y0: v.y0 + vy0, x1: v.x1 + vx0, y1: v.y1 + vy0 });
    const s = selBounds();
    const S = view(viewRect(s.r0, s.c0, s.r1, s.c1));
    const am = mergeAt.get(K(act.r, act.c));
    const A = view(am ? viewRect(am[0], am[1], am[2], am[3]) : viewRect(act.r, act.c, act.r, act.c));
    if (S.x1 <= vx0 || S.x0 >= vx1 || S.y1 <= vy0 || S.y0 >= vy1) return false;
    const bw = quickbar.offsetWidth, bh = quickbar.offsetHeight, M = 4;
    const fitsAbove = R => R.y0 - QUICK_GAP - bh >= vy0 + M && R.y0 <= vy1;
    const fitsBelow = R => R.y1 + QUICK_GAP + bh <= vy1 - M && R.y1 >= vy0;
    let ref = S;
    // a selection taller than the view (whole columns, long ranges): anchor on the active cell instead
    if (!fitsAbove(S) && !fitsBelow(S)) ref = A;
    let top;
    if (fitsAbove(ref)) { top = ref.y0 - QUICK_GAP - bh; quick.placement = 'above'; }
    else if (fitsBelow(ref)) { top = ref.y1 + QUICK_GAP; quick.placement = 'below'; }
    else {
      // nothing fits: top of the view, or the bottom if that would cover the active cell
      top = vy0 + M;
      quick.placement = 'above';
      if (top < A.y1 && top + bh > A.y0) { top = vy1 - bh - M; quick.placement = 'below'; }
    }
    const cx = (Math.max(ref.x0, vx0) + Math.min(ref.x1, vx1)) / 2;
    const left = Math.max(vx0 + M, Math.min(cx - bw / 2, vx1 - bw - M));
    // never over the filter buttons of a list's header row: go below the selection instead
    const f = info.filter;
    if (f && quick.placement === 'above') {
      const H = view(viewRect(f.r0, f.c0, f.r0, f.c1));
      if (top < H.y1 && top + bh > H.y0 && left < H.x1 && left + bw > H.x0 && fitsBelow(ref)) { top = ref.y1 + QUICK_GAP; quick.placement = 'below'; }
    }
    quickbar.style.left = Math.round(left) + 'px';
    quickbar.style.top = Math.round(top) + 'px';
    quickbar.dataset.placement = quick.placement;
    return true;
  }

  /** Wraps the native context-menu popup: the quick bar hides while it is open. */
  async function popup(items) {
    quick.menuOpen = true;
    hideQuick();
    try { return await api.invoke('popup', items); } finally {
      quick.menuOpen = false;
      scheduleQuick();
    }
  }

  quickbar.addEventListener('mousedown', e => e.preventDefault());
  quickbar.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    hideTip();
    if (b.hasAttribute('data-close')) { dismissQuick(); return; }
    if (b.hasAttribute('data-more')) {
      // the bar's own menu: the bar stays visible
      const more = quick.order ? quick.order.more : [];
      // grouped (formatting, clipboard, data, rows and columns) so the long list stays readable
      const items = [];
      Q.groupMore(more).forEach((g, i) => { if (i) items.push({ type: 'separator' }); for (const cmd of g) items.push({ id: cmd, label: t(QUICK[cmd].labelKey) }); });
      const id = await api.invoke('popup', items);
      if (!id) { editor.focus(); return; }
      if (QUICK[id].color || QUICK[id].menu) {
        if (!quick.visible) showQuick();
        if (quick.visible) { if (QUICK[id].color) openPalette(id, b); else openMenu(id, b); }
        return;
      }
      await command(id);
      editor.focus();
      return;
    }
    const cmd = b.dataset.cmd;
    if (QUICK[cmd] && QUICK[cmd].color) {
      if (palette && palette.cmd === cmd && palette.anchor === b) closePalette(true);
      else openPalette(cmd, b);
      return;
    }
    if (QUICK[cmd] && QUICK[cmd].menu) {
      if (menu && menu.anchor === b) closeMenu(true);
      else openMenu(cmd, b);
      return;
    }
    await command(cmd);
    if (document.activeElement !== editor) editor.focus();
  });

  window.addEventListener('blur', () => { quick.blurred = true; hideQuick(); });
  window.addEventListener('focus', () => {
    quick.blurred = false;
    // pick up usage counted in other windows (main holds the authoritative counts)
    api.invoke('settings:get').then(st => { if (st && st.values) quick.usage = Object.assign({}, st.values.commandUsage); }).catch(() => {});
    scheduleQuick();
  });
  api.on('settings:changed', values => {
    appSettings = values;
    quick.enabled = values.quickBar !== false;
    if (quick.enabled) scheduleQuick(); else hideQuick();
  });

  // ------------------------------------------------------------ utils

  function colName(c) {
    let s = '';
    c += 1;
    while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); }
    return s;
  }
  function parseRef(a) {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(a).trim());
    if (!m) return null;
    let c = 0;
    for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
    const r = parseInt(m[2], 10);
    if (r < 1 || r > MAX_ROWS || c > MAXC) return null;
    return { r: r - 1, c: c - 1 };
  }
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s).replace(/[&<>"']/g, ch => ESC[ch]);
  function indexAt(pre, n, pos) {
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pre[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitFor(fn, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (fn()) return true; await sleep(30); }
    return false;
  }

  // ------------------------------------------------------------ geometry

  // geometry in screen px: the sheet's px (info) times the zoom
  function buildGeometry() {
    rowH = new Float64Array(rowsTotal);
    rowY = new Float64Array(rowsTotal + 1);
    const dh = Math.round(info.defaultRowHeight * Z), dw = Math.round(info.defaultColWidth * Z);
    for (let i = 0; i < rowsTotal; i++) {
      const h = info.rowHeights[i];
      rowH[i] = h !== undefined ? Math.round(h * Z) : dh;
      rowY[i + 1] = rowY[i] + rowH[i];
    }
    colW = new Float64Array(colsTotal);
    colX = new Float64Array(colsTotal + 1);
    for (let i = 0; i < colsTotal; i++) {
      const w = info.colWidths[i];
      colW[i] = w !== undefined ? Math.round(w * Z) : dw;
      colX[i + 1] = colX[i] + colW[i];
    }
    gridEl.style.setProperty('--zoom', String(Z));
    layoutFrozen();
    spacer.style.width = colX[colsTotal] + 'px';
    spacer.style.height = rowY[rowsTotal] + 'px';
    const w = Math.max(40, String(rowsTotal).length * 8 + 16);
    if (w !== rowHdrW) {
      rowHdrW = w;
      document.documentElement.style.setProperty('--rowhdr-w', w + 'px');
    }
    forceRender = true;
    headersDirty = true;
  }

  function setMerges(list) {
    merges = list;
    mergeAt = new Map();
    for (const m of list) {
      if ((m[2] - m[0] + 1) * (m[3] - m[1] + 1) > 200000) continue;
      for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) mergeAt.set(K(r, c), m);
    }
  }
  const masterOf = p => { const m = mergeAt.get(K(p.r, p.c)); return m ? { r: m[0], c: m[1] } : p; };

  function rangeRect(r0, c0, r1, c1) {
    r1 = Math.min(r1, rowsTotal - 1);
    c1 = Math.min(c1, colsTotal - 1);
    return { x: colX[c0], y: rowY[r0], w: colX[c1 + 1] - colX[c0], h: rowY[r1 + 1] - rowY[r0] };
  }
  function cellRect(p) {
    const m = mergeAt.get(K(p.r, p.c));
    return m ? rangeRect(m[0], m[1], m[2], m[3]) : rangeRect(p.r, p.c, p.r, p.c);
  }

  // ------------------------------------------------------------ data

  function getCell(r, c) {
    const b = blocks.get(((r / BR) | 0) + ':' + ((c / BC) | 0));
    return b ? b.cells.get(K(r, c)) : undefined;
  }

  function ensureBlocks(r0, r1, c0, c1) {
    const want = [];
    const add = (br, bc) => {
      const key = br + ':' + bc;
      const b = blocks.get(key);
      if (b && b.gen === gen) return;
      const pk = key + '@' + gen + '@' + sheetToken;
      if (pending.has(pk)) return;
      pending.add(pk);
      want.push({ key, br, bc, pk });
    };
    for (let br = (r0 / BR) | 0; br <= ((r1 / BR) | 0); br++) {
      for (let bc = (c0 / BC) | 0; bc <= ((c1 / BC) | 0); bc++) add(br, bc);
    }
    for (const m of merges) {
      if (m[2] >= r0 && m[0] <= r1 && m[3] >= c0 && m[1] <= c1) add((m[0] / BR) | 0, (m[1] / BC) | 0);
    }
    if (!want.length) return;
    const g = gen, tok = sheetToken;
    api.invoke('sheet:blocks', si, want.map(w => [w.br * BR, w.br * BR + BR - 1, w.bc * BC, w.bc * BC + BC - 1]))
      .then(res => {
        want.forEach(w => pending.delete(w.pk));
        if (tok !== sheetToken || !res) return;
        res.forEach((blk, i) => {
          const map = new Map();
          for (const cell of blk.cells) map.set(K(cell[0], cell[1]), cell);
          Object.assign(styles, blk.styles);
          const prev = blocks.get(want[i].key);
          if (!prev || prev.gen <= g) blocks.set(want[i].key, { gen: g, cells: map });
        });
        scheduleRender(true);
      })
      .catch(err => { want.forEach(w => pending.delete(w.pk)); console.warn('block fetch failed', err); });
  }

  // ------------------------------------------------------------ rendering

  function scheduleRender(force) {
    if (force) forceRender = true;
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function baseCss(sid) {
    let s = styleCache.get(sid);
    if (s !== undefined) return s;
    const st = styles[sid] || {};
    s = '';
    if (st.b) s += 'font-weight:700;';
    if (st.i) s += 'font-style:italic;';
    const deco = [st.u && 'underline', st.s && 'line-through'].filter(Boolean).join(' ');
    if (deco) s += `text-decoration:${deco};`;
    if (st.fs) s += `font-size:${(st.fs * FONT_SCALE * Z).toFixed(1)}px;`;
    if (st.ff) s += `font-family:'${st.ff.replace(/['"<>\\;]/g, '')}',var(--cell-font);`;
    if (st.fc) s += `color:${st.fc};`;
    if (st.bg) s += `background:${st.bg};`;
    if (st.va) s += `align-items:${st.va === 'top' ? 'flex-start' : (st.va === 'middle' || st.va === 'center') ? 'center' : 'flex-end'};`;
    if (st.bt) s += `border-top:${st.bt};`;
    if (st.bb) s += `border-bottom:${st.bb};`;
    if (st.bl) s += `border-left:${st.bl};`;
    if (st.br) s += `border-right:${st.br};`;
    if (st.ind) s += `padding-left:${3 + st.ind * 9}px;`;
    s = esc(s);
    styleCache.set(sid, s);
    return s;
  }

  const measureCtx = document.createElement('canvas').getContext('2d');
  function measure(text, st) {
    const px = st.fs ? st.fs * FONT_SCALE : 13;
    measureCtx.font = `${st.i ? 'italic ' : ''}${st.b ? 'bold ' : ''}${px}px ${st.ff ? `"${st.ff}", ` : ''}Calibri, Carlito, "Helvetica Neue", Arial, sans-serif`;
    let max = 0;
    for (const line of String(text).split('\n')) max = Math.max(max, measureCtx.measureText(line).width);
    return max;
  }

  function cellHtml(cell, x, y, w, h, r, c, cMax, merged) {
    const text = cell[2];
    const kind = cell[3];
    const sid = cell[4];
    const st = styles[sid] || {};
    const ha = st.ha || (kind === 'n' ? 'right' : (kind === 'b' || kind === 'e') ? 'center' : 'left');
    let width = w;
    let cls = 'c';
    if (!merged && text && !st.wrap && ha === 'left' && text.length * 4 * Z > w - 6) {
      const need = measure(text, st) * Z + 8;
      let cc = c + 1;
      while (width < need && cc < colsTotal && cc <= cMax + 20) {
        if (mergeAt.has(K(r, cc))) break;
        const nb = getCell(r, cc);
        if (nb && nb[2] !== '') break;
        width += colW[cc];
        cc++;
      }
      if (width > w && !st.bg) cls += ' m';
    }
    if (merged) cls += ' m';
    if (st.wrap) cls += ' w';
    const jc = (ha === 'center' || ha === 'centerContinuous') ? 'center' : ha === 'right' ? 'flex-end' : 'flex-start';
    const ta = jc === 'center' ? 'center' : jc === 'flex-end' ? 'right' : 'left';
    return `<div class="${cls}" style="left:${x}px;top:${y}px;width:${width}px;height:${h}px;justify-content:${jc};text-align:${ta};${baseCss(sid)}"><span>${esc(text)}</span></div>`;
  }

  /** Grid lines + cells (+ filter buttons) of rows R0..R1 × columns C0..C1, in layer coordinates. */
  function paneHtml(R0, R1, C0, C1) {
    const x0 = colX[C0], x1 = colX[C1 + 1], y0 = rowY[R0], y1 = rowY[R1 + 1];
    let lines = '';
    for (let r = R0; r <= R1; r++) if (rowH[r] > 0) lines += `<div class="hl" style="top:${rowY[r + 1] - 1}px;left:${x0}px;width:${x1 - x0}px"></div>`;
    for (let c = C0; c <= C1; c++) if (colW[c] > 0) lines += `<div class="vl" style="left:${colX[c + 1] - 1}px;top:${y0}px;height:${y1 - y0}px"></div>`;
    let h = '';
    for (let r = R0; r <= R1; r++) {
      if (!rowH[r]) continue;
      for (let c = C0; c <= C1; c++) {
        if (!colW[c] || mergeAt.has(K(r, c))) continue;
        const cell = getCell(r, c);
        if (cell) h += cellHtml(cell, colX[c], rowY[r], colW[c], rowH[r], r, c, C1, false);
      }
    }
    for (const m of merges) {
      if (m[2] < R0 || m[0] > R1 || m[3] < C0 || m[1] > C1) continue;
      const rr = rangeRect(m[0], m[1], m[2], m[3]);
      const cell = getCell(m[0], m[1]) || [m[0], m[1], '', '', 0];
      h += cellHtml(cell, rr.x, rr.y, rr.w, rr.h, m[0], m[1], C1, true);
    }
    // filter dropdown buttons on the header row of a filtered list
    const f = info.filter;
    if (f && f.r0 >= R0 && f.r0 <= R1 && rowH[f.r0] > 0) {
      const sz = 17, y = rowY[f.r0] + Math.max(0, rowH[f.r0] - sz - 2);
      for (let c = Math.max(C0, f.c0); c <= Math.min(C1, f.c1); c++) {
        if (!colW[c]) continue;
        const on = f.cols.includes(c);
        const open = filterPop && filterPop.col === c ? ' open' : '';
        h += `<button class="fbtn${on ? ' on' : ''}${open}" data-fcol="${c}" tabindex="-1" aria-label="${esc(t('filter.button', { col: colName(c) }))}" aria-haspopup="dialog" ` +
          `style="left:${colX[c + 1] - sz - 3}px;top:${y}px">${icon(on ? 'filter' : 'chevron-down')}</button>`;
      }
    }
    return { lines, cells: h };
  }

  function render() {
    if (!info) return;
    const st = scroller.scrollTop, sl = scroller.scrollLeft;
    const vh = scroller.clientHeight, vw = scroller.clientWidth;
    colhdrInner.style.transform = `translateX(${-sl}px)`;
    rowhdrInner.style.transform = `translateY(${-st}px)`;
    placeFrozen();
    let r1 = indexAt(rowY, rowsTotal, st + vh);
    let c1 = indexAt(colX, colsTotal, sl + vw);
    if (r1 > rowsTotal - 40 && rowsTotal < MAX_ROWS) { rowsTotal = Math.min(MAX_ROWS, rowsTotal + 500); buildGeometry(); }
    if (c1 > colsTotal - 4 && colsTotal < MAXC) { colsTotal = Math.min(MAXC, colsTotal + 26); buildGeometry(); }
    const r0 = indexAt(rowY, rowsTotal, st);
    const c0 = indexAt(colX, colsTotal, sl);
    r1 = indexAt(rowY, rowsTotal, st + vh);
    c1 = indexAt(colX, colsTotal, sl + vw);
    const R0 = Math.max(0, Math.floor(r0 / 16) * 16 - 16);
    const R1 = Math.min(rowsTotal - 1, Math.ceil((r1 + 1) / 16) * 16 + 16);
    const C0 = Math.max(0, Math.floor(c0 / 4) * 4 - 4);
    const C1 = Math.min(colsTotal - 1, Math.ceil((c1 + 1) / 4) * 4 + 4);
    const key = `${R0},${R1},${C0},${C1}`;
    if (key !== lastWin || forceRender) {
      lastWin = key;
      forceRender = false;
      headersDirty = true;
      ensureBlocks(R0, R1, C0, C1);
      const main = paneHtml(R0, R1, C0, C1);
      linesEl.innerHTML = main.lines;
      cellsEl.innerHTML = main.cells;
      // frozen panes: the frozen rows over the visible columns, the frozen columns over the visible rows, the corner
      const fill = (el, a, b, c, d) => {
        if (el.hidden) return;
        ensureBlocks(a, b, c, d);
        const p = paneHtml(a, b, c, d);
        el.children[0].innerHTML = p.lines;
        el.children[1].innerHTML = p.cells;
      };
      if (fr) fill(frz.top, 0, fr - 1, C0, C1);
      if (fc) fill(frz.left, R0, R1, 0, fc - 1);
      if (fr && fc) fill(frz.corner, 0, fr - 1, 0, fc - 1);
    }
    if (headersDirty) {
      headersDirty = false;
      const [a, b, c, d] = lastWin.split(',').map(Number);
      drawHeaders(a, b, c, d);
    }
    drawSelection();
    if (quick.visible && !positionQuick()) hideQuick();
  }

  // ------------------------------------------------------------ frozen panes
  // The frozen rows / columns are drawn a second time in overlays inside the scrolling layer that are moved back by
  // the scroll offset (like the headers), so they stay put; the selection, fill handle and formula references are
  // copied into them. Hit-testing maps points over a frozen pane to the unscrolled position.

  function frozenSize() { return { FW: fc ? colX[fc] : 0, FH: fr ? rowY[fr] : 0 }; }

  function layoutFrozen() {
    if (!colX || !rowY) return;
    const { FW, FH } = frozenSize();
    frz.top.hidden = !fr;
    frz.left.hidden = !fc;
    frz.corner.hidden = !(fr && fc);
    frz.top.style.width = colX[colsTotal] + 'px';
    frz.top.style.height = FH + 'px';
    frz.left.style.width = FW + 'px';
    frz.left.style.height = rowY[rowsTotal] + 'px';
    frz.corner.style.width = FW + 'px';
    frz.corner.style.height = FH + 'px';
    colhdrFrz.style.width = FW + 'px';
    rowhdrFrz.style.height = FH + 'px';
    placeFrozen();
  }

  function placeFrozen() {
    if (!fr && !fc) return;
    const st = scroller.scrollTop, sl = scroller.scrollLeft;
    frz.top.style.transform = `translate(0px, ${st}px)`;
    frz.left.style.transform = `translate(${sl}px, 0px)`;
    frz.corner.style.transform = `translate(${sl}px, ${st}px)`;
  }

  /** Copies the selection decorations (selection, active cell, copy marquee, fill preview + handle, references) into the panes. */
  function syncFrozenDeco() {
    if (!fr && !fc) return;
    const html = [copyrect, selrect, activerect, refrects, fillrect, fillhandle].map(el => el.outerHTML.replace(/ id="[^"]*"/, '')).join('');
    for (const el of [frz.top, frz.left, frz.corner]) if (!el.hidden) el.children[2].innerHTML = html;
  }

  /** Layer position of a cell's box as shown on screen (frozen cells pinned to the view). */
  function shownRect(rr, p) {
    const out = { x: rr.x, y: rr.y, w: rr.w, h: rr.h };
    if (p.r < fr) out.y += scroller.scrollTop;
    if (p.c < fc) out.x += scroller.scrollLeft;
    return out;
  }

  /** Viewport box (relative to the scroller's top-left) of a range, frozen panes taken into account. */
  function viewRect(r0, c0, r1, c1) {
    r1 = Math.min(r1, rowsTotal - 1);
    c1 = Math.min(c1, colsTotal - 1);
    const st = scroller.scrollTop, sl = scroller.scrollLeft;
    const { FW, FH } = frozenSize();
    const vx = c => (c < fc ? colX[c] : Math.max(FW, colX[c] - sl));
    const vy = r => (r < fr ? rowY[r] : Math.max(FH, rowY[r] - st));
    const x0 = vx(c0), y0 = vy(r0);
    const x1 = c1 + 1 <= fc ? colX[c1 + 1] : Math.max(FW, colX[c1 + 1] - sl);
    const y1 = r1 + 1 <= fr ? rowY[r1 + 1] : Math.max(FH, rowY[r1 + 1] - st);
    return { x0, y0, x1, y1 };
  }

  function drawHeaders(R0, R1, C0, C1) {
    const s = selBounds();
    const chHtml = c => {
      const on = c >= s.c0 && c <= s.c1;
      const gap = c > 0 && colW[c - 1] === 0; // hidden column(s) just before: a marker on the edge
      return `<div class="ch${on ? ' sel' : ''}${gap ? ' gap' : ''}" style="left:${colX[c]}px;width:${colW[c]}px">${colName(c)}</div>`;
    };
    const rhHtml = r => {
      const on = r >= s.r0 && r <= s.r1;
      const gap = r > 0 && rowH[r - 1] === 0;
      return `<div class="rh${on ? ' sel' : ''}${gap ? ' gap' : ''}" style="top:${rowY[r]}px;height:${rowH[r]}px">${r + 1}</div>`;
    };
    let h = '';
    for (let c = C0; c <= C1; c++) if (colW[c]) h += chHtml(c);
    colhdrInner.innerHTML = h;
    h = '';
    for (let r = R0; r <= R1; r++) if (rowH[r]) h += rhHtml(r);
    rowhdrInner.innerHTML = h;
    // frozen columns / rows: their headers stay in place
    h = '';
    for (let c = 0; c < fc; c++) if (colW[c]) h += chHtml(c);
    colhdrFrz.innerHTML = h;
    h = '';
    for (let r = 0; r < fr; r++) if (rowH[r]) h += rhHtml(r);
    rowhdrFrz.innerHTML = h;
  }

  function selBounds() {
    let r0 = Math.min(anchor.r, focus.r), r1 = Math.max(anchor.r, focus.r);
    let c0 = Math.min(anchor.c, focus.c), c1 = Math.max(anchor.c, focus.c);
    if (merges.length && (r1 - r0) * (c1 - c0) < 1e6) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const m of merges) {
          if (m[2] < r0 || m[0] > r1 || m[3] < c0 || m[1] > c1) continue;
          if (m[0] < r0) { r0 = m[0]; changed = true; }
          if (m[2] > r1) { r1 = m[2]; changed = true; }
          if (m[1] < c0) { c0 = m[1]; changed = true; }
          if (m[3] > c1) { c1 = m[3]; changed = true; }
        }
      }
    }
    return { r0, c0, r1, c1 };
  }

  function place(el, rr, inset) {
    el.style.left = (rr.x - inset) + 'px';
    el.style.top = (rr.y - inset) + 'px';
    el.style.width = (rr.w + inset * 2 - 1) + 'px';
    el.style.height = (rr.h + inset * 2 - 1) + 'px';
  }

  function drawSelection() {
    if (!info) return;
    const s = selBounds();
    const ar = cellRect(act);
    const sr = rangeRect(s.r0, s.c0, s.r1, s.c1);
    const single = sr.x === ar.x && sr.y === ar.y && sr.w === ar.w && sr.h === ar.h;
    selrect.style.display = single ? 'none' : 'block';
    if (!single) place(selrect, sr, 0);
    place(activerect, ar, 1);
    if (copyRange && copyRange.si === si) {
      copyrect.hidden = false;
      place(copyrect, rangeRect(copyRange.r0, copyRange.c0, copyRange.r1, copyRange.c1), 1);
    } else copyrect.hidden = true;
    if (!editing) {
      const er = shownRect(ar, act);
      editor.style.left = er.x + 'px';
      editor.style.top = er.y + 'px';
    }
    // fill handle: bottom-right corner of the selection
    const showHandle = !editing && selMode !== 'all' && !(drag && drag.kind === 'fill');
    fillhandle.hidden = !showHandle;
    if (showHandle) {
      fillhandle.style.left = (sr.x + sr.w - 4) + 'px';
      fillhandle.style.top = (sr.y + sr.h - 4) + 'px';
    }
    syncFrozenDeco();
  }

  // ------------------------------------------------------------ fill handle

  const fillhandle = $('fillhandle');
  const fillrect = $('fillrect');

  function startFillDrag(e) {
    if (e.button !== 0 || editing) return;
    e.preventDefault();
    e.stopPropagation();
    hideQuick();
    hideTip();
    editor.focus();
    drag = { kind: 'fill', src: selBounds(), dir: null, count: 0 };
  }
  fillhandle.addEventListener('mousedown', startFillDrag);
  fillhandle.addEventListener('dblclick', async e => {
    e.preventDefault();
    e.stopPropagation();
    if (editing || !info) return;
    const src = selBounds();
    const res = await api.invoke('range:fillDown', si, src);
    if (!res) return;
    select(res.r0, res.c0, res.r1, res.c1);
    afterChange();
    onSelChange(false);
  });

  /** Direction and count from the pointer: the axis on which it is farther outside the source wins. */
  function fillPreview(p) {
    const s = drag.src;
    const down = p.r - s.r1, up = s.r0 - p.r, right = p.c - s.c1, left = s.c0 - p.c;
    const v = Math.max(down, up), h = Math.max(right, left);
    let dir = null, count = 0;
    if (v > 0 && v >= h) { dir = down > 0 ? 'down' : 'up'; count = v; }
    else if (h > 0) { dir = right > 0 ? 'right' : 'left'; count = h; }
    drag.dir = dir;
    drag.count = count;
    if (!dir) { fillrect.hidden = true; return; }
    let r0 = s.r0, c0 = s.c0, r1 = s.r1, c1 = s.c1;
    if (dir === 'down') r1 += count; else if (dir === 'up') r0 = Math.max(0, r0 - count);
    else if (dir === 'right') c1 += count; else c0 = Math.max(0, c0 - count);
    fillrect.hidden = false;
    place(fillrect, rangeRect(r0, c0, r1, c1), 1);
    syncFrozenDeco();
  }

  async function finishFill(d) {
    fillrect.hidden = true;
    drawSelection();
    if (!d.dir || !d.count) { scheduleQuick(); return; }
    const res = await api.invoke('range:fill', si, d.src, d.dir, d.count);
    if (res) {
      while (res.r1 >= rowsTotal) { rowsTotal = Math.min(MAX_ROWS, rowsTotal + 500); buildGeometry(); }
      select(res.r0, res.c0, res.r1, res.c1);
      afterChange();
      onSelChange(false);
    }
    scheduleQuick();
  }

  // ------------------------------------------------------------ status bar: sum / average / count

  const statusEl = $('status');
  let statsTimer = 0;
  let statsTok = 0;
  let stats = null;
  function scheduleStats() {
    clearTimeout(statsTimer);
    statsTimer = setTimeout(updateStats, 120);
  }
  async function updateStats() {
    if (!info) return;
    const s = selBounds();
    const tok = ++statsTok;
    if (s.r0 === s.r1 && s.c0 === s.c1 || (mergeAt.get(K(s.r0, s.c0)) && cellRect(act).w === rangeRect(s.r0, s.c0, s.r1, s.c1).w && cellRect(act).h === rangeRect(s.r0, s.c0, s.r1, s.c1).h)) {
      stats = null;
      renderStats();
      return;
    }
    let res = null;
    try { res = await api.invoke('range:stats', si, s, act.r, act.c); } catch (e) { /* ignore */ }
    if (tok !== statsTok) return;
    stats = res;
    renderStats();
  }
  function renderStats() {
    const st = stats;
    if (!st || st.count < 2) { statusEl.innerHTML = ''; statusEl.dataset.sum = ''; return; }
    const item = (k, label, text, raw) => `<button class="st" data-k="${k}" data-raw="${esc(raw)}" data-tip="status.copy" tabindex="-1">` +
      `<span class="st-label">${esc(label)}:</span> <span class="st-val">${esc(text)}</span></button>`;
    let h = '';
    if (st.numCount) h += item('average', t('status.average'), st.averageText, String(st.average));
    h += item('count', t('status.count'), st.countText, String(st.count));
    if (st.numCount) h += item('sum', t('status.sum'), st.sumText, String(st.sum));
    statusEl.innerHTML = h;
    statusEl.dataset.sum = st.numCount ? String(st.sum) : '';
  }
  statusEl.addEventListener('mousedown', e => e.preventDefault());
  statusEl.addEventListener('click', async e => {
    const b = e.target.closest('.st');
    if (!b) return;
    await api.invoke('clipboard:write', b.dataset.raw);
    b.dataset.tip = 'status.copied';
    showTip(b);
    setTimeout(() => { if (b.isConnected) { b.dataset.tip = 'status.copy'; if (tip.el === b) hideTip(); } }, 1200);
  });

  // ------------------------------------------------------------ selection

  function ensureVisible(p) {
    const st = scroller.scrollTop, sl = scroller.scrollLeft;
    const vh = scroller.clientHeight, vw = scroller.clientWidth;
    const rr = cellRect(p);
    const { FW, FH } = frozenSize();
    // cells of frozen rows / columns are always in view on that axis; the others must clear the frozen pane
    if (p.r >= fr) {
      if (rr.y - FH < st) scroller.scrollTop = Math.max(0, rr.y - FH);
      else if (rr.y + rr.h > st + vh) scroller.scrollTop = Math.min(rr.y - FH, rr.y + rr.h - vh);
    }
    if (p.c >= fc) {
      if (rr.x - FW < sl) scroller.scrollLeft = Math.max(0, rr.x - FW);
      else if (rr.x + rr.w > sl + vw) scroller.scrollLeft = Math.min(rr.x - FW, rr.x + rr.w - vw);
    }
  }

  function updateNameBox() {
    if (document.activeElement === namebox) return;
    const s = selBounds();
    const a = colName(act.c) + (act.r + 1);
    if (s.r0 === s.r1 && s.c0 === s.c1) namebox.value = a;
    else {
      const m = mergeAt.get(K(act.r, act.c));
      if (m && m[0] === s.r0 && m[1] === s.c0 && m[2] === s.r1 && m[3] === s.c1) namebox.value = a;
      else namebox.value = `${colName(s.c0)}${s.r0 + 1}:${colName(s.c1)}${s.r1 + 1}`;
    }
  }

  function refreshMeta() {
    const tok = ++metaTok;
    const sheet = si;
    api.invoke('cell:meta', sheet, act.r, act.c).then(m => {
      if (tok !== metaTok || !m) return;
      meta = m;
      if (!editing) { formula.value = m.input; updateFormulaUI(); }
      updateOptionState();
    }).catch(e => console.warn(e));
    scheduleStats();
  }

  function onSelChange(scroll = true) {
    // the quick bar hides and re-ranks its commands; it comes back once the selection settles
    quick.stale = true;
    quick.escHidden = false;
    hideQuick();
    if (!drag) scheduleQuick();
    if (scroll) ensureVisible(focus);
    headersDirty = true;
    updateNameBox();
    scheduleRender();
    refreshMeta();
  }

  function select(r0, c0, r1, c1, mode = 'cells') {
    anchor = { r: r0, c: c0 };
    focus = { r: r1 !== undefined ? r1 : r0, c: c1 !== undefined ? c1 : c0 };
    act = masterOf({ r: r0, c: c0 });
    selMode = mode;
  }

  function stepFrom(p, dr, dc, jump) {
    let r = p.r, c = p.c;
    const m = mergeAt.get(K(r, c));
    if (m && !jump) {
      if (dr > 0) r = m[2];
      if (dr < 0) r = m[0];
      if (dc > 0) c = m[3];
      if (dc < 0) c = m[1];
    }
    if (jump) {
      const lastR = Math.max(0, info.rowCount - 1), lastC = Math.max(0, info.colCount - 1);
      if (dr > 0) r = r < lastR ? lastR : rowsTotal - 1;
      if (dr < 0) r = 0;
      if (dc > 0) c = c < lastC ? lastC : colsTotal - 1;
      if (dc < 0) c = 0;
    } else {
      r += dr;
      c += dc;
      while (dr && r > 0 && r < rowsTotal - 1 && rowH[r] === 0) r += Math.sign(dr);
      while (dc && c > 0 && c < colsTotal - 1 && colW[c] === 0) c += Math.sign(dc);
    }
    return { r: Math.max(0, Math.min(rowsTotal - 1, r)), c: Math.max(0, Math.min(colsTotal - 1, c)) };
  }

  function move(dr, dc, extend = false, jump = false) {
    if (extend) {
      focus = stepFrom(focus, dr, dc, jump);
      onSelChange();
      return;
    }
    act = masterOf(stepFrom(act, dr, dc, jump));
    anchor = { ...act };
    focus = { ...act };
    selMode = 'cells';
    onSelChange();
  }

  // ------------------------------------------------------------ editing

  function applyEditorFont() {
    const cell = getCell(act.r, act.c);
    const st = (cell && styles[cell[4]]) || {};
    for (const el of [editor, edhl]) {
      el.style.fontWeight = st.b ? '700' : '';
      el.style.fontStyle = st.i ? 'italic' : '';
      el.style.fontSize = st.fs ? (st.fs * FONT_SCALE * Z).toFixed(1) + 'px' : '';
      el.style.fontFamily = st.ff ? `'${st.ff.replace(/['"<>\;]/g, '')}', var(--cell-font)` : '';
    }
    editor.style.color = st.fc || '';
    editor.style.background = st.bg || '';
    edhl.style.background = st.bg || '';
    edhl.style.color = st.fc || '';
  }

  /** The in-cell editor is shown only on the sheet being edited (pointing at another sheet parks it). */
  function editorHere() { return editing && editing.si === si && editing.mode !== 'bar'; }

  /** The editor sits on its cell as shown (a frozen cell stays put while the sheet scrolls). */
  function placeEditor() {
    const p = { r: editing ? editing.r : act.r, c: editing ? editing.c : act.c };
    const rr = shownRect(cellRect(p), p);
    editor.style.left = rr.x + 'px';
    editor.style.top = rr.y + 'px';
    edhl.style.left = editor.style.left;
    edhl.style.top = editor.style.top;
  }

  function showEditor() {
    const p = { r: editing ? editing.r : act.r, c: editing ? editing.c : act.c };
    const rr = shownRect(cellRect(p), p);
    editor.classList.add('editing');
    editor.classList.toggle('away', !!editing && editing.si !== si);
    editor.dataset.minw = rr.w;
    editor.dataset.minh = rr.h;
    editor.style.left = rr.x + 'px';
    editor.style.top = rr.y + 'px';
    applyEditorFont();
    autosize();
    updateFormulaUI();
  }

  function autosize() {
    if (!editing) return;
    const minW = +editor.dataset.minw || 64, minH = +editor.dataset.minh || 20;
    editor.style.width = minW + 'px';
    editor.style.height = minH + 'px';
    const maxW = Math.max(minW, scroller.scrollLeft + scroller.clientWidth - parseFloat(editor.style.left) - 4);
    editor.style.width = Math.min(maxW, Math.max(minW, editor.scrollWidth + 6)) + 'px';
    editor.style.height = Math.max(minH, editor.scrollHeight) + 'px';
    for (const k of ['left', 'top', 'width', 'height']) edhl.style[k] = editor.style[k];
  }

  function hideEditor() {
    editor.classList.remove('editing', 'away', 'fx');
    editor.value = '';
    editor.style.width = '2px';
    editor.style.height = '2px';
    editor.style.background = '';
    pt = null;
    updateFormulaUI();
    drawSelection();
  }

  async function beginEdit(mode, fromTyping) {
    if (editing) return;
    const r = act.r, c = act.c;
    editing = { si, r, c, mode, original: null };
    pt = null;
    hideQuick();
    if (!fromTyping) {
      const m = await api.invoke('cell:meta', si, r, c);
      if (!editing || editing.r !== r || editing.c !== c) return;
      editing.original = m.input;
      editor.value = m.input;
    }
    showEditor();
    formula.value = editor.value;
    editor.focus();
    const n = editor.value.length;
    editor.setSelectionRange(n, n);
    updateFormulaUI();
  }

  /** Opens the editor on (r, c) with `text`, the range [s0, s1) selected and pointable (AutoSum). */
  async function beginEditWith(r, c, text, s0, s1) {
    if (editing) await commitEdit();
    select(r, c);
    onSelChange();
    const m = await api.invoke('cell:meta', si, r, c);
    editing = { si, r, c, mode: 'edit', original: m ? m.input : '' };
    hideQuick();
    editor.value = text;
    formula.value = text;
    showEditor();
    editor.focus();
    editor.setSelectionRange(s0, s1);
    const ref = FX.refAt(text, s1);
    pt = { start: s0, end: s1, anchor: ref ? { r: ref.r0, c: ref.c0 } : { r, c }, focus: ref ? { r: ref.r1, c: ref.c1 } : { r, c }, sheet: si };
    updateFormulaUI();
  }

  async function commitEdit(dr = 0, dc = 0) {
    if (!editing) return;
    const ed = editing;
    const value = editor.value;
    editing = null;
    hideEditor();
    if (document.activeElement !== editor) editor.focus();
    if (si !== ed.si) await switchSheet(ed.si); // a formula pointed at another sheet: back to its own
    if (dr || dc) move(dr, dc);
    scheduleQuick();
    if (value !== ed.original) {
      const res = await api.invoke('cell:set', ed.si, ed.r, ed.c, value);
      if (res !== null) {
        afterChange();
        // a wrapped (or multi-line) cell may need a taller row (only rows whose height was not set by hand)
        if (si === ed.si) autoRowHeights(ed.r, ed.r);
      }
    } else refreshMeta();
  }

  async function cancelEdit() {
    const ed = editing;
    editing = null;
    hideEditor();
    formula.value = meta ? meta.input : '';
    editor.focus();
    if (ed && si !== ed.si) await switchSheet(ed.si);
    scheduleQuick();
  }

  function afterChange() {
    gen++;
    scheduleRender(true);
    refreshMeta();
    scheduleStats();
  }

  function inTextField() {
    const a = document.activeElement;
    if (editing) return true;
    return !!a && (a === formula || a === namebox || a.id === 'fontsize' || a.classList.contains('tabedit') ||
      !!(a.closest && a.closest('#findpanel, #filterpop, #dlgback')));
  }

  const ARROWS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

  // ------------------------------------------------------------ formula entry: point mode, coloured
  // references, function autocomplete, argument hint. editor.value is the text (the formula bar mirrors it).

  const edhl = $('edhl');
  const fhl = $('fhl');
  const refrects = $('refrects');
  const aclist = $('aclist');
  const arghint = $('arghint');
  const REF_COLORS = 7;
  let pt = null;          // pointing session: {start, end, anchor, focus, sheet} = the reference text being pointed
  let ac = null;          // autocomplete: {start, prefix, names, index}
  let acDismissed = null; // text for which Escape closed the list
  let fnNames = [];
  api.invoke('formula:functions').then(n => { fnNames = n || []; }).catch(() => {});

  const textInput = () => (document.activeElement === formula ? formula : editor);
  const isFormulaEdit = () => !!editing && FX.isFormula(editor.value);

  /** Sets the edit text in both inputs and puts the caret/selection in the active one. */
  function setEditText(text, s0, s1 = s0) {
    editor.value = text;
    formula.value = text;
    const el = textInput();
    el.setSelectionRange(s0, s1);
    if (editorHere()) autosize();
    updateFormulaUI();
  }

  /** Can a click / arrow key insert a reference now? */
  function pointable() {
    if (!isFormulaEdit()) return false;
    const el = textInput();
    const text = editor.value;
    if (pt && el.selectionEnd === pt.end && pt.end <= text.length) return true;
    pt = null;
    return el.selectionStart === el.selectionEnd && FX.canPointAt(text, el.selectionStart);
  }

  /** Inserts (or, while pointing, replaces) the reference to a range of the sheet on screen. */
  function pointTo(a, f) {
    const el = textInput();
    const text = editor.value;
    const sheetName = si !== editing.si ? sheets[si] : null;
    const ref = FX.refText(sheetName, a.r, a.c, f.r, f.c);
    const start = pt ? pt.start : el.selectionStart;
    const end = pt ? pt.end : el.selectionEnd;
    const ins = FX.insertRef(text, start, end, ref);
    pt = { start: ins.start, end: ins.end, anchor: a, focus: f, sheet: si };
    setEditText(ins.text, ins.end);
  }

  function escHtml(s) { return esc(s); }

  /** Coloured reference tokens (backdrops of the cell editor and the formula bar) and outlines on the grid. */
  function updateFormulaUI() {
    const on = isFormulaEdit();
    const text = on ? editor.value : '';
    const refs = on ? FX.highlightRefs(text, REF_COLORS) : [];
    let html = '';
    let last = 0;
    for (const r of refs) {
      html += escHtml(text.slice(last, r.start)) + `<span class="rc rc${r.color}">${escHtml(text.slice(r.start, r.end))}</span>`;
      last = r.end;
    }
    html += escHtml(text.slice(last)) + ' ';
    editor.classList.toggle('fx', on);
    formula.classList.toggle('fx', on);
    edhl.hidden = !on || !editorHere();
    fhl.hidden = !on;
    if (on) { edhl.innerHTML = html; fhl.innerHTML = html; fhl.scrollLeft = formula.scrollLeft; }
    // outlines for the references on the sheet on screen
    let rects = '';
    if (on && info) {
      const here = sheets[si].toLowerCase();
      for (const r of refs) {
        const same = r.sheet ? r.sheet.toLowerCase() === here : si === editing.si;
        if (!same) continue;
        const r0 = r.r0 == null ? 0 : Math.min(r.r0, r.r1), r1 = r.r0 == null ? rowsTotal - 1 : Math.max(r.r0, r.r1);
        const c0 = r.c0 == null ? 0 : Math.min(r.c0, r.c1), c1 = r.c0 == null ? colsTotal - 1 : Math.max(r.c0, r.c1);
        if (r0 >= rowsTotal || c0 >= colsTotal) continue;
        const rr = rangeRect(r0, c0, r1, c1);
        rects += `<div class="refrect rc${r.color}" style="left:${rr.x - 1}px;top:${rr.y - 1}px;width:${rr.w + 1}px;height:${rr.h + 1}px"></div>`;
      }
    }
    refrects.innerHTML = rects;
    syncFrozenDeco();
    updateAutocomplete();
  }

  function editAnchorRect() {
    if (editorHere() && editor.classList.contains('editing')) return editor.getBoundingClientRect();
    return formula.getBoundingClientRect();
  }

  function updateAutocomplete() {
    const el = textInput();
    if (!isFormulaEdit() || el.selectionStart !== el.selectionEnd) { hideAc(); hideArgHint(); return; }
    const text = editor.value;
    const pos = el.selectionStart;
    const fp = FX.funcPrefixAt(text, pos);
    const names = fp && acDismissed !== text ? FX.matchFunctions(fp.prefix, fnNames, 8) : [];
    if (names.length) {
      const keep = ac && ac.names[ac.index];
      ac = { start: fp.start, prefix: fp.prefix, names, index: Math.max(0, names.indexOf(keep)) };
      aclist.innerHTML = names.map((n, i) => {
        const desc = FX.COMMON.includes(n) ? t('fn.' + n) : '';
        return `<div class="ac-item${i === ac.index ? ' active' : ''}" role="option" data-i="${i}"><b>${esc(n)}</b>${desc ? `<span>${esc(desc)}</span>` : ''}</div>`;
      }).join('');
      aclist.hidden = false;
      placeBelow(aclist, editAnchorRect(), el === formula ? caretX(formula, fp.start) : null);
      hideArgHint();
      return;
    }
    hideAc();
    const call = FX.callAt(text, pos);
    if (call && FX.COMMON.includes(call.name)) {
      const args = t('fn.' + call.name + '.args');
      const parts = args === '–' ? [] : args.split(', ');
      let bi = Math.min(call.arg, parts.length - 1);
      if (parts[bi] === '…' && bi > 0) bi--;
      arghint.innerHTML = `<span class="fn">${esc(call.name)}</span>(${parts.map((a, i) => (i === bi ? `<b>${esc(a)}</b>` : esc(a))).join(', ')})`;
      arghint.hidden = false;
      placeBelow(arghint, editAnchorRect(), el === formula ? caretX(formula, call.start) : null);
    } else hideArgHint();
  }

  // approximate caret x inside the formula bar (monospace-free: measure the text before it)
  const caretCtx = document.createElement('canvas').getContext('2d');
  function caretX(input, index) {
    const cs = getComputedStyle(input);
    caretCtx.font = `${cs.fontSize} ${cs.fontFamily}`;
    const r = input.getBoundingClientRect();
    return r.left + parseFloat(cs.paddingLeft) + caretCtx.measureText(input.value.slice(0, index)).width - input.scrollLeft;
  }

  function placeBelow(el, r, x) {
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = x != null ? x : r.left;
    left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
    let top = r.bottom + 3;
    if (top + h > window.innerHeight - 4) top = Math.max(4, r.top - 3 - h);
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  function hideAc() { ac = null; aclist.hidden = true; }
  function hideArgHint() { arghint.hidden = true; }

  function acceptAc(i = ac ? ac.index : -1) {
    if (!ac || i < 0) return false;
    const name = ac.names[i];
    const start = ac.start;
    const el = textInput();
    const text = editor.value;
    const pos = el.selectionStart;
    const next = text.slice(0, start) + name + '(' + text.slice(pos);
    hideAc();
    pt = null;
    setEditText(next, start + name.length + 1);
    return true;
  }

  /** Keys shared by the cell editor and the formula bar while editing; returns true when handled. */
  function formulaKey(e) {
    const k = e.key;
    if (ac && !aclist.hidden) {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        ac.index = (ac.index + (k === 'ArrowDown' ? 1 : -1) + ac.names.length) % ac.names.length;
        [...aclist.children].forEach((el, i) => el.classList.toggle('active', i === ac.index));
        e.preventDefault();
        return true;
      }
      if ((k === 'Tab' || k === 'Enter') && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); acceptAc(); return true; }
      if (k === 'Escape') { e.preventDefault(); acDismissed = editor.value; hideAc(); updateFormulaUI(); return true; }
    }
    // point mode with the arrow keys (cell editor only; the formula bar keeps normal caret movement)
    if (ARROWS[k] && textInput() === editor && !cmdKey(e) && !e.altKey && pointable()) {
      e.preventDefault();
      const [dr, dc] = ARROWS[k];
      const from = pt && pt.sheet === si ? pt.focus : { r: editing.r, c: editing.c };
      const nf = stepFrom(from, dr, dc, false);
      const na = e.shiftKey && pt && pt.sheet === si ? pt.anchor : nf;
      pointTo(na, nf);
      ensureVisible(nf);
      return true;
    }
    return false;
  }

  aclist.addEventListener('mousedown', e => {
    e.preventDefault();
    const item = e.target.closest('.ac-item');
    if (item) acceptAc(+item.dataset.i);
  });

  // caret moves (clicks, keys) update the autocomplete / hint; a moved caret ends a pointing session
  document.addEventListener('selectionchange', () => { if (editing) requestAnimationFrame(updateAutocomplete); });
  formula.addEventListener('scroll', () => { fhl.scrollLeft = formula.scrollLeft; });

  editor.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    const k = e.key;
    if (editing) {
      if (formulaKey(e)) return;
      if (k === 'Enter' && (e.altKey || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        editor.setRangeText('\n', editor.selectionStart, editor.selectionEnd, 'end');
        formula.value = editor.value;
        autosize();
      } else if (k === 'Enter') { e.preventDefault(); commitEdit(e.shiftKey ? -1 : 1, 0); }
      else if (k === 'Tab') { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1); }
      else if (k === 'Escape') { e.preventDefault(); cancelEdit(); }
      else if (editing.mode === 'enter' && ARROWS[k]) { e.preventDefault(); commitEdit(...ARROWS[k]); }
      return;
    }
    const cmd = e.metaKey || e.ctrlKey;
    if (ARROWS[k]) { e.preventDefault(); move(...ARROWS[k], e.shiftKey, cmd); return; }
    switch (k) {
      case 'Tab': e.preventDefault(); move(0, e.shiftKey ? -1 : 1); break;
      case 'Enter': e.preventDefault(); move(e.shiftKey ? -1 : 1, 0); break;
      case 'F2': e.preventDefault(); beginEdit('edit', false); break;
      case 'Backspace':
      case 'Delete': e.preventDefault(); command('clear'); break;
      case 'Escape':
        if (copyRange) { copyRange = null; drawSelection(); }
        dismissQuick(); // until the selection changes
        break;
      case 'PageDown':
      case 'PageUp': {
        e.preventDefault();
        const rows = Math.max(1, Math.floor(scroller.clientHeight / ((info.defaultRowHeight || 20) * Z)) - 1);
        move(k === 'PageDown' ? rows : -rows, 0, e.shiftKey);
        break;
      }
      case 'Home': e.preventDefault(); if (cmd) select(0, 0); else select(act.r, 0); onSelChange(); break;
      default: break;
    }
  });

  editor.addEventListener('input', () => {
    if (!editing) {
      const v = editor.value;
      beginEdit('enter', true);
      editor.value = v;
    }
    pt = null;
    acDismissed = null;
    formula.value = editor.value;
    autosize();
    updateFormulaUI();
  });

  async function clearSelection() {
    const s = selBounds();
    const res = await api.invoke('range:clear', si, s);
    if (res !== null) afterChange();
  }

  // ------------------------------------------------------------ formula bar & name box

  formula.addEventListener('focus', () => {
    hideQuick();
    if (!editing) {
      editing = { si, r: act.r, c: act.c, mode: 'bar', original: meta ? meta.input : '' };
      formula.value = editing.original;
      editor.value = editing.original;
    } else if (editing.mode !== 'bar') editing.mode = 'edit';
    updateFormulaUI();
  });
  formula.addEventListener('input', () => {
    if (!editing) return;
    editor.value = formula.value;
    pt = null;
    acDismissed = null;
    if (editing.si === si) {
      if (editing.mode === 'bar') editing.mode = 'edit';
      if (!editor.classList.contains('editing')) showEditor();
      autosize();
    }
    updateFormulaUI();
  });
  formula.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (editing && formulaKey(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); editor.value = formula.value; commitEdit(e.shiftKey ? -1 : 1, 0); }
    else if (e.key === 'Tab') { e.preventDefault(); editor.value = formula.value; commitEdit(0, e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
  });

  namebox.addEventListener('focus', () => { hideQuick(); namebox.select(); });
  namebox.addEventListener('blur', () => scheduleQuick());
  namebox.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); namebox.blur(); updateNameBox(); editor.focus(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const parts = namebox.value.trim().split(':');
    const a = parseRef(parts[0]);
    const b = parts[1] ? parseRef(parts[1]) : a;
    if (!a || !b || parts.length > 2) { api.invoke('alert', t('error.invalidReference', { ref: namebox.value })); return; }
    if (editing) commitEdit();
    while (Math.max(a.r, b.r) >= rowsTotal) { rowsTotal = Math.min(MAX_ROWS, rowsTotal + Math.max(500, Math.max(a.r, b.r) - rowsTotal + 100)); buildGeometry(); }
    while (Math.max(a.c, b.c) >= colsTotal) { colsTotal = Math.min(MAXC, Math.max(a.c, b.c) + 26); buildGeometry(); }
    select(Math.min(a.r, b.r), Math.min(a.c, b.c), Math.max(a.r, b.r), Math.max(a.c, b.c));
    editor.focus();
    ensureVisible(act);
    onSelChange(false);
  });

  // ------------------------------------------------------------ mouse: cells

  function cellFromPoint(clientX, clientY) {
    const rect = scroller.getBoundingClientRect();
    const { FW, FH } = frozenSize();
    const vx = clientX - rect.left, vy = clientY - rect.top;
    // over a frozen pane the sheet does not scroll
    const x = Math.max(0, fc && vx < FW ? vx : vx + scroller.scrollLeft);
    const y = Math.max(0, fr && vy < FH ? vy : vy + scroller.scrollTop);
    return { r: indexAt(rowY, rowsTotal, y), c: indexAt(colX, colsTotal, x) };
  }

  scroller.addEventListener('mousedown', e => {
    const rect = scroller.getBoundingClientRect();
    if (e.clientX - rect.left >= scroller.clientWidth || e.clientY - rect.top >= scroller.clientHeight) return; // scrollbar
    if (e.target === editor && editing) return;
    if (e.button !== 0) return;
    if (e.target === fillhandle) return; // its own handler
    const fb = e.target.closest && e.target.closest('.fbtn');
    if (fb) { e.preventDefault(); e.stopPropagation(); if (editing) commitEdit(); toggleFilterPop(+fb.dataset.fcol); return; }
    // the fill handle's copy in a frozen pane
    if (e.target.classList && e.target.classList.contains('fillhandle')) { startFillDrag(e); return; }
    e.preventDefault();
    const p = cellFromPoint(e.clientX, e.clientY);
    // formula entry: clicking / dragging inserts the reference instead of moving the selection
    if (editing && pointable()) {
      const a = e.shiftKey && pt && pt.sheet === si ? pt.anchor : p;
      pointTo(a, p);
      drag = { kind: 'point', anchor: a };
      return;
    }
    if (editing) commitEdit();
    if (e.shiftKey) focus = p;
    else { act = masterOf(p); anchor = p; focus = p; }
    selMode = 'cells';
    drag = { kind: 'cells' };
    hideQuick();
    editor.focus();
    onSelChange(false);
  });

  scroller.addEventListener('dblclick', e => {
    if (e.target === editor || e.target === fillhandle || editing) return;
    beginEdit('edit', false);
  });

  scroller.addEventListener('scroll', () => {
    colhdrInner.style.transform = `translateX(${-scroller.scrollLeft}px)`;
    rowhdrInner.style.transform = `translateY(${-scroller.scrollTop}px)`;
    placeFrozen();
    if (editing && editorHere() && (editing.r < fr || editing.c < fc)) placeEditor();
    if (editing) autosize();
    scheduleRender();
    // the quick bar hides while scrolling and comes back (repositioned) when scrolling stops
    if (quick.visible || quick.scrolling || quick.timer) {
      hideQuick();
      quick.scrolling = true;
      clearTimeout(quick.scrollTimer);
      quick.scrollTimer = setTimeout(() => { quick.scrolling = false; scheduleQuick(); }, QUICK_DELAY);
    }
  }, { passive: true });

  function autoScroll(e) {
    const rect = scroller.getBoundingClientRect();
    if (drag.kind !== 'rows') {
      if (e.clientX > rect.right) scroller.scrollLeft += Math.min(60, e.clientX - rect.right);
      else if (e.clientX < rect.left) scroller.scrollLeft -= Math.min(60, rect.left - e.clientX);
    }
    if (drag.kind !== 'cols') {
      if (e.clientY > rect.bottom) scroller.scrollTop += Math.min(60, e.clientY - rect.bottom);
      else if (e.clientY < rect.top) scroller.scrollTop -= Math.min(60, rect.top - e.clientY);
    }
  }

  window.addEventListener('mousemove', e => {
    if (!drag) {
      if (e.target.closest && e.target.closest('#colhdr')) colhdr.classList.toggle('resize', resizeColAt(e.clientX) >= 0);
      return;
    }
    if (drag.kind === 'resize') {
      const w = Math.max(2, Math.round(drag.startW + e.clientX - drag.startX));
      drag.w = w;
      colW[drag.col] = w;
      for (let i = drag.col; i < colsTotal; i++) colX[i + 1] = colX[i] + colW[i];
      spacer.style.width = colX[colsTotal] + 'px';
      if (drag.col < fc) layoutFrozen();
      scheduleRender(true);
      return;
    }
    autoScroll(e);
    const p = cellFromPoint(e.clientX, e.clientY);
    if (drag.kind === 'point') {
      if (!editing) { drag = null; return; }
      if (!pt || pt.focus.r !== p.r || pt.focus.c !== p.c) pointTo(drag.anchor, p);
      return;
    }
    if (drag.kind === 'fill') { fillPreview(p); return; }
    let nf;
    if (drag.kind === 'cols') nf = { r: rowsTotal - 1, c: p.c };
    else if (drag.kind === 'rows') nf = { r: p.r, c: colsTotal - 1 };
    else nf = p;
    if (nf.r !== focus.r || nf.c !== focus.c) { focus = nf; onSelChange(false); }
  });

  window.addEventListener('mouseup', () => {
    if (drag && drag.kind === 'resize' && drag.w !== undefined) {
      const px = Math.max(1, Math.round(drag.w / Z)); // the sheet's own px (the grid shows them zoomed)
      info.colWidths[drag.col] = px;
      api.invoke('col:width', si, drag.col, px).then(() => autoRowHeights(0, Math.min(info.rowCount, 2000) - 1));
    }
    if (drag && drag.kind === 'fill') { const d = drag; drag = null; finishFill(d); return; }
    const wasSelecting = drag && drag.kind !== 'resize' && drag.kind !== 'point';
    drag = null;
    if (wasSelecting) scheduleQuick(); // the selection has settled
  });

  // ------------------------------------------------------------ mouse: headers

  function resizeColAt(clientX) {
    const vx = clientX - colhdr.getBoundingClientRect().left;
    const x = fc && vx < frozenSize().FW ? vx : vx + scroller.scrollLeft;
    const c = indexAt(colX, colsTotal, x);
    if (colX[c + 1] - x <= 4) return c;
    if (x - colX[c] <= 3 && c > 0) {
      let k = c - 1;
      while (k > 0 && colW[k] === 0) k--;
      return k;
    }
    return -1;
  }

  colhdr.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (editing) commitEdit();
    editor.focus();
    const rc = resizeColAt(e.clientX);
    if (rc >= 0) { drag = { kind: 'resize', col: rc, startX: e.clientX, startW: colW[rc] }; return; }
    const c = cellFromPoint(e.clientX, 0).c;
    if (e.shiftKey && selMode === 'cols') focus = { r: rowsTotal - 1, c };
    else { anchor = { r: 0, c }; focus = { r: rowsTotal - 1, c }; act = { r: indexAt(rowY, rowsTotal, scroller.scrollTop), c }; act = masterOf(act); }
    selMode = 'cols';
    drag = { kind: 'cols' };
    onSelChange(false);
  });

  // double-click on a column's resize edge: auto-fit it (or every selected column if it is part of a
  // multi-column header selection)
  colhdr.addEventListener('dblclick', e => {
    const rc = resizeColAt(e.clientX);
    if (rc < 0) return;
    e.preventDefault();
    const s = selBounds();
    noteUse('autofitSelected');
    if ((selMode === 'cols' || selMode === 'all') && rc >= s.c0 && rc <= s.c1 && s.c1 > s.c0) autoFitRange(s.c0, s.c1);
    else autoFit(rc, rc);
  });

  rowhdr.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (editing) commitEdit();
    editor.focus();
    const r = cellFromPoint(0, e.clientY).r;
    if (e.shiftKey && selMode === 'rows') focus = { r, c: colsTotal - 1 };
    else { anchor = { r, c: 0 }; focus = { r, c: colsTotal - 1 }; act = masterOf({ r, c: indexAt(colX, colsTotal, scroller.scrollLeft) }); }
    selMode = 'rows';
    drag = { kind: 'rows' };
    onSelChange(false);
  });

  async function structOp(op, at, n) {
    if (editing) await commitEdit();
    const res = await api.invoke('struct', si, op, at, n);
    if (res) await reloadSheet();
  }

  colhdr.addEventListener('contextmenu', async e => {
    e.preventDefault();
    const c = cellFromPoint(e.clientX, 0).c;
    let s = selBounds();
    if (!(selMode === 'cols' && c >= s.c0 && c <= s.c1)) {
      anchor = { r: 0, c }; focus = { r: rowsTotal - 1, c }; act = masterOf({ r: indexAt(rowY, rowsTotal, scroller.scrollTop), c });
      selMode = 'cols';
      onSelChange(false);
      s = selBounds();
    }
    const n = s.c1 - s.c0 + 1;
    const many = n > 1;
    const id = await popup([
      { id: 'insL', label: many ? t('ctx.insertColumnsLeft', { n }) : t('ctx.insertColumnLeft') },
      { id: 'insR', label: many ? t('ctx.insertColumnsRight', { n }) : t('ctx.insertColumnRight') },
      { type: 'separator' },
      { id: 'del', label: many ? t('ctx.deleteColumns', { n }) : t('ctx.deleteColumn') },
      { type: 'separator' },
      { id: 'fit', label: many ? t('ctx.autofitColumns') : t('ctx.autofitColumn') },
      { type: 'separator' },
      { id: 'hide', label: many ? t('ctx.hideColumns') : t('ctx.hideColumn') },
      { id: 'unhide', label: t('ctx.unhideColumns') },
    ]);
    if (id === 'hide') { command('hideColumn'); return; }
    if (id === 'unhide') { command('unhideColumns'); return; }
    if (id === 'insL' || id === 'insR') noteUse('insertColumn');
    else if (id === 'del') noteUse('deleteColumn');
    else if (id === 'fit') noteUse('autofitSelected');
    if (id === 'insL') structOp('insertColumns', s.c0, n);
    else if (id === 'insR') structOp('insertColumns', s.c1 + 1, n);
    else if (id === 'del') structOp('deleteColumns', s.c0, n);
    else if (id === 'fit') autoFitRange(s.c0, s.c1);
  });

  rowhdr.addEventListener('contextmenu', async e => {
    e.preventDefault();
    const r = cellFromPoint(0, e.clientY).r;
    let s = selBounds();
    if (!(selMode === 'rows' && r >= s.r0 && r <= s.r1)) {
      anchor = { r, c: 0 }; focus = { r, c: colsTotal - 1 }; act = masterOf({ r, c: indexAt(colX, colsTotal, scroller.scrollLeft) });
      selMode = 'rows';
      onSelChange(false);
      s = selBounds();
    }
    const n = s.r1 - s.r0 + 1;
    const many = n > 1;
    const id = await popup([
      { id: 'insA', label: many ? t('ctx.insertRowsAbove', { n }) : t('ctx.insertRowAbove') },
      { id: 'insB', label: many ? t('ctx.insertRowsBelow', { n }) : t('ctx.insertRowBelow') },
      { type: 'separator' },
      { id: 'del', label: many ? t('ctx.deleteRows', { n }) : t('ctx.deleteRow') },
      { type: 'separator' },
      { id: 'height', label: t('ctx.rowHeight') },
      { id: 'auto', label: t('ctx.autoRowHeight') },
      { type: 'separator' },
      { id: 'hide', label: many ? t('ctx.hideRows') : t('ctx.hideRow') },
      { id: 'unhide', label: t('ctx.unhideRows') },
    ]);
    const RCMD = { height: 'rowHeight', auto: 'rowAuto', hide: 'hideRow', unhide: 'unhideRows' };
    if (RCMD[id]) { command(RCMD[id]); return; }
    if (id === 'insA' || id === 'insB') noteUse('insertRow');
    else if (id === 'del') noteUse('deleteRow');
    if (id === 'insA') structOp('insertRows', s.r0, n);
    else if (id === 'insB') structOp('insertRows', s.r1 + 1, n);
    else if (id === 'del') structOp('deleteRows', s.r0, n);
  });

  scroller.addEventListener('contextmenu', async e => {
    e.preventDefault();
    if (editing) return;
    const p = cellFromPoint(e.clientX, e.clientY);
    const s0 = selBounds();
    if (!(p.r >= s0.r0 && p.r <= s0.r1 && p.c >= s0.c0 && p.c <= s0.c1)) { select(p.r, p.c); onSelChange(false); }
    const s = selBounds();
    const id = await popup([
      { id: 'cut', label: t('menu.edit.cut') }, { id: 'copy', label: t('menu.edit.copy') }, { id: 'paste', label: t('menu.edit.paste') },
      { type: 'separator' },
      { id: 'insRow', label: t('ctx.insertRowAbove') }, { id: 'insCol', label: t('ctx.insertColumnLeft') },
      { id: 'delRow', label: s.r1 > s.r0 ? t('ctx.deleteRows', { n: s.r1 - s.r0 + 1 }) : t('ctx.deleteRow') },
      { id: 'delCol', label: s.c1 > s.c0 ? t('ctx.deleteColumns', { n: s.c1 - s.c0 + 1 }) : t('ctx.deleteColumn') },
      { type: 'separator' },
      { id: 'sortAsc', label: t('ctx.sortAsc') }, { id: 'sortDesc', label: t('ctx.sortDesc') },
      { type: 'separator' },
      { id: 'clear', label: t('ctx.clearContents') },
    ]);
    if (!id) return;
    const CMD = { insRow: 'insertRow', insCol: 'insertColumn', delRow: 'deleteRow', delCol: 'deleteColumn' };
    command(CMD[id] || id); // cut, copy, paste, clear and the row/column commands

  });

  // ------------------------------------------------------------ commands

  // Quick-bar candidates count as "used" (noteUse) whenever they act on cells, from any entry point:
  // toolbar, option groups, native menu + shortcuts, context menus and the quick bar itself.
  let coalesceCounted = null;
  async function styleRange(patch) {
    const res = await api.invoke('range:style', si, selBounds(), patch);
    if (res !== null) afterChange();
  }

  // usage ids: COMMAND_AREA[cmd] + '.' + kebab-cased cmd, e.g. file.save, format.bold, data.sort-asc, view.autofit-all.
  // Not counted here: new/open (main counts them, menu and toolbar alike) and internal commands (commitEdit).
  const COMMAND_AREA = {
    save: 'file', saveAs: 'file', print: 'file', exportPdf: 'file',
    report: 'app', requestFeature: 'app', checkUpdates: 'app', about: 'app', // the Help tab
    settings: 'app', // the file menu
    undo: 'edit', redo: 'edit', cut: 'edit', copy: 'edit', paste: 'edit', selectAll: 'edit', clear: 'edit',
    find: 'edit', replace: 'edit', findNext: 'edit', findPrev: 'edit',
    insertRow: 'edit', insertColumn: 'edit', deleteRow: 'edit', deleteColumn: 'edit',
    bold: 'format', italic: 'format', underline: 'format', strike: 'format',
    alignLeft: 'format', alignCenter: 'format', alignRight: 'format', alignTop: 'format', alignMiddle: 'format', alignBottom: 'format',
    wrap: 'format', fontName: 'format', fontSize: 'format', mergeCenter: 'format', merge: 'format', unmerge: 'format',
    numFmt: 'format', numFmtCurrency: 'format', numFmtPercent: 'format', decimalsUp: 'format', decimalsDown: 'format', thousands: 'format',
    borders: 'format', autoSum: 'format', textColor: 'format', fillColor: 'format', textColorPalette: 'format', fillColorPalette: 'format',
    rowHeight: 'format', rowAuto: 'format', hideRow: 'format', hideColumn: 'format', unhideRows: 'format', unhideColumns: 'format',
    sortAsc: 'data', sortDesc: 'data', filter: 'data', clearFilter: 'data', removeFilter: 'data',
    autofitSelected: 'view', autofitAll: 'view', freeze: 'view', freezeTopRow: 'view',
    zoomIn: 'view', zoomOut: 'view', zoomReset: 'view', zoom: 'view',
  };
  const usageId = cmd => (Object.prototype.hasOwnProperty.call(COMMAND_AREA, cmd) ? `${COMMAND_AREA[cmd]}.${cmd.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}` : null);
  let coalesceTracked = null; // a live "More colours…" session applies many times but counts once

  async function command(cmd, arg) {
    const co = arg && arg.coalesce;
    if (support && usageId(cmd) && (!co || co !== coalesceTracked)) support.track(api.invoke, usageId(cmd));
    if (co) coalesceTracked = co;
    switch (cmd) {
      case 'new': case 'open': case 'save': case 'saveAs':
        if (editing) await commitEdit();
        await api.invoke('file', cmd, si); // Save As CSV writes the active sheet
        break;
      // Help tab. The shared report form (support-main.js) with its type preselected; usage app.report / app.request-feature
      case 'report': await api.invoke('support:open-feedback', 'problem'); break;
      case 'requestFeature': await api.invoke('support:open-feedback', 'request'); break;
      // the same as the native menu's "Check for Updates…" (update-main.js) and "About Tabele" (about-main.js via main.js)
      case 'checkUpdates': await api.invoke('update:check-now'); break;
      case 'about': await api.invoke('app:about'); break;
      case 'settings': await api.invoke('app:settings'); break; // the file menu's "Settings…" (the native menu opens it directly)
      case 'sortAsc': case 'sortDesc':
        noteUse(cmd);
        await sortBy(cmd === 'sortAsc' ? 'asc' : 'desc');
        break;
      case 'filter':
        noteUse(cmd);
        await filterCmd('filter:toggle');
        break;
      case 'clearFilter': await filterCmd('filter:clear'); break;
      case 'removeFilter': await filterCmd('filter:remove'); break;
      case 'find': case 'replace':
        if (cmd === 'find') noteUse(cmd);
        openFind(cmd === 'replace');
        break;
      case 'findNext': case 'findPrev': await findStep(cmd === 'findNext' ? 1 : -1); break;
      case 'freeze': if (arg && arg.kind) await setFreeze(arg.kind); break;
      case 'freezeTopRow': noteUse(cmd); await setFreeze(fr === 1 && fc === 0 ? 'unfreeze' : 'topRow'); break;
      case 'zoomIn': zoomStep(1); break;
      case 'zoomOut': zoomStep(-1); break;
      case 'zoomReset': await setZoom(100); break;
      case 'zoom': if (arg && arg.value) await setZoom(arg.value); break;
      case 'hideRow': noteUse(cmd); await hideCmd('rows', true); break;
      case 'hideColumn': noteUse(cmd); await hideCmd('cols', true); break;
      case 'unhideRows': await hideCmd('rows', false); break;
      case 'unhideColumns': await hideCmd('cols', false); break;
      case 'rowHeight': await openRowHeightDlg(); break;
      case 'rowAuto': {
        if (!info) break;
        if (editing) await commitEdit();
        const s = selBounds();
        await autoRowHeights(s.r0, Math.min(s.r1, Math.max(s.r0, info.rowCount - 1)), { manual: true });
        afterChange();
        break;
      }
      case 'print': case 'exportPdf': await openPrintPanel(cmd === 'exportPdf' ? 'pdf' : 'print'); break;
      case 'undo': case 'redo': {
        // in the find panel ⌘Z undoes the workbook (a Replace all), not the typing in the search box
        const inFind = document.activeElement && document.activeElement.closest && document.activeElement.closest('#findpanel');
        if (inTextField() && !(inFind && !editing)) { api.invoke('native', cmd); break; }
        const res = await api.invoke(cmd);
        if (!res) break;
        if (res.sheet !== si && res.sheet >= 0) await switchSheet(res.sheet);
        await reloadSheet(); // merges and font-driven row heights may have changed
        if (res.r1 >= 0) {
          select(res.r0, res.c0, res.r1, res.c1);
          ensureVisible(act);
        }
        afterChange();
        onSelChange(false);
        break;
      }
      case 'cut': case 'copy': {
        if (inTextField()) { api.invoke('native', cmd); break; }
        noteUse(cmd);
        const s = selBounds();
        await api.invoke('range:copy', si, s, cmd === 'cut');
        copyRange = { si, ...s, cut: cmd === 'cut' };
        drawSelection();
        break;
      }
      case 'paste': {
        if (inTextField()) { api.invoke('native', cmd); break; }
        noteUse(cmd);
        const res = await api.invoke('range:paste', si, act.r, act.c);
        if (!res) break;
        if (res.cut) copyRange = null;
        select(res.r0, res.c0, Math.min(res.r1, rowsTotal - 1), Math.min(res.c1, colsTotal - 1));
        afterChange();
        onSelChange(false);
        break;
      }
      case 'selectAll':
        if (inTextField()) { api.invoke('native', cmd); break; }
        anchor = { r: 0, c: 0 };
        focus = { r: rowsTotal - 1, c: colsTotal - 1 };
        selMode = 'all';
        onSelChange(false);
        break;
      case 'bold': case 'italic': {
        if (editing) break;
        noteUse(cmd);
        const s = selBounds();
        const value = !(meta && meta[cmd]);
        const res = await api.invoke('range:font', si, s, cmd, value);
        if (res !== null) afterChange();
        break;
      }
      case 'autofitSelected': {
        if (!info) break;
        noteUse(cmd);
        const s = selBounds();
        await autoFitRange(s.c0, s.c1);
        break;
      }
      case 'clear':
        if (!info || inTextField()) break;
        noteUse(cmd);
        await clearSelection();
        break;
      case 'insertRow': case 'insertColumn': case 'deleteRow': case 'deleteColumn': {
        if (!info) break;
        noteUse(cmd);
        const s = selBounds();
        if (cmd === 'insertRow') await structOp('insertRows', s.r0, 1);
        else if (cmd === 'insertColumn') await structOp('insertColumns', s.c0, 1);
        else if (cmd === 'deleteRow') await structOp('deleteRows', s.r0, s.r1 - s.r0 + 1);
        else await structOp('deleteColumns', s.c0, s.c1 - s.c0 + 1);
        break;
      }
      case 'autofitAll':
        if (!info || info.colCount === 0) break;
        await autoFit(0, info.colCount - 1);
        break;
      case 'textColor': case 'fillColor': {
        // arg {argb} applies that colour (null = reset); no arg applies the last-used colour
        if (!info) break;
        if (editing) await commitEdit();
        const o = OPTIONS.get(cmd);
        // a live "More colours…" session applies many times but counts once
        const co = arg && arg.coalesce;
        if (!co || co !== coalesceCounted) noteUse(cmd);
        if (co) coalesceCounted = co;
        const argb = arg && 'argb' in arg ? arg.argb : lastColor[cmd];
        if (argb) setLastColor(cmd, argb);
        const res = await api.invoke('range:color', si, selBounds(), o.target, argb || null, (arg && arg.coalesce) || null);
        if (res !== null) afterChange();
        break;
      }
      case 'underline': case 'strike':
        if (!info) break;
        if (editing) await commitEdit();
        noteUse(cmd);
        await styleRange({ font: { [cmd]: !(meta && meta[cmd]) } });
        break;
      case 'alignLeft': case 'alignCenter': case 'alignRight': {
        if (!info) break;
        if (editing) await commitEdit();
        noteUse(cmd);
        const v = { alignLeft: 'left', alignCenter: 'center', alignRight: 'right' }[cmd];
        await styleRange({ alignment: { horizontal: meta && PRESSED[cmd](meta) ? null : v } });
        break;
      }
      case 'alignTop': case 'alignMiddle': case 'alignBottom': {
        if (!info) break;
        if (editing) await commitEdit();
        const v = { alignTop: 'top', alignMiddle: 'middle', alignBottom: 'bottom' }[cmd];
        await styleRange({ alignment: { vertical: meta && PRESSED[cmd](meta) ? null : v } });
        break;
      }
      case 'wrap': {
        if (!info) break;
        if (editing) await commitEdit();
        noteUse(cmd);
        await styleRange({ alignment: { wrapText: !(meta && meta.wrap) } });
        // rows without a height set by hand grow (or shrink back) to fit, like Excel
        const s = selBounds();
        await autoRowHeights(s.r0, Math.min(s.r1, Math.max(s.r0, info.rowCount - 1)));
        break;
      }
      case 'fontName': case 'fontSize': {
        if (!info || !arg) break;
        if (editing) await commitEdit();
        if (cmd === 'fontName' && arg.name) await styleRange({ font: { name: String(arg.name) } });
        if (cmd === 'fontSize' && arg.size >= 1 && arg.size <= 409) {
          await styleRange({ font: { size: Math.round(arg.size * 2) / 2 } });
          await reloadSheet(); // rows without a stored height follow the largest font
          const s = selBounds();
          await autoRowHeights(s.r0, Math.min(s.r1, Math.max(s.r0, info.rowCount - 1)));
        }
        break;
      }
      case 'mergeCenter': case 'merge': case 'unmerge': {
        if (!info) break;
        if (editing) await commitEdit();
        if (cmd === 'mergeCenter') noteUse(cmd);
        const s = selBounds();
        const unmerge = cmd === 'unmerge' || (cmd === 'mergeCenter' && meta && meta.merged);
        const res = unmerge ? await api.invoke('range:unmerge', si, s) : await api.invoke('range:merge', si, s, cmd === 'mergeCenter');
        if (res) { await reloadSheet(); afterChange(); }
        break;
      }
      case 'numFmt': case 'numFmtCurrency': case 'numFmtPercent': {
        if (!info) break;
        if (editing) await commitEdit();
        const preset = cmd === 'numFmtCurrency' ? 'currency' : cmd === 'numFmtPercent' ? 'percent' : arg && arg.preset;
        if (!preset) break;
        if (preset === 'currency') noteUse('numFmtCurrency');
        if (preset === 'percent') noteUse('numFmtPercent');
        const res = await api.invoke('range:numFmt', si, selBounds(), preset);
        if (res !== null) afterChange();
        break;
      }
      case 'decimalsUp': case 'decimalsDown': case 'thousands': {
        if (!info) break;
        if (editing) await commitEdit();
        const res = await api.invoke('range:numFmtAdjust', si, selBounds(), cmd);
        if (res !== null) afterChange();
        break;
      }
      case 'borders': {
        if (!info) break;
        if (editing) await commitEdit();
        noteUse(cmd);
        const kind = (arg && arg.kind) || lastBorder;
        setLastBorder(kind);
        const res = await api.invoke('range:borders', si, selBounds(), kind);
        if (res !== null) afterChange();
        break;
      }
      case 'autoSum': {
        if (!info) break;
        if (editing) await commitEdit();
        noteUse(cmd);
        const fn = (arg && arg.fn) || 'SUM';
        lastSum = fn;
        const res = await api.invoke('range:autosum', si, selBounds(), fn);
        if (!res) break;
        if (res.edit) { await beginEditWith(res.r, res.c, res.edit, res.refStart, res.refEnd); break; }
        while (res.r1 >= rowsTotal) { rowsTotal = Math.min(MAX_ROWS, rowsTotal + 500); buildGeometry(); }
        select(res.r0, res.c0, res.r1, res.c1);
        afterChange();
        onSelChange(false);
        break;
      }
      case 'commitEdit': // before "save all and quit": commit an in-progress cell edit, then acknowledge
        if (editing) await commitEdit();
        await api.invoke('renderer:committed', arg);
        break;
      case 'textColorPalette': case 'fillColorPalette':
        openPalette(cmd.slice(0, -'Palette'.length));
        break;
      default: break;
    }
  }

  // ------------------------------------------------------------ Data: sort, filter dropdown

  async function sortBy(dir) {
    if (!info) return;
    if (editing) await commitEdit();
    const res = await api.invoke('range:sort', si, selBounds(), act, dir);
    if (!res) return;
    await reloadSheet();
    afterChange();
  }

  async function filterCmd(channel) {
    if (!info) return;
    if (editing) await commitEdit();
    closeFilterPop(false);
    const res = channel === 'filter:toggle' ? await api.invoke(channel, si, selBounds(), act) : await api.invoke(channel, si);
    if (res === null) return;
    await reloadSheet();
    afterChange();
  }

  let filterPop = null; // {el, col, items: [{text, checked}], query}

  function toggleFilterPop(col) {
    if (filterPop && filterPop.col === col) closeFilterPop(true);
    else openFilterPop(col);
  }

  function closeFilterPop(refocus) {
    if (!filterPop) return;
    filterPop.el.remove();
    filterPop = null;
    scheduleRender(true);
    if (refocus) editor.focus();
    scheduleQuick();
  }

  async function openFilterPop(col) {
    closeFilterPop(false);
    closePopovers(false);
    hideQuick();
    hideTip();
    const data = await api.invoke('filter:values', si, col);
    if (!data || !info || !info.filter) return;
    const el = document.createElement('div');
    el.id = 'filterpop';
    el.className = 'dk-panel';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', t('filter.button', { col: colName(col) }));
    el.innerHTML =
      `<button class="fp-mi" data-act="asc">${icon('sort-asc')}<span>${esc(t('option.sortAsc'))}</span></button>` +
      `<button class="fp-mi" data-act="desc">${icon('sort-desc')}<span>${esc(t('option.sortDesc'))}</span></button>` +
      (data.active ? `<button class="fp-mi" data-act="clearCol">${icon('clear')}<span>${esc(t('filter.clearColumn'))}</span></button>` : '') +
      `<div class="fp-sep"></div>` +
      `<input class="fp-field" type="search" data-role="search" placeholder="${esc(t('filter.search'))}" aria-label="${esc(t('filter.search'))}" spellcheck="false" autocomplete="off">` +
      `<div class="fp-links"><button data-act="all">${esc(t('filter.selectAll'))}</button><button data-act="none">${esc(t('filter.clearAll'))}</button></div>` +
      `<div class="fp-list" role="group"></div>` +
      (data.truncated ? `<div class="fp-note">${esc(t('filter.truncated', { n: data.values.length }))}</div>` : '') +
      `<div class="fp-foot"><button class="fp-btn" data-act="cancel">${esc(t('dialog.button.cancel'))}</button>` +
      `<button class="fp-btn primary" data-act="ok">${esc(t('dialog.button.ok'))}</button></div>`;
    document.body.appendChild(el);
    filterPop = { el, col, items: data.values.map(v => ({ text: v.text, checked: v.checked })), query: '' };
    renderFilterList();
    // under the column's button (the copy in a frozen pane when the header row is frozen)
    scheduleRender(true);
    const btns = [...document.querySelectorAll(`.fbtn[data-fcol="${col}"]`)].map(b => b.getBoundingClientRect()).filter(r => r.width);
    const g = scroller.getBoundingClientRect();
    const r = btns.find(b => b.top >= g.top - 1 && b.bottom <= g.bottom + 1) || btns[0] || g;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4)) + 'px';
    el.style.top = (r.bottom + 3 + h > window.innerHeight - 4 ? Math.max(4, r.top - 3 - h) : r.bottom + 3) + 'px';
    const search = el.querySelector('[data-role=search]');
    search.focus();
    search.addEventListener('input', () => { filterPop.query = search.value; renderFilterList(); });
    el.addEventListener('change', e => {
      const cb = e.target.closest('input[type=checkbox]');
      if (cb) filterPop.items[+cb.dataset.i].checked = cb.checked;
    });
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const a = b.dataset.act;
      if (a === 'asc' || a === 'desc') filterSortCol(col, a);
      else if (a === 'clearCol') applyFilterPop(null);
      else if (a === 'all' || a === 'none') { for (const it of matchingItems()) it.checked = a === 'all'; renderFilterList(); }
      else if (a === 'cancel') closeFilterPop(true);
      else if (a === 'ok') applyFilterPop();
    });
    el.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFilterPop(true); }
      else if (e.key === 'Enter' && !(e.target.tagName === 'BUTTON')) { e.preventDefault(); applyFilterPop(); }
    });
  }

  function matchingItems() {
    const q = filterPop.query.trim().toLocaleLowerCase();
    return q ? filterPop.items.filter(it => (it.text || t('filter.blanks')).toLocaleLowerCase().includes(q)) : filterPop.items;
  }

  function renderFilterList() {
    const list = filterPop.el.querySelector('.fp-list');
    const shown = matchingItems().slice(0, 1000);
    list.innerHTML = shown.map(it => {
      const i = filterPop.items.indexOf(it);
      return `<label><input type="checkbox" data-i="${i}"${it.checked ? ' checked' : ''}><span${it.text === '' ? ' class="blank"' : ''}>${esc(it.text === '' ? t('filter.blanks') : it.text)}</span></label>`;
    }).join('');
  }

  /** OK: the ticked values (of the ones matching the search, when searching) stay visible; all ticked = no criterion. */
  async function applyFilterPop(force) {
    if (!filterPop) return;
    const col = filterPop.col;
    let texts;
    if (force === null) texts = null;
    else if (filterPop.query.trim()) texts = matchingItems().filter(it => it.checked).map(it => it.text);
    else texts = filterPop.items.every(it => it.checked) ? null : filterPop.items.filter(it => it.checked).map(it => it.text);
    closeFilterPop(true);
    const res = await api.invoke('filter:set', si, col, texts);
    if (res === null) return;
    await reloadSheet();
    afterChange();
  }

  async function filterSortCol(col, dir) {
    closeFilterPop(true);
    noteUse(dir === 'asc' ? 'sortAsc' : 'sortDesc');
    const res = await api.invoke('filter:sort', si, col, dir);
    if (!res) return;
    await reloadSheet();
    afterChange();
  }

  document.addEventListener('mousedown', e => {
    if (filterPop && !filterPop.el.contains(e.target) && !(e.target.closest && e.target.closest('.fbtn'))) closeFilterPop(false);
  }, true);

  // ------------------------------------------------------------ find and replace

  const findpanel = $('findpanel');
  const fnd = { open: false, replace: false, matches: [], index: -1, query: null, stale: true, timer: 0, tok: 0, msg: '',
    opts: { matchCase: false, wholeCell: false, lookIn: 'values', scope: 'sheet' } };

  function buildFindPanel() {
    const q = findpanel.querySelector('[data-role=find]'), r = findpanel.querySelector('[data-role=rep]');
    const qv = q ? q.value : '', rv = r ? r.value : '';
    const o = fnd.opts;
    findpanel.innerHTML =
      `<div class="fp-row"><input class="fp-field" data-role="find" placeholder="${esc(t('find.placeholder'))}" aria-label="${esc(t('find.placeholder'))}" spellcheck="false" autocomplete="off">` +
      `<span class="fp-count" aria-live="polite"></span>` +
      `<button class="fp-ib" data-act="prev" data-tip="find.prev" data-kbd="⇧⏎" aria-label="${esc(t('find.prev'))}">${icon('chevron-up')}</button>` +
      `<button class="fp-ib" data-act="next" data-tip="find.next" data-kbd="⏎" aria-label="${esc(t('find.next'))}">${icon('chevron-down')}</button>` +
      `<button class="fp-ib" data-act="toggleRep" data-tip="find.toggleReplace" data-kbd="⌥⌘F" aria-label="${esc(t('find.toggleReplace'))}" aria-pressed="${fnd.replace}">${icon('replace')}</button>` +
      `<button class="fp-ib" data-act="close" data-tip="find.close" data-kbd="esc" aria-label="${esc(t('find.close'))}">${icon('close')}</button></div>` +
      `<div class="fp-row" data-row="replace"${fnd.replace ? '' : ' hidden'}><input class="fp-field" data-role="rep" placeholder="${esc(t('find.replacePlaceholder'))}" aria-label="${esc(t('find.replacePlaceholder'))}" spellcheck="false" autocomplete="off">` +
      `<button class="fp-btn" data-act="replace">${esc(t('find.replace'))}</button><button class="fp-btn" data-act="replaceAll">${esc(t('find.replaceAll'))}</button></div>` +
      `<div class="fp-row fp-opts">` +
      `<label class="fp-check"><input type="checkbox" data-opt="matchCase"${o.matchCase ? ' checked' : ''}>${esc(t('find.matchCase'))}</label>` +
      `<label class="fp-check"><input type="checkbox" data-opt="wholeCell"${o.wholeCell ? ' checked' : ''}>${esc(t('find.wholeCell'))}</label>` +
      `<select class="fp-select" data-opt="lookIn" aria-label="${esc(t('find.lookIn'))}" data-tip="find.lookIn"><option value="values"${o.lookIn === 'values' ? ' selected' : ''}>${esc(t('find.lookIn.values'))}</option>` +
      `<option value="formulas"${o.lookIn === 'formulas' ? ' selected' : ''}>${esc(t('find.lookIn.formulas'))}</option></select>` +
      `<select class="fp-select" data-opt="scope" aria-label="${esc(t('find.scope'))}" data-tip="find.scope"><option value="sheet"${o.scope === 'sheet' ? ' selected' : ''}>${esc(t('find.scope.sheet'))}</option>` +
      `<option value="workbook"${o.scope === 'workbook' ? ' selected' : ''}>${esc(t('find.scope.workbook'))}</option></select></div>` +
      `<div class="fp-msg" aria-live="polite"></div>`;
    findpanel.querySelector('[data-role=find]').value = qv;
    findpanel.querySelector('[data-role=rep]').value = rv;
    renderFindCount();
  }

  const findInput = () => findpanel.querySelector('[data-role=find]');

  function renderFindCount() {
    const el = findpanel.querySelector('.fp-count');
    if (!el) return;
    const n = fnd.matches.length;
    const q = findInput() && findInput().value;
    el.classList.toggle('none', !!q && !fnd.stale && n === 0);
    el.textContent = !q || fnd.stale ? '' : n === 0 ? t('find.none') : fnd.index >= 0 ? t('find.count', { i: fnd.index + 1, n }) : t('find.total', { n });
    const msg = findpanel.querySelector('.fp-msg');
    if (msg) msg.textContent = fnd.msg;
  }

  function openFind(replace) {
    if (!info) return;
    if (editing) commitEdit();
    hideQuick();
    closePopovers(false);
    closeFilterPop(false);
    if (!findpanel.innerHTML) buildFindPanel();
    fnd.open = true;
    if (replace) fnd.replace = true;
    findpanel.hidden = false;
    findpanel.querySelector('[data-row=replace]').hidden = !fnd.replace;
    findpanel.querySelector('[data-act=toggleRep]').setAttribute('aria-pressed', String(fnd.replace));
    const inp = replace && findInput().value ? findpanel.querySelector('[data-role=rep]') : findInput();
    inp.focus();
    inp.select();
    if (findInput().value) runFind();
  }

  function closeFind() {
    fnd.open = false;
    findpanel.hidden = true;
    fnd.msg = '';
    hideTip();
    editor.focus();
    scheduleQuick();
  }

  async function runFind() {
    const q = findInput() ? findInput().value : '';
    const tok = ++fnd.tok;
    if (!q) { fnd.matches = []; fnd.index = -1; fnd.stale = false; renderFindCount(); return; }
    const res = await api.invoke('find', si, q, fnd.opts);
    if (tok !== fnd.tok) return;
    fnd.matches = res || [];
    fnd.query = q;
    fnd.stale = false;
    // the current match is the active cell when it is one
    fnd.index = fnd.matches.findIndex(m => m[0] === si && m[1] === act.r && m[2] === act.c);
    renderFindCount();
  }

  async function findStep(dir) {
    if (!fnd.open && !(findInput() && findInput().value)) { openFind(false); return; }
    if (fnd.stale || fnd.query !== findInput().value) await runFind();
    const n = fnd.matches.length;
    if (!n) { renderFindCount(); return; }
    let i;
    if (fnd.index >= 0 && fnd.matches[fnd.index] && fnd.matches[fnd.index][0] === si && fnd.matches[fnd.index][1] === act.r && fnd.matches[fnd.index][2] === act.c) i = (fnd.index + dir + n) % n;
    else {
      // the first match after (or before) the active cell, in sheet / row / column order
      const here = [si, act.r, act.c];
      const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      if (dir > 0) { i = fnd.matches.findIndex(m => cmp(m, here) > 0); if (i < 0) i = 0; }
      else { i = -1; for (let k = n - 1; k >= 0; k--) if (cmp(fnd.matches[k], here) < 0) { i = k; break; } if (i < 0) i = n - 1; }
    }
    fnd.index = i;
    const [s, r, c] = fnd.matches[i];
    const keep = document.activeElement;
    if (s !== si) await switchSheet(s);
    while (r >= rowsTotal) { rowsTotal = Math.min(MAX_ROWS, rowsTotal + 500); buildGeometry(); }
    select(r, c);
    onSelChange(true);
    renderFindCount();
    if (keep && findpanel.contains(keep)) keep.focus();
  }

  async function replaceOne() {
    const q = findInput().value;
    if (!q) return;
    if (fnd.stale || fnd.query !== q) await runFind();
    const cur = fnd.matches[fnd.index];
    const onMatch = cur && cur[0] === si && cur[1] === act.r && cur[2] === act.c;
    if (onMatch) {
      const rep = findpanel.querySelector('[data-role=rep]').value;
      const n = await api.invoke('replace', si, q, rep, fnd.opts, [cur]);
      if (n) { fnd.msg = t('find.replaced', { n }); afterChange(); }
      await runFind();
    }
    await findStep(1);
  }

  async function replaceAll() {
    const q = findInput().value;
    if (!q) return;
    const rep = findpanel.querySelector('[data-role=rep]').value;
    const n = await api.invoke('replace', si, q, rep, fnd.opts, null);
    if (n === null) return;
    fnd.msg = t('find.replaced', { n: n || 0 });
    findpanel.dataset.replaced = String(n || 0);
    if (n) afterChange();
    await runFind();
  }

  findpanel.addEventListener('input', e => {
    if (e.target.dataset.role !== 'find') return;
    fnd.stale = true;
    fnd.msg = '';
    clearTimeout(fnd.timer);
    fnd.timer = setTimeout(runFind, 150);
  });
  findpanel.addEventListener('change', e => {
    const k = e.target.dataset.opt;
    if (!k) return;
    fnd.opts[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    fnd.stale = true;
    runFind();
  });
  findpanel.addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'next') findStep(1);
    else if (a === 'prev') findStep(-1);
    else if (a === 'close') closeFind();
    else if (a === 'replace') replaceOne();
    else if (a === 'replaceAll') replaceAll();
    else if (a === 'toggleRep') {
      fnd.replace = !fnd.replace;
      findpanel.querySelector('[data-row=replace]').hidden = !fnd.replace;
      b.setAttribute('aria-pressed', String(fnd.replace));
      if (fnd.replace) findpanel.querySelector('[data-role=rep]').focus();
    }
  });
  findpanel.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    const role = e.target.dataset.role;
    if (role === 'find') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
    else if (role === 'rep') { e.preventDefault(); replaceOne(); }
  });

  // ------------------------------------------------------------ small dialogs (row height, print / PDF)

  let dlg = null; // {back, onOk}

  function openDlg(html, { onOk, onChange } = {}) {
    closeDlg(false);
    closePopovers(false);
    closeFilterPop(false);
    hideQuick();
    hideTip();
    const back = document.createElement('div');
    back.id = 'dlgback';
    back.innerHTML = `<div class="dlg dk-panel" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(back);
    dlg = { back, onOk };
    const box = back.firstElementChild;
    box.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'cancel') closeDlg(true);
      else if (b.dataset.act === 'ok') okDlg();
    });
    box.addEventListener('change', () => onChange && onChange(box));
    back.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDlg(true); }
      else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); okDlg(); }
    });
    back.addEventListener('mousedown', e => { if (e.target === back) { e.preventDefault(); closeDlg(true); } });
    const first = box.querySelector('input:not([type=radio]), input[type=radio]:checked, button.primary');
    if (first) { first.focus(); if (first.select) first.select(); }
    if (onChange) onChange(box);
    return box;
  }

  function okDlg() {
    if (!dlg) return;
    const box = dlg.back.firstElementChild;
    const fn = dlg.onOk;
    if (fn && fn(box) === false) return;
    closeDlg(true);
  }

  function closeDlg(refocus) {
    if (!dlg) return;
    dlg.back.remove();
    dlg = null;
    if (refocus) editor.focus();
    scheduleQuick();
  }

  const seg = (name, opts) => `<div class="seg" role="radiogroup">${opts.map(o =>
    `<label${o.tip ? ` data-tip="${esc(o.tip)}"` : ''}><input type="radio" name="${name}" value="${esc(o.value)}"${o.checked ? ' checked' : ''}>${o.icon ? icon(o.icon) : ''}<span>${esc(o.label)}</span></label>`).join('')}</div>`;

  async function openRowHeightDlg() {
    if (!info) return;
    if (editing) await commitEdit();
    const s = selBounds();
    const pt = await api.invoke('rows:heightPt', si, act.r);
    openDlg(`<h2>${esc(t('dialog.rowHeight.title'))}</h2>` +
      `<label class="dlg-field"><span class="lbl">${esc(t('dialog.rowHeight.label'))}</span>` +
      `<input class="fp-field" data-role="pt" inputmode="decimal" value="${esc(String(Math.round(pt * 100) / 100))}" spellcheck="false" autocomplete="off"></label>` +
      `<div class="dlg-foot"><button class="fp-btn" data-act="cancel">${esc(t('dialog.button.cancel'))}</button><button class="fp-btn primary" data-act="ok">${esc(t('dialog.button.ok'))}</button></div>`, {
      onOk: box => {
        const v = parseFloat(box.querySelector('[data-role=pt]').value.replace(',', '.'));
        if (!(v >= 0 && v <= 409)) { box.querySelector('[data-role=pt]').focus(); return false; }
        const r1 = Math.min(s.r1, Math.max(s.r0, rowsTotal - 1), s.r0 + 4999);
        (async () => {
          let res;
          if (v === 0) res = await api.invoke('rows:hidden', si, s.r0, r1, true);
          else {
            const entries = [];
            for (let r = s.r0; r <= r1; r++) entries.push([r, v * 4 / 3]);
            res = await api.invoke('rows:heights', si, entries, { auto: false, undo: true });
          }
          if (res !== null) { await reloadSheet(); afterChange(); }
        })();
        return true;
      },
    });
  }

  /** Fits row heights to their content: rows r0..r1 not set by hand (wrap text, edits), or all of them (`manual`). */
  async function autoRowHeights(r0, r1, { manual = false } = {}) {
    if (!info || r1 < r0) return;
    r1 = Math.min(r1, r0 + 4999);
    const sheet = si, tok = sheetToken;
    const data = await api.invoke('rows:fitData', sheet, r0, r1, !manual);
    if (!data || tok !== sheetToken) return;
    Object.assign(styles, data.styles);
    const fitted = new Set(data.fitted || []);
    const entries = [];
    for (const [rs, list] of Object.entries(data.rows)) {
      const r = +rs;
      const cells = list.map(([text, sid, width, wrap, size]) => ({ text, sid, width, wrap, sizePt: size }));
      const px = RH.fitRowHeight(cells, (str, cell) => measure(str, styles[cell.sid] || {}));
      const cur = info.rowHeights[r];
      if (manual) { if (px !== (cur === undefined ? null : cur)) entries.push([r, px]); }
      else if (px !== null ? cur !== px : fitted.has(r)) entries.push([r, px]);
    }
    if (!entries.length) return;
    const res = await api.invoke('rows:heights', sheet, entries, { auto: true, undo: manual });
    if (res !== null && tok === sheetToken) { await reloadSheet(); scheduleRender(true); }
  }

  // ------------------------------------------------------------ print / export as PDF

  const printOpts = { landscape: false, fitWidth: false, gridlines: false, headers: true, range: 'used' };

  async function openPrintPanel(mode) {
    if (!info) return;
    if (editing) await commitEdit();
    const sel = selBounds();
    const multi = sel.r1 > sel.r0 || sel.c1 > sel.c0;
    if (!multi) printOpts.range = 'used';
    const o = printOpts;
    let tok = 0;
    const box = openDlg(`<h2>${esc(t(mode === 'pdf' ? 'print.titlePdf' : 'print.title'))}</h2>` +
      `<div class="dlg-field"><span class="lbl">${esc(t('print.orientation'))}</span>${seg('orient', [
        { value: 'portrait', label: t('print.portrait'), icon: 'orientation-portrait', checked: !o.landscape },
        { value: 'landscape', label: t('print.landscape'), icon: 'orientation-landscape', checked: o.landscape }])}</div>` +
      `<div class="dlg-field"><span class="lbl">${esc(t('print.scale'))}</span>${seg('scale', [
        { value: '100', label: t('print.scale100'), checked: !o.fitWidth }, { value: 'fit', label: t('print.fitWidth'), checked: o.fitWidth }])}</div>` +
      `<div class="dlg-field"><span class="lbl">${esc(t('print.range'))}</span>${seg('range', [
        { value: 'used', label: t('print.used'), checked: o.range !== 'selection' }, { value: 'selection', label: t('print.selection'), checked: o.range === 'selection' }])}</div>` +
      `<label class="fp-check"><input type="checkbox" data-opt="gridlines"${o.gridlines ? ' checked' : ''}>${esc(t('print.gridlines'))}</label>` +
      `<label class="fp-check"><input type="checkbox" data-opt="headers"${o.headers ? ' checked' : ''}>${esc(t('print.headers'))}</label>` +
      `<div class="dlg-info" data-role="pages">&nbsp;</div>` +
      `<div class="dlg-foot"><button class="fp-btn" data-act="cancel">${esc(t('dialog.button.cancel'))}</button>` +
      `<button class="fp-btn primary" data-act="ok">${esc(t(mode === 'pdf' ? 'print.export' : 'print.print'))}</button></div>`, {
      onChange: async b => {
        o.landscape = b.querySelector('input[name=orient]:checked').value === 'landscape';
        o.fitWidth = b.querySelector('input[name=scale]:checked').value === 'fit';
        o.range = b.querySelector('input[name=range]:checked').value;
        o.gridlines = b.querySelector('[data-opt=gridlines]').checked;
        o.headers = b.querySelector('[data-opt=headers]').checked;
        b.querySelector('input[name=range][value=selection]').disabled = !multi;
        const my = ++tok;
        const n = await api.invoke('print:pages', si, Object.assign({ sel }, o));
        if (my !== tok || !b.isConnected) return;
        b.querySelector('[data-role=pages]').textContent = n ? t('print.pages', { n }) : t('print.empty');
        b.dataset.pages = String(n || 0);
      },
      onOk: () => {
        const opts = Object.assign({ sel }, o);
        api.invoke('print:run', si, opts, mode).then(res => { if (res) document.documentElement.dataset.lastPrint = JSON.stringify(res); });
        return true;
      },
    });
    return box;
  }

  // ------------------------------------------------------------ freeze panes, zoom, hide / unhide

  async function setFreeze(kind) {
    if (!info) return;
    if (editing) await commitEdit();
    let rows = 0, cols = 0;
    if (kind === 'topRow') rows = 1;
    else if (kind === 'firstCol') cols = 1;
    else if (kind === 'selection') { rows = act.r; cols = act.c; if (!rows && !cols) return; }
    const v = await api.invoke('view:set', si, { freeze: { rows, cols } });
    if (!v) return;
    info.freeze = v.freeze;
    if (kind === 'selection') { scroller.scrollTop = 0; scroller.scrollLeft = 0; }
    applySheetView();
    buildGeometry();
    scheduleRender(true);
    onSelChange(false);
  }

  async function setZoom(pct) {
    if (!info) return;
    pct = Math.max(50, Math.min(200, Math.round(pct)));
    if (pct === Math.round(Z * 100)) return;
    if (editing) await commitEdit();
    // keep the top-left scrolled cell in place
    const r = indexAt(rowY, rowsTotal, scroller.scrollTop), c = indexAt(colX, colsTotal, scroller.scrollLeft);
    const v = await api.invoke('view:set', si, { zoom: pct });
    if (!v) return;
    info.zoom = v.zoom;
    applySheetView();
    buildGeometry();
    scroller.scrollTop = rowY[r];
    scroller.scrollLeft = colX[c];
    lastWin = '';
    scheduleRender(true);
    onSelChange(false);
  }
  const zoomStep = dir => {
    const cur = Math.round(Z * 100);
    const next = dir > 0 ? ZOOMS.find(z => z > cur) : [...ZOOMS].reverse().find(z => z < cur);
    if (next) setZoom(next);
  };

  async function hideCmd(axis, hidden) {
    if (!info) return;
    if (editing) await commitEdit();
    const s = selBounds();
    let a = axis === 'rows' ? s.r0 : s.c0, b = axis === 'rows' ? s.r1 : s.c1;
    const size = axis === 'rows' ? rowH : colW;
    if (!hidden) {
      // unhide: the hidden ones inside the selection, or the hidden run right next to it
      let any = false;
      for (let k = a; k <= Math.min(b, size.length - 1); k++) if (size[k] === 0) { any = true; break; }
      if (!any) {
        if (a > 0 && size[a - 1] === 0) { let k = a - 1; while (k > 0 && size[k - 1] === 0) k--; a = k; }
        else if (b + 1 < size.length && size[b + 1] === 0) { let k = b + 1; while (k + 1 < size.length && size[k + 1] === 0) k++; b = k; }
      }
    } else b = Math.min(b, axis === 'rows' ? Math.max(a, info.rowCount + 1000) : Math.max(a, info.colCount + 100));
    const res = await api.invoke(axis === 'rows' ? 'rows:hidden' : 'cols:hidden', si, a, b, hidden);
    if (res === null) return;
    await reloadSheet();
    afterChange();
  }

  const zoomctl = $('zoomctl');
  zoomctl.addEventListener('mousedown', e => e.preventDefault());
  zoomctl.addEventListener('click', e => {
    const b = e.target.closest('button[data-zoom]');
    if (!b) return;
    if (b.dataset.zoom === 'in') zoomStep(1); else if (b.dataset.zoom === 'out') zoomStep(-1); else setZoom(100);
  });

  // ------------------------------------------------------------ auto-fit column widths

  /** Auto-fits a selected column range, clamped to the sheet's used columns (whole-sheet selections). */
  function autoFitRange(c0, c1) {
    return autoFit(c0, Math.min(c1, Math.max(c0, info.colCount - 1)));
  }

  async function autoFit(c0, c1) {
    if (!info) return;
    const t0 = performance.now();
    if (editing) await commitEdit();
    const sheet = si, tok = sheetToken;
    const data = await api.invoke('col:fitData', sheet, c0, c1);
    if (!data || tok !== sheetToken) return;
    Object.assign(styles, data.styles);
    const entries = [];
    for (let c = c0; c <= c1; c++) {
      const cands = data.cols[c];
      if (!cands) continue; // hidden column: left alone
      const px = window.TabeleAutofit.fitWidth(cands.map(([text, sid]) => ({ text, style: styles[sid] || {} })), measure);
      const cur = info.colWidths[c];
      if (px === null ? cur === undefined : cur === px) continue;
      entries.push([c, px]);
    }
    if (entries.length) {
      const res = await api.invoke('col:widths', sheet, entries);
      if (res === null || tok !== sheetToken) return;
      for (const [c, px] of entries) {
        if (px === null) delete info.colWidths[c]; else info.colWidths[c] = px;
      }
      buildGeometry();
      scheduleRender(true);
    }
    document.documentElement.dataset.autofitMs = String(Math.round(performance.now() - t0));
  }

  api.on('menu', (cmd, arg) => command(cmd, arg));
  api.on('i18n:changed', p => setStrings(p));

  grouptabs.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
  grouptabs.addEventListener('click', e => {
    const b = e.target.closest('button[data-group]');
    if (b) showGroup(b.dataset.group);
  });
  optionsEl.addEventListener('mousedown', e => {
    if (e.target.closest('button')) e.preventDefault();
    // the font size box: focus it explicitly with the whole value selected (typing replaces it)
    if (e.target.id === 'fontsize' && e.button === 0) {
      e.preventDefault();
      e.target.focus();
      e.target.select();
    }
  });
  optionsEl.addEventListener('click', e => {
    const dd = e.target.closest('button[data-menu]');
    if (dd) {
      if (menu && menu.anchor === dd) closeMenu(true);
      else openMenu(dd.dataset.menu, dd);
      return;
    }
    const arrow = e.target.closest('button[data-palette]');
    if (arrow) {
      if (palette && palette.cmd === arrow.dataset.palette) closePalette(true);
      else openPalette(arrow.dataset.palette);
      return;
    }
    const b = e.target.closest('button[data-cmd]');
    if (b) command(b.dataset.cmd);
  });

  // font size type-in: Return applies, Escape goes back to the grid
  optionsEl.addEventListener('keydown', e => {
    if (e.target.id !== 'fontsize') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = parseFloat(e.target.value.replace(',', '.'));
      editor.focus();
      if (v >= 1 && v <= 409) command('fontSize', { size: v }); else updateOptionState();
    } else if (e.key === 'Escape') { e.preventDefault(); editor.focus(); updateOptionState(); }
  });
  optionsEl.addEventListener('focusin', e => {
    if (e.target.id !== 'fontsize') return;
    hideQuick();
    if (editing) commitEdit().then(() => { e.target.focus(); e.target.select(); });
    e.target.select();
  });
  optionsEl.addEventListener('focusout', e => { if (e.target.id === 'fontsize') setTimeout(updateOptionState, 0); });

  // ------------------------------------------------------------ sheets

  function renderTabs() {
    tablist.innerHTML = sheets.map((n, i) => `<div class="tab${i === si ? ' active' : ''}" data-i="${i}">${esc(n)}</div>`).join('');
    const active = tablist.querySelector('.tab.active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  async function switchSheet(i, force = false) {
    // a formula being typed stays open: clicks on the other sheet insert Sheet!A1 references
    const keepEdit = editing && isFormulaEdit() && i !== si;
    if (editing && !keepEdit) await commitEdit();
    if (i === si && !force && info) return;
    if (info && sheets[si] !== undefined) {
      selBySheet.set(sheets[si], { act, anchor, focus, selMode, st: scroller.scrollTop, sl: scroller.scrollLeft });
    }
    si = i;
    sheetToken++;
    gen++;
    blocks = new Map();
    info = await api.invoke('sheet:info', si);
    rowsTotal = Math.max(info.rowCount + 100, 200);
    colsTotal = Math.max(info.colCount + 26, 26);
    applySheetView();
    buildGeometry();
    setMerges(info.merges);
    const saved = selBySheet.get(sheets[si]);
    if (saved) {
      ({ act, anchor, focus, selMode } = saved);
      scroller.scrollTop = saved.st;
      scroller.scrollLeft = saved.sl;
    } else {
      select(0, 0);
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }
    lastWin = '';
    renderTabs();
    onSelChange(false);
    scheduleRender(true);
    if (editing) {
      pt = null;
      if (editing.si === si) {
        if (editing.mode !== 'bar') showEditor();
      } else {
        editor.classList.add('away');
        if (document.activeElement !== formula) {
          const pos = editor.selectionStart;
          formula.focus();
          formula.setSelectionRange(pos, pos);
        }
      }
      updateFormulaUI();
    }
  }

  /** Frozen panes and zoom of the sheet on screen, from its info. */
  function applySheetView() {
    fr = info.freeze ? info.freeze.rows : 0;
    fc = info.freeze ? info.freeze.cols : 0;
    const z = (info.zoom || 100) / 100;
    if (z !== Z) { Z = z; styleCache = new Map(); }
    rowsTotal = Math.max(rowsTotal, fr + 100);
    colsTotal = Math.max(colsTotal, fc + 26);
    updateOptionState();
  }

  async function reloadSheet() {
    info = await api.invoke('sheet:info', si);
    rowsTotal = Math.max(rowsTotal, info.rowCount + 100);
    colsTotal = Math.max(colsTotal, info.colCount + 26);
    applySheetView();
    buildGeometry();
    setMerges(info.merges);
    sheetToken++;
    gen++;
    blocks = new Map();
    act = masterOf(act);
    onSelChange(false);
    scheduleRender(true);
  }

  tablist.addEventListener('mousedown', e => {
    const t = e.target.closest('.tab');
    if (!t || e.target.tagName === 'INPUT' || e.button !== 0) return;
    e.preventDefault();
    switchSheet(+t.dataset.i).then(() => { if (!editing) editor.focus(); });
  });

  function startRename(i) {
    const t = tablist.querySelector(`.tab[data-i="${i}"]`);
    if (!t) return;
    const input = document.createElement('input');
    input.className = 'tabedit';
    input.value = sheets[i];
    t.textContent = '';
    t.appendChild(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async ok => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (ok && name && name !== sheets[i]) {
        const res = await api.invoke('sheet:rename', i, name);
        if (res) {
          const saved = selBySheet.get(sheets[i]);
          if (saved) { selBySheet.delete(sheets[i]); selBySheet.set(res.sheets[i], saved); }
          sheets = res.sheets;
          afterChange();
        }
      }
      renderTabs();
      editor.focus();
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  tablist.addEventListener('dblclick', e => {
    const t = e.target.closest('.tab');
    if (t && e.target.tagName !== 'INPUT') startRename(+t.dataset.i);
  });

  async function addSheet() {
    if (editing) await commitEdit();
    const res = await api.invoke('sheet:add');
    if (!res) return;
    sheets = res.sheets;
    await switchSheet(res.index);
    editor.focus();
  }
  $('addsheet').addEventListener('mousedown', e => e.preventDefault());
  $('addsheet').addEventListener('click', addSheet);

  async function deleteSheet(i) {
    const res = await api.invoke('sheet:delete', i);
    if (!res) return;
    selBySheet.delete(sheets[i]);
    sheets = res.sheets;
    const next = i < si ? si - 1 : Math.min(si, sheets.length - 1);
    await switchSheet(next, true);
    afterChange();
    editor.focus();
  }

  tablist.addEventListener('contextmenu', async e => {
    e.preventDefault();
    const tab = e.target.closest('.tab');
    const i = tab ? +tab.dataset.i : si;
    const id = await popup([
      { id: 'rename', label: t('ctx.sheet.rename'), enabled: !!tab },
      { id: 'delete', label: t('ctx.sheet.delete'), enabled: !!tab && sheets.length > 1 },
      { type: 'separator' },
      { id: 'add', label: t('ctx.sheet.insert') },
    ]);
    if (id === 'rename') { await switchSheet(i); startRename(i); }
    else if (id === 'delete') deleteSheet(i);
    else if (id === 'add') addSheet();
  });

  // ------------------------------------------------------------ init

  I.hydrate(document.getElementById('tabrow'));
  I.hydrate(document.getElementById('zoomctl'));
  setStrings(api.i18n);

  window.addEventListener('resize', () => scheduleRender(true));
  // the strip's height follows the selected tab, so the grid also changes size without a window resize: redraw (and
  // re-place the quick bar) whenever the cell area changes size
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => scheduleRender(true)).observe(scroller);

  async function init() {
    editing = null;
    hideEditor();
    styles = { 0: {} };
    styleCache = new Map();
    selBySheet = new Map();
    copyRange = null;
    info = null;
    const [d, st] = await Promise.all([api.invoke('doc:init'), api.invoke('settings:get')]);
    if (st && st.values) {
      appSettings = st.values;
      quick.enabled = st.values.quickBar !== false;
      quick.usage = Object.assign({}, st.values.commandUsage);
    }
    sheets = d.sheets;
    si = 0;
    await switchSheet(0, true);
    editor.focus();
  }

  api.on('doc:reload', () => { init(); });

  api.on('smoke:run', async ({ address, input, check }) => {
    try {
      const p = parseRef(address);
      select(p.r, p.c);
      onSelChange();
      editor.value = input;
      editor.dispatchEvent(new Event('input'));
      await commitEdit(1, 0);
      const q = parseRef(check);
      let text = '';
      await waitFor(() => {
        const cell = getCell(q.r, q.c);
        const b = blocks.get(((q.r / BR) | 0) + ':' + ((q.c / BC) | 0));
        text = cell ? cell[2] : '';
        return b && b.gen === gen && [...cellsEl.children].some(el => el.textContent === text);
      }, 5000);
      const inDom = [...cellsEl.children].some(el => el.textContent === text);
      api.invoke('smoke:result', { ok: inDom && text !== '', checkText: text });
    } catch (err) {
      api.invoke('smoke:result', { ok: false, error: String(err && err.stack || err) });
    }
  });

  // with an opt-in error report: where the user was, as shapes only (no values, text or sheet names). cellRef goes to
  // main, which turns it into the active cell's kind and function names (src/core/diagshape.js) and drops it.
  let initDone = false;
  if (support && support.setContext) support.setContext(() => {
    const bk = n => n <= 1 ? String(n) : n <= 10 ? '2-10' : n <= 100 ? '11-100' : n <= 1000 ? '101-1000' : n <= 10000 ? '1001-10000' : '10000+';
    const rows = Math.abs(focus.r - anchor.r) + 1, cols = Math.abs(focus.c - anchor.c) + 1;
    return {
      loading: !initDone,
      cellRef: { sheet: si, row: act.r, col: act.c },
      grid: {
        sheets: sheets.length, activeSheet: si, selMode, selection: rows * cols === 1 ? 'cell' : 'range',
        selRows: bk(rows), selCols: bk(cols), editing: !!editing, frozenRows: bk(fr), frozenCols: bk(fc),
        zoom: Math.round(Z * 100), copyPending: !!copyRange, merges: bk(merges.length),
      },
    };
  });

  init().then(async () => {
    initDone = true;
    // merged cells (the sample's A1:D1 title) are drawn before any block data has arrived; count once the first
    // block replies are in and painted, or the number depends on IPC timing (1 vs 22)
    await waitFor(() => cellsEl.children.length > 0 && pending.size === 0 && !renderQueued, 2000);
    api.invoke('renderer:ready', { cells: cellsEl.children.length });
  }).catch(err => { if (support && support.caught) support.caught(err); console.error('init failed', err); });
})();
