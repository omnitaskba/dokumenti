'use strict';
// Fountain 1.1 parser and serializer for the Skripta document model.
const { createDoc, normalizeDoc, blockText } = require('./model');

const SCENE_RE = /^(?:int\.?\/ext|ext\.?\/int|int|ext|est|i\/e|e\/i)[. ]/i;
const SCENE_NUM_RE = /\s*#([A-Za-z0-9.\-]+)#\s*$/;
const PAREN_RE = /^\(.*\)$/;
const CONT_RE = /^ {2,}$/; // two-space "blank" continuation line

const TITLE_KEY_MAP = {
  title: 'title', credit: 'credit', author: 'author', authors: 'author',
  source: 'source', version: 'version', 'draft date': 'draftDate', date: 'draftDate', contact: 'contact'
};

// ---------- inline emphasis ----------
const ESC_STAR = '\u0001';
const ESC_UNDER = '\u0002';
const ESC_BS = '\u0003';

function parseInline(text) {
  const s = text.replace(/\\\\/g, ESC_BS).replace(/\\\*/g, ESC_STAR).replace(/\\_/g, ESC_UNDER);
  const runs = [];
  inline(s, {}, runs);
  for (const r of runs) {
    r.text = r.text.replace(/\u0001/g, '*').replace(/\u0002/g, '_').replace(/\u0003/g, '\\');
  }
  return runs;
}

function inline(s, fmt, out) {
  let buf = '';
  const flush = () => {
    if (buf) out.push(Object.assign({ text: buf }, fmt));
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '*' || c === '_') {
      let matched = false;
      const tries = c === '_' ? [['_', { underline: true }]] : [['***', { bold: true, italic: true }], ['**', { bold: true }], ['*', { italic: true }]];
      for (const [m, f] of tries) {
        if (s.startsWith(m, i)) {
          const close = s.indexOf(m, i + m.length);
          if (close > i + m.length && s.slice(i, close).indexOf('\n') < 0) {
            flush();
            inline(s.slice(i + m.length, close), Object.assign({}, fmt, f), out);
            i = close + m.length;
            matched = true;
            break;
          }
        }
      }
      if (matched) continue;
    }
    buf += c;
    i++;
  }
  flush();
}

function escapeInline(text) {
  return text.replace(/\\(?=[*_\\])/g, '\\\\').replace(/\*/g, '\\*').replace(/_/g, '\\_');
}

function serializeRuns(runs) {
  let out = '';
  for (const r of runs) {
    // Emphasis markers do not span lines in most Fountain tools: wrap each line separately.
    const parts = r.text.split('\n').map((t) => {
      if (!t) return t;
      let s = escapeInline(t);
      if (r.bold && r.italic) s = '***' + s + '***';
      else if (r.bold) s = '**' + s + '**';
      else if (r.italic) s = '*' + s + '*';
      if (r.underline) s = '_' + s + '_';
      return s;
    });
    out += parts.join('\n');
  }
  return out;
}

// ---------- helpers ----------
function isUpperName(t) {
  const name = t.replace(/\(.*?\)/g, '').replace(/\^\s*$/, '').trim();
  if (!name || !/\p{L}/u.test(name)) return false;
  return name === name.toUpperCase();
}

function isTransitionText(t) {
  return t === t.toUpperCase() && /TO:$/.test(t) && /\p{L}/u.test(t);
}

function isBlank(line) {
  return line === undefined || line.trim() === '';
}

// ---------- parse ----------
function parseTitlePage(lines) {
  // returns { titlePage, consumed } or null
  let i = 0;
  while (i < lines.length && isBlank(lines[i])) i++;
  const start = i;
  const entries = [];
  let known = false;
  for (; i < lines.length && !isBlank(lines[i]); i++) {
    const line = lines[i];
    const m = /^([A-Za-z][A-Za-z0-9 _\-]{0,40}):(.*)$/.exec(line);
    if (m && !/^\s/.test(line)) {
      const key = m[1].trim();
      if (TITLE_KEY_MAP[key.toLowerCase()]) known = true;
      entries.push([key, m[2].trim() ? [m[2].trim()] : []]);
    } else if (entries.length) {
      entries[entries.length - 1][1].push(line.trim());
    } else {
      return null;
    }
  }
  if (!entries.length || !known) return null;
  const doc = createDoc();
  const tp = doc.titlePage;
  for (const [key, vals] of entries) {
    const value = vals.join('\n');
    const field = TITLE_KEY_MAP[key.toLowerCase()];
    if (field) tp[field] = tp[field] ? tp[field] + '\n' + value : value;
    else tp.extra.push([key, value]);
  }
  return { titlePage: tp, consumed: i, start };
}

