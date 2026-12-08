'use strict';
// Insert ▸ Text Box: the pure part (unit-tested by npm test; used by src/renderer/src/textbox.js and sd1.js).
//
// SuperDoc 1.47.2 keeps a Word text box (a DrawingML wps:wsp with txBox="1" and wps:txbx/w:txbxContent inside
// wp:anchor) as a block node `shapeContainer` (attrs: width/height and marginOffset { horizontal, top } in CSS px at
// 96 dpi, anchorData, strokeColor, …, and `drawingContent`: the original <w:drawing> as an xml-js element tree) holding
// a `shapeTextbox` with the box's paragraphs. On export it copies drawingContent, writes the size into wp:extent and
// a:xfrm/a:ext and marginOffset into wp:positionH / wp:positionV's wp:posOffset, puts the live paragraphs into
// w:txbxContent and wraps it as <w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps">…</w:r></w:p>.
// Here:
//   - units: emuToPx / pxToEmu (SuperDoc's own rounding: whole px, 9525 EMU each), clampBox, defaultBox;
//   - drawingXml: the <w:drawing> of a new text box (anchored, page-relative, in front of text, no fill, thin border)
//     as an xml-js tree (el / toXml), and setBorder / hasBorder on such a tree;
//   - the package fix-ups around SuperDoc's block model of a box (a block cannot sit inside a paragraph):
//     boxRunsFirst (on open: a box's run is moved to the start of its paragraph, so SuperDoc does not split the
//     paragraph in two around it; a paragraph holding nothing but boxes is marked, because SuperDoc drops it) and
//     mergeBoxParagraphs (on save: the paragraph SuperDoc writes for a box goes back into the paragraph after it,
//     as Word keeps it, unless it was a paragraph of its own; the marks are removed).

const EMU_PER_PX = 9525; // 914400 EMU per inch / 96 px per inch
const EMU_PER_PT = 12700;
const emuToPx = emu => Math.round(Number(emu) / EMU_PER_PX);
const pxToEmu = px => Math.round(Number(px) * EMU_PER_PX);

const MIN_SIZE = 20; // px, SuperDoc's resize minimum
const DEFAULT_SIZE = { w: 240, h: 96 }; // 2.5 × 1 inch

// A box { x, y, w, h } (px, page-relative) kept on a page { w, h }: no smaller than MIN_SIZE, no larger than the page,
// wholly on it. Whole px.
function clampBox(box, page) {
  const w = Math.round(Math.max(MIN_SIZE, Math.min(box.w, page.w)));
  const h = Math.round(Math.max(MIN_SIZE, Math.min(box.h, page.h)));
  const x = Math.round(Math.max(0, Math.min(box.x, page.w - w)));
  const y = Math.round(Math.max(0, Math.min(box.y, page.h - h)));
  return { x, y, w, h };
}

// Where a new box goes: centred across the text column (page minus margins), its top at the caret's line
// (caretY, px from the page's top; the top margin when unknown); on the page.
function defaultBox({ page, margins = { left: 96, right: 96, top: 96, bottom: 96 }, caretY = null, size = DEFAULT_SIZE }) {
  const colLeft = margins.left, colWidth = Math.max(MIN_SIZE, page.w - margins.left - margins.right);
  const w = Math.min(size.w, colWidth), h = size.h;
  const y = caretY == null ? margins.top : caretY;
  return clampBox({ x: colLeft + (colWidth - w) / 2, y, w, h }, page);
}

