'use strict';
// Script statistics and editor autocomplete suggestions.
const { blockText } = require('./model');
const { summaryParagraphs } = require('./summary');
const { paginate } = require('./paginate');

const NON_PRINTING = { section: 1, synopsis: 1, note: 1, page_break: 1 };
const HEADING_RE = /^\.?\s*(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\s*\/\s*E\.?|E\s*\/\s*I\.?|INT\.?|EXT\.?|EST\.?)\s+(.*)$/i;

const DEFAULT_TIMES = ['DAY', 'NIGHT', 'CONTINUOUS', 'LATER', 'MOMENTS LATER', 'MORNING', 'AFTERNOON', 'EVENING', 'DAWN', 'DUSK', 'SAME'];
const DEFAULT_TRANSITIONS = ['CUT TO:', 'FADE OUT.', 'FADE IN:', 'DISSOLVE TO:', 'SMASH CUT TO:', 'MATCH CUT TO:', 'FADE TO BLACK.', 'INTERCUT WITH:'];

function wordCount(s) {
  const m = s.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu);
  return m ? m.length : 0;
}

// "BOB (V.O.) (CONT'D) ^" -> "BOB"
function characterName(text) {
  return String(text).replace(/\^\s*$/, '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

// "INT. HOUSE - KITCHEN - NIGHT" -> { prefix: 'INT.', location: 'HOUSE - KITCHEN', time: 'NIGHT' }
function parseHeading(text) {
  const t = String(text).replace(/\s*#[^#]*#\s*$/, '').trim();
  const m = HEADING_RE.exec(t);
  const prefix = m ? m[1].toUpperCase().replace(/\s+/g, '') : '';
  const rest = m ? m[2] : t.replace(/^\./, '');
  const parts = rest.split(/\s+[-–—]+\s+/);
  let time = '';
  if (parts.length > 1) time = parts.pop().trim().toUpperCase();
  return { prefix, location: parts.join(' - ').trim().toUpperCase(), time };
}

function scenes(doc, pagination) {
  const blocks = doc.blocks || [];
  const out = [];
  let current = null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'scene') {
      const summary = summaryParagraphs(blocks, i);
      // summary: the synopsis run right after the heading; synopsis (kept for compatibility): its first
      // paragraph, or else the first synopsis anywhere in the scene
      current = { blockIndex: i, heading: blockText(b), number: b.sceneNumber ? String(b.sceneNumber) : String(out.length + 1), synopsis: summary[0] || '', summary: summary.join('\n'), lengthEighths: 0 };
      out.push(current);
    } else if (b.type === 'synopsis' && current && !current.synopsis) {
      current.synopsis = blockText(b);
    }
  }
  if (!out.length) return out;
  const pag = pagination || paginate(doc);
  const lpp = pag.linesPerPage || 55;
  // scene index for every block
  const sceneOf = new Int32Array(blocks.length).fill(-1);
  let s = -1;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type === 'scene') s++;
    sceneOf[i] = s;
  }
  const lines = new Array(out.length).fill(0);
  let cs = -1;
  for (const page of pag.pages) {
    for (const l of page.lines) {
      const bi = l.blockIndex >= 0 ? l.blockIndex : (l.right && l.right.blockIndex >= 0 ? l.right.blockIndex : -1);
      if (bi >= 0 && bi < blocks.length) cs = sceneOf[bi];
      if (cs >= 0) lines[cs]++;
    }
  }
  for (let k = 0; k < out.length; k++) {
    // trailing blank lines before the next heading belong to the next scene
    out[k].lengthEighths = Math.max(1, Math.round((lines[k] / lpp) * 8));
  }
  return out;
}

function characters(doc) {
  const blocks = doc.blocks || [];
  const map = new Map();
  let scene = -1;
  let speaker = null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const t = b.type;
    if (t === 'scene') { scene++; speaker = null; continue; }
    if (t === 'character') {
      const name = characterName(blockText(b));
      if (!name) { speaker = null; continue; }
      let c = map.get(name);
      if (!c) { c = { name, speeches: 0, words: 0, scenes: 0, _scenes: new Set() }; map.set(name, c); }
      c.speeches++;
      c._scenes.add(scene);
      speaker = c;
      continue;
    }
    if (t === 'dialogue' || t === 'lyrics') { if (speaker) speaker.words += wordCount(blockText(b)); continue; }
    if (t === 'parenthetical' || NON_PRINTING[t]) continue;
    speaker = null;
  }
  const out = [];
  for (const c of map.values()) { out.push({ name: c.name, speeches: c.speeches, words: c.words, scenes: c._scenes.size }); }
  out.sort((a, b) => b.words - a.words || b.speeches - a.speeches || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

// -> [{ name, scenes, prefixes: ['INT.', ...], times: ['DAY', ...] }] sorted by scene count desc
function locations(doc) {
  const map = new Map();
  for (const b of doc.blocks || []) {
    if (b.type !== 'scene') continue;
    const h = parseHeading(blockText(b));
    if (!h.location) continue;
    let l = map.get(h.location);
    if (!l) { l = { name: h.location, scenes: 0, prefixes: [], times: [] }; map.set(h.location, l); }
    l.scenes++;
    if (h.prefix && !l.prefixes.includes(h.prefix)) l.prefixes.push(h.prefix);
    if (h.time && !l.times.includes(h.time)) l.times.push(h.time);
  }
  return Array.from(map.values()).sort((a, b) => b.scenes - a.scenes || (a.name < b.name ? -1 : 1));
}

function counts(doc) {
  let words = 0;
  let sceneCount = 0;
  const blocks = doc.blocks || [];
  const names = new Set();
  for (const b of blocks) {
    if (NON_PRINTING[b.type]) continue;
    const text = blockText(b);
    words += wordCount(text);
    if (b.type === 'scene') sceneCount++;
    else if (b.type === 'character') { const n = characterName(text); if (n) names.add(n); }
  }
  return { words, blocks: blocks.length, scenes: sceneCount, characters: names.size };
}

function ranked(countMap, defaults) {
  const keys = Array.from(countMap.keys());
  const first = new Map(keys.map((k, i) => [k, i]));
  keys.sort((a, b) => countMap.get(b) - countMap.get(a) || first.get(a) - first.get(b));
  for (const d of defaults || []) if (!countMap.has(d)) keys.push(d);
  return keys;
}

function suggest(doc) {
  const chars = new Map();
  const locs = new Map();
  const times = new Map();
  const trans = new Map();
  const inc = (m, k) => { if (k) m.set(k, (m.get(k) || 0) + 1); };
  for (const b of doc.blocks || []) {
    const text = blockText(b);
    if (b.type === 'character') inc(chars, characterName(text));
    else if (b.type === 'scene') { const h = parseHeading(text); inc(locs, h.location); inc(times, h.time); }
    else if (b.type === 'transition') inc(trans, text.trim().toUpperCase());
  }
  return {
    characters: ranked(chars),
    locations: ranked(locs),
    times: ranked(times, DEFAULT_TIMES),
    transitions: ranked(trans, DEFAULT_TRANSITIONS)
  };
}

module.exports = { scenes, characters, locations, counts, suggest, characterName, parseHeading, wordCount, DEFAULT_TIMES, DEFAULT_TRANSITIONS };
