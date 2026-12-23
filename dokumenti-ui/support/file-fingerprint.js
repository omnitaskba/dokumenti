'use strict';
// Structural fingerprint of a file whose open/save/import failed, for the opt-in diagnostics (diagnostics-core.js
// error(…, { file: { fp } })). Plain Node, no dependencies; shared, copied into each app's src/main/generated/.
//
//   const fp = require('./file-fingerprint').fingerprint(pathOrBuffer)   // never throws; ≤ ~300 ms; bounded reads
//
// What it reports, and nothing else:
// - zip containers (xlsx, docx, odt, …): how many parts of each TYPE (worksheets, chartsheets, pivot tables, tables,
//   drawings, comments, external links, media, headers, footers, …), whether a VBA project or custom XML is present,
//   encrypted entries, compression methods, strict vs transitional OOXML, 1904 dates and hidden-sheet counts (xlsx),
//   the main part's content type, and the producing APPLICATION and its version from docProps/app.xml (<Application>,
//   <AppVersion>: they name the software). docProps/core.xml (author, last modified by, title) is never read.
//   Part names are counted by pattern and never reported.
// - OLE compound files (.xls/.doc, and password-protected OOXML): which kind, and whether it is encrypted.
// - PDF: header version, encrypted, linearised.
// - text (csv, fountain, fdx, xml, txt, …): encoding (BOM, valid UTF-8, 8-bit), the XML-declared encoding, line-ending
//   style, NUL bytes, for csv the likely delimiter.
// - always: a size bucket. Never any text, value, name, path or byte of content.
const fs = require('fs');
const zlib = require('zlib');

const LIMITS = { head: 64 * 1024, tail: 65535 + 22 + 1024, cd: 4 * 1024 * 1024, part: 256 * 1024, partOut: 512 * 1024, ms: 300, cfbScan: 1024 * 1024 };

function sizeBucket(n) {
  const k = 1024, m = k * k;
  return n < 10 * k ? '0-10KB' : n < 100 * k ? '10-100KB' : n < m ? '100KB-1MB' : n < 10 * m ? '1-10MB' : n < 100 * m ? '10-100MB' : '100MB+';
}

// a reader over a path (positional reads, the file is never read whole) or a Buffer
function reader(input) {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    return { size: b.length, read: (pos, len) => b.subarray(Math.max(0, pos), Math.max(0, Math.min(b.length, pos + len))), close() {} };
  }
  const fd = fs.openSync(String(input), 'r');
  const size = fs.fstatSync(fd).size;
  return {
    size,
    read(pos, len) {
      pos = Math.max(0, pos);
      len = Math.max(0, Math.min(len, size - pos));
      const b = Buffer.alloc(len);
      let got = 0;
      while (got < len) { const n = fs.readSync(fd, b, got, len - got, pos + got); if (!n) break; got += n; }
      return b.subarray(0, got);
    },
    close() { try { fs.closeSync(fd); } catch (e) { /* ignore */ } },
  };
}

// ---------------------------------------------------------------- zip

