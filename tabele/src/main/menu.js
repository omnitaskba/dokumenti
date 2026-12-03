'use strict';
// The native menu template, as a pure function of the platform (no Electron here: unit-tested in plain Node).
//
//   menuTemplate({ platform, t, appName, actions, recent, quickBar, report, updates }) -> Electron menu template
//     actions: { send(cmd, arg) -> click fn (forwards a command to the focused document's renderer),
//                about(), settings(), newDoc(), open(), close(), setQuickBar(checked) }
//     recent:  File > Open Recent items (built by main.js), quickBar: the View checkbox state
//     report:  Help > "Report a problem or request a feature…" (the shared support module's menuItem()), or null
//     updates: "Check for Updates…" (the shared updater's menuItem()), or null: macOS app menu under About, Windows Help
//
// macOS: the app menu (About, Settings…, Services, Hide…, Quit), a Window menu with the Mac-only roles and Help (Report a
// problem…). Windows/Linux have no app menu: Settings… and Exit are at the end of File, About (+ Report) is in Help, Window is left out
// (the title bar has minimise/maximise). Shortcuts that differ on Windows: see src/core/shortcuts.js.
const palette = require('../core/palette');
const numfmt = require('../core/numfmt');
const { isMac, menuLabel } = require('./platform');

const BORDER_KINDS = ['all', 'outside', 'thickOutside', 'bottom', 'top', 'left', 'right', 'none'];

/** Format > Text colour / Background colour: reset, a few named colours, and "More colours…" (palette popover). */
function colorSubmenu(t, send, cmd, kind, resetKey) {
  return [
    { id: cmd + ':reset', label: t(resetKey), click: send(cmd, { argb: null }) },
    { type: 'separator' },
    ...palette.NAMED[kind].map(c => ({ id: cmd + ':' + c.argb, label: t(c.labelKey), click: send(cmd, { argb: c.argb }) })),
    { type: 'separator' },
    { id: cmd + ':more', label: t('color.more'), click: send(cmd + 'Palette') },
  ];
}

/** Accelerators that differ per platform (labels: src/core/shortcuts.js WIN_OVERRIDES). */
function accelerators(platform) {
  const mac = isMac(platform);
  return {
    redo: mac ? 'Shift+CmdOrCtrl+Z' : 'Ctrl+Y',
    redoAlt: mac ? null : 'Shift+Ctrl+Z', // hidden second binding on Windows
    replace: mac ? 'Alt+CmdOrCtrl+F' : 'Ctrl+H',
    zoomReset: mac ? 'CmdOrCtrl+0' : undefined, // Windows: Ctrl+0 is Hide column (Excel), ⌃0 on the Mac
  };
}