function parse(text) {
  let src = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  src = src.replace(/\/\*[\s\S]*?\*\//g, '');
  let lines = src.split('\n');
  const doc = createDoc();
  const tp = parseTitlePage(lines);
  if (tp) {
    doc.titlePage = tp.titlePage;
    lines = lines.slice(tp.consumed);
  }
  const blocks = doc.blocks;
  const push = (type, raw, attrs, plain) => {
    const b = Object.assign({ type, runs: plain ? (raw ? [{ text: raw }] : []) : parseInline(raw) }, attrs || {});
    blocks.push(b);
    return b;
  };

  const n = lines.length;
  let i = 0;
  while (i < n) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }
    const t = line.trim();
    const prevBlank = i === 0 || isBlank(lines[i - 1]);
    const nextBlank = i + 1 >= n || isBlank(lines[i + 1]);

    // forced action
    if (t[0] === '!') {
      i = parseAction(lines, i, line.replace(/^\s*!/, ''), push);
      continue;
    }
    if (/^={3,}$/.test(t)) { push('page_break', '', null, true); i++; continue; }
    if (t.startsWith('[[')) {
      // gather until the closing ]]
      let j = i;
      let acc = t;
      while (acc.indexOf(']]') < 0 && j + 1 < n) { j++; acc += '\n' + lines[j].trim(); }
      if (/^\[\[[\s\S]*\]\]$/.test(acc) && acc.indexOf(']]') === acc.length - 2) {
        push('note', acc.slice(2, -2).trim(), null, true);
        i = j + 1;
        continue;
      }
      i = parseAction(lines, i, line, push);
      continue;
    }
    if (t[0] === '#') {
      const m = /^(#+)\s*(.*)$/.exec(t);
      push('section', m[2], { level: m[1].length }, true);
      i++;
      continue;
    }
    if (t[0] === '=') { push('synopsis', t.slice(1).trim(), null, true); i++; continue; }
    if (t[0] === '~') {
      const acc = [];
      while (i < n && !isBlank(lines[i]) && lines[i].trim()[0] === '~') { acc.push(lines[i].trim().slice(1).trim()); i++; }
      push('lyrics', acc.join('\n'));
      continue;
    }
    if (/^>.*<$/.test(t)) {
      const acc = [];
      while (i < n && /^>.*<$/.test(lines[i].trim())) { acc.push(lines[i].trim().slice(1, -1).trim()); i++; }
      push('action', acc.join('\n'), { centered: true });
      continue;
    }
    if (t[0] === '>') { push('transition', t.slice(1).trim()); i++; continue; }
    if (t[0] === '.' && t[1] !== '.' && t.length > 1) { pushScene(t.slice(1), push); i++; continue; }
    if (t[0] === '@') { i = parseDialogue(lines, i, t.slice(1), push); continue; }
    if (prevBlank && SCENE_RE.test(t)) { pushScene(t, push); i++; continue; }
    if (prevBlank && nextBlank && isTransitionText(t)) { push('transition', t); i++; continue; }
    if (prevBlank && !nextBlank && isUpperName(t)) { i = parseDialogue(lines, i, t, push); continue; }
    i = parseAction(lines, i, line, push);
  }
  return normalizeDoc(doc);
}

function pushScene(t, push) {
  let text = t.trim();
  const attrs = {};
  const m = SCENE_NUM_RE.exec(text);
  if (m) { attrs.sceneNumber = m[1]; text = text.slice(0, m.index).trim(); }
  push('scene', text, attrs);
}

