// Every icon in Tekst's own UI comes from the Dokumenti icon pack (../dokumenti-ui/icons, copied to
// generated/icons.js by scripts/sync-ui.js and loaded before this bundle as the global DokumentiIcons).
// Markup names icons with data-dk-icon="name"; no icon geometry lives in Tekst.
const pack = () => window.DokumentiIcons;

// SVG string for a pack icon (options as DokumentiIcons.svg: label, size, className, standalone).
export function icon(name, options) {
  return pack().svg(name, options);
}

// Renders every [data-dk-icon] below root (idempotent; call again after DOM updates).
export function hydrateIcons(root = document) {
  pack().hydrate(root);
}

// SuperDoc's toolbar glyphs, replaced through its public modules.toolbar.icons option (keys are SuperDoc
// 1.x's icon ids, super-editor's toolbarIcons; values the pack's names). standalone: SuperDoc's CSS fills
// toolbar SVGs, so the stroke style is inlined. Alignment and list buttons swap their icon to the
// chosen option's glyph, so the dropdown options' ids are mapped too.
const SUPERDOC_ICONS = {
  undo: 'undo', redo: 'redo', bold: 'bold', italic: 'italic', underline: 'underline', strikethrough: 'strikethrough',
  color: 'text-color', highlight: 'highlight', paintbrush: 'styles',
  alignLeft: 'align-left', alignCenter: 'align-center', alignRight: 'align-right', alignJustify: 'align-justify',
  bulletList: 'list-bullet', bulletListDisc: 'list-bullet', bulletListCircle: 'list-bullet', bulletListSquare: 'list-bullet',
  numberedList: 'list-numbered', numberedListDecimal: 'list-numbered', numberedListDecimalParen: 'list-numbered',
  numberedListUpperRoman: 'list-numbered', numberedListLowerRoman: 'list-numbered', numberedListUpperAlpha: 'list-numbered',
  numberedListUpperAlphaParen: 'list-numbered', numberedListLowerAlpha: 'list-numbered', numberedListLowerAlphaParen: 'list-numbered',
  indentLeft: 'indent-decrease', indentRight: 'indent-increase',
  lineHeight: 'line-spacing', copyFormat: 'format-painter', clearFormatting: 'clear-formatting',
  link: 'link', linkInput: 'link', removeLink: 'unlink', openLink: 'external-link', image: 'image', table: 'table', tableActions: 'table-properties',
  addRowBefore: 'insert-row', addRowAfter: 'insert-row-below', addColumnBefore: 'insert-column',
  addColumnAfter: 'insert-column-right', deleteRow: 'delete-row', deleteColumn: 'delete-column', deleteTable: 'delete',
  mergeCells: 'merge-cells', splitCell: 'unmerge-cells', deleteBorders: 'borders-none', fixTables: 'repair',
  dropdownCaretDown: 'chevron-down', dropdownCaretUp: 'chevron-up', colorOptionCheck: 'check', overflow: 'more-vertical',
  search: 'find', pageBreak: 'page-break', ruler: 'ruler', formattingMarks: 'formatting-marks', tableOfContents: 'table-of-contents',
  directionLtr: 'direction-ltr', directionRtl: 'direction-rtl', cut: 'cut', copy: 'copy', paste: 'paste', ai: 'ai',
};

export function superdocToolbarIcons() {
  const out = {};
  for (const [id, name] of Object.entries(SUPERDOC_ICONS)) out[id] = pack().svg(name, { standalone: true });
  return out;
}
