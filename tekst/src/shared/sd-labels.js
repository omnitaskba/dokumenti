'use strict';
// Accessible names of SuperDoc's toolbar controls in the UI language (pure; tested by npm test).
//
// SuperDoc 1.x takes its toolbar TOOLTIPS from the `texts` option (Tekst passes superdoc.toolbar.* from its i18n files),
// but the aria-labels are fixed English strings in its item definitions (`attributes: { ariaLabel: 'Bold' }`, the
// alignment and bullet-style pickers, the table actions) and it has no locale option for them. The renderer
// (app.js, localizeSuperDocLabels) rewrites those English names on the controls adopted into the Type strip and on their
// dropdowns and tooltips; this table says what each English name becomes. Keys are SuperDoc 1.47.2's exact strings
// (test/run.js checks that they still occur in the installed SuperDoc).

// SuperDoc's English aria-label -> Tekst i18n key
const ARIA = {
  'Undo': 'superdoc.toolbar.undo',
  'Redo': 'superdoc.toolbar.redo',
  'Linked styles': 'superdoc.toolbar.linkedStyles',
  'Font family': 'superdoc.toolbar.fontFamily',
  'Font size': 'superdoc.toolbar.fontSize',
  'Bold': 'superdoc.toolbar.bold',
  'Italic': 'superdoc.toolbar.italic',
  'Underline': 'superdoc.toolbar.underline',
  'Strikethrough': 'superdoc.toolbar.strikethrough',
  'Color': 'superdoc.toolbar.color',
  'Highlight': 'superdoc.toolbar.highlight',
  'Text align': 'superdoc.toolbar.textAlign',
  'Align left': 'menu.format.alignLeft',
  'Align center': 'menu.format.alignCenter',
  'Align right': 'menu.format.alignRight',
  'Justify': 'menu.format.justify',
  'Line height': 'superdoc.toolbar.lineHeight',
  'Bullet list': 'superdoc.toolbar.bulletList',
  'Numbered list': 'superdoc.toolbar.numberedList',
  'Opaque circle': 'superdoc.aria.opaqueCircle',
  'Outline circle': 'superdoc.aria.outlineCircle',
  'Opaque square': 'superdoc.aria.opaqueSquare',
  'Left indent': 'superdoc.toolbar.indentLeft',
  'Right indent': 'superdoc.toolbar.indentRight',
  'Table actions': 'superdoc.toolbar.tableActions',
  'Add row before': 'superdoc.toolbar.addRowBefore',
  'Add row after': 'superdoc.toolbar.addRowAfter',
  'Add column before': 'superdoc.toolbar.addColumnBefore',
  'Add column after': 'superdoc.toolbar.addColumnAfter',
  'Delete row': 'superdoc.toolbar.deleteRow',
  'Delete column': 'superdoc.toolbar.deleteColumn',
  'Delete table': 'superdoc.toolbar.deleteTable',
  'Delete cell and table borders': 'superdoc.toolbar.removeBorders',
  'Merge cells': 'superdoc.toolbar.mergeCells',
  'Split cells': 'superdoc.toolbar.splitCell',
  'Fix tables': 'superdoc.toolbar.fixTables',
  'Copy formatting': 'superdoc.toolbar.copyFormat',
  'Clear formatting': 'superdoc.toolbar.clearFormatting',
};

// The "(disabled)" note SuperDoc appends to a disabled control's tooltip
const DISABLED = '(disabled)';

// What SuperDoc's template literal makes of an option without a label
const NO_OPTION = /^\s*(undefined|null)?\s*$/;

/**
 * The UI-language name for one of SuperDoc's English aria-labels, or null if it is not one of the toolbar's.
 * Besides the plain names SuperDoc derives two forms: "<name> options" (a split button's or the font field's arrow)
 * and "<name> - <option>" (a dropdown entry, SuperDoc's `${ariaLabel} - ${option.label}`: the option is already shown
 * in the UI language, or is a font name (any font, the document's own included) or a number). A dropdown whose only
 * entry is a rendered panel without a label (alignment, list styles, table actions) gets "<name> - undefined" from
 * SuperDoc: that is just "<name>". No result ever contains "undefined".
 */
function ariaLabel(en, t) {
  if (typeof en !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(ARIA, en)) return t(ARIA[en]);
  let m = /^(.+) options$/.exec(en);
  if (m && Object.prototype.hasOwnProperty.call(ARIA, m[1])) return t('superdoc.aria.options', { label: t(ARIA[m[1]]) });
  m = /^(.+?) - ([\s\S]*)$/.exec(en);
  if (m && Object.prototype.hasOwnProperty.call(ARIA, m[1])) return NO_OPTION.test(m[2]) ? t(ARIA[m[1]]) : `${t(ARIA[m[1]])} - ${m[2]}`;
  return null;
}

module.exports = { ARIA, DISABLED, ariaLabel };
