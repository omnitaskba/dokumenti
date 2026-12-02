'use strict';
// Unit tests of the primary menu layout decision (toolbar.js plan) and the file menu's pure helpers (filemenu.js).
// Run: node toolbar.test.js
const assert = require('assert');
const { plan, greedy } = require('./toolbar.js');
const FM = require('./filemenu.js');

let failed = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}

const SEP = 13; // 1px line + 6px margins + the cluster's 0..gap
const G = (...ws) => ws.map((w, i) => ({ w: i === ws.length - 1 ? w : w + SEP, sep: i === ws.length - 1 ? 0 : SEP }));
const widthOf = (items, row, gap) => {
  // the row as laid out: the last group on the strip (or before More) shows no separator
  return row.reduce((a, i) => a + (i === 'more' ? 0 : items[i].w), 0) + gap * (row.length - 1);
};
const flat = rows => rows.flat();

test('one row when everything fits: full width, nothing hidden', () => {
  const items = G(100, 120, 80);
  const r = plan({ items, gap: 2, available: 600 });
  assert.deepStrictEqual(r.rows, [[0, 1, 2]]);
  assert.deepStrictEqual(r.hidden, []);
  assert.strictEqual(r.width, null);
});

test('groups never split and keep their order', () => {
  const items = G(200, 150, 90, 300, 60, 140);
  for (const avail of [300, 420, 520, 700, 900]) {
    const r = plan({ items, gap: 2, available: avail, maxRows: 9 });
    assert.deepStrictEqual(flat(r.rows), [0, 1, 2, 3, 4, 5], avail + 'px');
  }
});

test('balanced: no lone stray group on the last row when moving one more down evens the rows', () => {
  // greedy at 600: [200 150 200] [30] -> a lone 30px group; balanced: two rows of similar width
  const items = G(200, 150, 200, 30);
  const greedyRows = greedy(items.map((it, i) => ({ i, w: i === 3 ? it.w : it.w })), 600, 2);
  assert.deepStrictEqual(greedyRows, [[0, 1, 2], [3]]);
  const r = plan({ items, gap: 2, available: 600 });
  assert.strictEqual(r.rows.length, 2);
  assert.deepStrictEqual(r.rows, [[0, 1], [2, 3]]);
  assert.ok(r.width < 600 && r.width >= Math.max(...r.rows.map(row => widthOf(items, row, 2))), String(r.width));
});

test('balanced width keeps the row count and re-wraps identically (stable: applying it changes nothing)', () => {
  const items = G(180, 95, 240, 60, 130, 210, 75);
  for (let avail = 300; avail <= 1100; avail += 37) {
    const r = plan({ items, gap: 2, available: avail, maxRows: 9 });
    const seq = items.map((it, i) => ({ i, w: i === items.length - 1 ? it.w - it.sep : it.w }));
    const atAvail = greedy(seq, avail, 2);
    assert.strictEqual(r.rows.length, atAvail.length, avail + 'px: same number of rows as a plain wrap');
    if (r.width !== null) {
      assert.deepStrictEqual(greedy(seq, r.width, 2), r.rows, avail + 'px: the browser wraps the same at the given width');
      assert.deepStrictEqual(greedy(seq, r.width - 0.4, 2), r.rows, avail + 'px: and a sub-pixel narrower');
      // deciding again from the same inputs gives the same answer
      assert.deepStrictEqual(plan({ items, gap: 2, available: avail, maxRows: 9 }), r);
    }
  }
});

test('more than three rows: lowest-priority groups go into More at the end of the last row, never a 4th row', () => {
  const items = G(200, 200, 200, 200, 200).map((it, i) => Object.assign(it, { drop: [0, 3, 1, 0, 2][i] }));
  const r = plan({ items, gap: 2, available: 420, maxRows: 3, moreWidth: 80 });
  assert.ok(r.rows.length <= 3);
  assert.deepStrictEqual(r.hidden, [1, 4], 'drop 3 first, then drop 2');
  const last = r.rows[r.rows.length - 1];
  assert.strictEqual(last[last.length - 1], 'more');
  assert.deepStrictEqual(flat(r.rows).filter(i => i !== 'more'), [0, 2, 3]);
});

