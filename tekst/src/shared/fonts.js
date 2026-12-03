'use strict';
// The font list of the Type strip's font field (pure; tested by npm test).
//
// Without a bundled font pack SuperDoc 1.x offers only its baseline (Arial, Courier New, Times New Roman). Tekst gives
// it its own list (`modules.toolbar.fonts`): fonts that ship with both macOS and Windows, so nothing is bundled and a
// document set in one of them looks the same on either system. SuperDoc adds a document's own fonts to its baseline,
// but not to a custom list, so app.js adds them here (toolbarFonts(superdoc.fonts.getDocumentFontOptions())) whenever
// the document's font report changes.

// family -> CSS generic family (the fallback after it)
const FAMILIES = [
  ['Arial', 'sans-serif'],
  ['Courier New', 'monospace'],
  ['Georgia', 'serif'],
  ['Tahoma', 'sans-serif'],
  ['Times New Roman', 'serif'],
  ['Trebuchet MS', 'sans-serif'],
  ['Verdana', 'sans-serif'],
];

const norm = s => String(s == null ? '' : s).trim().toLowerCase();

// One dropdown row in SuperDoc's FontConfig shape: `label` is shown and is the family applied (first name of `key`),
// `key` the CSS stack, `props.style.fontFamily` the family the row is previewed in.
function option(label, key, preview) {
  return { label, key, fontWeight: 400, props: { style: { fontFamily: preview || key }, 'data-item': 'btn-fontFamily-option' } };
}

/**
 * The font field's options: Tekst's families plus the document's own fonts (SuperDoc DocumentFontOption:
 * { logicalFamily, previewFamily }) not already among them, sorted by name the way SuperDoc sorts its list.
 */
function toolbarFonts(documentOptions) {
  const list = FAMILIES.map(([name, generic]) => option(name, `${name}, ${generic}`));
  const seen = new Set(list.map(o => norm(o.label)));
  for (const d of Array.isArray(documentOptions) ? documentOptions : []) {
    const name = d && typeof d.logicalFamily === 'string' ? d.logicalFamily.trim() : '';
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    list.push(option(name, name, d.previewFamily || name));
  }
  return list.sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

// Whether two option lists show the same rows (so the toolbar need not be rebuilt).
function sameFonts(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((o, i) => o.label === b[i].label && o.key === b[i].key && o.props.style.fontFamily === b[i].props.style.fontFamily);
}

module.exports = { FAMILIES: FAMILIES.map(f => f[0]), toolbarFonts, sameFonts };