// part TYPE patterns; the counts are reported, never the names
const PARTS = [
  ['worksheets', /^xl\/worksheets\/[^/]+\.xml$/i], ['chartsheets', /^xl\/chartsheets\/[^/]+\.xml$/i],
  ['dialogsheets', /^xl\/dialogsheets\/[^/]+\.xml$/i], ['macrosheets', /^xl\/macrosheets\/[^/]+\.xml$/i],
  ['pivotTables', /^xl\/pivotTables\/[^/]+\.xml$/i], ['pivotCaches', /^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i],
  ['tables', /^xl\/tables\/[^/]+\.xml$/i], ['queryTables', /^xl\/queryTables\/[^/]+\.xml$/i],
  ['drawings', /^(?:xl|word|ppt)\/drawings\/[^/]+\.xml$/i], ['vmlDrawings', /\/drawings\/[^/]+\.vml$/i],
  ['charts', /^(?:xl|word|ppt)\/charts\/chart[^/]*\.xml$/i], ['comments', /^xl\/comments[^/]*\.xml$|^word\/comments\.xml$/i],
  ['threadedComments', /^xl\/threadedComments\/[^/]+\.xml$/i], ['externalLinks', /^xl\/externalLinks\/[^/]+\.xml$/i],
  ['slicers', /^xl\/slicers?(?:Caches)?\/[^/]+\.xml$/i], ['timelines', /^xl\/timelines?(?:Caches)?\/[^/]+\.xml$/i],
  ['richData', /^xl\/richData\/[^/]+\.xml$/i], ['media', /^(?:xl|word|ppt)\/media\/[^/]+$|^Pictures\/[^/]+$/i],
  ['embeddings', /^(?:xl|word|ppt)\/embeddings\/[^/]+$|^Object \d+\/[^/]+$/i], ['activeX', /\/activeX\/[^/]+\.xml$/i],
  ['ctrlProps', /^xl\/ctrlProps\/[^/]+\.xml$/i], ['customXml', /^customXml\/item\d+\.xml$/i],
  ['headers', /^word\/header\d*\.xml$/i], ['footers', /^word\/footer\d*\.xml$/i], ['diagrams', /\/diagrams\/[^/]+\.xml$/i],
  ['fonts', /^word\/fonts\/[^/]+$/i], ['glossary', /^word\/glossary\/[^/]+\.xml$/i], ['signatures', /^_xmlsignatures\/[^/]+$/i],
  ['slides', /^ppt\/slides\/[^/]+\.xml$/i],
];
const FLAGS = [
  ['sharedStrings', /^xl\/sharedStrings\.xml$/i], ['calcChain', /^xl\/calcChain\.xml$/i], ['styles', /^(?:xl|word)\/styles\.xml$/i],
  ['metadata', /^xl\/metadata\.xml$/i], ['connections', /^xl\/connections\.xml$/i], ['persons', /^xl\/persons\/[^/]+\.xml$/i],
  ['vbaProject', /(?:^|\/)vbaProject\.bin$/i], ['footnotes', /^word\/footnotes\.xml$/i], ['endnotes', /^word\/endnotes\.xml$/i],
  ['numbering', /^word\/numbering\.xml$/i], ['commentsExtended', /^word\/comments(?:Extended|Ids|Extensible)\.xml$/i],
  ['customProps', /^docProps\/custom\.xml$/i], ['appProps', /^docProps\/app\.xml$/i], ['thumbnail', /^docProps\/thumbnail\.[a-z]+$/i],
];

