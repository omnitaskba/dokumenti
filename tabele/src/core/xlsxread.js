'use strict';
// Reads an .xlsx/.xlsm into an ExcelJS workbook, robust against files ExcelJS 4.4 cannot reconcile.
//
// ExcelJS finds the parts of a workbook by fixed names and relationship targets (xl/commentsN.xml,
// "../tables/tableN.xml", an "xdr:" prefixed drawing, ...) and dereferences without checks, so files written by other
// programs (openpyxl/pandas, report generators, .NET OpenXML SDK) or with a dangling reference made it throw a
// TypeError and the whole open failed. Two layers:
//  1. sanitize(): the package is rewritten into the shape ExcelJS expects (parts renamed to its names, relative
//     targets, default-namespace drawings prefixed, prefixed SpreadsheetML unprefixed, Strict namespaces mapped to
//     Transitional, references to missing parts and relationships removed). Nothing the user sees is lost here.
//  2. If ExcelJS still throws, the load is retried without one feature at a time (pictures and charts, comments,
//     tables, conditional formatting, data validation, links, named ranges, extensions), then without all of them;
//     the cell data always stays. What was left out is returned as `dropped` (feature keys, see FEATURES).
const path = require('path');
const ExcelJS = require('exceljs');
// JSZip is ExcelJS's own zip reader; resolved from ExcelJS so both use the same copy.
const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('exceljs'))] }));