function parseAction(lines, i, first, push) {
  const acc = [first.replace(/\s+$/, '')];
  let j = i + 1;
  while (j < lines.length && (!isBlank(lines[j]) || CONT_RE.test(lines[j]))) {
    acc.push(CONT_RE.test(lines[j]) ? '' : lines[j].replace(/\s+$/, ''));
    j++;
  }
  while (acc.length > 1 && acc[acc.length - 1] === '') acc.pop();
  push('action', acc.join('\n'));
  return j;
}

function parseDialogue(lines, i, cue, push) {
  let name = cue.trim();
  const attrs = {};
  if (/\^$/.test(name)) { attrs.dual = true; name = name.slice(0, -1).trim(); }
  push('character', name, attrs);
  let j = i + 1;
  let dlg = null;
  const flush = () => {
    if (dlg) {
      while (dlg.length > 1 && dlg[dlg.length - 1] === '') dlg.pop();
      push('dialogue', dlg.join('\n'));
    }
    dlg = null;
  };
  while (j < lines.length && (!isBlank(lines[j]) || CONT_RE.test(lines[j]))) {
    const raw = lines[j];
    const t = raw.trim();
    if (CONT_RE.test(raw)) {
      if (dlg) dlg.push('');
    } else if (PAREN_RE.test(t)) {
      flush();
      push('parenthetical', t);
    } else if (t[0] === '~') {
      flush();
      const acc = [];
      while (j < lines.length && !isBlank(lines[j]) && lines[j].trim()[0] === '~') { acc.push(lines[j].trim().slice(1).trim()); j++; }
      push('lyrics', acc.join('\n'));
      continue;
    } else {
      (dlg = dlg || []).push(t);
    }
    j++;
  }
  flush();
  return j;
}

