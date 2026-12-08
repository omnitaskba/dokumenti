'use strict';
// The children of every <w:sectPr> in word/document.xml put into the order the OOXML schema requires (CT_SectPr is a
// sequence; Word may refuse a file whose section properties are out of order). Pure, tested by npm test; used when a
// document whose section properties Slova changed is saved (src/renderer/src/sd1.js orderSectionProperties).
//
// SuperDoc 1.47.2's section writers append what they add at the end: a header / footer reference or <w:titlePg/>
// added by Insert ▸ Page Number would otherwise come after <w:pgSz>, <w:docGrid>, … Elements the schema does not list
// here keep their relative order, at the end.
//
//   orderSectPr(xml) -> xml (the same string when nothing had to move)

const ORDER = ['w:headerReference', 'w:footerReference', 'w:footnotePr', 'w:endnotePr', 'w:type', 'w:pgSz', 'w:pgMar',
  'w:paperSrc', 'w:pgBorders', 'w:lnNumType', 'w:pgNumType', 'w:cols', 'w:formProt', 'w:vAlign', 'w:noEndnote',
  'w:titlePg', 'w:textDirection', 'w:bidi', 'w:rtlGutter', 'w:docGrid', 'w:printerSettings', 'w:sectPrChange'];
// header and footer references are one choice group in the schema: they keep their own order among themselves
const rank = name => (name === 'w:footerReference' ? 0 : ORDER.indexOf(name) < 0 ? ORDER.length : ORDER.indexOf(name));

const TAG = /<(\/?)([A-Za-z_][\w.:-]*)\b[^>]*?(\/?)>/g;

// Top-level child elements of an element's inner XML: [{ name, xml }], or null when it is not plain elements.
function children(inner) {
  const out = [];
  let depth = 0, start = -1, name = null, last = 0, m;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(inner))) {
    const [all, close, tag, self] = m;
    if (depth === 0) {
      if (close || inner.slice(last, m.index).trim()) return null; // stray text or an unmatched end tag
      start = m.index; name = tag;
      if (self) { out.push({ name, xml: all }); last = TAG.lastIndex; continue; }
      depth = 1;
      continue;
    }
    if (self) continue;
    depth += close ? -1 : 1;
    if (depth === 0) { out.push({ name, xml: inner.slice(start, TAG.lastIndex) }); last = TAG.lastIndex; }
  }
  if (depth !== 0 || inner.slice(last).trim()) return null;
  return out;
}

function orderSectPr(xml) {
  if (typeof xml !== 'string' || !xml.includes('<w:sectPr')) return xml;
  let out = '', pos = 0;
  const open = /<w:sectPr(?=[\s>/])[^>]*>/g;
  let m;
  while ((m = open.exec(xml))) {
    if (m[0].endsWith('/>')) continue;
    // the matching </w:sectPr> (a <w:sectPrChange> holds a <w:sectPr> of its own)
    const scan = /<w:sectPr(?=[\s>/])[^>]*?(\/?)>|<\/w:sectPr>/g;
    scan.lastIndex = open.lastIndex;
    let depth = 1, s, end = -1;
    while ((s = scan.exec(xml))) {
      if (s[0] === '</w:sectPr>') { if (--depth === 0) { end = s.index; break; } } else if (!s[1]) depth++;
    }
    if (end < 0) break;
    const inner = xml.slice(open.lastIndex, end);
    const kids = children(inner);
    if (kids) {
      const sorted = kids.map((k, i) => ({ ...k, i })).sort((a, b) => rank(a.name) - rank(b.name) || a.i - b.i);
      if (sorted.some((k, i) => k.i !== i)) {
        out += xml.slice(pos, open.lastIndex) + sorted.map(k => k.xml).join('');
        pos = end;
      }
    }
    open.lastIndex = end + '</w:sectPr>'.length;
  }
  return pos === 0 ? xml : out + xml.slice(pos);
}

module.exports = { orderSectPr };
