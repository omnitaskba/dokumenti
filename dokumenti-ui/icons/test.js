#!/usr/bin/env node
'use strict';
// Plain-Node checks for the icon pack: `node icons/test.js` (no dependencies).
// 1. icons.json validates and icons.js / sprite.svg match a fresh generation.
// 2. Every name the apps rely on (the inventory below) exists.
// 3. svg() output is well-formed XML with the agreed attributes, for every icon and option.
// 4. Unknown names throw in Node; hydrate() is idempotent (on a minimal fake DOM).
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const build = require('../scripts/build-icons.js');
const I = require('./icons.js');

// The API: names apps may use. Removing or renaming one is a breaking change.
const INVENTORY = {
  file: ['new', 'open', 'save', 'save-as', 'print', 'export-pdf', 'recent', 'settings', 'close', 'file', 'folder'],
  edit: ['undo', 'redo', 'cut', 'copy', 'paste', 'clear', 'find', 'replace', 'more', 'more-vertical', 'chevron-down',
    'chevron-up', 'chevron-left', 'chevron-right', 'check', 'plus', 'minus', 'x', 'delete', 'edit', 'view', 'external-link',
    'match-case'],
  text: ['bold', 'italic', 'underline', 'strikethrough', 'subscript', 'superscript', 'text-color', 'highlight', 'fill-color',
    'font', 'font-size', 'clear-formatting', 'format-painter', 'styles'],
  paragraph: ['align-left', 'align-center', 'align-right', 'align-justify', 'list-bullet', 'list-numbered', 'indent-increase',
    'indent-decrease', 'line-spacing', 'paragraph-spacing', 'direction-ltr', 'direction-rtl', 'formatting-marks'],
  cell: ['align-top', 'align-middle', 'align-bottom', 'wrap-text', 'merge-cells', 'unmerge-cells', 'borders-all',
    'borders-outside', 'borders-thick-outside', 'borders-none', 'border-bottom', 'border-top', 'border-left', 'border-right', 'number-format',
    'currency', 'percent', 'decimals-increase', 'decimals-decrease', 'thousands', 'autosum', 'function', 'autofit-columns',
    'autofit-all-columns', 'insert-row', 'insert-row-below', 'insert-column', 'insert-column-right', 'delete-row',
    'delete-column', 'row-height', 'hide', 'unhide', 'freeze-panes', 'sort-asc', 'sort-desc', 'filter', 'sheet-add',
    'fill-handle', 'table-properties', 'repair'],
  insert: ['page-break', 'table', 'image', 'link', 'unlink', 'horizontal-line', 'page-number', 'date', 'comment',
    'table-of-contents', 'watermark', 'ai'],
  page: ['page-size', 'orientation-portrait', 'orientation-landscape', 'margins', 'header-footer', 'ruler', 'spelling',
    'word-count', 'track-changes', 'accept', 'reject', 'accept-all', 'reject-all', 'comments-panel', 'zoom-in', 'zoom-out',
    'zoom-reset', 'sidebar', 'language', 'info', 'warning', 'help', 'report', 'idea', 'update'],
};

let failures = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + e.message.split('\n').join('\n     ')); }
}