// ---------- serialize ----------
const SPECIAL_START = /^(?:[!.@>#=~]|\[\[)/;

function serializeTitlePage(tp) {
  const out = [];
  const put = (key, value) => {
    if (value == null || value === '') return;
    const parts = String(value).split('\n');
    if (parts.length === 1) out.push(key + ': ' + parts[0]);
    else { out.push(key + ':'); for (const p of parts) out.push('    ' + p); }
  };
  put('Title', tp.title);
  put('Credit', tp.credit);
  put('Author', tp.author);
  put('Source', tp.source);
  put('Version', tp.version);
  put('Draft date', tp.draftDate);
  put('Contact', tp.contact);
  for (const [k, v] of tp.extra || []) {
    if (!k) continue;
    if (v === '') out.push(k + ':');
    else put(k, v);
  }
  return out;
}

function serialize(inputDoc) {
  const doc = normalizeDoc(inputDoc);
  const out = serializeTitlePage(doc.titlePage);
  if (out.length) out.push('');
  const blocks = doc.blocks;
  let inGroup = false; // inside a character/dialogue group
  const chunks = [];
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    const next = blocks[k + 1];
    const plain = blockText(b);
    const text = serializeRuns(b.runs);
    const groupMember = inGroup && (b.type === 'parenthetical' || b.type === 'dialogue' || b.type === 'lyrics');
    let s;
    switch (b.type) {
      case 'scene': {
        const flat = text.replace(/\n/g, ' ');
        s = (SCENE_RE.test(flat) && flat === flat.trim() && plain === plain.trim() ? '' : '.') + flat;
        if (b.sceneNumber) s += ' #' + b.sceneNumber + '#';
        break;
      }
      case 'character': {
        const flat = text.replace(/\n/g, ' ');
        const nextInGroup = next && (next.type === 'parenthetical' || next.type === 'dialogue' || next.type === 'lyrics');
        const t = flat.trim();
        const safe = nextInGroup && isUpperName(t) && isUpperName(plain) && !SPECIAL_START.test(t) && !SCENE_RE.test(t) && !/\^$/.test(t) && t === flat;
        s = (safe ? '' : '@') + flat + (b.dual ? ' ^' : '');
        break;
      }
      case 'parenthetical': {
        const flat = text.replace(/\n/g, ' ').trim();
        s = PAREN_RE.test(flat) ? flat : '(' + flat + ')';
        break;
      }
      case 'dialogue':
        s = text.split('\n').map((l) => (l.trim() === '' ? '  ' : l)).join('\n');
        if (!groupMember) s = '!' + s; // orphan dialogue cannot be expressed; keep as action
        break;
      case 'lyrics':
        s = text.split('\n').map((l) => '~' + l).join('\n');
        break;
      case 'transition': {
        const flat = text.replace(/\n/g, ' ');
        const t = flat.trim();
        const safe = isTransitionText(t) && t === flat && !SPECIAL_START.test(t) && !SCENE_RE.test(t);
        s = (safe ? '' : '> ') + flat;
        break;
      }
      case 'action':
      case 'shot':
        if (b.centered && b.type === 'action') {
          s = text.split('\n').map((l) => '> ' + l + ' <').join('\n');
        } else {
          s = serializeAction(text, plain);
        }
        break;
      case 'section':
        s = '#'.repeat(b.level || 1) + ' ' + plain;
        break;
      case 'synopsis':
        s = '= ' + plain;
        break;
      case 'note':
        s = '[[' + plain + ']]';
        break;
      case 'page_break':
        s = '===';
        break;
      default:
        s = serializeAction(text, plain);
    }
    if (groupMember && chunks.length) chunks[chunks.length - 1] += '\n' + s;
    else chunks.push(s);
    inGroup = b.type === 'character' || groupMember;
  }
  return (out.length ? out.join('\n') + '\n' : '') + chunks.join('\n\n') + (chunks.length ? '\n' : '');
}

function suspicious(t) {
  return t === '' || SPECIAL_START.test(t) || SCENE_RE.test(t) || isUpperName(t) || /^>.*<$/.test(t) || /^={3,}$/.test(t);
}

function serializeAction(text, plain) {
  const force = suspicious(plain.split('\n')[0].trim()) || suspicious(text.split('\n')[0].trim());
  const lines = text.split('\n').map((l, idx) => (idx > 0 && l.trim() === '' ? '  ' : l));
  return (force ? '!' : '') + lines.join('\n');
}

// ---------- frame ----------
// The blank lines around the script that the model does not keep: before the first line, between the title page and
// the body, and after the last line (including no final newline). frame() reads them from an opened file (LF text);
// applyFrame() puts them back into serialize() output, so saving an opened file does not reflow its outer blank lines.
// Blank lines between body elements are not kept (serialize writes exactly one); see README.md.
function frame(text) {
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split('\n');
  let first = 0;
  while (first < lines.length && isBlank(lines[first])) first++;
  if (first >= lines.length) return null;
  let last = lines.length - 1;
  while (isBlank(lines[last])) last--;
  const lead = lines.slice(0, first).map((l) => l + '\n').join('');
  const trail = lines.slice(last + 1).map((l) => '\n' + l).join(''); // "" = no final newline, "\n" = one newline
  let afterTitle = null;
  const tp = parseTitlePage(lines.map((l) => l.replace(/\t/g, '    ')));
  if (tp && tp.consumed <= last) {
    let j = tp.consumed;
    while (j <= last && isBlank(lines[j])) j++;
    afterTitle = lines.slice(tp.consumed, j);
  }
  return { lead, afterTitle, trail };
}

function applyFrame(out, fr) {
  if (!fr || !out) return out;
  let lines = out.replace(/\n$/, '').split('\n');
  if (fr.afterTitle && fr.afterTitle.length) {
    const tp = parseTitlePage(lines);
    if (tp && tp.start === 0 && tp.consumed < lines.length && lines[tp.consumed] === '' && tp.consumed + 1 < lines.length) {
      lines = [...lines.slice(0, tp.consumed), ...fr.afterTitle, ...lines.slice(tp.consumed + 1)];
    }
  }
  return fr.lead + lines.join('\n') + fr.trail;
}

module.exports = { parse, serialize, parseInline, serializeRuns, frame, applyFrame };
