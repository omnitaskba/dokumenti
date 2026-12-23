'use strict';
// The richer report the apps OFFER to send when something goes wrong (support-main.js: "Something went wrong in <App>.
// Send a report to help fix it?"). Sent only when the user presses Send report, once; POST /api/report (server/API.md).
// Plain Node, shared; copied into each app's src/main/generated/.
//
// What this module builds, and nothing else:
// - buildReport({ envelope, error, extra }) -> the body, at most LIMITS.reportBytes of JSON (parts dropped in a fixed
//   order until it fits);
// - fileSkeleton(pathOrBytes, { format, part }) -> the anonymised STRUCTURE of a file that failed to open: for an OOXML
//   zip (xlsx, docx, …) its part list with sizes, [Content_Types].xml and every .rels with internal targets only, and
//   the element / attribute NAME tree (with counts) of a few parts; for XML (XML Prikaz) only a depth / count / shape
//   histogram; never a text node, an attribute value, a sheet / defined / table name, a file or folder name, a path;
// - xmlTree(text, opts): the name tree of one OOXML part. An element or attribute name is kept only when its namespace
//   is a published Office / OPC / Dublin Core / W3C one (a custom XML part's names are user data: '<el>'); every text
//   node and attribute value becomes its KIND and length ('str:12', 'int:1-4', 'bool', 'ref', 'range', 'rid'); a value
//   is kept only for the few enumerations in ENUM_ATTRS (cell type t="s", sheet state, …);
// - xmlShape(text): XML Prikaz's file: no names at all (in XML they are user data), only depths, counts and lengths;
// - cleanNote(text, ctx): the user's own words, with paths, e-mail and web addresses, user names and long numbers
//   replaced by the diagnostics scrubber;
// - safe(fn, ms): a collector that can never throw and never takes longer than ms (a slow one gives { timeout: true }).
const zlib = require('zlib');
const diag = require('./diagnostics-core');
const { reader } = require('./file-fingerprint');

const LIMITS = {
  reportBytes: 128 * 1024, noteReserve: 6 * 1024, note: 1000, crumbs: 150, console: 50, consoleText: 300,
  collectorMs: 800, zipCd: 4 * 1024 * 1024, partIn: 4 * 1024 * 1024, partOut: 16 * 1024 * 1024, parts: 400,
  treeNodes: 300, treeDepth: 8, rels: 200, xmlShapeBytes: 32 * 1024 * 1024,
};

const now = () => Date.now();
const lenRange = (min, max) => (min === max ? String(min) : `${min}-${max}`);

// ------------------------------------------------------------------ values -> kinds
// A value's kind: never the value. 'bool' (0, 1, true, false), 'int:<length>', 'num', 'ref' (A1, $B$7), 'range'
// (A1:C9, A:A, 1:3), 'rid' (rId7), 'space', 'empty', else 'str:<length>'.
function valueKind(v) {
  const s = String(v);
  if (s === '') return ['empty', 0];
  if (/^(?:0|1|true|false)$/i.test(s)) return ['bool', 0];
  if (/^-?\d{1,30}$/.test(s)) return ['int', s.replace('-', '').length];
  if (/^-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?$/.test(s)) return ['num', 0];
  if (/^\$?[A-Z]{1,3}\$?\d{1,7}$/.test(s)) return ['ref', 0];
  if (/^(?:\$?[A-Z]{1,3}\$?\d{1,7}:\$?[A-Z]{1,3}\$?\d{1,7}|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d{1,7}:\$?\d{1,7})(?: (?:\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?))*$/.test(s)) return ['range', 0];
  if (/^rId\d{1,7}$/.test(s)) return ['rid', 0];
  if (/^\s+$/.test(s)) return ['space', 0];
  return ['str', [...s].length];
}
// many values of one attribute (or the text of many elements) -> 'int:1-3|str:4-12' (kinds with their length range)
function newAgg() { return new Map(); }
function addAgg(agg, v, enumSet) {
  if (enumSet && enumSet.has(String(v))) { const k = 'e:' + v; agg.set(k, agg.get(k) || [0, 0]); return; }
  const [kind, len] = valueKind(v);
  const cur = agg.get(kind);
  if (!cur) agg.set(kind, [len, len]); else { if (len < cur[0]) cur[0] = len; if (len > cur[1]) cur[1] = len; }
}
function aggText(agg) {
  const out = [];
  const enums = [];
  for (const [k, [min, max]] of agg) {
    if (k.startsWith('e:')) enums.push(k.slice(2));
    else out.push(k === 'int' || k === 'str' ? `${k}:${lenRange(min, max)}` : k);
  }
  if (enums.length) out.unshift('=' + enums.sort().join(','));
  return out.sort().join('|');
}

