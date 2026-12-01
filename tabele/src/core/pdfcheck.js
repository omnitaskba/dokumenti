'use strict';
// Minimal PDF inspection for the smoke test and npm test: page count and the text drawn on the pages (decoded
// through the fonts' ToUnicode maps, which is how Chromium's PDFs carry text). Not a general PDF parser.
const zlib = require('zlib');

function streams(buf) {
  const out = [];
  const s = buf.toString('latin1');
  const re = /<<((?:[^<>]|<<(?:[^<>]|<<[^<>]*>>)*>>|<[^<>]*>)*)>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const dict = m[1];
    const start = m.index + m[0].length;
    const lenM = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let end = lenM ? start + +lenM[1] : s.indexOf('endstream', start);
    if (s.slice(end, end + 30).indexOf('endstream') < 0) end = s.indexOf('endstream', start);
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try { data = zlib.inflateSync(data); } catch (e) { try { data = zlib.inflateRawSync(data.subarray(2)); } catch (e2) { continue; } }
    }
    out.push({ dict, data: data.toString('latin1') });
    re.lastIndex = end;
  }
  return out;
}

function pageCount(buf) {
  const s = buf.toString('latin1');
  return (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
}

function hexToCodes(hex, width) {
  const codes = [];
  for (let i = 0; i + width <= hex.length; i += width) codes.push(parseInt(hex.slice(i, i + width), 16));
  return codes;
}

function parseCMap(text) {
  const map = new Map();
  let width = 4;
  const cs = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(text);
  if (cs) width = cs[1].length;
  const utf16 = hex => {
    let s = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(p[1], 16), utf16(p[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(p[1], 16), hi = parseInt(p[2], 16);
      if (p[4]) {
        const base = parseInt(p[4].slice(-4), 16);
        const prefix = utf16(p[4].slice(0, -4));
        for (let c = lo; c <= hi; c++) map.set(c, prefix + String.fromCharCode(base + c - lo));
      } else {
        const items = [...p[5].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => utf16(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      }
    }
  }
  return { map, width };
}

/** Text runs of the content streams, decoded with every ToUnicode map found (one string per map). */
function extractText(buf) {
  const all = streams(buf);
  const cmaps = all.filter(x => /begincmap/.test(x.data)).map(x => parseCMap(x.data));
  const contents = all.filter(x => /\bBT\b/.test(x.data) && /T[jJ]/.test(x.data));
  const outs = cmaps.map(() => '');
  let literal = '';
  for (const c of contents) {
    for (const op of c.data.matchAll(/\[((?:[^\]\\]|\\.)*)\]\s*TJ|(<[0-9A-Fa-f]*>|\((?:[^()\\]|\\.)*\))\s*Tj/g)) {
      const parts = op[1] !== undefined ? [...op[1].matchAll(/<([0-9A-Fa-f]*)>|\(((?:[^()\\]|\\.)*)\)/g)] : [op[2].startsWith('<') ? [null, op[2].slice(1, -1)] : [null, undefined, op[2].slice(1, -1)]];
      for (const p of parts) {
        if (p[1] !== undefined && p[1] !== null) {
          cmaps.forEach((cm, i) => { outs[i] += hexToCodes(p[1], cm.width).map(code => cm.map.get(code) || '').join(''); });
        } else if (p[2] !== undefined) literal += p[2];
      }
      cmaps.forEach((_, i) => { outs[i] += ' '; });
    }
  }
  return { texts: outs, literal };
}

/** True when `word` appears in the text drawn by the PDF (any font). */
function hasText(buf, word) {
  const { texts, literal } = extractText(buf);
  const norm = s => s.replace(/\s+/g, '');
  const w = norm(word);
  return texts.some(t => norm(t).includes(w)) || norm(literal).includes(w);
}

module.exports = { pageCount, extractText, hasText };
