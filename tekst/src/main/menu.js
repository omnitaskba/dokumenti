'use strict';
// The native menu template, as a pure function of the platform (no Electron here: unit-tested in plain Node).
// Adapted from the sibling app Tabele (src/main/menu.js); not shared code.
//
//   menuTemplate({ platform, t, actions, recent, spelling, report, updates }) -> Electron menu template
//     actions: { send(cmd) -> click fn (forwards a command to the focused document's renderer),
//                about(), settings(), newDoc(), open(), close(), setSpelling(checked) }
//     recent:  File > Open Recent items (built by main.js); spelling: the Edit checkbox state
//     report:  Help > "Report a problem or request a feature…" (the shared support module's menuItem()), or null
//     updates: "Check for Updates…" (the shared updater's menuItem()), or null: macOS app menu under About, Windows Help
//
// macOS (unchanged from before the Windows port): the app menu (About, Check for Updates…, Settings…, Services,
// Hide…, Quit), a Window menu with the Mac-only roles, and Help (Report a problem…). Windows/Linux have no app menu:
// Settings… and Exit are at the end of File; About, Check for Updates… and Report a problem… are in Help; there is no
// Window menu (the title bar has minimise/maximise). Labels have "&" doubled (mnemonic marker).
//
// Editor shortcuts are handled inside the page (src/shared/shortcuts.js commandForKey); their menu items only display
// the shortcut (registerAccelerator: false) and run the same command when picked with the mouse. The other
// accelerators (New, Open, Close, Save, Save As, Export as PDF, Print, Settings) are real menu accelerators.
const { isMac, menuLabel } = require('./platform');

/** Accelerators that differ per platform (labels: src/shared/shortcuts.js WIN_OVERRIDES). */
function accelerators(platform) {
  const mac = isMac(platform);
  return {
    redo: mac ? 'Shift+CmdOrCtrl+Z' : 'Ctrl+Y',
    findReplace: mac ? 'Alt+CmdOrCtrl+F' : 'Ctrl+H', // never Ctrl+Alt on Windows: that is AltGr
    pastePlain: mac ? 'Alt+Shift+CmdOrCtrl+V' : 'Ctrl+Shift+V', // macOS also takes ⇧⌘V (src/shared/shortcuts.js)
  };
}