// ------------------------------------------------------------------ names
// Namespaces whose element and attribute names are published vocabulary (OOXML transitional and strict, Office
// extensions, OPC, VML, Dublin Core, W3C basics, OpenDocument). Anything else (a custom XML part, a vendor's own
// extension) is the document author's vocabulary: its names become '<el>' / '<attr>'.
const KNOWN_NS = /^(?:https?:\/\/schemas\.openxmlformats\.org\/|https?:\/\/schemas\.microsoft\.com\/office\/|https?:\/\/purl\.oclc\.org\/ooxml\/|urn:schemas-microsoft-com:|https?:\/\/purl\.org\/dc\/|https?:\/\/www\.w3\.org\/(?:XML\/1998\/namespace|2001\/XMLSchema-instance|2000\/xmlns\/|1999\/xlink|2000\/09\/xmldsig#)|urn:oasis:names:tc:opendocument:|https?:\/\/openoffice\.org\/|https?:\/\/schemas\.libreoffice\.org\/)/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,60}$/;
// attribute values kept as they are: schema enumerations only (local attribute name -> allowed values)
const ENUM_ATTRS = {
  t: new Set(['s', 'n', 'b', 'e', 'str', 'inlineStr', 'd', 'shared', 'array', 'dataTable', 'normal']),
  state: new Set(['visible', 'hidden', 'veryHidden']),
  TargetMode: new Set(['External', 'Internal']),
  space: new Set(['preserve', 'default']), // xml:space
  conformance: new Set(['strict', 'transitional']),
};

// ------------------------------------------------------------------ XML tokenizer
// A small, forgiving tokenizer: start/end/empty tags with attributes, text, CDATA; comments, PIs and DOCTYPE are
// skipped. It never builds the document; callers see one token at a time and stop when they like.
const TOKEN_RE = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^>[]|\[[^\]]*\])*>|<(\/?)([^\s>/!?][^\s>/]*)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/g;
const ATTR_RE = /([^\s=>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function* tokens(text, deadline) {
  TOKEN_RE.lastIndex = 0;
  let m, n = 0;
  while ((m = TOKEN_RE.exec(text))) {
    if ((++n & 1023) === 0 && now() > deadline) { yield { type: 'timeout', at: m.index }; return; }
    if (m[1] !== undefined) yield { type: 'text', text: m[1], at: m.index };
    else if (m[3] !== undefined) {
      const attrs = [];
      if (m[4]) { ATTR_RE.lastIndex = 0; let a; while ((a = ATTR_RE.exec(m[4]))) attrs.push([a[1], a[2] !== undefined ? a[2] : a[3]]); }
      yield { type: m[2] ? 'end' : 'start', name: m[3], attrs, empty: !!m[5], at: m.index };
    } else if (m[6] !== undefined) yield { type: 'text', text: m[6], at: m.index };
    else if (m[7] !== undefined) yield { type: 'bad', at: m.index };
  }
}

// xmlTree(text, { depth, nodes, deadline }) -> { nodes, elements, maxDepth, truncated?, deeper?, timeout? }
// nodes: the tree in document order, flat: { d, n, c, a?, t? }: d = depth (1 = the root element), n = element name
// (or '<el>'), c = how many such elements at that place (siblings with the same name are merged), a = attribute names
// with the kinds of their values ('r ref', 't =n,s', 's int:1-3'), t = the kinds of the text inside. Depth-limited:
// elements below `depth` are only counted (`deeper`).
function xmlTree(text, { depth: maxDepth = LIMITS.treeDepth, nodes: maxNodes = LIMITS.treeNodes, deadline = now() + LIMITS.collectorMs } = {}) {
  const mk = name => ({ n: name, c: 0, attrs: new Map(), text: null, kids: new Map() });
  const root = mk('#root');
  const stack = [{ node: root, ns: new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]) }];
  let made = 0, elements = 0, deepest = 0, deeper = 0, truncated = false, timeout = false;
  const resolve = (qname, ns, isAttr) => {
    const i = qname.indexOf(':');
    const prefix = i >= 0 ? qname.slice(0, i) : '';
    const local = i >= 0 ? qname.slice(i + 1) : qname;
    if (!NAME_RE.test(local) || (prefix && !NAME_RE.test(prefix))) return null;
    if (isAttr && !prefix) return { name: local, known: true, local };
    const uri = prefix ? ns.get(prefix) : ns.get('');
    return { name: qname, known: !!uri && KNOWN_NS.test(uri), local };
  };
  for (const tk of tokens(text, deadline)) {
    if (tk.type === 'timeout') { timeout = true; break; }
    const top = stack[stack.length - 1];
    if (tk.type === 'start') {
      elements++;
      const ns = new Map(top.ns);
      for (const [k, v] of tk.attrs) {
        if (k === 'xmlns') ns.set('', v); else if (k.startsWith('xmlns:')) ns.set(k.slice(6), v);
      }
      const r = resolve(tk.name, ns, false);
      const known = !!(r && r.known) && top.node.unknownBelow !== true;
      const name = known ? r.name : '<el>';
      const level = stack.length; // 1 = the root element
      if (level > deepest) deepest = level;
      let node = null;
      if (level > maxDepth || top.node.cut) { deeper++; node = { cut: true, n: '', c: 0, attrs: new Map(), text: null, kids: new Map() }; }
      else {
        node = top.node.kids.get(name);
        if (!node) {
          if (made >= maxNodes) { truncated = true; node = { cut: true, n: '', c: 0, attrs: new Map(), text: null, kids: new Map() }; }
          else { node = mk(name); made++; top.node.kids.set(name, node); }
        }
        node.c++;
        if (!known) node.unknownBelow = true; // under an unknown element nothing is named
        for (const [k, v] of tk.attrs) {
          if (k === 'xmlns' || k.startsWith('xmlns:')) {
            const an = known && (k === 'xmlns' || KNOWN_NS.test(v)) ? k : 'xmlns:<prefix>';
            if (!node.attrs.has(an)) node.attrs.set(an, newAgg());
            addAgg(node.attrs.get(an), KNOWN_NS.test(v) ? 'known' : 'other', new Set(['known', 'other']));
            continue;
          }
          const ar = known ? resolve(k, ns, true) : null;
          const an = ar && ar.known ? ar.name : '<attr>';
          if (!node.attrs.has(an)) node.attrs.set(an, newAgg());
          addAgg(node.attrs.get(an), v, ar && ar.known ? ENUM_ATTRS[ar.local] : null);
        }
      }
      if (!tk.empty) stack.push({ node, ns });
    } else if (tk.type === 'end') {
      if (stack.length > 1) stack.pop();
    } else if (tk.type === 'text') {
      if (/^\s*$/.test(tk.text) || top.node === root || top.node.cut) continue;
      if (!top.node.text) top.node.text = newAgg();
      addAgg(top.node.text, decodeEntities(tk.text));
    }
  }
  const flat = [];
  const out = (node, d) => {
    const o = { d, n: node.n, c: node.c };
    if (node.attrs.size) o.a = [...node.attrs].map(([n, agg]) => `${n} ${aggText(agg)}`);
    if (node.text) o.t = aggText(node.text);
    flat.push(o);
    for (const k of node.kids.values()) out(k, d + 1);
  };
  for (const k of root.kids.values()) out(k, 1);
  const res = { nodes: flat, elements, maxDepth: deepest };
  if (deeper) res.deeper = deeper;
  if (truncated) res.truncated = true;
  if (timeout) res.timeout = true;
  return res;
}
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch (x) { return '?'; } }
    return ENTITIES[e] || '?';
  });
}