test('More: without priorities the later groups go first; at least one group stays', () => {
  const items = G(300, 300, 300, 300, 300);
  const r = plan({ items, gap: 2, available: 400, maxRows: 3, moreWidth: 60 }); // More fits beside a group
  assert.deepStrictEqual(r.hidden, [3, 4]);
  const tiny = plan({ items, gap: 2, available: 100, maxRows: 1, moreWidth: 60 });
  assert.strictEqual(flat(tiny.rows).filter(i => i !== 'more').length, 1);
});

test('maxRows is respected for every width (1..3 rows)', () => {
  const items = G(120, 90, 160, 70, 140, 110, 95, 150).map((it, i) => Object.assign(it, { drop: i % 3 }));
  for (let avail = 200; avail <= 1200; avail += 25) {
    const r = plan({ items, gap: 2, available: avail, maxRows: 3, moreWidth: 70 });
    assert.ok(r.rows.length >= 1 && r.rows.length <= 3, avail + 'px: ' + r.rows.length + ' rows');
    if (r.hidden.length) assert.strictEqual(flat(r.rows).pop(), 'more');
  }
});

test('the decision does not depend on its own result (deterministic, no feedback input)', () => {
  const items = G(250, 250, 250);
  const a = plan({ items, gap: 2, available: 600 });
  const b = plan({ items, gap: 2, available: 600 });
  assert.deepStrictEqual(a, b);
});

test('file menu: normalize (id or cmd, labels, disabled functions, separators)', () => {
  const t = k => ({ 'f.new': 'New', 'f.print': 'Print…' }[k] || k);
  const items = FM.normalize([
    { id: 'new', icon: 'new', labelKey: 'f.new', shortcut: '⌘N', separatorBefore: true },
    { cmd: 'print', icon: 'print', labelKey: 'f.print', separatorBefore: true, disabled: () => true },
    { id: 'x', label: 'Ready' },
  ], t);
  assert.deepStrictEqual(items.map(i => [i.id, i.label, i.shortcut, i.disabled, i.separatorBefore]),
    [['new', 'New', '⌘N', false, false], ['print', 'Print…', '', true, true], ['x', 'Ready', '', false, false]]);
  assert.throws(() => FM.normalize([{ labelKey: 'a' }]));
});

test('file menu: arrow navigation wraps and skips disabled items; Home / End', () => {
  const items = [{ disabled: false }, { disabled: true }, { disabled: false }, { disabled: false }, { disabled: true }];
  assert.strictEqual(FM.nextIndex(items, -1, 1), 0, 'first');
  assert.strictEqual(FM.nextIndex(items, items.length, -1), 3, 'last enabled');
  assert.strictEqual(FM.nextIndex(items, 0, 1), 2, 'skips disabled');
  assert.strictEqual(FM.nextIndex(items, 3, 1), 0, 'wraps down');
  assert.strictEqual(FM.nextIndex(items, 0, -1), 3, 'wraps up');
  assert.strictEqual(FM.nextIndex([{ disabled: true }], -1, 1), -1);
});

test('file menu: placed inside the window at narrow widths', () => {
  const p = FM.place({ anchor: { left: 12, bottom: 40 }, menu: { width: 260, height: 300 }, viewport: { width: 1200, height: 800 } });
  assert.deepStrictEqual(p, { left: 12, top: 44, maxHeight: 752 });
  const narrow = FM.place({ anchor: { left: 400, bottom: 40 }, menu: { width: 260, height: 300 }, viewport: { width: 560, height: 200 } });
  assert.ok(narrow.left + 260 <= 560 - 4 && narrow.left >= 4, JSON.stringify(narrow));
  assert.ok(narrow.top + narrow.maxHeight <= 200 - 4 + 0.5, 'scrolls instead of leaving the window');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