function menuTemplate({ platform, t, actions, recent = [], spelling = true, report = null, updates = null }) {
  const mac = isMac(platform);
  const send = actions.send;
  const acc = accelerators(platform);
  const editorItem = (label, accelerator, cmd) => ({ label, accelerator, registerAccelerator: false, click: send(cmd) });
  const appMenu = {
    label: t('app.name'), // "Slova" (macOS shows CFBundleName here anyway)
    submenu: [
      { id: 'about', label: t('menu.app.about'), click: () => actions.about() },
      ...(updates ? [updates] : []),
      { type: 'separator' },
      { id: 'settings', label: t('menu.app.settings'), accelerator: 'CmdOrCtrl+,', click: () => actions.settings() },
      { type: 'separator' },
      { role: 'services', label: t('menu.app.services') },
      { type: 'separator' },
      { role: 'hide', label: t('menu.app.hide') },
      { role: 'hideOthers', label: t('menu.app.hideOthers') },
      { role: 'unhide', label: t('menu.app.showAll') },
      { type: 'separator' },
      { role: 'quit', label: t('menu.app.quit') },
    ],
  };
  const template = [
    ...(mac ? [appMenu] : []),
    {
      id: 'file',
      label: t('menu.file'),
      submenu: [
        { id: 'new', label: t('menu.file.new'), accelerator: 'CmdOrCtrl+N', click: () => actions.newDoc() },
        { id: 'open', label: t('menu.file.open'), accelerator: 'CmdOrCtrl+O', click: () => actions.open() },
        { id: 'openRecent', label: t('menu.file.openRecent'), submenu: recent },
        { type: 'separator' },
        { id: 'close', label: t('menu.file.close'), accelerator: 'CmdOrCtrl+W', click: () => actions.close() },
        { id: 'save', label: t('menu.file.save'), accelerator: 'CmdOrCtrl+S', click: send('save') },
        { id: 'saveAs', label: t('menu.file.saveAs'), accelerator: 'Shift+CmdOrCtrl+S', click: send('saveAs') },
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
        editorItem(t('menu.edit.undo'), 'CmdOrCtrl+Z', 'undo'),
        editorItem(t('menu.edit.redo'), acc.redo, 'redo'),
        { type: 'separator' },
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { id: 'pastePlain', ...editorItem(t(mac ? 'menu.edit.pasteMatchStyle' : 'menu.edit.pastePlain'), acc.pastePlain, 'pastePlain') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
        { type: 'separator' },
        { id: 'find', ...editorItem(t('menu.edit.find'), 'CmdOrCtrl+F', 'find') },
        { id: 'findReplace', ...editorItem(t('menu.edit.findReplace'), acc.findReplace, 'findReplace') },
        editorItem(t('menu.edit.findNext'), 'CmdOrCtrl+G', 'findNext'),
        editorItem(t('menu.edit.findPrevious'), 'Shift+CmdOrCtrl+G', 'findPrevious'),
        { type: 'separator' },
        { id: 'spelling', label: t('menu.edit.spelling'), type: 'checkbox', checked: spelling, click: item => actions.setSpelling(item.checked) },
        { id: 'wordCount', label: t('menu.edit.wordCount'), click: send('wordCount') },
      ],
    },
    {
      id: 'insert',
      label: t('menu.insert'),
      submenu: [
        { id: 'pageBreak', ...editorItem(t('menu.insert.pageBreak'), 'CmdOrCtrl+Enter', 'pageBreak') },
        { id: 'link', ...editorItem(t('menu.insert.link'), 'CmdOrCtrl+K', 'link') },
        { id: 'pageNumber', label: t('menu.insert.pageNumber'), click: send('pageNumber') },
        { id: 'textBox', label: t('menu.insert.textBox'), click: send('textBox') },
      ],
    },
    {
      id: 'format',
      label: t('menu.format'),
      submenu: [
        editorItem(t('menu.format.bold'), 'CmdOrCtrl+B', 'bold'),
        editorItem(t('menu.format.italic'), 'CmdOrCtrl+I', 'italic'),
        editorItem(t('menu.format.underline'), 'CmdOrCtrl+U', 'underline'),
        editorItem(t('menu.format.strikethrough'), 'Shift+CmdOrCtrl+X', 'strikethrough'),
        { type: 'separator' },
        editorItem(t('menu.format.alignLeft'), 'CmdOrCtrl+L', 'alignLeft'),
        editorItem(t('menu.format.alignCenter'), 'CmdOrCtrl+E', 'alignCenter'),
        editorItem(t('menu.format.alignRight'), 'CmdOrCtrl+R', 'alignRight'),
        editorItem(t('menu.format.justify'), 'CmdOrCtrl+J', 'justify'),
        { type: 'separator' },
        editorItem(t('menu.format.bulletList'), 'Shift+CmdOrCtrl+8', 'bulletList'),
        editorItem(t('menu.format.numberedList'), 'Shift+CmdOrCtrl+7', 'numberedList'),
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        editorItem(t('menu.view.zoomIn'), 'CmdOrCtrl+=', 'zoomIn'),
        editorItem(t('menu.view.zoomOut'), 'CmdOrCtrl+-', 'zoomOut'),
        editorItem(t('menu.view.actualSize'), 'CmdOrCtrl+0', 'zoomReset'),
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.fullscreen') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: t('menu.view.devtools') },
      ],
    },
    ...(mac ? [
      {
        role: 'windowMenu',
        label: t('menu.window'),
        submenu: [
          { role: 'minimize', label: t('menu.window.minimize') },
          { role: 'zoom', label: t('menu.window.zoom') },
          { type: 'separator' },
          { role: 'front', label: t('menu.window.front') },
        ],
      },
      { id: 'help', role: 'help', label: t('menu.help'), submenu: report ? [report] : [] },
    ] : [{
      id: 'help',
      label: t('menu.help'),
      submenu: [
        { id: 'about', label: t('menu.app.about'), click: () => actions.about() },
        ...(updates ? [updates] : []),
        ...(report ? [{ type: 'separator' }, report] : []),
      ],
    }]),
  ];
  return mac ? template : escapeLabels(template, platform);
}

/** Windows/Linux: doubles "&" in every label (file names in Open Recent, translations), see platform.menuLabel. */
function escapeLabels(items, platform) {
  return items.map(it => Object.assign({}, it, it.label !== undefined ? { label: menuLabel(it.label, platform) } : {},
    Array.isArray(it.submenu) ? { submenu: escapeLabels(it.submenu, platform) } : {}));
}

module.exports = { menuTemplate, accelerators };
