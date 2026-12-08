'use strict';
// Insert ▸ Page Number: the pure part (tested by npm test). The renderer side, which reads and writes the header and
// footer parts through SuperDoc, is src/renderer/src/page-numbers.js.
//
// A page number is a paragraph of its own in a header or footer part, made of real fields (SuperDoc's `page-number`
// and `total-page-number` nodes, saved as PAGE / NUMPAGES complex fields) and, for "Page 1 of 3", literal text around
// them. Such a paragraph is recognised again (to be replaced, moved or removed) by its content alone: a PAGE field, or
// one of the languages' "Page {n} of {total}" texts around a PAGE and a NUMPAGES field, and nothing else. A page-number
// paragraph Word wrote the same way (just the number) is therefore reused too, never doubled.
//
//   buildParagraph({ format, align, template, styleId }) -> ProseMirror JSON of the paragraph
//   describeParagraph(paragraphJson, templates)           -> { format, align } when it is a page-number paragraph, else null
//   planPart(docJson, { add, header, templates })         -> { doc, changed, had }: the part's JSON with every page-number
//                                                           paragraph removed and, when `add` ({ format, align, template })
//                                                           is given, the new one in the first one's place (else at the
//                                                           top of a header, the bottom of a footer)
//
// format: 'page' ("1") | 'pageOfTotal' ("Page 1 of 3"); align: 'left' | 'center' | 'right';
// template: the language's "Page {n} of {total}" text; templates: every language's (to recognise either).

const PAGE = '\u0001';
const TOTAL = '\u0002';
const FORMATS = ['page', 'pageOfTotal'];
const ALIGNS = ['left', 'center', 'right'];

const run = text => ({ type: 'run', content: [{ type: 'text', text }] });

// "Page {n} of {total}" -> ['Page ', PAGE, ' of ', TOTAL]
function templateParts(template) {
  const out = [];
  const re = /\{(n|total)\}/g;
  let last = 0, m;
  while ((m = re.exec(template))) {
    if (m.index > last) out.push(template.slice(last, m.index));
    out.push(m[1] === 'n' ? PAGE : TOTAL);
    last = re.lastIndex;
  }
  if (last < template.length) out.push(template.slice(last));
  return out;
}

function buildParagraph({ format, align, template, styleId }) {
  const parts = format === 'pageOfTotal' ? templateParts(template || 'Page {n} of {total}') : [PAGE];
  const content = parts.map(p => (p === PAGE ? { type: 'page-number', attrs: { instruction: 'PAGE' } }
    : p === TOTAL ? { type: 'total-page-number', attrs: { instruction: 'NUMPAGES' } } : run(p)));
  const paragraphProperties = { justification: ALIGNS.includes(align) ? align : 'center' };
  if (styleId) paragraphProperties.styleId = styleId;
  return { type: 'paragraph', attrs: { paragraphProperties }, content };
}

// The paragraph's content as text with PAGE / TOTAL marks for the fields; null if it holds anything else.
function signature(p) {
  if (!p || p.type !== 'paragraph') return null;
  let s = '';
  for (const n of p.content || []) {
    if (n.type === 'page-number') s += PAGE;
    else if (n.type === 'total-page-number') s += TOTAL;
    else if (n.type === 'run') {
      for (const c of n.content || []) {
        if (c.type !== 'text') return null;
        s += c.text || '';
      }
    } else if (n.type === 'text') s += n.text || '';
    else return null;
  }
  return s;
}

function alignOf(p) {
  const pp = (p.attrs && p.attrs.paragraphProperties) || {};
  const j = pp.justification || (p.attrs && p.attrs.textAlign);
  if (j === 'center') return 'center';
  if (j === 'right' || j === 'end') return 'right';
  return 'left';
}

function describeParagraph(p, templates = []) {
  const s = signature(p);
  if (s == null) return null;
  if (s === PAGE) return { format: 'page', align: alignOf(p) };
  if (templates.some(t => templateParts(t).join('') === s)) return { format: 'pageOfTotal', align: alignOf(p) };
  return null;
}

const isEmptyParagraph = p => p && p.type === 'paragraph' && !(p.content || []).length;

function planPart(doc, { add = null, header = false, templates = [] } = {}) {
  const blocks = (doc && doc.content) || [];
  const kept = [];
  let at = -1;
  let first = null; // the first page-number paragraph (kept as it is when it already is what is asked for)
  let styleId = null;
  for (const b of blocks) {
    if (describeParagraph(b, templates)) { if (at < 0) { at = kept.length; first = b; } continue; }
    if (!styleId && b.type === 'paragraph') styleId = ((b.attrs && b.attrs.paragraphProperties) || {}).styleId || null;
    kept.push(b);
  }
  const had = at >= 0;
  let content = kept;
  if (add) {
    const same = first && signature(first) === signature(buildParagraph(add)) && alignOf(first) === (ALIGNS.includes(add.align) ? add.align : 'center');
    const para = same ? first : buildParagraph({ ...add, styleId: add.styleId || styleId });
    if (kept.every(isEmptyParagraph)) content = [para]; // an empty part: the number is its only line
    else {
      const i = had ? at : header ? 0 : kept.length;
      content = [...kept.slice(0, i), para, ...kept.slice(i)];
    }
  }
  if (!content.length) content = [{ type: 'paragraph' }];
  const next = { ...doc, content };
  return { doc: next, changed: JSON.stringify(next.content) !== JSON.stringify(blocks), had };
}

// Header / footer parts in effect per section: a section without its own reference uses the previous section's (OOXML).
//   sections: [{ headerRefs: { default, first, even }, footerRefs: {…} }] -> [{ header: { default, first, even }, footer: {…} }]
function effectiveRefs(sections) {
  const carry = { header: {}, footer: {} };
  return sections.map((s) => {
    const out = { header: {}, footer: {} };
    for (const kind of ['header', 'footer']) {
      const own = (kind === 'header' ? s.headerRefs : s.footerRefs) || {};
      for (const v of ['default', 'first', 'even']) {
        if (own[v]) carry[kind][v] = own[v];
        out[kind][v] = carry[kind][v] || null;
      }
    }
    return out;
  });
}

// What happens to each part in effect: Map refId -> { kind, add }. A page number goes into every part of the chosen kind
// (default and even pages, and the first page of a section with a different first page), except the first page of the
// document when hideFirst is set. Every other part only loses its page number. settings null: remove everywhere.
//   sections: [{ titlePage, headerRefs, footerRefs }]; settings: { kind: 'header' | 'footer', hideFirst } | null
function partRoles(sections, settings) {
  const eff = effectiveRefs(sections);
  const roles = new Map();
  const put = (refId, kind, add) => {
    if (!refId) return;
    const r = roles.get(refId);
    roles.set(refId, { kind, add: !!(add || (r && r.add)) });
  };
  sections.forEach((s, i) => {
    for (const kind of ['header', 'footer']) {
      const mine = !!settings && settings.kind === kind;
      put(eff[i][kind].default, kind, mine);
      put(eff[i][kind].even, kind, mine);
      put(eff[i][kind].first, kind, mine && !!s.titlePage && !(settings.hideFirst && i === 0));
    }
  });
  return roles;
}

module.exports = { FORMATS, ALIGNS, templateParts, buildParagraph, describeParagraph, planPart, effectiveRefs, partRoles };