// xmlShape(text) -> names-free shape of an XML document (XML Prikaz): element count, max depth, how many elements at
// each depth (as buckets), children-per-element, attributes-per-element and text-length histograms, and where the
// tokenizer stopped (as a share of the file).
function xmlShape(text, { deadline = now() + LIMITS.collectorMs } = {}) {
  const b = diag.countBucket;
  const hist = () => ({});
  const bump = (h, k) => { h[k] = (h[k] || 0) + 1; };
  const lenB = n => (n <= 0 ? '0' : n <= 10 ? '1-10' : n <= 100 ? '11-100' : n <= 1000 ? '101-1000' : n <= 10000 ? '1001-10000' : '10000+');
  const perDepth = [];
  const kids = hist(), attrs = hist(), texts = hist();
  const stack = [];
  let elements = 0, maxDepth = 0, stoppedAt = null, unbalanced = 0, cdata = 0;
  for (const tk of tokens(text, deadline)) {
    if (tk.type === 'timeout') { stoppedAt = tk.at; break; }
    if (tk.type === 'start') {
      elements++;
      if (stack.length) stack[stack.length - 1].kids++;
      const d = stack.length + 1;
      if (d > maxDepth) maxDepth = d;
      if (d <= 64) perDepth[d - 1] = (perDepth[d - 1] || 0) + 1;
      bump(attrs, b(tk.attrs.length));
      if (tk.empty) bump(kids, '0'); else stack.push({ kids: 0 });
    } else if (tk.type === 'end') {
      const s = stack.pop();
      if (s) bump(kids, b(s.kids)); else unbalanced++;
    } else if (tk.type === 'text') {
      if (/^\s*$/.test(tk.text)) continue;
      if (text.startsWith('<![CDATA[', tk.at)) cdata++;
      bump(texts, lenB(tk.text.length));
    } else if (tk.type === 'bad') { stoppedAt = tk.at; break; }
  }
  // histograms as 'bucket:count' lists (object keys must be plain names everywhere on the way to the server)
  const list = h => Object.entries(h).map(([k, n]) => `${k}:${n}`);
  const out = { elements: b(elements), maxDepth, perDepth: perDepth.map(n => b(n || 0)), children: list(kids), attributes: list(attrs), textLengths: list(texts) };
  if (stack.length) out.unclosed = b(stack.length);
  if (unbalanced) out.strayEndTags = b(unbalanced);
  if (cdata) out.cdata = b(cdata);
  if (stoppedAt !== null) out.stoppedAtPct = Math.floor((stoppedAt / Math.max(1, text.length)) * 10) * 10;
  return out;
}

