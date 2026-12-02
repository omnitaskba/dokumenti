'use strict';
// Print view (hidden window): the paginated lines of src/shared/paginate.js drawn at their exact
// positions on paper-sized sheets in Courier Prime 12pt, 10 characters and 6 lines per inch, so the PDF
// matches paginate() line for line. The title page, when it has any content, is the first, unnumbered
// sheet. Used by Print… and Export as PDF… (main.js prints this window).
const layout = require('../../shared/layout');

const IN = 96; // CSS px per inch
const LINE = IN / layout.LINES_PER_INCH;
const CH = IN / layout.CHARS_PER_INCH;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function runsEl(runs, cls) {
  const d = el('div', cls);
  for (const r of runs || []) {
    const s = el('span', null, r.text);
    if (r.bold) s.style.fontWeight = 'bold';
    if (r.italic) s.style.fontStyle = 'italic';
    if (r.underline) s.style.textDecoration = 'underline';
    d.append(s);
  }
  return d;
}

function place(node, col, lineNo, top) {
  node.style.left = (col * CH) + 'px';
  node.style.top = (top + lineNo * LINE) + 'px';
  return node;
}

function sheet(paper) {
  const s = el('section', 'sheet');
  s.style.width = (paper.width * IN) + 'px';
  s.style.height = (paper.height * IN) + 'px';
  return s;
}

// The version as printed: a plain number (3, 2.1) gets the label ("Version 3"); anything else is printed as typed.
const isVersionNumber = v => /^\d+(\.\d+)*$/.test(String(v || '').trim());
function versionText(v, label = n => 'Version ' + n) {
  const s = String(v || '').trim();
  return isVersionNumber(s) ? label(s) : s;
}

const hasTitle = tp => !!tp && ['title', 'credit', 'author', 'source', 'version', 'draftDate', 'contact'].some(k => String(tp[k] || '').trim());

// Title page: title a third of the way down, credit and author below it; contact at the bottom left,
// version (above) and draft date at the bottom right (right edge of the text area). Lines are counted in the same 6-per-inch grid.
function titleSheet(tp, paper, writtenBy, versionLabel, subtitle) {
  const s = sheet(paper);
  s.classList.add('title-sheet');
  const top = paper.top * IN;
  const L = layout.linesPerPage(paper);
  const center = (text, line, cls) => {
    const d = el('div', 'ln center ' + (cls || ''), text);
    d.style.left = '0px';
    d.style.width = (paper.width * IN) + 'px';
    d.style.top = (top + line * LINE) + 'px';
    s.append(d);
  };
  let line = Math.round(L / 3) - 2;
  for (const t of String(tp.title || '').split('\n')) center(t, line++, 'title');
  if (subtitle) { line += 1; center(subtitle, line++, 'subtitle'); }
  line += 3;
  const credit = String(tp.credit || '').trim() || (String(tp.author || '').trim() ? writtenBy : '');
  for (const t of credit.split('\n').filter(Boolean)) center(t, line++);
  line += 1;
  for (const t of String(tp.author || '').split('\n').filter(Boolean)) center(t, line++);
  if (String(tp.source || '').trim()) {
    line += 3;
    for (const t of String(tp.source).split('\n')) center(t, line++);
  }
  const left = String(tp.contact || '').split('\n').filter(Boolean);
  let b = L - left.length;
  for (const t of left) s.append(place(el('div', 'ln', t), layout.TEXT_LEFT, b++, top));
  const right = [...(String(tp.version || '').trim() ? [versionText(tp.version, versionLabel)] : []), ...String(tp.draftDate || '').split('\n').filter(Boolean)];
  let r = L - right.length;
  for (const t of right) {
    const d = el('div', 'ln right', t);
    d.style.left = '0px';
    d.style.width = (layout.TEXT_RIGHT * CH) + 'px';
    d.style.top = (top + r++ * LINE) + 'px';
    s.append(d);
  }
  return s;
}

// result: paginate() output; opts: { paper, sceneNumbers, titlePage, writtenBy }. Returns the sheet count.
function renderPrint(root, result, opts) {
  const paper = layout.PAPER[opts.paper] || layout.PAPER.letter;
  const top = paper.top * IN;
  root.replaceChildren();
  let sheets = 0;
  if (hasTitle(opts.titlePage)) { root.append(titleSheet(opts.titlePage, paper, opts.writtenBy || 'Written by', opts.versionLabel)); sheets++; }
  for (const page of result.pages) {
    const s = sheet(paper);
    if (page.number > 1) {
      const n = el('div', 'ln pgnum', page.number + '.');
      n.style.left = '0px';
      n.style.width = (layout.TEXT_RIGHT * CH) + 'px';
      n.style.top = (top - 3 * LINE) + 'px';
      s.append(n);
    }
    page.lines.forEach((line, i) => {
      for (const part of [line, line.right].filter(Boolean)) {
        if (!part.runs || !part.runs.length) continue;
        s.append(place(runsEl(part.runs, 'ln' + (part.type === 'lyrics' ? ' lyrics' : '')), part.col, i, top));
      }
      if (line.sceneNumber && opts.sceneNumbers) {
        const num = String(line.sceneNumber);
        const left = el('div', 'ln scenenum', num);
        left.style.left = '0px';
        left.style.width = ((line.col - 2) * CH) + 'px';
        left.style.top = (top + i * LINE) + 'px';
        left.style.textAlign = 'right';
        s.append(left);
      }
    });
    root.append(s);
    sheets++;
  }
  return sheets;
}

// The treatment (src/shared/treatment.js layout): a title sheet with the subtitle ("Treatment") under the
// title (also when the title page is empty), then the numbered pages. Returns the sheet count.
function renderTreatment(root, result, opts) {
  const paper = layout.PAPER[opts.paper] || layout.PAPER.letter;
  const top = paper.top * IN;
  root.replaceChildren();
  root.append(titleSheet(opts.titlePage || {}, paper, opts.writtenBy || 'Written by', opts.versionLabel, opts.subtitle || 'Treatment'));
  for (const page of result.pages) {
    const s = sheet(paper);
    if (page.number > 1) {
      const n = el('div', 'ln pgnum', page.number + '.');
      n.style.left = '0px';
      n.style.width = (layout.TEXT_RIGHT * CH) + 'px';
      n.style.top = (top - 3 * LINE) + 'px';
      s.append(n);
    }
    page.lines.forEach((line, i) => {
      for (const part of [line, line.extra].filter(Boolean)) {
        if (!part.text) continue;
        const d = place(el('div', 'ln', part.text), part.col, i, top);
        if (part.bold) d.style.fontWeight = 'bold';
        s.append(d);
      }
    });
    root.append(s);
  }
  return result.pages.length + 1;
}

function pageCss(paperName) {
  const p = layout.PAPER[paperName] || layout.PAPER.letter;
  return `@page { size: ${p.width}in ${p.height}in; margin: 0; }`;
}

module.exports = { titleSheet, renderPrint, renderTreatment, pageCss, hasTitle, versionText, isVersionNumber };