function zipFingerprint(r, out, deadline) {
  const tail = r.read(Math.max(0, r.size - LIMITS.tail), LIMITS.tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) { out.zip = 'no-end-record'; return; }
  const total = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOff = tail.readUInt32LE(eocd + 16);
  if (cdSize === 0xffffffff || cdOff === 0xffffffff || total === 0xffff) { out.zip64 = true; out.zip = 'zip64'; return; }
  if (cdOff + cdSize > r.size) { out.zip = 'truncated'; return; }
  if (cdSize > LIMITS.cd) { out.zip = 'directory-too-large'; out.entries = total; return; }
  const cd = r.read(cdOff, cdSize);
  const entries = [];
  for (let p = 0; p + 46 <= cd.length && entries.length < 100000;) {
    if (cd.readUInt32LE(p) !== 0x02014b50) { out.zip = 'bad-directory'; break; }
    const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
    const comp = cd.readUInt32LE(p + 20), size = cd.readUInt32LE(p + 24);
    const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
    const local = cd.readUInt32LE(p + 42);
    entries.push({ name: cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nl), flags, method, comp, size, local });
    p += 46 + nl + xl + cl;
  }
  out.entries = entries.length;
  if (total !== entries.length) out.entriesDeclared = total;
  const parts = {};
  const flags = {};
  const methods = new Set();
  let encrypted = 0;
  for (const e of entries) {
    methods.add(e.method === 0 ? 'stored' : e.method === 8 ? 'deflate' : 'other');
    if (e.flags & 1) encrypted++;
    for (const [k, re] of PARTS) if (re.test(e.name)) { parts[k] = (parts[k] || 0) + 1; break; }
    for (const [k, re] of FLAGS) if (re.test(e.name)) flags[k] = true;
  }
  if (Object.keys(parts).length) out.parts = parts;
  if (Object.keys(flags).length) out.has = Object.keys(flags);
  out.methods = [...methods].sort();
  if (encrypted) out.encryptedEntries = encrypted;

  const byName = name => entries.find(e => e.name === name) || entries.find(e => e.name.toLowerCase() === name.toLowerCase());
  // inflate the first part of a (small) part; partial data is fine for the few things read from it
  const text = (name, max = LIMITS.part) => {
    if (Date.now() > deadline) { out.truncated = true; return null; }
    const e = byName(name);
    if (!e || e.flags & 1) return null;
    const lh = r.read(e.local, 30);
    if (lh.length < 30 || lh.readUInt32LE(0) !== 0x04034b50) return null;
    const start = e.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const raw = r.read(start, Math.min(e.comp, max));
    if (e.method === 0) return raw.toString('utf8');
    if (e.method !== 8) return null;
    try { return zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: LIMITS.partOut }).toString('utf8'); } catch (err) { return null; }
  };

  const mimetype = byName('mimetype') ? text('mimetype', 200) : null;
  if (mimetype && /^application\/[a-z0-9.+-]{1,80}$/.test(mimetype.trim())) out.mimetype = mimetype.trim().replace(/^application\//, '');
  const rels = text('_rels/.rels');
  if (rels) {
    if (/purl\.oclc\.org\/ooxml\/officeDocument\/relationships\/officeDocument/.test(rels)) out.ooxml = 'strict';
    else if (/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/officeDocument/.test(rels)) out.ooxml = 'transitional';
  }
  const types = text('[Content_Types].xml');
  if (types) {
    const m = /ContentType="application\/vnd\.([a-zA-Z0-9.-]{1,70}\.main\+xml)"/.exec(types);
    if (m) out.mainType = m[1];
  }
  // the producing software (never docProps/core.xml: author, last modified by and title live there)
  const app = text('docProps/app.xml', 64 * 1024);
  if (app) {
    const a = /<(?:\w+:)?Application>([^<]{1,200})</.exec(app);
    const v = /<(?:\w+:)?AppVersion>([^<]{1,40})</.exec(app);
    if (a) {
      const name = a[1].split('$')[0].replace(/[^A-Za-z0-9 ._/()-]/g, '').trim().slice(0, 60);
      if (name) out.producer = name;
    }
    if (v && /^[0-9][0-9.]{0,19}$/.test(v[1].trim())) out.producerVersion = v[1].trim();
  }
  // OpenDocument: the generator line in meta.xml is the same kind of fact (software and version)
  if (!out.producer && out.mimetype && /opendocument/.test(out.mimetype)) {
    const meta = text('meta.xml', 16 * 1024);
    const g = meta && /<meta:generator>([^<]{1,200})</.exec(meta);
    if (g) out.producer = g[1].split('$')[0].replace(/[^A-Za-z0-9 ._/()-]/g, '').trim().slice(0, 60);
  }
  const wb = byName('xl/workbook.xml') ? text('xl/workbook.xml', 64 * 1024) : null;
  if (wb) {
    out.date1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(wb);
    const sheets = wb.match(/<(?:\w+:)?sheet\b[^>]*>/g) || [];
    out.sheets = sheets.length;
    const hidden = sheets.filter(s => /\bstate="(?:hidden|veryHidden)"/.test(s)).length;
    if (hidden) out.hiddenSheets = hidden;
    const names = (wb.match(/<(?:\w+:)?definedName\b/g) || []).length;
    if (names) out.definedNames = names;
    if (/<(?:\w+:)?workbookProtection\b/.test(wb)) out.workbookProtection = true;
    if (/<(?:\w+:)?fileSharing\b/.test(wb)) out.fileSharing = true;
  }
}

// ---------------------------------------------------------------- other containers

const utf16 = s => Buffer.from(s, 'utf16le');
function cfbFingerprint(r, out) {
  const scan = r.read(0, Math.min(r.size, LIMITS.cfbScan));
  const has = s => scan.includes(utf16(s));
  out.encrypted = has('EncryptedPackage') || has('EncryptionInfo');
  out.kind = out.encrypted ? 'encrypted-ooxml' : has('WordDocument') ? 'doc' : has('Workbook') || has('Book') ? 'xls' : has('PowerPoint Document') ? 'ppt' : 'other';
  if (has('_VBA_PROJECT') || has('VBA')) out.vba = true;
}

function pdfFingerprint(r, out, head) {
  const m = /^%PDF-(\d\.\d)/.exec(head.toString('latin1', 0, 16));
  if (m) out.pdfVersion = m[1];
  const tail = r.read(Math.max(0, r.size - 4096), 4096).toString('latin1');
  out.encrypted = /\/Encrypt\b/.test(tail) || /\/Encrypt\b/.test(head.toString('latin1'));
  out.linearized = /\/Linearized\b/.test(head.toString('latin1', 0, 2048));
  out.eofMarker = /%%EOF\s*$/.test(tail);
}

