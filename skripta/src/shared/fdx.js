'use strict';
// Final Draft (.fdx) import/export. Includes a small tolerant XML reader.
const { createDoc, normalizeDoc } = require('./model');
const { ELEMENTS } = require('./layout');

// ---------- XML reader ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (_) { return m; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
  });
}

// Returns the root element: { name, attrs, children: [element | string] }.
function parseXML(xml) {
  const root = { name: '#document', attrs: {}, children: [] };
  const stack = [root];
  const s = String(xml).replace(/^﻿/, '');
  let i = 0;
  const n = s.length;
  const top = () => stack[stack.length - 1];
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { top().children.push(decodeEntities(s.slice(i))); break; }
    if (lt > i) top().children.push(decodeEntities(s.slice(i, lt)));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) {
      const e = s.indexOf(']]>', lt + 9);
      top().children.push(s.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (s[lt + 1] === '?') { const e = s.indexOf('?>', lt + 2); i = e < 0 ? n : e + 2; continue; }
    if (s[lt + 1] === '!') {
      // DOCTYPE (may contain an internal subset in [ ])
      let j = lt + 2;
      let depth = 0;
      for (; j < n; j++) {
        if (s[j] === '[') depth++;
        else if (s[j] === ']') depth--;
        else if (s[j] === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt);
      const name = s.slice(lt + 2, e < 0 ? n : e).trim();
      // pop to the matching element (tolerate mismatches)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; break; }
      }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // start tag: scan respecting quoted attribute values
    let j = lt + 1;
    let q = null;
    for (; j < n; j++) {
      const c = s[j];
      if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
    }
    let body = s.slice(lt + 1, j);
    i = j + 1;
    let selfClose = false;
    if (body.endsWith('/')) { selfClose = true; body = body.slice(0, -1); }
    const nm = /^\s*([^\s/>]+)/.exec(body);
    if (!nm) continue;
    const el = { name: nm[1], attrs: {}, children: [] };
    const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"']+))/g;
    const rest = body.slice(nm[0].length);
    let m;
    while ((m = re.exec(rest))) el.attrs[m[1]] = decodeEntities(m[3] != null ? m[3] : m[4] != null ? m[4] : m[5]);
    top().children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}

const kids = (el, name) => (el ? el.children.filter((c) => typeof c !== 'string' && (!name || c.name === name)) : []);
const kid = (el, name) => kids(el, name)[0];
function textOf(el) {
  let s = '';
  for (const c of el.children) s += typeof c === 'string' ? c : textOf(c);
  return s;
}

// ---------- import ----------
const TYPE_IN = {
  'scene heading': 'scene', action: 'action', general: 'action', character: 'character',
  parenthetical: 'parenthetical', dialogue: 'dialogue', transition: 'transition', shot: 'shot', lyrics: 'lyrics'
};

function paragraphRuns(p) {
  const runs = [];
  for (const t of kids(p, 'Text')) {
    const style = (t.attrs.Style || '').split('+').map((x) => x.trim().toLowerCase());
    const r = { text: textOf(t) };
    if (style.includes('bold')) r.bold = true;
    if (style.includes('italic')) r.italic = true;
    if (style.includes('underline')) r.underline = true;
    runs.push(r);
  }
  return runs;
}

function importParagraph(p, blocks, dualCtx) {
  const dd = kid(p, 'DualDialogue');
  if (dd) {
    if (p.attrs.StartsNewPage === 'Yes') blocks.push({ type: 'page_break', runs: [] });
    importDual(dd, blocks);
    return;
  }
  const type = TYPE_IN[(p.attrs.Type || 'Action').toLowerCase()] || 'action';
  const runs = paragraphRuns(p);
  if (p.attrs.StartsNewPage === 'Yes') {
    blocks.push({ type: 'page_break', runs: [] });
    if (type === 'action' && runs.every((r) => !r.text)) return; // empty page-break carrier paragraph
  }
  const b = { type, runs };
  if (type === 'scene' && p.attrs.Number) b.sceneNumber = p.attrs.Number;
  if (type === 'action' && (p.attrs.Alignment || '').toLowerCase() === 'center') b.centered = true;
  if (type === 'character' && dualCtx) { dualCtx.chars++; if (dualCtx.chars === 2) b.dual = true; }
  blocks.push(b);
  // Final Draft's own scene summary -> the synopsis run right after the heading (Skripta's scene summary)
  if (type === 'scene') {
    const summary = kid(kid(p, 'SceneProperties'), 'Summary');
    for (const sp of kids(summary, 'Paragraph')) {
      const sr = paragraphRuns(sp).filter((r) => r.text);
      if (sr.some((r) => r.text.trim())) blocks.push({ type: 'synopsis', runs: sr.map((r) => ({ text: r.text })) });
    }
  }
}

function importDual(dd, blocks) {
  const ctx = { chars: 0 };
  for (const p of kids(dd, 'Paragraph')) importParagraph(p, blocks, ctx);
}

// a title-page line in the lower block that holds the version
const VERSION_RE = /^(version|verzija)\b/i;

const TOP_BLANKS = 16;
const CREDIT_RE = /\bby\b|^written|^story|^screenplay|^teleplay|^napisa|^scenarij|^scenarist|^autor|^prema\b/i;
const SOURCE_RE = /^based on|^from |^adapted|^inspired|^prema\b|^po motivima/i;

// Centred paragraphs are read as blocks separated by blank paragraphs. Skripta writes the number of blanks before a
// block by its role, so its own pages come back exactly: title, 2 blanks + credit, 1 blank + author (3 blanks when there
// is no credit), 4 blanks + source. Final Draft's default page (title, blank, "Written by", blank, author) and other
// layouts fall back on order and wording.
function importTitlePage(tpEl, doc) {
  const tp = doc.titlePage;
  const content = kid(tpEl, 'Content') || tpEl;
  const paras = kids(content, 'Paragraph').map((p) => ({ text: paragraphRuns(p).map((r) => r.text).join('').trim(), align: (p.attrs.Alignment || 'Left').toLowerCase() }));
  const blocks = []; // { lines, gap } gap = blank centred paragraphs before the block
  let gap = 0;
  let open = null;
  const contact = [];
  for (const p of paras) {
    if (p.align === 'center' || p.align === 'centre') {
      if (!p.text) { gap++; open = null; continue; }
      if (open) open.lines.push(p.text);
      else { open = { lines: [p.text], gap }; blocks.push(open); }
      gap = 0;
      continue;
    }
    if (!p.text) continue;
    if (VERSION_RE.test(p.text)) {
      // "Version 3" (as written by serialize) -> "3"; any other "Version …"/"Verzija …" line is kept whole
      const v = /^Version (.+)$/.exec(p.text);
      tp.version = tp.version ? tp.version + '\n' + p.text : (v ? v[1] : p.text);
    } else if (p.align === 'right') {
      tp.draftDate = tp.draftDate ? tp.draftDate + '\n' + p.text : p.text;
    } else {
      const m = /^\[([^\]]+)\]\s*(.*)$/.exec(p.text);
      if (m) tp.extra.push([m[1], m[2]]);
      else contact.push(p.text);
    }
  }
  tp.contact = contact.join('\n');
  if (!blocks.length) return;
  // Skripta starts the page with TOP_BLANKS blanks; a first block after TOP_BLANKS + 2/3/4 is a page without a title
  const lead = blocks[0].gap - TOP_BLANKS;
  let rest = blocks;
  if (lead >= 2 && lead <= 4) blocks[0].gap = lead;
  else { tp.title = blocks[0].lines.join('\n'); rest = blocks.slice(1); }
  // a credit written on the line just above the author, with no blank between ("Written by" / "Jane Doe")
  if (rest.length && rest[0].gap !== 2 && rest[0].gap !== 3 && rest[0].lines.length > 1 && CREDIT_RE.test(rest[0].lines[0]) && rest[0].lines[0].length < 40 &&
      !(rest.length > 1 && rest[1].gap === 1)) {
    const b = rest.shift();
    rest.unshift({ lines: [b.lines[0]], gap: b.gap }, { lines: b.lines.slice(1), gap: 1 });
  }
  const text = (b) => b.lines.join('\n');
  let cut = rest.findIndex((b) => b.gap >= 4);
  if (cut < 0) {
    if (rest.length >= 3) cut = 2;
    else if (rest.length === 2 && rest[1].gap >= 2 && (SOURCE_RE.test(rest[1].lines[0]) || rest[0].gap === 2)) cut = 1;
    else cut = rest.length;
  }
  const pre = rest.slice(0, cut);
  const src = rest.slice(cut);
  if (src.length) tp.source = src.map(text).join('\n');
  if (pre.length >= 2) {
    tp.credit = text(pre[0]);
    tp.author = pre.slice(1).map(text).join('\n');
  } else if (pre.length === 1) {
    const b0 = pre[0];
    if (b0.gap === 2) tp.credit = text(b0);
    else if (b0.gap === 3) tp.author = text(b0);
    else if (b0.lines.length === 1 && CREDIT_RE.test(b0.lines[0])) tp.credit = text(b0);
    else tp.author = text(b0);
  }
}

function parse(xmlString) {
  const root = parseXML(xmlString);
  const fd = kid(root, 'FinalDraft') || root;
  const doc = createDoc();
  const content = kid(fd, 'Content');
  if (content) for (const p of kids(content, 'Paragraph')) importParagraph(p, doc.blocks, null);
  const tpEl = kid(fd, 'TitlePage');
  if (tpEl) importTitlePage(tpEl, doc);
  return normalizeDoc(doc);
}

// ---------- export ----------
const TYPE_OUT = {
  scene: 'Scene Heading', action: 'Action', character: 'Character', parenthetical: 'Parenthetical',
  dialogue: 'Dialogue', transition: 'Transition', shot: 'Shot', lyrics: 'Lyrics'
};

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // strip characters not allowed in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}

function textXML(runs) {
  if (!runs.length) return '<Text></Text>';
  return runs.map((r) => {
    const st = [];
    if (r.bold) st.push('Bold');
    if (r.italic) st.push('Italic');
    if (r.underline) st.push('Underline');
    return '<Text' + (st.length ? ' Style="' + st.join('+') + '"' : '') + '>' + esc(r.text) + '</Text>';
  }).join('');
}

// Split runs at '\n' into one run list per line (Final Draft paragraphs hold no line breaks).
function splitLines(runs) {
  const lines = [[]];
  for (const r of runs) {
    const parts = r.text.split('\n');
    parts.forEach((t, k) => {
      if (k > 0) lines.push([]);
      if (t) lines[lines.length - 1].push(Object.assign({}, r, { text: t }));
    });
  }
  return lines;
}

const SETTINGS = [
  // [type, element key, spaceBefore(pt), style, return key, shortcut]
  ['General', 'action', 0, '', 'General', '0'],
  ['Scene Heading', 'scene', 24, 'AllCaps', 'Action', '1'],
  ['Action', 'action', 12, '', 'Action', '2'],
  ['Character', 'character', 12, 'AllCaps', 'Dialogue', '3'],
  ['Parenthetical', 'parenthetical', 0, '', 'Dialogue', '4'],
  ['Dialogue', 'dialogue', 0, '', 'Action', '5'],
  ['Transition', 'transition', 12, 'AllCaps', 'Scene Heading', '6'],
  ['Shot', 'shot', 12, 'AllCaps', 'Action', '7'],
  ['Lyrics', 'lyrics', 0, 'Italic', 'Character', '8']
];

function elementSettings() {
  return SETTINGS.map(([type, key, before, style, ret, sc]) => {
    const e = ELEMENTS[key];
    const left = e.indent.toFixed(2);
    const right = ((e.col + e.width) / 10).toFixed(2);
    const align = e.align === 'right' ? 'Right' : 'Left';
    return '  <ElementSettings Type="' + type + '">\n' +
      '    <FontSpec AdornmentStyle="0" Background="#FFFFFFFFFFFF" Color="#000000000000" Font="Courier Final Draft" RevisionID="0" Size="12" Style="' + style + '"/>\n' +
      '    <ParagraphSpec Alignment="' + align + '" FirstIndent="0.00" Leading="Regular" LeftIndent="' + left + '" RightIndent="' + right + '" SpaceBefore="' + before + '" Spacing="1" StartsNewPage="No"/>\n' +
      '    <Behavior PaginateAs="' + type + '" ReturnKey="' + ret + '" Shortcut="' + sc + '"/>\n' +
      '  </ElementSettings>';
  }).join('\n');
}

function titlePageXML(tp) {
  const paras = [];
  const P = (align, text) => {
    paras.push('      <Paragraph Alignment="' + align + '" FirstIndent="0.00" Leading="Regular" LeftIndent="1.00" RightIndent="7.50" SpaceBefore="0" Spacing="1" StartsNewPage="No">\n' +
      '        <Text>' + esc(text) + '</Text>\n      </Paragraph>');
  };
  const lines = (v) => (v ? String(v).split('\n') : []);
  for (let k = 0; k < TOP_BLANKS; k++) P('Center', '');
  lines(tp.title).forEach((l) => P('Center', l));
  // blank counts mark the role of each block for importTitlePage
  const blanks = (n) => { for (let k = 0; k < n; k++) P('Center', ''); };
  if (tp.credit) { blanks(2); lines(tp.credit).forEach((l) => P('Center', l)); }
  if (tp.author) { blanks(tp.credit ? 1 : 3); lines(tp.author).forEach((l) => P('Center', l)); }
  if (tp.source) { blanks(4); lines(tp.source).forEach((l) => P('Center', l)); }
  for (let k = 0; k < 12; k++) P('Left', '');
  for (const [k, v] of tp.extra || []) P('Left', '[' + k + '] ' + v);
  lines(tp.contact).forEach((l) => P('Left', l));
  if (tp.version) P('Right', VERSION_RE.test(tp.version) ? tp.version : 'Version ' + tp.version);
  lines(tp.draftDate).forEach((l) => P('Right', l));
  return '  <TitlePage>\n    <Content>\n' + paras.join('\n') + '\n    </Content>\n  </TitlePage>';
}

function serialize(inputDoc) {
  const doc = normalizeDoc(inputDoc);
  const blocks = doc.blocks;
  const out = [];
  let newPage = false;
  const para = (b, runs, indent, summary) => {
    const attrs = ['Type="' + TYPE_OUT[b.type] + '"'];
    if (b.type === 'scene' && b.sceneNumber) attrs.push('Number="' + esc(b.sceneNumber) + '"');
    if (b.centered) attrs.push('Alignment="Center"');
    if (newPage) { attrs.push('StartsNewPage="Yes"'); newPage = false; }
    // a scene's summary goes into Final Draft's own scene properties, as Final Draft writes them
    const props = summary && summary.length ? '<SceneProperties Title=""><Summary>' +
      summary.map((t) => '<Paragraph><Text>' + esc(t) + '</Text></Paragraph>').join('') + '</Summary></SceneProperties>' : '';
    return indent + '<Paragraph ' + attrs.join(' ') + '>' + textXML(runs) + props + '</Paragraph>';
  };
  const emit = (b, indent, target, summary) => {
    splitLines(b.runs).forEach((runs, k) => target.push(para(b, runs, indent, k === 0 ? summary : null)));
  };
  // Precompute dual dialogue spans: [leftStart, end) for each right-side character.
  const dualStart = new Map(); // index of left character -> end index (exclusive)
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type !== 'character' || !blocks[i].dual) continue;
    let l = i - 1;
    while (l >= 0 && (blocks[l].type === 'dialogue' || blocks[l].type === 'parenthetical' || blocks[l].type === 'lyrics')) l--;
    if (l < 0 || blocks[l].type !== 'character' || dualStart.has(l)) continue;
    let e = i + 1;
    while (e < blocks.length && (blocks[e].type === 'dialogue' || blocks[e].type === 'parenthetical' || blocks[e].type === 'lyrics')) e++;
    dualStart.set(l, e);
  }
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'page_break') {
      if (newPage) out.push('    <Paragraph Type="Action" StartsNewPage="Yes"><Text></Text></Paragraph>');
      newPage = true;
      continue;
    }
    if (!TYPE_OUT[b.type]) continue; // section, synopsis, note: not exported
    if (dualStart.has(i)) {
      const end = dualStart.get(i);
      const inner = [];
      const wrapperNewPage = newPage;
      newPage = false;
      for (let k = i; k < end; k++) if (TYPE_OUT[blocks[k].type]) emit(blocks[k], '        ', inner);
      out.push('    <Paragraph' + (wrapperNewPage ? ' StartsNewPage="Yes"' : '') + '>\n      <DualDialogue>\n' + inner.join('\n') + '\n      </DualDialogue>\n    </Paragraph>');
      i = end - 1;
      continue;
    }
    if (b.type === 'scene') {
      const summary = [];
      for (let k = i + 1; k < blocks.length && blocks[k].type === 'synopsis'; k++) summary.push(blocks[k].runs.map((r) => r.text).join(''));
      emit(b, '    ', out, summary);
      continue;
    }
    emit(b, '    ', out);
  }
  if (newPage) out.push('    <Paragraph Type="Action" StartsNewPage="Yes"><Text></Text></Paragraph>');
  return '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n' +
    '<FinalDraft DocumentType="Script" Template="No" Version="5">\n' +
    '  <Content>\n' + out.join('\n') + (out.length ? '\n' : '') + '  </Content>\n' +
    titlePageXML(doc.titlePage) + '\n' +
    elementSettings() + '\n' +
    '</FinalDraft>\n';
}