// ------------------------------------------------------------------ zip parts, rels and content types
// Part names kept only when every folder is a known OOXML / ODF folder and the file name is a known part name (stem,
// optional number, known extension): 'xl/worksheets/sheet3.xml', 'word/_rels/document.xml.rels'. Anything else (a
// media file named after a person, a folder from another producer) becomes '<dir>' / '<name>.png'.
const PART_DIRS = new Set(['_rels', 'xl', 'word', 'ppt', 'docProps', 'customXml', 'worksheets', 'chartsheets', 'dialogsheets', 'macrosheets',
  'theme', 'media', 'embeddings', 'drawings', 'charts', 'tables', 'pivotTables', 'pivotCache', 'externalLinks', 'printerSettings', 'activeX',
  'ctrlProps', 'slicers', 'slicerCaches', 'timelines', 'timelineCaches', 'richData', 'persons', 'threadedComments', 'queryTables', 'diagrams',
  'fonts', 'glossary', '_xmlsignatures', 'model', 'webextensions', 'featurePropertyBag', 'namedSheetViews', 'revisions', 'Pictures',
  'META-INF', 'Configurations2', 'Thumbnails', 'slides', 'slideLayouts', 'slideMasters', 'notesSlides', 'notesMasters', 'handoutMasters', 'tags']);