function textFingerprint(head, out, format) {
  let body = head;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) { out.encoding = 'utf-8'; out.bom = true; body = head.subarray(3); }
  else if (head[0] === 0xff && head[1] === 0xfe) { out.encoding = 'utf-16le'; out.bom = true; }
  else if (head[0] === 0xfe && head[1] === 0xff) { out.encoding = 'utf-16be'; out.bom = true; }
  else {
    out.bom = false;
    let nonAscii = false;
    for (const b of body) if (b > 0x7f) { nonAscii = true; break; }
    if (!nonAscii) out.encoding = 'ascii';
    else {
      // valid UTF-8? (a sequence cut at the 64 KB edge is not a fault)
      let end = body.length;
      if (end === LIMITS.head) { let k = end - 1; while (k > end - 4 && k >= 0 && (body[k] & 0xc0) === 0x80) k--; end = k; }
      try { new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, Math.max(0, end))); out.encoding = 'utf-8'; } catch (e) { out.encoding = '8bit'; }
    }
    // UTF-16 without a BOM: every other byte zero
    let zeroEven = 0, zeroOdd = 0;
    for (let i = 0; i < Math.min(body.length, 4096); i++) if (body[i] === 0) (i % 2 ? zeroOdd++ : zeroEven++);
    if (zeroOdd > 200 && zeroEven < 10) out.encoding = 'utf-16le-nobom';
    else if (zeroEven > 200 && zeroOdd < 10) out.encoding = 'utf-16be-nobom';
  }
  if (out.encoding && out.encoding.startsWith('utf-16')) return;
  let nul = 0, crlf = 0, lf = 0, cr = 0;
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    if (b === 0) nul++;
    else if (b === 13) { if (body[i + 1] === 10) { crlf++; i++; } else cr++; } else if (b === 10) lf++;
  }
  const kinds = [crlf && 'crlf', lf && 'lf', cr && 'cr'].filter(Boolean);
  out.lineEndings = kinds.length === 0 ? 'none' : kinds.length === 1 ? kinds[0] : 'mixed';
  if (nul) out.nulBytes = true;
  const start = body.toString('latin1', 0, 400);
  const decl = /^\s*<\?xml\b[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]{1,30})["']/.exec(start);
  if (/^\s*<\?xml\b/.test(start)) { out.xmlDeclaration = true; if (decl) out.declaredEncoding = decl[1].toLowerCase(); }
  if (/^\s*<!DOCTYPE\b/i.test(start) || /^\s*<\?xml[^>]*>\s*<!DOCTYPE\b/i.test(start)) out.doctype = true;
  if (format === 'csv' || format === 'tsv') {
    const line = body.toString('latin1', 0, Math.min(body.length, 8192)).split(/\r?\n|\r/)[0] || '';
    const counts = { comma: (line.match(/,/g) || []).length, semicolon: (line.match(/;/g) || []).length, tab: (line.match(/\t/g) || []).length, pipe: (line.match(/\|/g) || []).length };
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    out.delimiter = best[1] ? best[0] : 'none';
    out.quotes = /"/.test(line);
  }
}

/**
 * fingerprint(pathOrBuffer, { format }) -> a small plain object (see the top of this file). Never throws: a problem
 * while looking gives { container: 'unknown', fingerprintError: '<class>' }.
 */
function fingerprint(input, { format = '', ms = LIMITS.ms } = {}) {
  const deadline = Date.now() + ms;
  let r = null;
  const out = {};
  try {
    r = reader(input);
    out.sizeBucket = sizeBucket(r.size);
    if (r.size === 0) { out.container = 'empty'; return out; }
    const head = r.read(0, LIMITS.head);
    const sig = head.readUInt32BE(0);
    if (head.length >= 4 && (sig === 0x504b0304 || sig === 0x504b0506 || sig === 0x504b0708)) { out.container = 'zip'; zipFingerprint(r, out, deadline); }
    else if (head.length >= 8 && head.readUInt32BE(0) === 0xd0cf11e0 && head.readUInt32BE(4) === 0xa1b11ae1) { out.container = 'cfb'; cfbFingerprint(r, out); }
    else if (head.toString('latin1', 0, 5) === '%PDF-') { out.container = 'pdf'; pdfFingerprint(r, out, head); }
    else if (head.toString('latin1', 0, 5) === '{\\rtf') { out.container = 'rtf'; textFingerprint(head, out, format); }
    else if (head.length >= 4 && (sig === 0x89504e47 || (sig >>> 8) === 0xffd8ff || head.toString('latin1', 0, 4) === 'GIF8')) out.container = 'image';
    else { out.container = 'text'; textFingerprint(head, out, String(format).toLowerCase()); }
    if (Date.now() > deadline) out.truncated = true;
  } catch (e) {
    out.container = out.container || 'unknown';
    out.fingerprintError = (e && typeof e.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(e.code)) ? e.code : (e && e.name) || 'Error';
  } finally {
    if (r) r.close();
  }
  return out;
}

module.exports = { fingerprint, sizeBucket, reader, LIMITS, PARTS };
