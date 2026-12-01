#!/usr/bin/env node
'use strict';
// Validates icons/icons.json (the source of truth for the Dokumenti icon pack) and regenerates
// icons/icons.js (UMD runtime, global `DokumentiIcons`) and icons/sprite.svg (<symbol id="dk-…">).
// Node built-ins only. Usage:
//   node scripts/build-icons.js           validate + write both files
//   node scripts/build-icons.js --check   validate + fail if the generated files are out of date
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'icons');
const SRC = path.join(DIR, 'icons.json');
const OUT_JS = path.join(DIR, 'icons.js');
const OUT_SPRITE = path.join(DIR, 'sprite.svg');

// element -> attributes it may carry. `fill` is only for the rare solid dot (see checkFill).
const ALLOWED = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
};
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NUM_RE = /-?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi;

/** Parses a body into [{tag, attrs}]; throws on anything that is not a flat list of allowed empty elements. */
function parseBody(body) {
  const els = [];
  const re = /<([a-z]+)((?:\s+[a-z][a-z0-9-]*="[^"<>]*")*)\s*\/>/gy;
  let pos = 0;
  while (pos < body.length) {
    re.lastIndex = pos;
    const m = re.exec(body);
    if (!m) throw new Error(`unparsable markup at …${body.slice(pos, pos + 40)}`);
    const tag = m[1];
    if (!ALLOWED[tag]) throw new Error(`element <${tag}> is not allowed`);
    const attrs = {};
    for (const a of m[2].matchAll(/([a-z][a-z0-9-]*)="([^"]*)"/g)) {
      if (a[1] in attrs) throw new Error(`duplicate attribute ${a[1]} on <${tag}>`);
      attrs[a[1]] = a[2];
    }
    for (const k of Object.keys(attrs)) {
      if (k === 'fill') continue;
      if (!ALLOWED[tag].includes(k)) throw new Error(`attribute ${k} is not allowed on <${tag}>`);
    }
    els.push({ tag, attrs });
    pos = re.lastIndex;
  }
  if (!els.length) throw new Error('empty body');
  return els;
}