const PART_STEMS = new Set(['workbook', 'sheet', 'styles', 'sharedStrings', 'theme', 'calcChain', 'app', 'core', 'custom', 'document', 'settings',
  'fontTable', 'webSettings', 'numbering', 'footnotes', 'endnotes', 'header', 'footer', 'comments', 'commentsExtended', 'commentsIds',
  'commentsExtensible', 'people', 'image', 'chart', 'colors', 'style', 'drawing', 'vmlDrawing', 'table', 'pivotTable', 'pivotCacheDefinition',
  'pivotCacheRecords', 'externalLink', 'item', 'itemProps', 'connections', 'queryTable', 'metadata', 'person', 'threadedComment', 'thumbnail',
  'vbaProject', 'vbaProjectSignature', 'vbaData', 'printerSettings', 'oleObject', 'activeX', 'ctrlProp', 'slicer', 'slicerCache', 'timeline',
  'timelineCache', 'rdrichvalue', 'rdrichvaluestructure', 'rdRichValueTypes', 'rdarray', 'richValueRel', 'rdsupportingpropertybag',
  'rdsupportingpropertybagstructure', 'font', 'glossary', 'stylesWithEffects', 'customizations', 'data', 'layout', 'quickStyle', 'sig', 'origin',
  'mimetype', 'content', 'meta', 'manifest', 'chartsheet', 'dialogsheet', 'macrosheet', 'cellimages', 'webextension', 'taskpanes',
  'namedSheetView', 'revisionHeaders', 'revisionLog', 'userNames', 'classifications', 'labelInfo', 'presentation', 'presProps', 'viewProps',
  'tableStyles', 'slide', 'slideLayout', 'slideMaster', 'notesSlide', 'notesMaster', 'handoutMaster', 'tag', 'commentAuthors', 'Content_Types']);
const PART_EXTS = new Set(['.xml', '.rels', '.xml.rels', '.bin', '.vml', '.png', '.jpeg', '.jpg', '.gif', '.emf', '.wmf', '.tif', '.tiff', '.svg',
  '.bmp', '.odttf', '.fntdata', '.ttf', '.xlsx', '.docx', '.pptx', '.xlsm', '.xlsb', '.wdp', '.jpe', '.bin.rels', '.rdf', '.txt']);