function menuTemplate({ platform, t, appName, actions, recent = [], quickBar = true, report = null, updates = null }) {
  const mac = isMac(platform);
  const send = actions.send;
  const acc = accelerators(platform);
  const app_ = { app: appName };
  const appMenu = {
    label: appName,
    submenu: [
      { id: 'about', label: t('menu.app.about', app_), click: () => actions.about() },
      ...(updates ? [updates] : []),
      { type: 'separator' },
      { id: 'settings', label: t('menu.app.settings'), accelerator: 'CmdOrCtrl+,', click: () => actions.settings() },
      { type: 'separator' },
      { role: 'services', label: t('menu.app.services') },
      { type: 'separator' },
      { role: 'hide', label: t('menu.app.hide', app_) },
      { role: 'hideOthers', label: t('menu.app.hideOthers') },
      { role: 'unhide', label: t('menu.app.showAll') },
      { type: 'separator' },
      { role: 'quit', label: t('menu.app.quit', app_) },
    ],
  };
  const template = [
    ...(mac ? [appMenu] : []),
    {
      id: 'file',
      label: t('menu.file'),
      submenu: [
        { label: t('menu.file.new'), accelerator: 'CmdOrCtrl+N', click: () => actions.newDoc() },
        { label: t('menu.file.open'), accelerator: 'CmdOrCtrl+O', click: () => actions.open() },
        { id: 'openRecent', label: t('menu.file.openRecent'), submenu: recent },
        { type: 'separator' },
        { label: t('menu.file.close'), accelerator: 'CmdOrCtrl+W', click: () => actions.close() },
        // routed through the renderer so an in-progress cell edit is committed first
        { label: t('menu.file.save'), accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: t('menu.file.saveAs'), accelerator: 'Shift+CmdOrCtrl+S', click: send('saveAs') },
        { type: 'separator' },
        { id: 'exportPdf', label: t('menu.file.exportPdf'), accelerator: 'Shift+CmdOrCtrl+E', click: send('exportPdf') },
        { id: 'print', label: t('menu.file.print'), accelerator: 'CmdOrCtrl+P', click: send('print') },
        ...(mac ? [] : [
          { type: 'separator' },
          { id: 'settings', label: t('menu.app.settings'), accelerator: 'Ctrl+,', click: () => actions.settings() },
          { type: 'separator' },
          { id: 'quit', role: 'quit', label: t('menu.file.exit') },
        ]),
      ],
    },
    {
      id: 'edit',
      label: t('menu.edit'),
      submenu: [
        { label: t('menu.edit.undo'), accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: t('menu.edit.redo'), accelerator: acc.redo, click: send('redo') },
        ...(acc.redoAlt ? [{ label: t('menu.edit.redo'), accelerator: acc.redoAlt, click: send('redo'), visible: false, acceleratorWorksWhenHidden: true }] : []),
        { type: 'separator' },
        { label: t('menu.edit.cut'), accelerator: 'CmdOrCtrl+X', click: send('cut') },
        { label: t('menu.edit.copy'), accelerator: 'CmdOrCtrl+C', click: send('copy') },
        { label: t('menu.edit.paste'), accelerator: 'CmdOrCtrl+V', click: send('paste') },
        { label: t('menu.edit.selectAll'), accelerator: 'CmdOrCtrl+A', click: send('selectAll') },
        { type: 'separator' },
        { id: 'find', label: t('menu.edit.find'), submenu: [
          { id: 'findItem', label: t('menu.edit.findItem'), accelerator: 'CmdOrCtrl+F', click: send('find') },
          { id: 'replace', label: t('menu.edit.replace'), accelerator: acc.replace, click: send('replace') },
          { id: 'findNext', label: t('menu.edit.findNext'), accelerator: 'CmdOrCtrl+G', click: send('findNext') },
          { id: 'findPrev', label: t('menu.edit.findPrev'), accelerator: 'Shift+CmdOrCtrl+G', click: send('findPrev') },
        ] },
      ],
    },
    {
      id: 'format',
      label: t('menu.format'),
      submenu: [
        { label: t('menu.format.bold'), accelerator: 'CmdOrCtrl+B', click: send('bold') },
        { label: t('menu.format.italic'), accelerator: 'CmdOrCtrl+I', click: send('italic') },
        { id: 'underline', label: t('menu.format.underline'), accelerator: 'CmdOrCtrl+U', click: send('underline') },
        { id: 'strike', label: t('menu.format.strike'), accelerator: 'Shift+CmdOrCtrl+X', click: send('strike') },
        { type: 'separator' },
        { id: 'align', label: t('menu.format.align'), submenu: [
          { id: 'alignLeft', label: t('option.alignLeft'), accelerator: 'CmdOrCtrl+L', click: send('alignLeft') },
          { id: 'alignCenter', label: t('option.alignCenter'), accelerator: 'CmdOrCtrl+E', click: send('alignCenter') },
          { id: 'alignRight', label: t('option.alignRight'), accelerator: 'CmdOrCtrl+R', click: send('alignRight') },
          { type: 'separator' },
          { id: 'alignTop', label: t('option.alignTop'), click: send('alignTop') },
          { id: 'alignMiddle', label: t('option.alignMiddle'), click: send('alignMiddle') },
          { id: 'alignBottom', label: t('option.alignBottom'), click: send('alignBottom') },
        ] },
        { id: 'wrap', label: t('option.wrap'), click: send('wrap') },
        { id: 'mergeCenter', label: t('option.mergeCenter'), click: send('mergeCenter') },
        { id: 'unmerge', label: t('option.unmerge'), click: send('unmerge') },
        { type: 'separator' },
        { id: 'numFmt', label: t('menu.format.numFmt'), submenu: [
          ...numfmt.PRESETS.map(p => ({ id: 'numFmt:' + p, label: t('numfmt.' + p), click: send('numFmt', { preset: p }) })),
          { type: 'separator' },
          { id: 'decimalsUp', label: t('option.decimalsUp'), click: send('decimalsUp') },
          { id: 'decimalsDown', label: t('option.decimalsDown'), click: send('decimalsDown') },
          { id: 'thousands', label: t('option.thousands'), click: send('thousands') },
        ] },
        { id: 'borders', label: t('menu.format.borders'), submenu: BORDER_KINDS.map(k => ({ id: 'borders:' + k, label: t('border.' + k), click: send('borders', { kind: k }) })) },
        { type: 'separator' },
        { id: 'autoSum', label: t('menu.format.autoSum'), submenu: ['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX'].map(fn => ({ id: 'autoSum:' + fn, label: t('autosum.' + fn),
          accelerator: fn === 'SUM' ? 'Shift+CmdOrCtrl+T' : undefined, click: send('autoSum', { fn }) })) },
        { type: 'separator' },
        { id: 'textColor', label: t('menu.format.textColor'), submenu: colorSubmenu(t, send, 'textColor', 'font', 'color.automatic') },
        { id: 'fillColor', label: t('menu.format.fillColor'), submenu: colorSubmenu(t, send, 'fillColor', 'fill', 'color.noFill') },
        { type: 'separator' },
        { id: 'formatRow', label: t('menu.format.row'), submenu: [
          { id: 'rowHeight', label: t('menu.format.rowHeight'), click: send('rowHeight') },
          { id: 'rowAuto', label: t('menu.format.rowAuto'), click: send('rowAuto') },
          { type: 'separator' },
          { id: 'hideRow', label: t('menu.format.hide'), accelerator: 'Ctrl+9', click: send('hideRow') },
          { id: 'unhideRows', label: t('menu.format.unhide'), accelerator: 'Shift+Ctrl+9', click: send('unhideRows') },
        ] },
        { id: 'formatColumn', label: t('menu.format.column'), submenu: [
          { id: 'columnAuto', label: t('menu.format.columnAuto'), click: send('autofitSelected') },
          { type: 'separator' },
          { id: 'hideColumn', label: t('menu.format.hide'), accelerator: 'Ctrl+0', click: send('hideColumn') },
          { id: 'unhideColumns', label: t('menu.format.unhide'), accelerator: 'Shift+Ctrl+0', click: send('unhideColumns') },
        ] },
      ],
    },
    {
      id: 'data',
      label: t('menu.data'),
      submenu: [
        { id: 'sortAsc', label: t('menu.data.sortAsc'), click: send('sortAsc') },
        { id: 'sortDesc', label: t('menu.data.sortDesc'), click: send('sortDesc') },
        { type: 'separator' },
        { id: 'filter', label: t('menu.data.filter'), accelerator: 'Shift+CmdOrCtrl+L', click: send('filter') },
        { id: 'clearFilter', label: t('menu.data.clearFilter'), click: send('clearFilter') },
        { id: 'removeFilter', label: t('menu.data.removeFilter'), click: send('removeFilter') },
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        { id: 'autofitSelected', label: t('menu.view.autofitSelected'), click: send('autofitSelected') },
        { id: 'autofitAll', label: t('menu.view.autofitAll'), click: send('autofitAll') },
        { type: 'separator' },
        { id: 'freeze', label: t('menu.view.freeze'), submenu: [
          { id: 'freeze:topRow', label: t('freeze.topRow'), click: send('freeze', { kind: 'topRow' }) },
          { id: 'freeze:firstCol', label: t('freeze.firstCol'), click: send('freeze', { kind: 'firstCol' }) },
          { id: 'freeze:selection', label: t('freeze.selection'), click: send('freeze', { kind: 'selection' }) },
          { type: 'separator' },
          { id: 'freeze:unfreeze', label: t('freeze.unfreeze'), click: send('freeze', { kind: 'unfreeze' }) },
        ] },
        { type: 'separator' },
        { id: 'zoomIn', label: t('menu.view.zoomIn'), accelerator: 'CmdOrCtrl+=', click: send('zoomIn') },
        // ⌘+ (shift on most layouts) does the same, hidden from the menu like in other Mac apps
        { label: t('menu.view.zoomIn'), accelerator: 'CmdOrCtrl+Plus', click: send('zoomIn'), visible: false, acceleratorWorksWhenHidden: true },
        { id: 'zoomOut', label: t('menu.view.zoomOut'), accelerator: 'CmdOrCtrl+-', click: send('zoomOut') },
        { id: 'zoomReset', label: t('menu.view.zoomReset'), accelerator: acc.zoomReset, click: send('zoomReset') },
        { type: 'separator' },
        { id: 'quickBar', type: 'checkbox', label: t('menu.view.quickBar'), checked: quickBar !== false,
          click: item => actions.setQuickBar(item.checked) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.fullScreen') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: t('menu.view.devTools') },
      ],
    },
    ...(mac ? [{
      id: 'window',
      label: t('menu.window'),
      role: 'window',
      submenu: [
        { role: 'minimize', label: t('menu.window.minimize') },
        { role: 'zoom', label: t('menu.window.zoom') },
        { type: 'separator' },
        { role: 'front', label: t('menu.window.front') },
      ],
    }, ...(report ? [{ id: 'help', role: 'help', label: t('menu.help'), submenu: [report] }] : [])] : [{
      id: 'help',
      label: t('menu.help'),
      submenu: [
        { id: 'about', label: t('menu.app.about', app_), click: () => actions.about() },
        ...(updates ? [updates] : []),
        ...(report ? [{ type: 'separator' }, report] : []),
      ],
    }]),
  ];
  return mac ? template : escapeLabels(template, platform);
}

/** Windows/Linux: doubles "&" in every label ("Merge & centre"), see platform.menuLabel. */
function escapeLabels(items, platform) {
  return items.map(it => Object.assign({}, it, it.label !== undefined ? { label: menuLabel(it.label, platform) } : {},
    Array.isArray(it.submenu) ? { submenu: escapeLabels(it.submenu, platform) } : {}));
}

module.exports = { menuTemplate, accelerators, BORDER_KINDS };