const PARAMS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
/** Absolute points (end and control points) of a path, for the bounds check. */
function pathPoints(d) {
  // scanner, not a regex split: arc flags may be written without separators ("a2 2 0 010 8")
  let p = 0;
  const skip = () => { while (p < d.length && /[\s,]/.test(d[p])) p++; };
  const num = () => {
    skip();
    const m = /^[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/i.exec(d.slice(p));
    if (!m) throw new Error(`bad path data at "${d.slice(p, p + 12)}" in: ${d}`);
    p += m[0].length;
    return Number(m[0]);
  };
  const flag = () => {
    skip();
    if (d[p] !== '0' && d[p] !== '1') throw new Error(`bad arc flag in: ${d}`);
    return Number(d[p++]);
  };
  const pts = [];
  let cmd = null, x = 0, y = 0, sx = 0, sy = 0;
  for (skip(); p < d.length; skip()) {
    if (/[a-zA-Z]/.test(d[p])) cmd = d[p++];
    else if (!cmd) throw new Error(`path must start with a command: ${d}`);
    const U = cmd.toUpperCase();
    const rel = cmd !== U;
    const n = PARAMS[U];
    if (n === undefined) throw new Error(`unknown path command ${cmd}`);
    if (U === 'Z') { x = sx; y = sy; continue; }
    const a = U === 'A' ? [num(), num(), num(), flag(), flag(), num(), num()] : Array.from({ length: n }, num);
    if (U === 'H') { x = rel ? x + a[0] : a[0]; pts.push([x, y]); }
    else if (U === 'V') { y = rel ? y + a[0] : a[0]; pts.push([x, y]); }
    else if (U === 'A') { x = rel ? x + a[5] : a[5]; y = rel ? y + a[6] : a[6]; pts.push([x, y]); }
    else {
      for (let k = 0; k < n; k += 2) pts.push([rel ? x + a[k] : a[k], rel ? y + a[k + 1] : a[k + 1]]);
      [x, y] = pts[pts.length - 1];
      if (U === 'M') { sx = x; sy = y; cmd = rel ? 'l' : 'L'; }
    }
  }
  return pts;
}

/** [minX, minY, maxX, maxY] of one element (geometry only, stroke not included). */
function bounds({ tag, attrs: a }) {
  const n = k => {
    const v = Number(a[k] ?? 0);
    if (!Number.isFinite(v)) throw new Error(`<${tag}> ${k}="${a[k]}" is not a number`);
    return v;
  };
  let pts;
  switch (tag) {
    case 'path': pts = pathPoints(a.d || ''); break;
    case 'circle': pts = [[n('cx') - n('r'), n('cy') - n('r')], [n('cx') + n('r'), n('cy') + n('r')]]; break;
    case 'ellipse': pts = [[n('cx') - n('rx'), n('cy') - n('ry')], [n('cx') + n('rx'), n('cy') + n('ry')]]; break;
    case 'rect': pts = [[n('x'), n('y')], [n('x') + n('width'), n('y') + n('height')]]; break;
    case 'line': pts = [[n('x1'), n('y1')], [n('x2'), n('y2')]]; break;
    default: {
      const v = (a.points || '').match(NUM_RE) || [];
      if (v.length < 4 || v.length % 2) throw new Error(`bad points on <${tag}>`);
      pts = [];
      for (let i = 0; i < v.length; i += 2) pts.push([+v[i], +v[i + 1]]);
    }
  }
  if (!pts.length) throw new Error(`<${tag}> has no geometry`);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Only a small solid dot may be filled, and only with currentColor. */
function checkFill(el) {
  if (!('fill' in el.attrs)) return;
  if (el.attrs.fill !== 'currentColor') throw new Error(`fill="${el.attrs.fill}" (only fill="currentColor" on a dot)`);
  const [x0, y0, x1, y1] = bounds(el);
  if (x1 - x0 > 5 || y1 - y0 > 5) throw new Error(`filled <${el.tag}> is ${x1 - x0}×${y1 - y0}; fills are for dots up to 5×5`);
}

/** Validates the raw JSON text; returns the parsed icons. Throws with every problem listed. */
function validate(raw) {
  const errors = [];
  // JSON.parse silently keeps the last duplicate key, so look at the raw top-level keys first.
  const keys = [...raw.matchAll(/^ {2}"([^"]+)":/gm)].map(m => m[1]);
  const seen = new Set();
  for (const k of keys) { if (seen.has(k)) errors.push(`${k}: duplicate name`); seen.add(k); }
  let icons;
  try { icons = JSON.parse(raw); } catch (e) { throw new Error(`icons.json is not valid JSON: ${e.message}`); }
  const names = Object.keys(icons);
  if (names.length !== keys.length) errors.push('icons.json must be formatted with 2-space indentation, one top-level key per line');
  const sorted = [...names].sort();
  if (names.join() !== sorted.join()) errors.push('names are not sorted');
  for (const name of names) {
    const icon = icons[name];
    const err = m => errors.push(`${name}: ${m}`);
    if (!NAME_RE.test(name)) err('name must be kebab-case');
    if (!icon || typeof icon !== 'object') { err('entry must be an object'); continue; }
    const extra = Object.keys(icon).filter(k => !['body', 'source', 'tags', 'note'].includes(k));
    if (extra.length) err(`unknown fields ${extra.join(', ')}`);
    if (!/^(lucide:[a-z0-9-]+|custom)$/.test(icon.source || '')) err(`source must be "lucide:<name>" or "custom"`);
    if (!Array.isArray(icon.tags) || !icon.tags.every(t => typeof t === 'string' && t)) err('tags must be an array of strings');
    if (typeof icon.body !== 'string') { err('body must be a string'); continue; }
    if (/\bid=|\bstroke|\bstyle=|\bclass=|\btransform=/.test(icon.body)) err('body may not carry id, stroke*, style, class or transform attributes');
    try {
      for (const el of parseBody(icon.body)) {
        checkFill(el);
        const [x0, y0, x1, y1] = bounds(el);
        if (x0 < 0 || y0 < 0 || x1 > 24 || y1 > 24) err(`<${el.tag}> reaches outside the 0–24 grid (${x0},${y0} – ${x1},${y1})`);
      }
    } catch (e) { err(e.message); }
  }
  if (errors.length) throw new Error(`icons.json is invalid:\n  ${errors.join('\n  ')}`);
  return icons;
}

const BANNER = '/* Dokumenti icon pack - GENERATED from icons/icons.json by scripts/build-icons.js. Do not edit.\n' +
  ' * Lucide-derived icons: ISC licence, see icons/LICENSE-lucide.txt. */\n';

/** The UMD runtime. Kept as source text with the data spliced in, so it has no dependencies. */
function generateJs(icons) {
  const data = {};
  for (const name of Object.keys(icons)) data[name] = icons[name].body;
  const json = JSON.stringify(data, null, 1).replace(/\n /g, '\n    ').replace(/\n}$/, '\n  }');
  const meta = {};
  for (const name of Object.keys(icons)) meta[name] = [icons[name].source, icons[name].tags];
  const metaJson = JSON.stringify(meta, null, 1).replace(/\n /g, '\n    ').replace(/\n}$/, '\n  }');
  return BANNER + `(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DokumentiIcons = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var ICONS = ${json};
  // name -> [source, tags]
  var META = ${metaJson};
  var NS = 'http://www.w3.org/2000/svg';
  var inBrowser = typeof document !== 'undefined';
  var warned = {};
  // presentation for hosts whose own CSS would otherwise win (e.g. a third-party toolbar that sets fill)
  var STANDALONE = 'fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round';
  var MISSING = '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m3 3 18 18M21 3 3 21"/>';

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function has(name) { return Object.prototype.hasOwnProperty.call(ICONS, name); }
  function names() { return Object.keys(ICONS); }
  /** {source: 'lucide:<name>' | 'custom', tags: [...]} or null. */
  function info(name) { return has(name) ? { source: META[name][0], tags: META[name][1].slice() } : null; }

  /**
   * SVG markup for one icon.
   * opts.size       number (px) or CSS length; default: the CSS (--size-icon, 19px)
   * opts.label      accessible name; without it the icon is aria-hidden (decorative)
   * opts.className  extra classes, e.g. 'dk-icon--sm'
   * opts.swatch     CSS colour: adds the colour bar under text-color / highlight / fill-color
   * opts.standalone true: inline the stroke style (for hosts whose CSS would override .dk-icon)
   */
  function svg(name, opts) {
    opts = opts || {};
    var body = ICONS[name];
    var cls = 'dk-icon';
    if (!has(name)) {
      if (!inBrowser) throw new Error('DokumentiIcons: unknown icon "' + name + '"');
      if (!warned[name]) { warned[name] = true; console.warn('[DokumentiIcons] unknown icon "' + name + '"'); }
      body = MISSING;
      cls += ' dk-icon--missing';
    }
    if (opts.className) cls += ' ' + opts.className;
    var style = [];
    if (opts.size != null) {
      var s = typeof opts.size === 'number' ? opts.size + 'px' : String(opts.size);
      style.push('width:' + s, 'height:' + s);
    }
    if (opts.standalone) style.push(STANDALONE);
    if (opts.swatch != null) {
      body += '<rect class="dk-icon__swatch" x="3" y="19" width="18" height="3.5" rx="1" style="fill:' + esc(opts.swatch) + '"/>';
    }
    var a11y = opts.label != null && opts.label !== ''
      ? ' role="img" aria-label="' + esc(opts.label) + '"'
      : ' aria-hidden="true"';
    return '<svg xmlns="' + NS + '" class="' + esc(cls) + '" viewBox="0 0 24 24"' +
      (style.length ? ' style="' + esc(style.join(';')) + '"' : '') + a11y + ' focusable="false"' +
      ' data-dk-icon-name="' + esc(name) + '">' + body + '</svg>';
  }

  /**
   * Renders the icon named by data-dk-icon="name" into every such element inside root (and root itself).
   * The icon becomes the element's first child; other content (a text label, say) is kept, and a
   * previously rendered icon is replaced in place. Optional data-dk-icon-label / -size / -class are
   * passed to svg(). Idempotent: nothing is touched unless the attributes changed since the last call,
   * so it is safe to call again after any DOM update. Returns the number of elements (re)rendered.
   */
  function hydrate(root) {
    root = root || (inBrowser ? document : null);
    if (!root || !root.querySelectorAll) return 0;
    var els = Array.prototype.slice.call(root.querySelectorAll('[data-dk-icon]'));
    if (root.hasAttribute && root.hasAttribute('data-dk-icon')) els.unshift(root);
    var n = 0;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var name = el.getAttribute('data-dk-icon');
      var label = el.getAttribute('data-dk-icon-label');
      var size = el.getAttribute('data-dk-icon-size');
      var extra = el.getAttribute('data-dk-icon-class');
      var key = [name, label, size, extra].join('|');
      var old = null;
      for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
        if (c.hasAttribute('data-dk-icon-name')) { old = c; break; }
      }
      if (old && el.getAttribute('data-dk-icon-done') === key) continue;
      var html = svg(name, { label: label, size: size ? (isNaN(size) ? size : +size) : null, className: extra });
      if (old) old.outerHTML = html;
      else el.insertAdjacentHTML('afterbegin', html);
      el.setAttribute('data-dk-icon-done', key);
      n++;
    }
    return n;
  }

  return { svg: svg, has: has, names: names, info: info, hydrate: hydrate };
}));
`;
}