function partPath(p) {
  const segs = String(p).replace(/^\/+/, '').split('/');
  return segs.map((seg, i) => {
    if (i < segs.length - 1) return PART_DIRS.has(seg) ? seg : '<dir>';
    if (seg === '') return ''; // a folder entry
    if (seg === '[Content_Types].xml' || seg === '.rels' || seg === 'mimetype') return seg;
    const m = /^([A-Za-z]+?)(\d{0,6})((?:\.[A-Za-z0-9]{1,5}){1,2})$/.exec(seg);
    const ext = m ? m[3].toLowerCase() : ((/(\.[A-Za-z0-9]{1,5})$/.exec(seg) || [])[1] || '').toLowerCase();
    const extOk = PART_EXTS.has(ext) || PART_EXTS.has(ext.replace(/^\.[a-z0-9]+(?=\.)/, ''));
    if (m && PART_STEMS.has(m[1]) && PART_EXTS.has(ext)) return seg;
    return '<name>' + (extOk ? ext.replace(/^.*(\.[a-z0-9]+)$/, '$1') : '');
  }).join('/');
}
// '../media/image1.png' relative to 'word/document.xml' -> 'word/media/image1.png'; null when it leaves the package
function resolveTarget(fromPart, target) {
  const t = String(target);
  if (t.startsWith('/')) return t.slice(1);
  const base = fromPart.split('/').slice(0, -1);
  for (const seg of t.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!base.length) return null; base.pop(); } else base.push(seg);
  }
  return base.join('/');
}
const relType = type => {
  const s = String(type);
  if (!KNOWN_NS.test(s)) return '<type>';
  const last = s.split('/').pop();
  return NAME_RE.test(last) ? last : '<type>';
};
// the rels of one .rels part: id kind, type (last segment of a published type), target (a part path inside the
// package, whether it exists; anything external is only '<url>' / '<path>' / '<external>')
function relsOf(relsPart, text, have) {
  // xl/_rels/workbook.xml.rels: targets are relative to xl/; _rels/.rels: to the package root
  const src = relsPart.replace(/(^|\/)_rels\/[^/]*$/, '$1') + '.';
  const out = [];
  for (const m of text.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
    if (out.length >= LIMITS.rels) break;
    const a = {};
    for (const x of m[1].matchAll(/([A-Za-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[x[1]] = decodeEntities(x[2] !== undefined ? x[2] : x[3]);
    const r = { id: /^rId\d{1,7}$/.test(a.Id || '') ? 'rId' : '<id>', type: relType(a.Type || '') };
    if (a.TargetMode === 'External') {
      r.mode = 'External';
      r.target = /^[a-z][a-z0-9+.-]{1,20}:/i.test(a.Target || '') && !/^file:/i.test(a.Target) ? '<url>' : '<path>';
    } else {
      const full = /^[a-z][a-z0-9+.-]{1,20}:/i.test(a.Target || '') ? null : resolveTarget(src, a.Target || '');
      if (full === null) r.target = '<outside>';
      else { r.target = partPath(full); r.exists = have(full); }
    }
    out.push(r);
  }
  return { part: partPath(relsPart), rels: out };
}
function contentTypes(text) {
  // published types only: the Office / OpenDocument vendor trees and a few plain ones; anything else is '<type>'
  const MIME = /^(?:application\/(?:vnd\.(?:openxmlformats-|ms-|oasis\.opendocument\.|sun\.xml\.)[a-z0-9.+-]{1,110}|xml|octet-stream|pdf|rtf|x-font-ttf|x-fontdata|x-font-otf|vml|postscript)|image\/(?:png|jpeg|gif|tiff|bmp|x-emf|x-wmf|emf|wmf|svg\+xml|x-icon|vnd\.ms-photo|x-pict)|text\/(?:xml|plain|html|css)|audio\/(?:mpeg|wav|x-wav)|video\/(?:mp4|mpeg))$/;
  const defaults = [], overrides = [];
  for (const m of text.matchAll(/<(?:\w+:)?(Default|Override)\b([^>]*)>/g)) {
    const a = {};
    for (const x of m[2].matchAll(/([A-Za-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[x[1]] = x[2] !== undefined ? x[2] : x[3];
    const type = MIME.test(a.ContentType || '') ? a.ContentType : '<type>';
    if (m[1] === 'Default') defaults.push({ ext: PART_EXTS.has('.' + String(a.Extension || '').toLowerCase()) ? String(a.Extension).toLowerCase() : '<ext>', type });
    else overrides.push({ part: partPath(a.PartName || ''), type });
    if (defaults.length + overrides.length >= LIMITS.parts) break;
  }
  return { defaults, overrides };
}

function openZip(input) {
  const r = reader(input);
  const tailLen = Math.min(r.size, 65535 + 22 + 1024);
  const tail = r.read(r.size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) { r.close(); return { error: 'no-end-record' }; }
  const cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
  if (cdSize === 0xffffffff || cdOff === 0xffffffff) { r.close(); return { error: 'zip64' }; }
  if (cdOff + cdSize > r.size || cdSize > LIMITS.zipCd) { r.close(); return { error: 'bad-directory' }; }
  const cd = r.read(cdOff, cdSize);
  const entries = [];
  for (let p = 0; p + 46 <= cd.length && entries.length < 100000;) {
    if (cd.readUInt32LE(p) !== 0x02014b50) break;
    const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
    const comp = cd.readUInt32LE(p + 20), size = cd.readUInt32LE(p + 24);
    const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
    entries.push({ name: cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nl), flags, method, comp, size, local: cd.readUInt32LE(p + 42) });
    p += 46 + nl + xl + cl;
  }
  const byName = name => entries.find(e => e.name === name) || entries.find(e => e.name.toLowerCase() === String(name).toLowerCase());
  const text = name => {
    const e = byName(name);
    if (!e || e.flags & 1) return null;
    const lh = r.read(e.local, 30);
    if (lh.length < 30 || lh.readUInt32LE(0) !== 0x04034b50) return null;
    const raw = r.read(e.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28), Math.min(e.comp, LIMITS.partIn));
    if (e.method === 0) return raw.toString('utf8');
    if (e.method !== 8) return null;
    try { return zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: LIMITS.partOut }).toString('utf8'); } catch (err) { return null; }
  };
  return { entries, byName, text, close: () => r.close() };
}

// which parts get a name tree, by the package's kind, and how deep (the failing part, when the app knows it, first)
const TREES = {
  xlsx: [[/^xl\/workbook\.xml$/i, 5], [/^xl\/styles\.xml$/i, 3], [/^xl\/worksheets\/[^/]+\.xml$/i, 6, 4], [/^xl\/sharedStrings\.xml$/i, 3],
    [/^xl\/tables\/[^/]+\.xml$/i, 4, 2], [/^xl\/drawings\/[^/]+\.xml$/i, 5, 1]],
  docx: [[/^word\/document\.xml$/i, 9], [/^word\/styles\.xml$/i, 3], [/^word\/numbering\.xml$/i, 3], [/^word\/settings\.xml$/i, 2],
    [/^word\/(?:header|footer)\d*\.xml$/i, 7, 2], [/^word\/(?:footnotes|endnotes|comments)\.xml$/i, 6]],
};

// fileSkeleton(pathOrBytes, { format, part, deadline }) -> the structure of a failed file (see the top of this file)
function fileSkeleton(input, { format = '', part = null, deadline = now() + 2 * LIMITS.collectorMs } = {}) {
  const fmt = String(format).toLowerCase();
  const kind = /^xls[xmb]?$|^xlt[xm]$/.test(fmt) ? 'xlsx' : /^doc[xm]$|^dot[xm]$/.test(fmt) ? 'docx' : fmt === 'xml' ? 'xml' : 'other';
  if (kind === 'xml') {
    const r = reader(input);
    try { return { kind, shape: xmlShape(r.read(0, Math.min(r.size, LIMITS.xmlShapeBytes)).toString('utf8'), { deadline }) }; } finally { r.close(); }
  }
  if (kind === 'other') return { kind };
  const z = openZip(input);
  if (z.error) return { kind, zip: z.error };
  try {
    const out = { kind, entries: z.entries.length };
    out.parts = z.entries.slice(0, LIMITS.parts).map(e => {
      const o = { p: partPath(e.name), size: e.size, comp: e.comp };
      if (e.method !== 8) o.method = e.method === 0 ? 'stored' : 'other';
      if (e.flags & 1) o.encrypted = true;
      return o;
    });
    const names = new Set(z.entries.map(e => e.name));
    const lower = new Set(z.entries.map(e => e.name.toLowerCase()));
    const have = n => names.has(n) || lower.has(String(n).toLowerCase());
    const ct = z.text('[Content_Types].xml');
    if (ct) out.contentTypes = contentTypes(ct);
    out.rels = [];
    for (const e of z.entries) {
      if (!/(?:^|\/)_rels\/[^/]*\.rels$/i.test(e.name) || out.rels.length >= 60) continue;
      if (now() > deadline) { out.timeout = true; break; }
      const t = z.text(e.name);
      if (t) out.rels.push(relsOf(e.name, t, have));
    }
    out.trees = [];
    const wanted = [];
    const failing = part && have(part) ? z.byName(part) : null;
    if (failing) wanted.push([failing.name, LIMITS.treeDepth]);
    for (const [re, depth, max = 1] of TREES[kind] || []) {
      let n = 0;
      for (const e of z.entries) if (re.test(e.name) && n < max && !wanted.some(w => w[0] === e.name)) { wanted.push([e.name, depth]); n++; }
    }
    for (const [name, depth] of wanted) {
      if (now() > deadline) { out.timeout = true; break; }
      const t = z.text(name);
      if (t == null) { out.trees.push({ part: partPath(name), unreadable: true }); continue; }
      out.trees.push({ part: partPath(name), failing: failing && failing.name === name ? true : undefined, ...xmlTree(t, { depth, deadline: Math.min(deadline, now() + LIMITS.collectorMs) }) });
    }
    return JSON.parse(JSON.stringify(out));
  } finally { z.close(); }
}

// ------------------------------------------------------------------ collectors and the body
// safe(fn, ms) -> its result, or { error: '<class>' } when it threw, or { timeout: true } after ms. Never throws.
async function safe(fn, ms = LIMITS.collectorMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn).catch(e => ({ error: String((e && e.name) || 'Error').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'Error' })),
      new Promise(r => { timer = setTimeout(() => r({ timeout: true }), ms); }),
    ]);
  } catch (e) { return { error: 'Error' }; } finally { clearTimeout(timer); }
}

