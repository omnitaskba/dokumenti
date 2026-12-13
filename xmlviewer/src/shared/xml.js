'use strict';
// XML Prikaz's parser: a small, strict, dependency-free XML 1.0 reader that builds the viewer's tree model in one
// pass. Pure (no DOM, no Node APIs): used by the renderer's worker (src/renderer/src/parse-worker.js) and the tests.
//
//   parse(input) -> model          input: a string, or the file's bytes (Uint8Array; decoded by decode())
//   decode(bytes) -> string         BOM (UTF-8 / UTF-16), else the XML declaration's encoding, else UTF-8
//   XmlError                        { reason, line, column } for anything that is not well-formed
//
// The model is the tree the viewer shows, in document order (pre-order), as parallel arrays so it can be handed from
// the worker to the page without copying (typed arrays are transferred):
//   count                 number of nodes; node 0 is the root element
//   kind[i]               KIND.ELEMENT | TEXT | COMMENT | PI
//   parent[i]             parent node, -1 for the root
//   depth[i]              0 for the root
//   size[i]               nodes in i's subtree (itself included): i's descendants are i+1 … i+size[i]-1, its next
//                         sibling (or the next node after its subtree) is i+size[i]
//   flags[i]              FLAG_CDATA: the value was written as one CDATA section (Copy XML writes it back as CDATA)
//   name[i]               element name as written (with its prefix), the PI target; '' for text and comments
//   value[i]              text of a leaf element (raw: not trimmed), of a text node, comment or PI; '' otherwise
//   attrStart[i]          i's attributes are attrNames/attrValues[attrStart[i] … attrStart[i+1]-1] (length count+1),
//                         in the order written, namespace declarations (xmlns, xmlns:p) included
//
// What becomes a node (as the native Mac original, mac-native/Sources/XMLPrikaz/Node.swift): only the root element and
// what is inside it. An element without child elements is a leaf: its value is its text and CDATA joined (comments and
// PIs inside it are dropped). An element with child elements shows elements, comments, PIs and non-blank text (mixed
// content) as children, in order. The DOCTYPE is skipped; internal general entities it declares (<!ENTITY n "v">) are
// replaced once (never recursively), external entities are never loaded.
// Line breaks are normalised to \n (XML 1.0 §2.11); attribute values have \t and \n turned into spaces (§3.3.3).

const KIND = { ELEMENT: 1, TEXT: 2, COMMENT: 3, PI: 4 };
const FLAG_CDATA = 1;

class XmlError extends Error {
  constructor(reason, line, column) {
    super(`${reason} (line ${line}, column ${column})`);
    this.name = 'XmlError';
    this.reason = reason;
    this.line = line;
    this.column = column;
  }
}

const PREDEFINED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const NAME_RE = /^[A-Za-z_:À-ÖØ-öø-˿Ͱ-ͽͿ-῿‌‍⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�\uD800-\uDBFF][A-Za-z0-9_:.\-·À-ÖØ-öø-ͽͿ-῿‌‍‿⁀⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�\uD800-\uDFFF]*$/;

/** The file's text: a BOM decides (UTF-8, UTF-16 LE/BE), else the declaration's encoding="…", else UTF-8. */
function decode(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return utf8(b.subarray(3));
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b[0] === 0x3C && b[1] === 0x00 && b[2] === 0x3F && b[3] === 0x00) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0x00 && b[1] === 0x3C && b[2] === 0x00 && b[3] === 0x3F) return new TextDecoder('utf-16be').decode(b);
  let head = '';
  for (let i = 0; i < Math.min(b.length, 256); i++) head += String.fromCharCode(b[i]);
  const m = /^<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head);
  const label = m ? m[1].toLowerCase() : 'utf-8';
  if (label === 'utf-8' || label === 'utf8') return utf8(b);
  let decoder;
  try { decoder = new TextDecoder(label); } catch (e) { throw new XmlError(`Unsupported encoding "${m[1]}"`, 1, (head.indexOf(m[1]) + 1) || 1); }
  return decoder.decode(b);
}

function utf8(b) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch (e) {
    // where: the first replacement character of a lenient decoding that the file did not contain itself
    const text = new TextDecoder('utf-8').decode(b);
    let at = text.indexOf('�');
    const real = '�';
    while (at >= 0 && text.slice(at, at + 1) === real && hasRealReplacement(b, text, at)) at = text.indexOf('�', at + 1);
    const { line, column } = lineCol(text, Math.max(0, at));
    throw new XmlError('The file is not valid UTF-8 text', line, column);
  }
}
// U+FFFD written in the file itself (EF BF BD) is not an error: counts the bytes up to `at` to tell
function hasRealReplacement(b, text, at) {
  const bytes = new TextEncoder().encode(text.slice(0, at)).length;
  return b[bytes] === 0xEF && b[bytes + 1] === 0xBF && b[bytes + 2] === 0xBD;
}