// ---- xml-js element trees (what SuperDoc's converter reads and writes) --------------------------------------------
const el = (name, attributes, elements) => ({ type: 'element', name, ...(attributes ? { attributes } : {}), ...(elements ? { elements } : {}) });
const txt = text => ({ type: 'text', text: String(text) });
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function toXml(node) {
  if (!node) return '';
  if (node.type === 'text') return esc(node.text);
  const attrs = Object.entries(node.attributes || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const kids = (node.elements || []).map(toXml).join('');
  return kids ? `<${node.name}${attrs}>${kids}</${node.name}>` : `<${node.name}${attrs}/>`;
}

const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const LINE_EMU = 9525; // 0.75 pt, Word's default text box border
const INSETS = { l: 91440, t: 45720, r: 91440, b: 45720 }; // Word's defaults (0.1" / 0.05")

const lineEl = border => (border
  ? el('a:ln', { w: String(LINE_EMU) }, [el('a:solidFill', null, [el('a:srgbClr', { val: '000000' })]), el('a:miter', { lim: '800000' }), el('a:headEnd'), el('a:tailEnd')])
  : el('a:ln', null, [el('a:noFill')]));

// The <w:drawing> of a new text box: box { x, y, w, h } in px from the page's top-left corner; id: a docPr id unique in
// the document; border: a thin black line (else none). In front of text (wrapNone), no fill. Word's own shape for a
// drawn text box, as in what Word 365 writes (without the VML fallback; SuperDoc writes the mc:Choice only).
function drawingXml({ box, id, border = true, name }) {
  const cx = String(pxToEmu(box.w)), cy = String(pxToEmu(box.h));
  const anchor = el('wp:anchor', {
    distT: '45720', distB: '45720', distL: '114300', distR: '114300', simplePos: '0', relativeHeight: String(251659264 + (id % 100000)),
    behindDoc: '0', locked: '0', layoutInCell: '1', allowOverlap: '1',
  }, [
    el('wp:simplePos', { x: '0', y: '0' }),
    el('wp:positionH', { relativeFrom: 'page' }, [el('wp:posOffset', null, [txt(pxToEmu(box.x))])]),
    el('wp:positionV', { relativeFrom: 'page' }, [el('wp:posOffset', null, [txt(pxToEmu(box.y))])]),
    el('wp:extent', { cx, cy }),
    el('wp:effectExtent', { l: '0', t: '0', r: '0', b: '0' }),
    el('wp:wrapNone'),
    el('wp:docPr', { id: String(id), name: name || `Text Box ${id}` }),
    el('wp:cNvGraphicFramePr'),
    el('a:graphic', { 'xmlns:a': A_NS }, [el('a:graphicData', { uri: WPS_URI }, [el('wps:wsp', null, [
      el('wps:cNvSpPr', { txBox: '1' }),
      el('wps:spPr', null, [
        el('a:xfrm', null, [el('a:off', { x: '0', y: '0' }), el('a:ext', { cx, cy })]),
        el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
        el('a:noFill'),
        lineEl(border),
      ]),
      el('wps:txbx', null, [el('w:txbxContent', null, [el('w:p')])]),
      el('wps:bodyPr', { rot: '0', vert: 'horz', wrap: 'square', lIns: String(INSETS.l), tIns: String(INSETS.t), rIns: String(INSETS.r), bIns: String(INSETS.b), anchor: 't', anchorCtr: '0' }, [el('a:noAutofit')]),
    ])])]),
  ]);
  return el('w:drawing', null, [anchor]);
}

// The shapeContainer / shapeTextbox attributes SuperDoc's importer gives such a box (what it paints from).
function nodeAttrs({ box, drawing, border = true }) {
  const anchor = drawing.elements[0];
  return {
    container: {
      kind: 'rect', width: box.w, height: box.h, marginOffset: { horizontal: box.x, top: box.y },
      anchorData: { hRelativeFrom: 'page', vRelativeFrom: 'page' }, wrap: { type: 'None', attrs: { behindDoc: false } },
      isAnchor: true, isTextBox: true, fillColor: null, strokeColor: border ? '#000000' : null, strokeWidth: border ? 0.75 : 0,
      rotation: 0, flipH: false, flipV: false, originalAttributes: { ...anchor.attributes }, drawingContent: drawing,
    },
    textbox: {
      textInsets: { top: emuToPx(INSETS.t * 10) / 10, right: emuToPx(INSETS.r * 10) / 10, bottom: emuToPx(INSETS.b * 10) / 10, left: emuToPx(INSETS.l * 10) / 10 },
      textVerticalAlign: 'top', attributes: {},
    },
  };
}

const find = (node, name) => {
  if (!node || typeof node !== 'object') return null;
  if (node.name === name) return node;
  for (const c of node.elements || []) { const f = find(c, name); if (f) return f; }
  return null;
};
const clone = o => JSON.parse(JSON.stringify(o));

// Does the box's shape have a visible line? (no a:ln: Word's default for a text box is a line, but SuperDoc paints none)
function hasBorder(drawing) {
  const ln = find(find(drawing, 'wps:spPr'), 'a:ln');
  return !!ln && !(ln.elements || []).some(e => e.name === 'a:noFill') && (ln.elements || []).some(e => /Fill$/.test(e.name));
}
// A copy of the drawing with its line set: border true → a 0.75 pt black line (an existing coloured line is kept as
// it is), false → a:ln with a:noFill.
function setBorder(drawing, border) {
  const d = clone(drawing);
  const spPr = find(d, 'wps:spPr');
  if (!spPr || (border && hasBorder(d))) return d;
  spPr.elements = spPr.elements || [];
  const i = spPr.elements.findIndex(e => e.name === 'a:ln');
  if (i >= 0) spPr.elements[i] = lineEl(border);
  else {
    // after the geometry and fill (CT_ShapeProperties: xfrm, geometry, fill, ln, effects, …)
    const after = spPr.elements.findIndex(e => /^a:(effectLst|effectDag|scene3d|sp3d|extLst)$/.test(e.name));
    spPr.elements.splice(after >= 0 ? after : spPr.elements.length, 0, lineEl(border));
  }
  return d;
}

// ---- package fix-ups on word/document.xml (string level) -----------------------------------------------------------
const OWN = 'tkSlovaOwnParagraph'; // temporary mark on a wp:anchor between open and save, never saved

// The end index (exclusive) of the element named `name` that opens at `start` (same-name nesting counted).
function elementEnd(xml, start, name) {
  const re = new RegExp(`<(/?)${name.replace(':', '\\:')}(?=[\\s/>])[^>]*?(/?)>`, 'g');
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(xml))) {
    if (m[1]) { depth--; if (depth === 0) return re.lastIndex; } else if (!m[2]) depth++; else if (depth === 0) return re.lastIndex;
  }
  return -1;
}
// Direct children of the element xml.slice(start, end) (start: its opening tag): [{ name, start, end }].
function childElements(xml, start, end) {
  const open = xml.indexOf('>', start) + 1;
  if (xml[open - 2] === '/') return [];
  const close = xml.lastIndexOf('</', end);
  const out = [];
  const re = /<([A-Za-z_][\w.-]*:?[\w.-]*)(?=[\s/>])/g;
  re.lastIndex = open;
  let m;
  while ((m = re.exec(xml)) && m.index < close) {
    if (xml[m.index + 1] === '/' || xml[m.index + 1] === '?' || xml[m.index + 1] === '!') continue;
    const e = elementEnd(xml, m.index, m[1]);
    if (e < 0) return out;
    out.push({ name: m[1], start: m.index, end: e });
    re.lastIndex = e;
  }
  return out;
}
// A run that holds a floating text box: <w:r> (optional rPr) + mc:AlternateContent whose Choice has a wp:anchor with a
// wps:txbx (or a bare w:drawing like that).
function isBoxRun(xml, r) {
  if (r.name !== 'w:r') return false;
  const s = xml.slice(r.start, r.end);
  return /<wp:anchor[\s>]/.test(s) && /<wps:txbx[\s>]/.test(s) && /txBox="1"/.test(s) && !/<w:t[\s>]/.test(s.replace(/<w:txbxContent[\s\S]*<\/w:txbxContent>/g, ''));
}
// A box position Word computes from where the run is in the paragraph (a character or a line): moving the run would move the box.
const runSensitive = s => /<wp:positionH\b[^>]*relativeFrom="character"/.test(s) || /<wp:positionV\b[^>]*relativeFrom="line"/.test(s);
const CONTENT = /<w:(t|tab|br|cr|sym|drawing|pict|object|fldChar|instrText|fldSimple|footnoteReference|endnoteReference|noBreakHyphen|softHyphen|ptab|commentReference)[\s/>]/;

