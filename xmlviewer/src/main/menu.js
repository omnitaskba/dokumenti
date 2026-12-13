'use strict';
// The native menu template, as a pure function of the platform (no Electron here: unit-tested in plain Node), on the
// pattern of Skripta's src/main/menu.js. XML Prikaz only views files: no New, Save, Undo or Print.
//
//   menuTemplate({ platform, t, actions, recent, report, update }) -> Electron menu template
//     actions: { send(cmd) -> click fn (forwards a command to the focused window's page), about(), settings(), open(), close() }
//     recent:  File ▸ Open Recent items (built by main.js)
//     report:  Help ▸ "Report a problem or request a feature…" (the shared support module's menuItem()), or null
//     update:  "Check for Updates…" (the shared updater's menuItem()): after About (macOS app menu / Windows Help), or null
//
// macOS: the app menu (About, Check for Updates, Settings…, Services, Hide…, Quit), a Window menu and Help.
// Windows/Linux have no app menu: Settings… and Exit are at the end of File, About (+ Report) in Help, no Window menu;
// "&" in labels is doubled. Page shortcuts (⌥⌘C, ⌘F, ⌘G, ⌘E, ⌘1…⌘4) are handled in the page (registerAccelerator:
// false); the menu shows them and runs the command when clicked. Copy is the copy role (the page answers the copy event).
const { isMac, menuLabel } = require('./platform');
const shortcuts = require('../shared/shortcuts');

function menuTemplate({ platform, t, actions, recent = [], report = null, update = null }) {
  const mac = isMac(platform);
  const send = actions.send;
  const acc = a => shortcuts.accelerator(a, platform);
  const pageItem = (id, label, accelerator, cmd) => ({ id, label, accelerator: acc(accelerator), registerAccelerator: false, click: send(cmd) });
  const appMenu = {
    label: 'XML Prikaz',
    submenu: [
      { id: 'about', label: t('menu.app.about'), click: () => actions.about() },
      ...(update ? [update] : []),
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
        { id: 'open', label: t('menu.file.open'), accelerator: 'CmdOrCtrl+O', click: () => actions.open() },
        { id: 'openRecent', label: t('menu.file.openRecent'), submenu: recent },
        { type: 'separator' },
        { id: 'close', label: t('menu.file.close'), accelerator: 'CmdOrCtrl+W', click: () => actions.close() },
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
        { role: 'cut', label: t('menu.edit.cut') },
        { id: 'copy', role: 'copy', label: t('menu.edit.copy') },
        pageItem('copyPath', t('menu.edit.copyPath'), 'Alt+CmdOrCtrl+C', 'copyPath'),
        { role: 'paste', label: t('menu.edit.paste') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
        { type: 'separator' },
        pageItem('find', t('menu.edit.find'), 'CmdOrCtrl+F', 'find'),
        pageItem('findNext', t('menu.edit.findNext'), 'CmdOrCtrl+G', 'findNext'),
        pageItem('findPrevious', t('menu.edit.findPrevious'), 'Shift+CmdOrCtrl+G', 'findPrevious'),
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        pageItem('expandAll', t('menu.view.expandAll'), 'CmdOrCtrl+E', 'expandAll'),
        pageItem('collapseAll', t('menu.view.collapseAll'), 'Shift+CmdOrCtrl+E', 'collapseAll'),
        { type: 'separator' },
        ...[1, 2, 3, 4].map(d => pageItem('depth' + d, t('menu.view.depth', { n: d }), 'CmdOrCtrl+' + d, 'depth' + d)),
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.fullscreen') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: t('menu.view.devtools') },
      ],
    },
    ...(mac ? [{
      role: 'windowMenu',
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.window.minimize') },
        { role: 'zoom', label: t('menu.window.zoom') },
        { type: 'separator' },
        { role: 'front', label: t('menu.window.front') },
      ],
    }, { id: 'help', role: 'help', label: t('menu.help'), submenu: report ? [report] : [] }] : [{
      id: 'help',
      label: t('menu.help'),
      submenu: [
        { id: 'about', label: t('menu.app.about'), click: () => actions.about() },
        ...(update ? [update] : []),
        ...(report ? [{ type: 'separator' }, report] : []),
      ],
    }]),
  ];
  return mac ? template : escapeLabels(template, platform);
}

/** Windows/Linux: doubles "&" in every label, see platform.menuLabel. */
function escapeLabels(items, platform) {
  return items.map(it => Object.assign({}, it, it.label !== undefined ? { label: menuLabel(it.label, platform) } : {},
    Array.isArray(it.submenu) ? { submenu: escapeLabels(it.submenu, platform) } : {}));
}

module.exports = { menuTemplate };