// ---------- strict check (before a file is opened) ----------
// parse() is tolerant (it reads what it can). checkFile() decides whether a file is a Final Draft script at all:
// well-formed XML to the end (a truncated file is refused, not half-read), one root element <FinalDraft> with a
// <Content> element, DocumentType "Script" when given. Returns { ok: true } or { ok: false, kind, reason }:
// kind 'unreadable' (damaged / not FDX) or 'unsupported' (a Final Draft file that is not a script, e.g. a template).
const NAME_RE = /^[A-Za-z_][\w.\-:]*$/;
const ENTITY_RE = /&(?:[A-Za-z_][\w.\-]*|#\d+|#x[0-9A-Fa-f]+);/y;
function checkFile(text) {
  const bad = (reason, kind = 'unreadable') => ({ ok: false, kind, reason });
  const s = String(text == null ? '' : text).replace(/^﻿/, '');
  if (!s.trim()) return bad('empty');
  if (/\u0000|�/.test(s)) return bad('binary');
  const n = s.length;
  const stack = [];
  let root = null;
  let rootClosed = false;
  let hasContent = false;
  let i = 0;
  const textOk = (t, from) => {
    for (let k = t.indexOf('&'); k >= 0; k = t.indexOf('&', k + 1)) { ENTITY_RE.lastIndex = k; if (!ENTITY_RE.test(t)) return false; }
    return !(/[<]/.test(t)) && (stack.length > 0 || !t.trim());
  };
  while (i < n) {
    const lt = s.indexOf('<', i);
    const chunk = s.slice(i, lt < 0 ? n : lt);
    if (!textOk(chunk)) return bad('text outside the document or a broken entity');
    if (lt < 0) break;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) return bad('unclosed comment'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { if (!stack.length) return bad('CDATA outside the document'); const e = s.indexOf(']]>', lt + 9); if (e < 0) return bad('unclosed CDATA'); i = e + 3; continue; }
    if (s[lt + 1] === '?') { const e = s.indexOf('?>', lt + 2); if (e < 0) return bad('unclosed declaration'); i = e + 2; continue; }
    if (s[lt + 1] === '!') {
      if (root) return bad('DOCTYPE after the root element');
      let j = lt + 2; let depth = 0;
      for (; j < n; j++) { if (s[j] === '[') depth++; else if (s[j] === ']') depth--; else if (s[j] === '>' && depth <= 0) break; }
      if (j >= n) return bad('unclosed DOCTYPE');
      i = j + 1;
      continue;
    }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt);
      if (e < 0) return bad('unclosed end tag');
      const name = s.slice(lt + 2, e).trim();
      if (!stack.length || stack[stack.length - 1] !== name) return bad('mismatched end tag </' + name + '>');
      stack.pop();
      if (!stack.length) rootClosed = true;
      i = e + 1;
      continue;
    }
    let j = lt + 1; let q = null;
    for (; j < n; j++) { const c = s[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>' || c === '<') break; }
    if (j >= n || s[j] !== '>') return bad('unclosed start tag');
    let body = s.slice(lt + 1, j);
    const selfClose = body.endsWith('/');
    if (selfClose) body = body.slice(0, -1);
    const m = /^([^\s/>]+)([\s\S]*)$/.exec(body);
    if (!m || !NAME_RE.test(m[1])) return bad('bad tag name');
    const attrs = m[2];
    if (!/^(\s+[A-Za-z_][\w.\-:]*\s*=\s*("[^"<]*"|'[^'<]*'))*\s*$/.test(attrs)) return bad('bad attributes in <' + m[1] + '>');
    if (!stack.length) {
      if (root) return bad('more than one root element');
      root = { name: m[1], attrs };
    } else if (stack.length === 1 && m[1] === 'Content') hasContent = true;
    if (!selfClose) stack.push(m[1]);
    else if (!stack.length) rootClosed = true;
    i = j + 1;
  }
  if (!root) return bad('no XML element');
  if (stack.length || !rootClosed) return bad('the file ends before the document does (truncated)');
  if (root.name !== 'FinalDraft') return bad('root element <' + root.name + '>, not <FinalDraft>');
  const dt = /\sDocumentType\s*=\s*("([^"]*)"|'([^']*)')/.exec(root.attrs);
  if (dt && (dt[2] != null ? dt[2] : dt[3]).toLowerCase() !== 'script') return bad('DocumentType ' + (dt[2] || dt[3]), 'unsupported');
  if (!hasContent) return bad('no <Content> element');
  return { ok: true };
}

module.exports = { parse, serialize, parseXML, checkFile };
