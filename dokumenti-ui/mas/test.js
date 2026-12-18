'use strict';
// Self-test of the shared Mac App Store file-access helpers (plain Node, no Electron): `node mas/test.js`.
// Apps run it from their own tests too (Tabele: test/run.js).
const assert = require('assert');
const m = require('./mas-files');

let passed = 0, failed = 0;
const results = [];
function test(name, fn) {
  try { fn(); passed++; results.push('ok   ' + name); } catch (e) { failed++; results.push('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}

const bm = Buffer.from('bookmark-bytes-for-a').toString('base64');
const bm2 = Buffer.from('bookmark-bytes-for-b!').toString('base64');

test('isMas: only macOS with process.mas === true; single-instance lock everywhere else', () => {
  assert.strictEqual(m.isMas({ platform: 'darwin', mas: true }), true);
  for (const p of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }, { platform: 'darwin', mas: 'true' }, { platform: 'win32', mas: true }, null]) {
    assert.strictEqual(m.isMas(p), false, JSON.stringify(p));
  }
  assert.strictEqual(m.useSingleInstanceLock({ mas: true }), false);
  assert.strictEqual(m.useSingleInstanceLock({ mas: false }), true);
  assert.strictEqual(m.useSingleInstanceLock(), true);
});

test('bookmarks: well-formed only, follow the recent list, a failed one never replaces a good one', () => {
  assert.ok(m.isBookmark(bm) && !m.isBookmark('') && !m.isBookmark('not base64!') && !m.isBookmark(null) && !m.isBookmark('A'.repeat(m.MAX_LEN + 4)));
  assert.deepStrictEqual(m.sanitize({ '/x/a.xlsx': bm, '/x/gone.xlsx': bm, '/x/b.xlsx': 'nope!' }, ['/x/a.xlsx', '/x/b.xlsx']), { '/x/a.xlsx': bm });
  for (const bad of [null, [], 'x', 3]) assert.deepStrictEqual(m.sanitize(bad, ['/x/a.xlsx']), {});
  assert.deepStrictEqual(m.remember({}, '/x/a.xlsx', bm, ['/x/a.xlsx']), { '/x/a.xlsx': bm });
  assert.deepStrictEqual(m.remember({ '/x/a.xlsx': bm }, '/x/a.xlsx', '', ['/x/a.xlsx']), { '/x/a.xlsx': bm });
  assert.deepStrictEqual(m.remember({ '/x/a.xlsx': bm }, '/x/b.xlsx', bm2, ['/x/b.xlsx']), { '/x/b.xlsx': bm2 }, 'pruned to the list');
  assert.deepStrictEqual(m.remember(null, '/x/a.xlsx', null, ['/x/a.xlsx']), {});
  assert.deepStrictEqual(m.forget({ '/x/a.xlsx': bm, '/x/b.xlsx': bm2 }, '/x/a.xlsx'), { '/x/b.xlsx': bm2 });
});

test('withAccess: start before, stop after (also when fn throws); no bookmark or no start: plain call; stale: still tries', () => {
  const calls = [];
  const start = b => { calls.push('start:' + b); return () => calls.push('stop'); };
  assert.strictEqual(m.withAccess({ '/x/a.xlsx': bm }, '/x/a.xlsx', () => { calls.push('read'); return 7; }, start), 7);
  assert.deepStrictEqual(calls, ['start:' + bm, 'read', 'stop']);
  calls.length = 0;
  assert.throws(() => m.withAccess({ '/x/a.xlsx': bm }, '/x/a.xlsx', () => { calls.push('read'); throw new Error('EPERM'); }, start), /EPERM/);
  assert.deepStrictEqual(calls, ['start:' + bm, 'read', 'stop']);
  calls.length = 0;
  assert.strictEqual(m.withAccess({}, '/x/a.xlsx', () => 'plain', start), 'plain');
  assert.strictEqual(m.withAccess(null, '/x/a.xlsx', () => 'null map', start), 'null map');
  assert.strictEqual(m.withAccess({ '/x/a.xlsx': bm }, '/x/a.xlsx', () => 'no start', null), 'no start');
  assert.strictEqual(m.withAccess({ '/x/a.xlsx': bm }, '/x/a.xlsx', () => 'stale', () => { throw new Error('stale'); }), 'stale');
  assert.deepStrictEqual(calls, []);
});

test('recentVisible: MAS copy lists entries with a bookmark (never looks at the disk); others by exists()', () => {
  const list = ['/x/a.xlsx', '/x/b.xlsx', '/x/c.xlsx'];
  let looked = 0;
  assert.deepStrictEqual(m.recentVisible(list, { '/x/b.xlsx': bm }, { mas: true, exists: () => { looked++; return true; } }), ['/x/b.xlsx']);
  assert.strictEqual(looked, 0);
  assert.deepStrictEqual(m.recentVisible(list, {}, { mas: false, exists: f => f !== '/x/c.xlsx' }), ['/x/a.xlsx', '/x/b.xlsx']);
  assert.deepStrictEqual(m.recentVisible(null, {}, {}), []);
});

test('createAccess: held per document, stopped once on release; replace (Save As) starts the new before stopping the old', () => {
  const calls = [];
  const a = m.createAccess({ start: b => { calls.push('start:' + b.slice(0, 4)); return () => calls.push('stop:' + b.slice(0, 4)); } });
  const doc1 = {}, doc2 = {};
  const s1 = a.acquire(bm);
  assert.ok(typeof s1 === 'function');
  assert.ok(a.hold(doc1, s1));
  assert.ok(a.hold(doc2, a.acquire(bm2)));
  assert.strictEqual(a.count(doc1), 1);
  assert.strictEqual(a.acquire(''), null, 'no bookmark: nothing to hold');
  assert.strictEqual(a.hold(doc1, null), false);
  // Save As: new access, then the old one stops
  calls.length = 0;
  assert.ok(a.replace(doc1, a.acquire(bm2)));
  assert.deepStrictEqual(calls, ['start:' + bm2.slice(0, 4), 'stop:' + bm.slice(0, 4)]);
  s1(); // a stop function runs at most once
  assert.deepStrictEqual(calls.filter(c => c.startsWith('stop')).length, 1);
  calls.length = 0;
  assert.strictEqual(a.release(doc1), 1);
  assert.strictEqual(a.release(doc1), 0, 'released only once');
  assert.strictEqual(a.releaseAll(), 1);
  assert.deepStrictEqual(calls, ['stop:' + bm2.slice(0, 4), 'stop:' + bm2.slice(0, 4)]);
  // not a MAS copy (no start function): inert
  const off = m.createAccess({ start: null });
  assert.strictEqual(off.acquire(bm), null);
  assert.strictEqual(off.release({}), 0);
  // a start that throws (stale bookmark): no access, no throw
  assert.strictEqual(m.createAccess({ start: () => { throw new Error('stale'); } }).acquire(bm), null);
});

for (const r of results) console.log(r);
console.log(`\nmas self-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