const NS = {
  main: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  rel: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  xdr: 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
};
// ISO/IEC 29500 Strict namespaces -> the Transitional ones ExcelJS (and its relationship type checks) know
const STRICT = [
  ['http://purl.oclc.org/ooxml/spreadsheetml/main', NS.main],
  ['http://purl.oclc.org/ooxml/officeDocument/relationships', NS.rel],
  ['http://purl.oclc.org/ooxml/drawingml/main', 'http://schemas.openxmlformats.org/drawingml/2006/main'],
  ['http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing', NS.xdr],
  ['http://purl.oclc.org/ooxml/drawingml/chart', 'http://schemas.openxmlformats.org/drawingml/2006/chart'],
  ['http://purl.oclc.org/ooxml/officeDocument/sharedTypes', 'http://schemas.openxmlformats.org/officeDocument/2006/sharedTypes'],
  ['http://purl.oclc.org/ooxml/officeDocument/extendedProperties', 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties'],
  ['http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes', 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'],
];

// Features the fallback may leave out, in the order tried. `sheet` removes elements from every worksheet,
// `rels` the worksheet relationships of these types, `book` elements from xl/workbook.xml.
const FEATURES = [
  { key: 'drawings', sheet: ['drawing'], rels: ['drawing'], parts: /^xl\/drawings\/(_rels\/)?[^/]+\.xml(\.rels)?$/ },
  { key: 'comments', sheet: ['legacyDrawing'], rels: ['comments', 'vmlDrawing'], parts: /^xl\/comments\d+\.xml$|^xl\/drawings\/vmlDrawing\d+\.vml$/ },
  { key: 'tables', sheet: ['tableParts'], rels: ['table'], parts: /^xl\/tables\// },
  { key: 'conditionalFormatting', sheet: ['conditionalFormatting', 'extLst'] },
  { key: 'dataValidation', sheet: ['dataValidations', 'extLst'] },
  { key: 'hyperlinks', sheet: ['hyperlinks'], rels: ['hyperlink'] },
  { key: 'definedNames', book: ['definedNames'] },
  { key: 'pageSetup', sheet: ['pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'legacyDrawingHF', 'picture', 'autoFilter', 'sheetProtection'] },
];

const relType = t => String(t || '').replace(/^.*\//, ''); // ".../relationships/comments" -> "comments"
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag); return m ? (m[2] !== undefined ? m[2] : m[3]) : undefined; };
const decodeXml = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const encodeXml = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// zip part name a relationship target points at ("../tables/t.xml" from xl/worksheets -> "xl/tables/t.xml")
function resolveTarget(fromDir, target) {
  const t = decodeXml(String(target || '')).trim().replace(/\\/g, '/');
  const p = t.startsWith('/') ? t.slice(1) : path.posix.join(fromDir, t);
  return path.posix.normalize(p).replace(/^(\.\.\/)+/, '');
}
const relRelative = (fromDir, part) => path.posix.relative(fromDir, part);

function parseRels(xml) {
  const rels = [];
  for (const m of String(xml || '').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    rels.push({ tag: m[0], id: attr(m[0], 'Id'), type: attr(m[0], 'Type'), target: attr(m[0], 'Target'), external: /^external$/i.test(attr(m[0], 'TargetMode') || '') });
  }
  return rels;
}
const relsXml = rels => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + rels.map(r => `<Relationship Id="${encodeXml(r.id)}" Type="${encodeXml(r.type)}" Target="${encodeXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';
const relsPathOf = part => path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels');

// Removes every <name ...>...</name> or <name .../> (any prefix) whose start tag passes keep(tag) === false.
function removeElements(xml, name, drop = () => true) {
  const re = new RegExp(`<((?:\\w+:)?${name})\\b([^>]*?)(/>|>[\\s\\S]*?</\\1\\s*>)`, 'g');
  return xml.replace(re, (m, tag, attrs) => (drop(`<${tag}${attrs}>`) ? '' : m));
}

// Rewrites a part whose SpreadsheetML elements carry a prefix (<x:worksheet xmlns:x="...main">, .NET OpenXML SDK)
// to the default namespace ExcelJS matches by tag name. The drawing equivalent: default-namespace <wsDr> -> xdr:.
function unprefixMain(xml) {
  // the document element itself must be the prefixed one
  const root = /^\s*<([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)\b[^>]*>/.exec(xml.slice(0, 8192).replace(/^\uFEFF/, '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, ''));
  if (!root) return xml;
  const p = root[1];
  if (!new RegExp(`xmlns:${p}\\s*=\\s*["']${NS.main.replace(/[./]/g, '\\$&')}["']`).test(root[0])) return xml;
  if (/\sxmlns\s*=/.test(root[0])) return xml; // a default namespace too: leave it alone
  return xml.replace(new RegExp(`<(/?)${p}:`, 'g'), '<$1').replace(new RegExp(`xmlns:${p}(\\s*=\\s*["']${NS.main.replace(/[./]/g, '\\$&')}["'])`), 'xmlns$1');
}
function prefixDrawing(xml) {
  const root = /<wsDr\b[^>]*>/.exec(xml);
  if (!root || !/\sxmlns\s*=\s*["']http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/spreadsheetDrawing["']/.test(root[0])) return xml;
  if ((xml.match(/\sxmlns\s*=/g) || []).length !== 1 || /\sxmlns:xdr\s*=/.test(xml)) return xml;
  return xml.replace(/<(\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, '<$1xdr:$2').replace(/\sxmlns(\s*=\s*["']http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/spreadsheetDrawing["'])/, ' xmlns:xdr$1');
}

const MINIMAL_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${NS.main}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><dxfs count="1"><dxf/></dxfs></styleSheet>`;

const DXFS = '<dxfs count="1"><dxf/></dxfs>';
const MAX_ROW = 1048576;
const MAX_COL = 16384;
function colNum(letters) { let c = 0; for (const ch of letters.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64); return c; }
function colLetters(c) { let s = ''; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
// "B3", "B3:D9", "B:D", "3:9" -> {r0, c0, r1, c1} (1-based, ordered) or null
function parseRef(ref) {
  const [a, b = a] = String(ref).replace(/\$/g, '').split(':');
  const one = s => {
    let m = /^([A-Za-z]{1,3})(\d{1,7})$/.exec(s);
    if (m) return { r: +m[2], c: colNum(m[1]) };
    if ((m = /^([A-Za-z]{1,3})$/.exec(s))) return { r: null, c: colNum(m[1]) };
    if ((m = /^(\d{1,7})$/.exec(s))) return { r: +m[1], c: null };
    return null;
  };
  const p = one(a), q = one(b);
  if (!p || !q || (p.r === null) !== (q.r === null) || (p.c === null) !== (q.c === null)) return null;
  const r0 = p.r === null ? 1 : Math.min(p.r, q.r), r1 = p.r === null ? MAX_ROW : Math.max(p.r, q.r);
  const c0 = p.c === null ? 1 : Math.min(p.c, q.c), c1 = p.c === null ? MAX_COL : Math.max(p.c, q.c);
  if (r0 < 1 || c0 < 1 || r1 > MAX_ROW || c1 > MAX_COL) return null;
  return { r0, c0, r1, c1 };
}
const refText = g => (g.r0 === g.r1 && g.c0 === g.c1 ? `${colLetters(g.c0)}${g.r0}` : `${colLetters(g.c0)}${g.r0}:${colLetters(g.c1)}${g.r1}`);

// Runs fn on the worksheet XML before and after <sheetData> (every element sanitize() edits lives there), so a big
// sheet's cells are not scanned again for each of them.
function outsideSheetData(xml, fn) {
  const i = xml.search(/<sheetData\b/);
  const j = xml.lastIndexOf('</sheetData>');
  if (i < 0 || j < i) return fn(xml);
  const end = j + '</sheetData>'.length;
  return fn(xml.slice(0, i)) + xml.slice(i, end) + fn(xml.slice(end));
}

// Rows and cells may leave out their r=" (the position follows from the order); ExcelJS needs it.
function sheetDataRefs(xml, notes) {
  const sd = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  // rows are checked throughout; cells at the start (a writer that leaves r out does so from the first cell)
  if (!sd || !(/<row\b(?![^>]*\sr=)/.test(sd[1]) || /<c(?=[\s>/])(?![^>]*\sr=)/.test(sd[1].slice(0, 256 * 1024)))) return xml;
  let row = 0;
  let col = 0;
  const body = sd[1].replace(/<(row|c)(?=[\s>/])([^>]*)>/g, (m, tag, attrs) => {
    const r = attr(m, 'r');
    if (tag === 'row') {
      row = r && /^\d+$/.test(r) ? +r : row + 1;
      col = 0;
      return r ? m : `<row r="${row}"${attrs}>`;
    }
    const p = r && /^([A-Za-z]{1,3})(\d+)$/.exec(r);
    col = p ? colNum(p[1]) : col + 1;
    return r ? m : `<c r="${colLetters(col)}${row}"${attrs}>`;
  });
  notes.add('cellRefs');
  return xml.slice(0, sd.index) + sd[0].replace(sd[1], () => body) + xml.slice(sd.index + sd[0].length);
}

// Overlapping (or unreadable) merged ranges make ExcelJS refuse the whole sheet: the later one is left out.
function mergesWithoutOverlap(xml, notes) {
  const kept = [];
  const out = removeElements(xml, 'mergeCell', tag => {
    const g = parseRef(attr(tag, 'ref'));
    if (!g || kept.some(k => g.r0 <= k.r1 && k.r0 <= g.r1 && g.c0 <= k.c1 && k.c0 <= g.c1)) { notes.add('mergeOverlap'); return true; }
    kept.push(g);
    return false;
  });
  return out === xml ? xml : out.replace(/<mergeCells\b[^>]*>\s*<\/mergeCells>/, '');
}

// ExcelJS keeps a data validation per cell, so "the whole column" (D1:D1048576) costs a million entries and a
// few such columns take minutes or exhaust memory. Ranges are clipped to the used rows/columns plus a margin.
const DV_ROW_MARGIN = 1000;
const DV_COL_MARGIN = 50;
const DV_BIG = 20000;
function clipValidations(xml, notes) {
  if (!/<dataValidation\b/.test(xml)) return xml;
  const isBig = p => { const g = parseRef(p); return !g || /^\$?[A-Za-z]+:|^\$?\d+:/.test(p) || (g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1) > DV_BIG; };
  if (![...xml.matchAll(/<dataValidation\b[^>]*?\ssqref="([^"]*)"/g)].some(m => m[1].trim().split(/\s+/).some(isBig))) return xml;
  let lastRow = 0, lastCol = 0;
  for (const m of xml.matchAll(/<c\s[^>]*?\br="([A-Za-z]{1,3})(\d+)"/g)) { lastRow = Math.max(lastRow, +m[2]); lastCol = Math.max(lastCol, colNum(m[1])); }
  const rowCap = Math.max(lastRow, 1) + DV_ROW_MARGIN;
  const colCap = Math.max(lastCol, 1) + DV_COL_MARGIN;
  return xml.replace(/(<dataValidation\b[^>]*?\ssqref=")([^"]*)(")/g, (m, a, sqref, z) => {
    const parts = sqref.trim().split(/\s+/).filter(Boolean);
    const out = [];
    for (const p of parts) {
      const g = parseRef(p);
      if (!g) continue;
      if ((g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1) <= DV_BIG && !/^\$?[A-Za-z]+:|^\$?\d+:/.test(p)) { out.push(p); continue; }
      const c = { r0: g.r0, c0: g.c0, r1: Math.min(g.r1, Math.max(rowCap, g.r0)), c1: Math.min(g.c1, Math.max(colCap, g.c0)) };
      out.push(refText(c));
    }
    const next = out.join(' ');
    if (next !== sqref) notes.add('validationRange');
    return a + (next || 'A1') + z;
  });
}

// Sheet names ExcelJS refuses (Excel would not write them, other programs do): characters * ? : \ / [ ],
// a quote at either end, more than 31 characters, empty, "History", the same name twice (case-insensitive).
// Defined names without a body, and print areas / titles without a cell reference, are left out.
function workbookNames(xml, notes) {
  const seen = new Set();
  let out = xml.replace(/<sheet\b[^>]*>/g, tag => {
    const raw = attr(tag, 'name');
    if (raw === undefined) return tag;
    const name0 = decodeXml(raw);
    let name = name0.replace(/[*?:/\\[\]]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31).trim();
    if (!name || name === 'History') name = name ? name + ' 1' : 'Sheet';
    let n = name, i = 2;
    while (seen.has(n.toLowerCase())) { const suffix = ` (${i++})`; n = name.slice(0, 31 - suffix.length) + suffix; }
    seen.add(n.toLowerCase());
    if (n === name0) return tag;
    notes.add('sheetName');
    return tag.replace(/\sname\s*=\s*("[^"]*"|'[^']*')/, ` name="${encodeXml(n)}"`);
  });
  out = out.replace(/<((?:\w+:)?definedName)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g, (m, t, attrs, body) => {
    const name = attr(`<x${attrs}>`, 'name') || '';
    const text = decodeXml(body || '').trim();
    const printish = /^_xlnm\.Print_(Area|Titles)$/i.test(name);
    const hasRef = /!\s*\$?[A-Za-z]{1,3}\$?\d+|!\s*\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|!\s*\$?\d+:\$?\d+/.test(text);
    if (!text || (printish && !hasRef)) { notes.add('definedName'); return ''; }
    return m;
  });
  return out.replace(/<definedNames\b[^>]*>\s*<\/definedNames>/, '');
}

/**
 * Rewrites the package in place (JSZip) into the shape ExcelJS 4.4 reads without throwing. Returns { changed, notes }.
 * notes: short ids of what was repaired (diagnostics / tests only; nothing the user would miss).
 */
async function sanitize(zip) {
  const notes = new Set();
  const cache = new Map(); // part -> text (a big sheet is inflated once)
  const read = async p => {
    if (cache.has(p)) return cache.get(p);
    const s = zip.file(p) ? await zip.file(p).async('string') : null;
    cache.set(p, s);
    return s;
  };
  const write = (p, s) => { cache.set(p, s); zip.file(p, s); };
  const exists = p => !!zip.file(p);
  const move = (from, to) => { const f = zip.file(from); if (!f) return; zip.file(to, f.async('nodebuffer')); zip.remove(from); cache.delete(from); cache.delete(to); };
  let changed = false;
  const names = () => Object.keys(zip.files).filter(n => !zip.files[n].dir);

  // 0. Strict -> Transitional namespaces, prefixed SpreadsheetML, default-namespace drawings, BOMs
  for (const n of names()) {
    if (!/\.(xml|rels|vml)$/i.test(n)) continue;
    let s = await read(n);
    const before = s;
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    if (s.includes('purl.oclc.org/ooxml')) { for (const [a, b] of STRICT) s = s.split(a).join(b); notes.add('strict'); }
    if (/^xl\/[^/]*\.xml$|^xl\/worksheets\//.test(n)) { const u = unprefixMain(s); if (u !== s) { s = u; notes.add('prefixedMain'); } }
    if (/^xl\/drawings\/[^/]+\.xml$/.test(n)) { const u = prefixDrawing(s); if (u !== s) { s = u; notes.add('drawingNamespace'); } }
    if (s !== before) { write(n, s); changed = true; }
  }

  // 1. worksheets: parts ExcelJS finds (xl/worksheets/sheetN.xml), workbook targets relative to xl/
  const wbRelsPath = 'xl/_rels/workbook.xml.rels';
  const wbRels = parseRels(await read(wbRelsPath));
  const used = new Set(names());
  const freeName = (dir, stem, ext) => { for (let i = 1; ; i++) { const p = `${dir}/${stem}${i}.${ext}`; if (!used.has(p)) { used.add(p); return p; } } };
  const relocated = new Map(); // old part -> new part (worksheets), so their own rels are carried along
  let wbRelsChanged = false;
  for (const r of wbRels) {
    if (r.external || relType(r.type) !== 'worksheet') continue;
    const part = resolveTarget('xl', r.target);
    if (!exists(part)) continue; // ExcelJS skips a sheet whose part is missing
    let target = part;
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(part)) {
      target = freeName('xl/worksheets', 'sheet', 'xml');
      relocated.set(part, target);
      notes.add('sheetPartName');
    }
    const rel = relRelative('xl', target);
    if (rel !== r.target) { r.target = rel; wbRelsChanged = true; }
  }
  for (const [from, to] of relocated) {
    const relsFrom = relsPathOf(from);
    const rels = parseRels(await read(relsFrom));
    if (exists(relsFrom)) {
      for (const r of rels) if (!r.external) r.target = relRelative(path.posix.dirname(to), resolveTarget(path.posix.dirname(from), r.target));
      zip.remove(relsFrom);
      write(relsPathOf(to), relsXml(rels));
    }
    move(from, to);
  }
  if (wbRelsChanged || relocated.size) { write(wbRelsPath, relsXml(wbRels)); changed = true; }

  // 1b. workbook.xml: sheet names ExcelJS accepts, defined names it can parse
  const wbXml = await read('xl/workbook.xml');
  if (wbXml) {
    const fixedWb = workbookNames(wbXml, notes);
    if (fixedWb !== wbXml) { write('xl/workbook.xml', fixedWb); changed = true; }
  }

  // 2. each worksheet's relationships: parts under the names ExcelJS keys them by, no dangling references
  const sheetParts = names().filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const fixed = { comments: ['xl', 'comments', 'xml', /^xl\/comments\d+\.xml$/], vmlDrawing: ['xl/drawings', 'vmlDrawing', 'vml', /^xl\/drawings\/vmlDrawing\d+\.vml$/],
    table: ['xl/tables', 'table', 'xml', /^xl\/tables\/table\d+\.xml$/], drawing: ['xl/drawings', 'drawing', 'xml', /^xl\/drawings\/[a-zA-Z0-9]+\.xml$/] };
  const moved = new Map(); // a part shared by two sheets is moved once
  let hasCfDxf = false;
  for (const sp of sheetParts) {
    let xml = await read(sp);
    const before = xml;
    const relsPath = relsPathOf(sp);
    const rels = parseRels(await read(relsPath));
    const keep = [];
    let relsChanged = false;
    for (const r of rels) {
      if (r.external) { keep.push(r); continue; }
      const type = relType(r.type);
      let part = resolveTarget('xl/worksheets', r.target);
      if (moved.has(part)) part = moved.get(part);
      if (!exists(part) && type !== 'hyperlink') { relsChanged = true; notes.add('missingPart:' + type); continue; }
      const f = fixed[type];
      if (f && !f[3].test(part)) {
        const to = freeName(f[0], f[1], f[2]);
        const relsFrom = relsPathOf(part);
        if (exists(relsFrom)) { // a drawing's own rels (images): targets re-based on the new folder
          const own = parseRels(await read(relsFrom));
          for (const o of own) if (!o.external) o.target = relRelative(path.posix.dirname(to), resolveTarget(path.posix.dirname(part), o.target));
          zip.remove(relsFrom);
          write(relsPathOf(to), relsXml(own));
        }
        move(part, to);
        moved.set(part, to);
        part = to;
        notes.add('partName:' + type);
      }
      const rel = relRelative('xl/worksheets', part);
      if (rel !== r.target) { r.target = rel; relsChanged = true; notes.add('relTarget'); }
      keep.push(r);
    }
    const ids = new Set(keep.map(r => r.id));
    // elements whose r:id has no relationship (ExcelJS reads rels[rId].Target)
    const dangling = tag => { const id = attr(tag, 'r:id'); return id !== undefined && !ids.has(id); };
    xml = outsideSheetData(xml, x => {
      for (const el of ['drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'tablePart', 'oleObject', 'control']) if (x.includes(el)) x = removeElements(x, el, dangling);
      x = x.replace(/<tableParts\b[^>]*>\s*<\/tableParts>/, '');
      return x.replace(/<((?:\w+:)?hyperlink)\b([^>]*?)\sr:id="([^"]*)"([^>]*?)(\/?)>/g, (m, tag, a, id, b, close) => (ids.has(id) ? m : `<${tag}${a}${b}${close}>`));
    });
    if (xml !== before) notes.add('danglingRef');
    xml = sheetDataRefs(xml, notes);
    xml = outsideSheetData(xml, x => (x.includes('mergeCell') ? mergesWithoutOverlap(x, notes) : x));
    xml = clipValidations(xml, notes);
    if (xml !== before) { write(sp, xml); changed = true; }
    if (relsChanged) { write(relsPath, relsXml(keep)); changed = true; }
    if (!hasCfDxf && xml.includes('cfRule')) outsideSheetData(xml, x => { if (/<(?:\w+:)?cfRule\b[^>]*\sdxfId=/.test(x)) hasCfDxf = true; return x; });
  }

  // 2b. comments: a plain <text><t>…</t></text> (openpyxl, many generators) reads as an empty note in ExcelJS,
  // which only takes runs: the text is wrapped in one run
  for (const cp of names().filter(n => /^xl\/comments\d+\.xml$/.test(n))) {
    const xml = await read(cp);
    const out = xml.replace(/(<(?:\w+:)?text\b[^>]*>)\s*(<((?:\w+:)?t)\b[^>]*>[\s\S]*?<\/\3>)/g, '$1<r>$2</r>');
    if (out !== xml) { write(cp, out); changed = true; notes.add('commentText'); }
  }

  // 3. drawings: a picture whose r:embed has no relationship (or no image) is left out
  for (const dp of names().filter(n => /^xl\/drawings\/[^/]+\.xml$/.test(n))) {
    const rels = parseRels(await read(relsPathOf(dp)));
    if (!exists(relsPathOf(dp))) continue; // ExcelJS does not reconcile a drawing without rels
    const ok = new Set(rels.filter(r => r.external || exists(resolveTarget(path.posix.dirname(dp), r.target))).map(r => r.id));
    const xml = await read(dp);
    const out = xml.replace(/<(xdr:(?:twoCellAnchor|oneCellAnchor|absoluteAnchor))\b[\s\S]*?<\/\1>/g, a => {
      const embeds = [...a.matchAll(/\sr:embed="([^"]*)"/g)].map(m => m[1]);
      return embeds.some(id => !ok.has(id)) ? '' : a;
    });
    if (out !== xml) { write(dp, out); changed = true; notes.add('drawingEmbed'); }
  }

  // 4. styles: conditional formats point into <dxfs>, which ExcelJS needs to exist (and styles.xml itself)
  if (!exists('xl/styles.xml')) {
    write('xl/styles.xml', MINIMAL_STYLES);
    changed = true;
    notes.add('styles');
  } else if (hasCfDxf) {
    const st = await read('xl/styles.xml');
    if (st && !/<(?:\w+:)?dxfs\b/.test(st)) {
      write('xl/styles.xml', st.replace(/<\/(?:\w+:)?cellStyles>|<(?:\w+:)?tableStyles\b|<\/(?:\w+:)?styleSheet>/, m => (m.startsWith('</') && /cellStyles/.test(m) ? m + DXFS : DXFS + m)));
      changed = true;
      notes.add('dxfs');
    }
  }
  return { changed, notes: [...notes] };
}

// Leaves out one feature (FEATURES entry) everywhere in the package (ExcelJS parses every part it knows by name,
// referenced or not, so the parts go too).
async function strip(zip, feature) {
  for (const n of Object.keys(zip.files)) {
    if (feature.parts && feature.parts.test(n)) zip.remove(n);
    else if (/^xl\/worksheets\/sheet\d+\.xml$/.test(n) && feature.sheet) {
      let s = await zip.file(n).async('string');
      for (const el of feature.sheet) s = removeElements(s, el);
      zip.file(n, s);
    } else if (/^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/.test(n) && feature.rels) {
      const rels = parseRels(await zip.file(n).async('string')).filter(r => !feature.rels.includes(relType(r.type)));
      zip.file(n, relsXml(rels));
    } else if (n === 'xl/workbook.xml' && feature.book) {
      let s = await zip.file(n).async('string');
      for (const el of feature.book) s = removeElements(s, el);
      zip.file(n, s);
    }
  }
}

// After loading: parts of the model ExcelJS reads but cannot write back (Save would throw a TypeError).
const CF_NEEDS = {
  expression: r => Array.isArray(r.formulae) && r.formulae[0] != null && String(r.formulae[0]) !== '',
  cellIs: r => Array.isArray(r.formulae) && r.formulae.length > 0,
  dataBar: r => Array.isArray(r.cfvo),
  iconSet: r => Array.isArray(r.cfvo),
  colorScale: r => Array.isArray(r.cfvo) && Array.isArray(r.color),
};
function repairModel(wb, notes = new Set()) {
  for (const ws of wb.worksheets) {
    for (const t of Object.values(ws.tables || {})) {
      const m = t && t.table;
      if (m && !m.style) { m.style = { theme: null, showFirstColumn: false, showLastColumn: false, showRowStripes: false, showColumnStripes: false }; notes.add('tableStyle'); }
    }
    if (Array.isArray(ws.conditionalFormattings)) {
      const cfs = [];
      for (const cf of ws.conditionalFormattings) {
        if (!cf || !Array.isArray(cf.rules)) { notes.add('cfRule'); continue; }
        const rules = cf.rules.filter(r => r && (!CF_NEEDS[r.type] || CF_NEEDS[r.type](r)));
        if (rules.length !== cf.rules.length) notes.add('cfRule');
        if (rules.length) cfs.push(Object.assign(cf, { rules }));
      }
      ws.conditionalFormattings = cfs;
    }
  }
  return notes;
}

async function loadWith(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}
const toBuffer = zip => zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

/**
 * buffer (the file's bytes) -> { wb, dropped: [feature keys], repaired: [notes] }. Throws what ExcelJS threw when
 * not even the cell data can be read (or the zip itself is broken).
 */
async function readXlsx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const { changed, notes } = await sanitize(zip);
  const clean = changed ? await toBuffer(zip) : buffer;
  const done = (wb, dropped, cause) => {
    const repaired = repairModel(wb, new Set(notes));
    return { wb, dropped, repaired: [...repaired], cause };
  };
  let first;
  try {
    return done(await loadWith(clean), []);
  } catch (e) {
    first = e;
  }
  const attempt = async features => {
    const z = await JSZip.loadAsync(clean);
    for (const f of features) await strip(z, f);
    return loadWith(await toBuffer(z));
  };
  for (const f of FEATURES) {
    try { return done(await attempt([f]), [f.key], first); } catch (e) { /* next */ }
  }
  try { return done(await attempt(FEATURES), FEATURES.map(f => f.key), first); } catch (e) { /* give up */ }
  throw first;
}

module.exports = { readXlsx, sanitize, repairModel, FEATURES };
