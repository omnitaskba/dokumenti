'use strict';
// The native menu template, as a pure function of the platform (no Electron here: unit-tested in plain Node).
//
//   menuTemplate({ platform, t, actions, recent, state, report }) -> Electron menu template
//     actions: { send(cmd) -> click fn (forwards a command to the focused window's renderer), about(), settings(),
//                newDoc(), open(), close(), setting(patch) }
//     recent:  File ▸ Open Recent items (built by main.js); state: { spelling, showTitlePage, treatment }
//     report:  Help ▸ "Report a problem or request a feature…" (the shared support module's menuItem()), or null
//     update:  "Check for Updates…" (the shared updater's menuItem()): after About (macOS app menu / Windows Help), or null
//
// macOS: the app menu (About, Settings…, Services, Hide…, Quit), a Window menu and Help. Windows/Linux have no app
// menu: Settings… and Exit are at the end of File, About (+ Report) is in Help, and there is no Window menu (the
// title bar has minimise/maximise); "&" in labels is doubled. Shortcuts that differ on Windows: src/shared/shortcuts.js.
const { isMac, menuLabel } = require('./platform');
const shortcuts = require('../shared/shortcuts');

const ELEMENT_KEYS = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot'];

function menuTemplate({ platform, t, actions, recent = [], state = {}, report = null, update = null }) {
  const mac = isMac(platform);
  const send = actions.send;
  const acc = a => shortcuts.accelerator(a, platform);
  // editing shortcuts are handled inside the page; the menu displays them and runs the command when clicked
  const editorItem = (label, accelerator, cmd) => ({ label, accelerator: acc(accelerator), registerAccelerator: false, click: send(cmd) });
  const appMenu = {
    label: 'Skripta',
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
        { id: 'new', label: t('menu.file.new'), accelerator: 'CmdOrCtrl+N', click: () => actions.newDoc() },
        { id: 'open', label: t('menu.file.open'), accelerator: 'CmdOrCtrl+O', click: () => actions.open() },
        { id: 'openRecent', label: t('menu.file.openRecent'), submenu: recent },
        { type: 'separator' },
        { id: 'close', label: t('menu.file.close'), accelerator: 'CmdOrCtrl+W', click: () => actions.close() },
        { id: 'save', label: t('menu.file.save'), accelerator: 'CmdOrCtrl+S', click: send('save') },
        { id: 'saveAs', label: t('menu.file.saveAs'), accelerator: 'Shift+CmdOrCtrl+S', click: send('saveAs') },
        { type: 'separator' },
        { id: 'titlePage', label: t('menu.file.titlePage'), click: send('titlePage') },
        { type: 'separator' },
        { id: 'exportPdf', label: t('menu.file.exportPdf'), accelerator: 'Shift+CmdOrCtrl+E', click: send('exportPdf') },
        { id: 'export', label: t('menu.file.export'), submenu: [
          { id: 'exportTreatmentPdf', label: t('menu.file.exportTreatmentPdf'), click: send('exportTreatmentPdf') },
        ] },
        { id: 'print', label: t('menu.file.print'), accelerator: 'CmdOrCtrl+P', click: send('print') },
        { id: 'printTreatment', label: t('menu.file.printTreatment'), click: send('printTreatment') },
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
        { id: 'redo', ...editorItem(t('menu.edit.redo'), 'Shift+CmdOrCtrl+Z', 'redo') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
        { type: 'separator' },
        { id: 'find', ...editorItem(t('menu.edit.find'), 'CmdOrCtrl+F', 'find') },
        { id: 'findReplace', ...editorItem(t('menu.edit.findReplace'), 'Alt+CmdOrCtrl+F', 'findReplace') },
        { id: 'findNext', ...editorItem(t('menu.edit.findNext'), 'CmdOrCtrl+G', 'findNext') },
        { id: 'findPrevious', ...editorItem(t('menu.edit.findPrevious'), 'Shift+CmdOrCtrl+G', 'findPrevious') },
        { type: 'separator' },
        { id: 'renameCharacter', label: t('menu.edit.renameCharacter'), click: send('renameCharacter') },
        { type: 'separator' },
        { id: 'spelling', label: t('menu.edit.spelling'), type: 'checkbox', checked: !!state.spelling, click: item => actions.setting({ spelling: item.checked }) },
        { id: 'statistics', label: t('menu.edit.statistics'), click: send('statistics') },
      ],
    },
    {
      id: 'insert',
      label: t('menu.insert'),
      submenu: [
        { id: 'pageBreak', ...editorItem(t('menu.insert.pageBreak'), 'CmdOrCtrl+Enter', 'pageBreak') },
        { type: 'separator' },
        { id: 'note', label: t('menu.insert.note'), click: send('note') },
      ],
    },
    {
      id: 'format',
      label: t('menu.format'),
      submenu: [
        ...ELEMENT_KEYS.map((k, i) => ({ id: 'el-' + k, ...editorItem(t('el.' + k), 'CmdOrCtrl+' + (i + 1), 'el:' + k) })),
        { id: 'el-lyrics', label: t('el.lyrics'), click: send('el:lyrics') },
        { type: 'separator' },
        editorItem(t('menu.format.bold'), 'CmdOrCtrl+B', 'bold'),
        editorItem(t('menu.format.italic'), 'CmdOrCtrl+I', 'italic'),
        editorItem(t('menu.format.underline'), 'CmdOrCtrl+U', 'underline'),
        { type: 'separator' },
        { id: 'dual', ...editorItem(t('menu.format.dual'), 'CmdOrCtrl+D', 'dual') },
        { id: 'centered', label: t('menu.format.centered'), click: send('centered') },
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      submenu: [
        { id: 'treatment', type: 'checkbox', checked: !!state.treatment, ...editorItem(t('menu.view.treatment'), 'Shift+CmdOrCtrl+T', 'toggleTreatment') },
        { id: 'showTitlePage', label: t('menu.view.showTitlePage'), type: 'checkbox', checked: !!state.showTitlePage, click: item => actions.setting({ showTitlePage: item.checked }) },
        { type: 'separator' },
        { id: 'navigator', label: t('menu.view.navigator'), click: send('navigator') },
        { type: 'separator' },
        editorItem(t('menu.view.zoomIn'), 'CmdOrCtrl+=', 'zoomIn'),
        editorItem(t('menu.view.zoomOut'), 'CmdOrCtrl+-', 'zoomOut'),
        editorItem(t('menu.view.actualSize'), 'CmdOrCtrl+0', 'zoomReset'),
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.view.fullscreen') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: t('menu.view.devtools') },
      ],
    },
    // Treatment (after View, as the Treatment tab follows Page): the view switch (the same command and shortcut as
    // View ▸ Treatment), the AI suggestions, the scene summary, export and print (also in File)
    {
      id: 'treatmentMenu',
      label: t('menu.treatment'),
      submenu: [
        { id: 'treatmentView', type: 'checkbox', checked: !!state.treatment, ...editorItem(t('menu.treatment.view'), 'Shift+CmdOrCtrl+T', 'toggleTreatment') },
        { type: 'separator' },
        { id: 'aiSuggestSummary', label: t('menu.insert.aiSuggestSummary'), click: send('aiSuggestSummary') },
        { id: 'aiSuggestAllSummaries', label: t('menu.insert.aiSuggestAllSummaries'), click: send('aiSuggestAllSummaries') },
        { id: 'addSummary', ...editorItem(t('menu.insert.summary'), 'Alt+CmdOrCtrl+S', 'addSummary') },
        { type: 'separator' },
        { id: 'treatmentExportPdf', label: t('filemenu.exportTreatmentPdf'), click: send('exportTreatmentPdf') },
        { id: 'treatmentPrint', label: t('menu.file.printTreatment'), click: send('printTreatment') },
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

module.exports = { menuTemplate, ELEMENT_KEYS };