function generateSprite(icons) {
  const symbols = Object.keys(icons).map(name =>
    `  <symbol id="dk-${name}" viewBox="0 0 24 24">${icons[name].body}</symbol>`).join('\n');
  return '<!-- Dokumenti icon pack - GENERATED from icons/icons.json by scripts/build-icons.js. Do not edit.\n' +
    '     Use: <svg class="dk-icon" aria-hidden="true"><use href="sprite.svg#dk-bold"/></svg>\n' +
    '     Lucide-derived icons: ISC licence, see icons/LICENSE-lucide.txt. -->\n' +
    `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">\n${symbols}\n</svg>\n`;
}

function build({ check = false, quiet = false } = {}) {
  const icons = validate(fs.readFileSync(SRC, 'utf8'));
  const outputs = [[OUT_JS, generateJs(icons)], [OUT_SPRITE, generateSprite(icons)]];
  const stale = outputs.filter(([f, text]) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== text).map(([f]) => f);
  if (check) {
    if (stale.length) throw new Error(`out of date (run node scripts/build-icons.js): ${stale.map(f => path.relative(ROOT, f)).join(', ')}`);
  } else {
    for (const [f, text] of outputs) fs.writeFileSync(f, text);
  }
  const custom = Object.values(icons).filter(i => i.source === 'custom').length;
  if (!quiet) console.log(`[build-icons] ${Object.keys(icons).length} icons valid (${Object.keys(icons).length - custom} Lucide, ${custom} custom)` +
    (check ? '; generated files up to date' : '; wrote icons/icons.js, icons/sprite.svg'));
  return icons;
}

if (require.main === module) {
  try { build({ check: process.argv.includes('--check') }); } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { build, validate, parseBody, generateJs, generateSprite, SRC, OUT_JS, OUT_SPRITE };