// The deep rule for `extra` (the server's sanitiseDeep is the same, API.md): depth ≤ 10, ≤ 200 keys per object, arrays
// ≤ 300 items, keys /^[A-Za-z][A-Za-z0-9_]{0,31}$/, values null / booleans / finite numbers / strings ≤ 300 characters
// made of a restricted set (letters, digits, placeholders, operators); anything else is dropped. Collectors build their
// strings from names and kinds only; this is the second fence.
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SAFE_EXTRA = /^[\p{L}\p{N} ._:+/()#,<>=*^&%!{};$[\]|?@'"~-]{0,300}$/u;
function deepClean(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') return SAFE_EXTRA.test(v) ? v : undefined;
  if (depth >= 10) return undefined;
  if (Array.isArray(v)) return v.slice(0, 300).map(x => deepClean(x, depth + 1)).filter(x => x !== undefined);
  if (typeof v === 'object') {
    const out = {};
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
      if (n >= 200) break;
      if (!SAFE_KEY.test(k)) continue;
      const c = deepClean(x, depth + 1);
      if (c === undefined) continue;
      out[k] = c;
      n++;
    }
    return out;
  }
  return undefined;
}

// a console line (the app's own log) -> scrubbed like an error message: paths, names, e-mail, quoted text, tags,
// numbers of six digits or more; cut to LIMITS.consoleText
function consoleLine(text, ctx) {
  const first = String(text == null ? '' : text).split('\n').slice(0, 3).join(' ');
  return [...diag.scrubMessage(first, ctx)].slice(0, LIMITS.consoleText).join('');
}