// Every paragraph (outermost first) in xml: [{ start, end }], skipping those inside a text box's content.
function paragraphs(xml) {
  const out = [];
  const re = /<w:p(?=[\s>/])/g;
  let m;
  while ((m = re.exec(xml))) {
    const end = elementEnd(xml, m.index, 'w:p');
    if (end < 0) break;
    out.push({ start: m.index, end });
    re.lastIndex = end; // a box's own paragraphs are inside this one: not visited
  }
  return out;
}

// On open: in each paragraph, text-box runs go to the paragraph's start (after w:pPr), so SuperDoc lifts the box out
// as a block before the paragraph instead of cutting the paragraph in two; a paragraph with nothing but boxes gets its
// anchors marked. Paragraph lists inside tables, text boxes etc. are reached by recursion over the paragraph-holding
// containers SuperDoc imports (body, table cells, sdt content). Returns the same string when nothing changes.
function boxRunsFirst(xml) {
  if (!/txBox="1"/.test(xml)) return xml;
  let out = '', last = 0;
  for (const p of allParagraphs(xml)) {
    const kids = childElements(xml, p.start, p.end);
    const boxes = kids.filter(k => isBoxRun(xml, k));
    if (!boxes.length) continue;
    const rest = kids.filter(k => !boxes.includes(k) && k.name !== 'w:pPr');
    const onlyBoxes = !rest.some(k => CONTENT.test(xml.slice(k.start, k.end)));
    const movable = boxes.filter(b => !runSensitive(xml.slice(b.start, b.end)));
    if (onlyBoxes) {
      out += xml.slice(last, p.start) + xml.slice(p.start, p.end).replace(/<wp:anchor(?=[\s>])/g, `<wp:anchor ${OWN}="1"`);
      last = p.end;
      continue;
    }
    if (!movable.length) continue;
    const pPr = kids.find(k => k.name === 'w:pPr');
    const nonPr = kids.filter(k => k.name !== 'w:pPr');
    if (movable.every((b, n) => nonPr[n] === b)) continue; // already first
    const innerStart = pPr ? pPr.end : xml.indexOf('>', p.start) + 1;
    const closeStart = xml.lastIndexOf('</w:p>', p.end);
    let inner = '', at = innerStart;
    for (const b of movable) { inner += xml.slice(at, b.start); at = b.end; }
    inner += xml.slice(at, closeStart);
    out += xml.slice(last, p.start) + xml.slice(p.start, innerStart) + movable.map(b => xml.slice(b.start, b.end)).join('') + inner + xml.slice(closeStart, p.end);
    last = p.end;
  }
  return last ? out + xml.slice(last) : xml;
}
// Paragraphs of the body and of the containers inside it (tables, sdt), not those inside a box.
function allParagraphs(xml) {
  const out = [];
  const visit = (start, end) => {
    for (const k of childElements(xml, start, end)) {
      if (k.name === 'w:p') out.push(k);
      else if (/^w:(body|tbl|tr|tc|sdt|sdtContent|customXml|smartTag)$/.test(k.name)) visit(k.start, k.end);
    }
  };
  const b = xml.search(/<w:body[\s>]/);
  if (b >= 0) visit(b, elementEnd(xml, b, 'w:body'));
  return out.sort((a, c) => a.start - c.start);
}