/** Minimal XML well-formedness check: one root, balanced tags, quoted unique attributes, escaped text. */
function assertWellFormed(xml) {
  const stack = [];
  let roots = 0;
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[a-zA-Z_:][\w:.-]*="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  let m, last = 0;
  while ((m = re.exec(xml))) {
    if (m.index !== last) throw new Error('unexpected text at ' + last);
    last = re.lastIndex;
    if (m[6]) throw new Error('stray "<" at ' + m.index + ': ' + xml.slice(m.index, m.index + 30));
    if (m[5] !== undefined) {
      if (!stack.length) throw new Error('text outside the root');
      if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/.test(m[5])) throw new Error('unescaped & in text');
      continue;
    }
    const [, close, tag, attrs, selfClose] = m;
    if (!close) {
      const names = [...attrs.matchAll(/([a-zA-Z_:][\w:.-]*)="/g)].map(a => a[1]);
      if (new Set(names).size !== names.length) throw new Error(`duplicate attribute on <${tag}>`);
      for (const v of attrs.matchAll(/="([^"]*)"/g)) if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/.test(v[1])) throw new Error('unescaped & in attribute');
      if (!stack.length) roots++;
      if (!selfClose) stack.push(tag);
    } else {
      if (stack.pop() !== tag) throw new Error(`mismatched </${tag}>`);
    }
  }
  if (last !== xml.length) throw new Error('trailing garbage');
  if (stack.length) throw new Error('unclosed <' + stack.join('>, <') + '>');
  if (roots !== 1) throw new Error(`expected one root element, got ${roots}`);
}

test('icons.json validates; icons.js and sprite.svg match a fresh generation', () => {
  const icons = build.validate(fs.readFileSync(build.SRC, 'utf8'));
  assert.strictEqual(fs.readFileSync(build.OUT_JS, 'utf8'), build.generateJs(icons), 'icons.js is stale: run node scripts/build-icons.js');
  assert.strictEqual(fs.readFileSync(build.OUT_SPRITE, 'utf8'), build.generateSprite(icons), 'sprite.svg is stale: run node scripts/build-icons.js');
});

test('validator rejects bad input', () => {
  const bad = {
    '{"a":{"body":"<g/>","source":"custom","tags":[]}}': /not allowed/,
    '{\n  "a": {"body":"<path d=\\"M0 0h30\\"/>","source":"custom","tags":[]}\n}': /outside/,
    '{\n  "a": {"body":"<path id=\\"x\\" d=\\"M0 0h3\\"/>","source":"custom","tags":[]}\n}': /id/,
    '{\n  "a": {"body":"<path d=\\"M1 1h3\\" stroke=\\"red\\"/>","source":"custom","tags":[]}\n}': /stroke/,
    '{\n  "a": {"body":"<rect x=\\"1\\" y=\\"1\\" width=\\"9\\" height=\\"9\\" fill=\\"currentColor\\"/>","source":"custom","tags":[]}\n}': /dots/,
    '{\n  "a": {"body":"<path d=\\"M1 1h3\\"/>","source":"x","tags":[]},\n  "a": {"body":"<path d=\\"M1 1h3\\"/>","source":"custom","tags":[]}\n}': /duplicate/,
    '{\n  "b": {"body":"<path d=\\"M1 1h3\\"/>","source":"custom","tags":[]},\n  "a": {"body":"<path d=\\"M1 1h3\\"/>","source":"custom","tags":[]}\n}': /sorted/,
  };
  for (const [json, re] of Object.entries(bad)) assert.throws(() => build.validate(json), re, json);
});

test('every inventory name exists', () => {
  const missing = Object.values(INVENTORY).flat().filter(n => !I.has(n));
  assert.deepStrictEqual(missing, []);
});

test('names(): sorted kebab-case, matches icons.json', () => {
  const json = JSON.parse(fs.readFileSync(build.SRC, 'utf8'));
  assert.deepStrictEqual(I.names(), Object.keys(json));
  for (const n of I.names()) assert.match(n, /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

test('svg() is well-formed for every icon, with and without options', () => {
  for (const n of I.names()) {
    for (const opts of [undefined, { label: 'A & "B" <c>' }, { size: 16, className: 'dk-icon--sm' }, { swatch: '#c00', standalone: true }]) {
      const s = I.svg(n, opts);
      try { assertWellFormed(s); } catch (e) { throw new Error(`${n} ${JSON.stringify(opts)}: ${e.message}\n${s}`); }
      assert.match(s, /^<svg [^>]*class="dk-icon[ "]/);
      assert.match(s, /^<svg [^>]*viewBox="0 0 24 24"/);
      if (opts && opts.label) {
        assert.match(s, /^<svg [^>]*role="img" aria-label="A &amp; &quot;B&quot; &lt;c&gt;"/);
        assert.doesNotMatch(s, /aria-hidden/);
      } else {
        assert.match(s, /^<svg [^>]*aria-hidden="true"/);
        assert.doesNotMatch(s, /role="img"/);
      }
      assert.doesNotMatch(s.replace(/style="[^"]*"/g, ''), /stroke-width|stroke="/, 'stroke must come from CSS');
    }
  }
  assert.match(I.svg('bold', { size: 16 }), /style="width:16px;height:16px"/);
  assert.match(I.svg('text-color', { swatch: 'red' }), /class="dk-icon__swatch"[^>]*style="fill:red"/);
});

test('unknown names throw in Node', () => {
  assert.throws(() => I.svg('no-such-icon'), /unknown icon "no-such-icon"/);
  assert.strictEqual(I.has('no-such-icon'), false);
  assert.strictEqual(I.info('no-such-icon'), null);
  assert.match(I.info('bold').source, /^lucide:/);
  assert.strictEqual(I.info('save-as').source, 'custom');
});

test('sprite has one symbol per icon', () => {
  const sprite = fs.readFileSync(build.OUT_SPRITE, 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
  assertWellFormed(sprite);
  const ids = [...sprite.matchAll(/<symbol id="dk-([^"]+)"/g)].map(m => m[1]);
  assert.deepStrictEqual(ids, I.names());
});

// --- hydrate() on a tiny fake DOM (just what hydrate touches) ------------------------------------
function fakeEl(attrs, children = []) {
  const el = {
    attrs: Object.assign({}, attrs), children, html: '',
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    hasAttribute(k) { return k in this.attrs; },
    querySelectorAll(sel) {
      assert.strictEqual(sel, '[data-dk-icon]');
      const out = [];
      (function walk(e) { for (const c of e.children) { if (c.hasAttribute('data-dk-icon')) out.push(c); walk(c); } })(this);
      return out;
    },
    get firstElementChild() { return this.children[0] || null; },
    insertAdjacentHTML(pos, html) {
      assert.strictEqual(pos, 'afterbegin');
      const self = this;
      const child = fakeEl({ 'data-dk-icon-name': /data-dk-icon-name="([^"]+)"/.exec(html)[1] });
      child.markup = html;
      Object.defineProperty(child, 'outerHTML', { set(h) { const i = self.children.indexOf(child); const n = fakeEl({ 'data-dk-icon-name': /data-dk-icon-name="([^"]+)"/.exec(h)[1] }); n.markup = h; Object.defineProperty(n, 'outerHTML', Object.getOwnPropertyDescriptor(child, 'outerHTML')); self.children[i] = n; } });
      this.children.unshift(child);
      this.renders = (this.renders || 0) + 1;
    },
  };
  for (const c of children) c.parent = el;
  Object.defineProperty(el, 'nextElementSibling', { get() { if (!el.parent) return null; const s = el.parent.children; return s[s.indexOf(el) + 1] || null; } });
  return el;
}

test('hydrate() fills [data-dk-icon] elements once, re-renders only on change, keeps other content', () => {
  const label = fakeEl({ class: 'label' });
  const a = fakeEl({ 'data-dk-icon': 'bold' });
  const b = fakeEl({ 'data-dk-icon': 'italic', 'data-dk-icon-label': 'Italic' }, [label]);
  const root = fakeEl({}, [a, b]);
  assert.strictEqual(I.hydrate(root), 2);
  assert.match(a.children[0].markup, /data-dk-icon-name="bold"/);
  assert.match(b.children[0].markup, /aria-label="Italic"/);
  assert.strictEqual(b.children[1], label, 'existing content kept after the icon');
  assert.strictEqual(I.hydrate(root), 0, 'second call is a no-op');
  assert.strictEqual(a.children.length, 1);
  a.setAttribute('data-dk-icon', 'underline');
  assert.strictEqual(I.hydrate(root), 1);
  assert.strictEqual(a.children.length, 1, 'icon replaced in place, not duplicated');
  assert.match(a.children[0].markup, /data-dk-icon-name="underline"/);
  assert.strictEqual(I.hydrate(a), 0, 'root element itself is considered');
});

console.log(failures ? `\n${failures} failing` : '\nall icon tests passed');
process.exit(failures ? 1 : 0);