/** 1-based line and column of offset `at` in `s` (only computed for errors). */
function lineCol(s, at) {
  let line = 1, last = -1, i = s.indexOf('\n');
  while (i >= 0 && i < at) { line++; last = i; i = s.indexOf('\n', i + 1); }
  return { line, column: at - last };
}

const isWs = c => c === 32 || c === 10 || c === 9 || c === 13;

function parse(input) {
  let s = typeof input === 'string' ? input : decode(input);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  if (s.indexOf('\r') >= 0) s = s.replace(/\r\n?/g, '\n');
  const len = s.length;
  const fail = (reason, at) => { const { line, column } = lineCol(s, at); throw new XmlError(reason, line, column); };

  // output (plain arrays while parsing; typed arrays at the end)
  const kind = [], parent = [], depth = [], size = [], flags = [], name = [], value = [], attrStart = [];
  const attrNames = [], attrValues = [];
  const stack = []; // open elements: { node, name, at, hasEl, pend: [{ t, v, at, target }] }
  let root = -1;
  let entities = null; // internal general entities of the DOCTYPE; non-null when it has an internal subset

  function entity(raw, at) {
    // raw: text with '&'; at: its offset in s (for errors)
    let out = '';
    let i = 0;
    for (;;) {
      const amp = raw.indexOf('&', i);
      if (amp < 0) { out += raw.slice(i); return out; }
      out += raw.slice(i, amp);
      const semi = raw.indexOf(';', amp + 1);
      if (semi < 0 || semi - amp > 40) fail("'&' must start an entity or character reference such as &amp;", at + amp);
      const ref = raw.slice(amp + 1, semi);
      if (ref[0] === '#') {
        const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        const okDigits = ref[1] === 'x' ? /^#x[0-9A-Fa-f]+$/.test(ref) : /^#[0-9]+$/.test(ref);
        if (!okDigits || !(code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xD7FF) || (code >= 0xE000 && code <= 0xFFFD) || (code >= 0x10000 && code <= 0x10FFFF))) {
          fail(`Invalid character reference &${ref};`, at + amp);
        }
        out += String.fromCodePoint(code);
      } else if (Object.prototype.hasOwnProperty.call(PREDEFINED, ref)) {
        out += PREDEFINED[ref];
      } else if (entities && Object.prototype.hasOwnProperty.call(entities, ref)) {
        out += entities[ref];
      } else if (entities && NAME_RE.test(ref)) {
        out += '&' + ref + ';'; // declared in an external part of the DTD, which is never loaded: kept as written
      } else {
        fail(NAME_RE.test(ref) ? `Undefined entity &${ref};` : "'&' must start an entity or character reference such as &amp;", at + amp);
      }
      i = semi + 1;
    }
  }
  const text = (raw, at) => (raw.indexOf('&') < 0 ? raw : entity(raw, at));

  function addNode(k, nm, val, fl, par, dep) {
    const i = kind.length;
    kind.push(k); name.push(nm); value.push(val); flags.push(fl); parent.push(par); depth.push(dep); size.push(1);
    attrStart.push(attrNames.length);
    return i;
  }

  // the pending text, CDATA, comments and PIs of an element that has child elements become nodes, in order
  function flush(frame) {
    const p = frame.pend;
    if (!p.length) return;
    const dep = depth[frame.node] + 1;
    let run = null; // adjacent text and CDATA pieces make one text node
    let runCdata = 0, runText = false;
    const endRun = () => {
      if (run !== null && run.trim() !== '') addNode(KIND.TEXT, '', run, runCdata === 1 && !runText ? FLAG_CDATA : 0, frame.node, dep);
      run = null; runCdata = 0; runText = false;
    };
    for (const it of p) {
      if (it.t === 'text' || it.t === 'cdata') {
        if (run === null) run = '';
        if (it.t === 'cdata') runCdata++;
        else if (it.v.trim() !== '') runText = true;
        run += it.v;
        continue;
      }
      endRun();
      if (it.t === 'comment') addNode(KIND.COMMENT, '', it.v, 0, frame.node, dep);
      else addNode(KIND.PI, it.target, it.v, 0, frame.node, dep);
    }
    endRun();
    frame.pend = [];
  }

  function close(frame) {
    const n = frame.node;
    if (!frame.hasEl) {
      // a leaf: its text and CDATA joined; one CDATA section with only whitespace around it stays CDATA
      let v = '', cdata = 0, other = false, only = '';
      for (const it of frame.pend) {
        if (it.t === 'text') { v += it.v; if (it.v.trim() !== '') other = true; } else if (it.t === 'cdata') { v += it.v; cdata++; only = it.v; }
      }
      if (cdata === 1 && !other) { value[n] = only; flags[n] = FLAG_CDATA; } else value[n] = v;
      frame.pend = [];
    } else flush(frame);
    size[n] = kind.length - n;
  }

  let pos = 0;
  while (pos < len) {
    const lt = s.indexOf('<', pos);
    const end = lt < 0 ? len : lt;
    if (end > pos) {
      const top = stack[stack.length - 1];
      if (!top) {
        for (let i = pos; i < end; i++) {
          if (!isWs(s.charCodeAt(i))) fail(root < 0 ? 'Text before the root element' : 'Text after the root element', i);
        }
      } else {
        const raw = s.slice(pos, end);
        const bad = raw.indexOf(']]>');
        if (bad >= 0) fail("']]>' is not allowed in text", pos + bad);
        top.pend.push({ t: 'text', v: text(raw, pos) });
      }
    }
    if (lt < 0) break;
    pos = lt;
    const c1 = s.charCodeAt(pos + 1);
    if (c1 === 47) { // </name>
      const gt = s.indexOf('>', pos + 2);
      if (gt < 0) fail('Unterminated closing tag', pos);
      const nm = s.slice(pos + 2, gt).replace(/[ \t\n]+$/, '');
      const top = stack.pop();
      if (!top) fail(`Closing tag </${nm}> without an opening tag`, pos);
      if (nm !== top.name) {
        const { line } = lineCol(s, top.at);
        fail(`Closing tag </${nm}> does not match <${top.name}> opened on line ${line}`, pos);
      }
      close(top);
      pos = gt + 1;
    } else if (c1 === 33) { // <!
      if (s.startsWith('<!--', pos)) {
        const e = s.indexOf('-->', pos + 4);
        if (e < 0) fail('Unterminated comment', pos);
        const top = stack[stack.length - 1];
        if (top) top.pend.push({ t: 'comment', v: s.slice(pos + 4, e) });
        pos = e + 3;
      } else if (s.startsWith('<![CDATA[', pos)) {
        const e = s.indexOf(']]>', pos + 9);
        if (e < 0) fail('Unterminated CDATA section', pos);
        const top = stack[stack.length - 1];
        if (!top) fail('CDATA section outside the root element', pos);
        top.pend.push({ t: 'cdata', v: s.slice(pos + 9, e) });
        pos = e + 3;
      } else if (s.startsWith('<!DOCTYPE', pos)) {
        if (root >= 0) fail('DOCTYPE after the root element', pos);
        let i = pos + 9, nest = 0, quote = 0, subStart = -1, subEnd = -1;
        for (; i < len; i++) {
          const c = s.charCodeAt(i);
          if (quote) { if (c === quote) quote = 0; continue; }
          if (c === 34 || c === 39) quote = c;
          else if (c === 91) { if (nest++ === 0) subStart = i + 1; } else if (c === 93) { if (--nest === 0) subEnd = i; } else if (c === 62 && nest === 0) break;
        }
        if (i >= len) fail('Unterminated DOCTYPE', pos);
        if (subStart >= 0) {
          entities = {};
          const sub = s.slice(subStart, subEnd < 0 ? i : subEnd);
          const re = /<!ENTITY\s+([^\s%]+)\s+(["'])([\s\S]*?)\2\s*>/g;
          let m;
          while ((m = re.exec(sub))) if (!Object.prototype.hasOwnProperty.call(entities, m[1])) entities[m[1]] = m[3].indexOf('&') < 0 ? m[3] : m[3].replace(/&#x([0-9A-Fa-f]+);|&#([0-9]+);|&(lt|gt|amp|quot|apos);/g, (all, hex, dec, pre) => (pre ? PREDEFINED[pre] : String.fromCodePoint(hex ? parseInt(hex, 16) : parseInt(dec, 10))));
        }
        pos = i + 1;
      } else {
        fail("Unexpected '<!': expected a comment, CDATA section or DOCTYPE", pos);
      }
    } else if (c1 === 63) { // <?target data?>
      const e = s.indexOf('?>', pos + 2);
      if (e < 0) fail('Unterminated processing instruction', pos);
      const body = s.slice(pos + 2, e);
      const m = /^([^\s?]+)\s*([\s\S]*)$/.exec(body);
      if (!m || !NAME_RE.test(m[1])) fail('Invalid processing instruction', pos);
      if (m[1].toLowerCase() === 'xml') {
        if (pos !== 0) fail('The XML declaration is only allowed at the very start of the file', pos);
      } else {
        const top = stack[stack.length - 1];
        if (top) top.pend.push({ t: 'pi', target: m[1], v: m[2] });
      }
      pos = e + 2;
    } else { // <name attr="v" …> or <name …/>
      let i = pos + 1;
      while (i < len) { const c = s.charCodeAt(i); if (isWs(c) || c === 62 || c === 47) break; i++; }
      const nm = s.slice(pos + 1, i);
      if (!nm || !NAME_RE.test(nm)) fail(nm ? `Invalid element name "${nm}"` : "'<' must start a tag; write &lt; for a literal '<'", pos);
      const top = stack[stack.length - 1];
      if (!top && root >= 0) fail(`A second root element <${nm}>: an XML file has exactly one`, pos);
      // attributes
      const names = [], vals = [];
      let selfClose = false;
      for (;;) {
        const before = i;
        while (i < len && isWs(s.charCodeAt(i))) i++;
        if (i >= len) fail(`Unterminated start tag <${nm}>`, pos);
        const c = s.charCodeAt(i);
        if (c === 62) { i++; break; }
        if (c === 47) {
          if (s.charCodeAt(i + 1) !== 62) fail(`Expected '>' after '/' in <${nm}>`, i);
          selfClose = true; i += 2; break;
        }
        if (i === before) fail(`Attributes in <${nm}> must be separated by spaces`, i);
        const a0 = i;
        while (i < len) { const d = s.charCodeAt(i); if (isWs(d) || d === 61 || d === 62 || d === 47) break; i++; }
        const an = s.slice(a0, i);
        if (!an || !NAME_RE.test(an)) fail(`Invalid attribute name "${an || s[i]}" in <${nm}>`, a0);
        while (i < len && isWs(s.charCodeAt(i))) i++;
        if (s.charCodeAt(i) !== 61) fail(`Attribute ${an} in <${nm}> has no value (expected '=')`, i);
        i++;
        while (i < len && isWs(s.charCodeAt(i))) i++;
        const q = s.charCodeAt(i);
        if (q !== 34 && q !== 39) fail(`The value of attribute ${an} in <${nm}> must be in quotes`, i);
        const qe = s.indexOf(q === 34 ? '"' : "'", i + 1);
        if (qe < 0) fail(`Unterminated value of attribute ${an} in <${nm}>`, i);
        let raw = s.slice(i + 1, qe);
        const ltAt = raw.indexOf('<');
        if (ltAt >= 0) fail(`'<' is not allowed in the value of attribute ${an}`, i + 1 + ltAt);
        if (names.indexOf(an) >= 0) fail(`Attribute ${an} appears twice in <${nm}>`, a0);
        if (raw.indexOf('\n') >= 0 || raw.indexOf('\t') >= 0) raw = raw.replace(/[\n\t]/g, ' ');
        names.push(an);
        vals.push(text(raw, i + 1));
        i = qe + 1;
      }
      let node;
      if (!top) {
        node = addNode(KIND.ELEMENT, nm, '', 0, -1, 0);
        root = node;
      } else {
        flush(top);
        top.hasEl = true;
        node = addNode(KIND.ELEMENT, nm, '', 0, top.node, depth[top.node] + 1);
      }
      for (let k = 0; k < names.length; k++) { attrNames.push(names[k]); attrValues.push(vals[k]); }
      if (!selfClose) stack.push({ node, name: nm, at: pos, hasEl: false, pend: [] });
      pos = i;
    }
  }
  if (stack.length) {
    const top = stack[stack.length - 1];
    const { line } = lineCol(s, top.at);
    fail(`The file ends before <${top.name}> (opened on line ${line}) is closed`, len);
  }
  if (root < 0) fail('No root element: the file has no XML elements', len);

  const count = kind.length;
  attrStart.push(attrNames.length);
  return {
    count,
    kind: Uint8Array.from(kind),
    flags: Uint8Array.from(flags),
    parent: Int32Array.from(parent),
    depth: Int32Array.from(depth),
    size: Int32Array.from(size),
    attrStart: Int32Array.from(attrStart),
    name, value, attrNames, attrValues,
    hasAttributes: attrNames.length > 0, // decided once per document: the Attributes column is shown only then
  };
}

/** The typed arrays of a model (what the worker transfers instead of copying). */
const transferables = m => [m.kind.buffer, m.flags.buffer, m.parent.buffer, m.depth.buffer, m.size.buffer, m.attrStart.buffer];

module.exports = { parse, decode, lineCol, XmlError, KIND, FLAG_CDATA, transferables };