// On save: a paragraph SuperDoc wrote for a box (nothing but text-box runs) is put back into the next paragraph, at
// its start (after w:pPr), unless the box's anchor is marked as having had a paragraph of its own; the marks go.
// Paragraphs are processed from the last to the first, so boxes in a row all end up in the paragraph after them.
function mergeBoxParagraphs(xml) {
  if (!/txBox="1"/.test(xml)) return xml;
  let s = xml;
  const ps = allParagraphs(s);
  for (let i = ps.length - 1; i >= 0; i--) {
    const p = ps[i];
    const kids = childElements(s, p.start, p.end);
    const content = kids.filter(k => k.name !== 'w:pPr');
    if (!content.length || !content.every(k => isBoxRun(s, k))) continue;
    if (s.slice(p.start, p.end).includes(OWN + '="1"')) continue;
    const gap = s.slice(p.end).match(/^\s*/)[0];
    const nextStart = p.end + gap.length;
    if (!/^<w:p[\s>/]/.test(s.slice(nextStart, nextStart + 6))) continue;
    const nextEnd = elementEnd(s, nextStart, 'w:p');
    if (nextEnd < 0) continue;
    const nk = childElements(s, nextStart, nextEnd);
    const npPr = nk.find(k => k.name === 'w:pPr');
    const runs = content.map(k => s.slice(k.start, k.end)).join('');
    let next;
    if (npPr) next = s.slice(nextStart, npPr.end) + runs + s.slice(npPr.end, nextEnd);
    else if (s[s.indexOf('>', nextStart) - 1] === '/') next = s.slice(nextStart, s.indexOf('>', nextStart) - 1).trimEnd() + '>' + runs + '</w:p>';
    else { const o = s.indexOf('>', nextStart) + 1; next = s.slice(nextStart, o) + runs + s.slice(o, nextEnd); }
    s = s.slice(0, p.start) + next + s.slice(nextEnd);
  }
  return orderTextBoxRunProperties(s.replace(new RegExp(` ${OWN}="1"`, 'g'), ''));
}