// the user's note: their own words, with what the scrubber removes from any text (paths and file names, e-mail and web
// addresses, the account's user name, long numbers); control characters out; at most LIMITS.note characters
function cleanNote(text, ctx) {
  // eslint-disable-next-line no-control-regex
  const s = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim();
  if (!s) return '';
  return [...diag.scrub(s, ctx)].slice(0, LIMITS.note).join('').trim();
}

// buildReport({ envelope: { app, appVersion, build, os, arch, locale }, error: <error event, crumbs ≤ 150>, extra })
// -> the body without note and installId (finalReport adds them); at most LIMITS.reportBytes - LIMITS.noteReserve
// bytes: the console lines, then the name trees, the rels, the parts list, then half the breadcrumbs go first.
function buildReport({ envelope, error, extra }) {
  const body = { schema: 1, ...envelope, error: { ...error } };
  if (body.error.crumbs && body.error.crumbs.length > LIMITS.crumbs) body.error.crumbs = body.error.crumbs.slice(-LIMITS.crumbs);
  const x = deepClean(extra || {}) || {};
  if (Object.keys(x).length) body.extra = x;
  const size = () => Buffer.byteLength(JSON.stringify(body));
  const max = LIMITS.reportBytes - LIMITS.noteReserve;
  const steps = [
    () => { if (body.extra && body.extra.console && body.extra.console.length > 10) body.extra.console = body.extra.console.slice(-10); else return false; },
    () => { while (size() > max && dropFromFile(body, 'trees')); },
    () => { while (size() > max && dropFromFile(body, 'rels')); },
    () => { const f = skeletonFile(body); if (f && f.parts && f.parts.length > 50) { f.parts = f.parts.slice(0, 50); f.partsCut = true; } else return false; },
    () => { if (body.error.crumbs && body.error.crumbs.length > 30) body.error.crumbs = body.error.crumbs.slice(-30); else return false; },
    () => { if (body.extra && body.extra.page) { body.extra.page = { dropped: 'size' }; } else return false; },
    () => { if (body.extra) body.extra = { dropped: 'size' }; else return false; },
    () => { delete body.error.context; },
  ];
  for (const step of steps) { if (size() <= max) break; step(); }
  return body;
}
const skeletonFile = body => body.extra && body.extra.file;
function dropFromFile(body, key) {
  const f = skeletonFile(body);
  if (!f || !Array.isArray(f[key]) || !f[key].length) return false;
  f[key].pop();
  f[key + 'Cut'] = true;
  return true;
}

module.exports = { LIMITS, valueKind, xmlTree, xmlShape, partPath, resolveTarget, relsOf, contentTypes, openZip, fileSkeleton, safe, deepClean, consoleLine, cleanNote, buildReport, KNOWN_NS, ENUM_ATTRS };