// Run properties in the schema's order (CT_RPr is a sequence; Word may refuse a file with them out of order). SuperDoc
// 1.47.2 writes a property set later after the ones a run had (text typed in a new box, then ⌘B: <w:szCs/><w:b/>).
// Used on the run properties inside text boxes when saving. Unknown children keep their place relative to each other.
const RPR_ORDER = ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo', 'w:rStyle', 'w:rFonts', 'w:b', 'w:bCs', 'w:i', 'w:iCs', 'w:caps', 'w:smallCaps',
  'w:strike', 'w:dstrike', 'w:outline', 'w:shadow', 'w:emboss', 'w:imprint', 'w:noProof', 'w:snapToGrid', 'w:vanish', 'w:webHidden',
  'w:color', 'w:spacing', 'w:w', 'w:kern', 'w:position', 'w:sz', 'w:szCs', 'w:highlight', 'w:u', 'w:effect', 'w:bdr', 'w:shd',
  'w:fitText', 'w:vertAlign', 'w:rtl', 'w:cs', 'w:em', 'w:lang', 'w:eastAsianLayout', 'w:specVanish', 'w:oMath', 'w:rPrChange'];
function orderRunProperties(xml) {
  return xml.replace(/<w:rPr>([\s\S]*?)<\/w:rPr>/g, (all) => {
    if (/<w:rPr>[\s\S]*<w:rPr[\s>]/.test(all)) return all; // a nested rPr (rPrChange): left alone
    const kids = childElements(all, 0, all.length);
    if (kids.length < 2) return all;
    const rank = n => (RPR_ORDER.indexOf(n) < 0 ? RPR_ORDER.length - 1 : RPR_ORDER.indexOf(n));
    const sorted = kids.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k.name) - rank(b.k.name) || a.i - b.i).map(x => all.slice(x.k.start, x.k.end));
    return '<w:rPr>' + sorted.join('') + '</w:rPr>';
  });
}
// orderRunProperties on the contents of every text box (w:txbxContent) in xml.
const orderTextBoxRunProperties = xml => xml.replace(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g, orderRunProperties);

module.exports = {
  orderRunProperties, orderTextBoxRunProperties,
  EMU_PER_PX, EMU_PER_PT, MIN_SIZE, DEFAULT_SIZE, OWN,
  emuToPx, pxToEmu, clampBox, defaultBox, el, txt, toXml, drawingXml, nodeAttrs, hasBorder, setBorder,
  boxRunsFirst, mergeBoxParagraphs, elementEnd, childElements, allParagraphs,
};
