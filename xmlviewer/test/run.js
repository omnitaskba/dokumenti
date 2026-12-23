'use strict';
// npm test: everything that can be checked in plain Node (no Electron): the parser and tree model, paths, search and
// filter, value flattening, Copy XML, malformed input, encodings; shortcuts, menus, settings, Open Recent, the strings;
// the shared Dokumenti copies, the installer script and (when built) the packaged apps.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const i18n = require('../src/i18n');
const xml = require('../src/shared/xml');
const tree = require('../src/shared/tree');

const root = path.join(__dirname, '..');
const UI = path.join(root, '..', 'dokumenti-ui');
// Optional real-world files, never in the repository: XMLVIEWER_SAMPLE (a report with three transactions and
// /report/location/city, no attributes), XMLVIEWER_SAMPLE2 (a report with two transactions), XMLVIEWER_XSD (a schema).
// Unset: those extra checks are skipped with a note; the neutral fixtures and generated files are always checked.
const SAMPLE1 = process.env.XMLVIEWER_SAMPLE || '';
const SAMPLE2 = process.env.XMLVIEWER_SAMPLE2 || '';
const HAVE_SAMPLES = !!SAMPLE1 && !!SAMPLE2 && fs.existsSync(SAMPLE1) && fs.existsSync(SAMPLE2);
const tmp = fs.mkdtempSync(path.join(process.env.XMLVIEWER_TMP || os.tmpdir(), 'xmlviewer-test-'));
let failed = 0;
let passed = 0;
// a check that only means something on macOS / POSIX: said on the test's output, never a silent pass
const WIN = process.platform === 'win32';
const skippedOnWindows = reason => console.log('     skipped on Windows: ' + reason);

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 5).join('\n     '));
  }
}

const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const find = (m, p) => { for (let i = 0; i < m.count; i++) if (tree.path(m, i) === p) return i; return -1; };
const throwsXml = (src, reason, line, column) => {
  let err = null;
  try { xml.parse(src); } catch (e) { err = e; }
  assert.ok(err, 'no error for ' + JSON.stringify(src));
  assert.strictEqual(err.name, 'XmlError', String(err && err.stack));
  assert.match(err.reason, reason);
  if (line !== undefined) assert.strictEqual(err.line, line, `${err.message} (wanted line ${line})`);
  if (column !== undefined) assert.strictEqual(err.column, column, `${err.message} (wanted column ${column})`);
  assert.ok(err.message.includes(`line ${err.line}`));
  return err;
};

(async () => {
  const mixed = xml.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'mixed.xml')));

  await test('parse: the root and its children in order, names with prefixes, attributes as written (xmlns included)', () => {
    const m = mixed;
    assert.strictEqual(m.name[0], 'ga:report');
    assert.deepStrictEqual(tree.attributes(m, 0), [['xmlns:ga', 'urn:example:report'], ['xmlns', 'urn:default'], ['ga:version', '5'], ['id', 'r&1']]);
    assert.deepStrictEqual(tree.children(m, 0).map(i => tree.displayName(m, i)), ['title', 'note', 'empty', 'flag', 'multi', 'para', 'item', 'item', 'item', 'ws']);
    assert.strictEqual(m.parent[0], -1);
    assert.strictEqual(m.depth[0], 0);
    assert.strictEqual(m.size[0], m.count);
    for (let i = 1; i < m.count; i++) {
      assert.ok(m.parent[i] < i && i < m.parent[i] + m.size[m.parent[i]], 'pre-order: ' + i);
      assert.strictEqual(m.depth[i], m.depth[m.parent[i]] + 1);
    }
    assert.strictEqual(m.attrStart.length, m.count + 1);
  });

  await test('parse: entities and character references, CDATA kept as written (flagged), raw text values, comments outside the root skipped', () => {
    const m = mixed;
    assert.strictEqual(tree.value(m, find(m, '/ga:report/title')), 'Q&A čč <ok>');
    const note = find(m, '/ga:report/note');
    assert.strictEqual(m.value[note], 'a <b> & c');
    assert.strictEqual(m.flags[note] & xml.FLAG_CDATA, xml.FLAG_CDATA);
    assert.strictEqual(m.value[find(m, '/ga:report/multi')], 'line one\n\tline two');
    assert.strictEqual(tree.value(m, find(m, '/ga:report/ws')), '');
    assert.ok(!m.name.includes('xml-stylesheet'), 'the PI before the root is not a node');
  });

  await test('parse: a leaf drops its comments; mixed content shows text, elements, comments and PIs in order', () => {
    const m = mixed;
    const item3 = find(m, '/ga:report/item[3]');
    assert.strictEqual(m.size[item3], 1);
    assert.strictEqual(tree.value(m, item3), 'third');
    const para = find(m, '/ga:report/para');
    assert.deepStrictEqual(tree.children(m, para).map(i => [tree.displayName(m, i), tree.value(m, i)]),
      [['#text', 'Text before'], ['b', 'bold'], ['#text', 'and after'], ['#comment', 'inside'], ['?pi', 'data']]);
    assert.deepStrictEqual(tree.children(m, para).map(i => tree.path(m, i)),
      ['/ga:report/para/text()', '/ga:report/para/b', '/ga:report/para/text()', '/ga:report/para/comment()', '/ga:report/para/processing-instruction()']);
  });

  await test('parse: line breaks normalised (CRLF, CR), attribute whitespace normalised, &#10; kept, DOCTYPE entities', () => {
    const m = xml.parse('<a x="1\n2\t3" y="a&#10;b">\r\n<b>one\r\ntwo\rthree</b>\r\n</a>');
    assert.deepStrictEqual(tree.attributes(m, 0), [['x', '1 2 3'], ['y', 'a\nb']]);
    assert.strictEqual(m.value[1], 'one\ntwo\nthree');
    const d = xml.parse('<!DOCTYPE a [\n<!ENTITY co "OMNITASK &amp; co">\n<!ENTITY % pe "x">\n]>\n<a>&co; &ext;</a>');
    assert.strictEqual(d.value[0], 'OMNITASK & co &ext;', 'declared entity replaced, one from an external part kept as written');
    const e = xml.parse('<!DOCTYPE a SYSTEM "http://example.invalid/a.dtd"><a>x</a>');
    assert.strictEqual(e.value[0], 'x');
  });

  await test('parse: encodings (UTF-8 BOM, UTF-16 LE/BE BOM, ISO-8859-1 and windows-1250 declarations)', () => {
    const body = '<a>čćž ÄÖ</a>';
    assert.strictEqual(xml.parse(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(body)])).value[0], 'čćž ÄÖ');
    const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(body, 'utf16le')]);
    assert.strictEqual(xml.parse(le).value[0], 'čćž ÄÖ');
    const be = Buffer.from(Buffer.from(body, 'utf16le')).swap16();
    assert.strictEqual(xml.parse(Buffer.concat([Buffer.from([0xFE, 0xFF]), be])).value[0], 'čćž ÄÖ');
    const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf\xe9 \xc4</a>', 'latin1');
    assert.strictEqual(xml.parse(latin).value[0], 'café Ä');
    const cp1250 = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="windows-1250"?><a>'), Buffer.from([0xE8, 0xE6, 0x9E]), Buffer.from('</a>')]);
    assert.strictEqual(xml.parse(cp1250).value[0], 'čćž');
    throwsXml(Buffer.from('<?xml version="1.0" encoding="x-unknown-9"?><a/>'), /Unsupported encoding "x-unknown-9"/, 1);
    throwsXml(Buffer.concat([Buffer.from('<a>\n<b>ok \uFFFD</b>\n<c>'), Buffer.from([0xC3, 0x28]), Buffer.from('</c></a>')]), /not valid UTF-8/, 3, 4);
  });

  await test('malformed XML: a reason and the line (and column) for each, never a crash', () => {
    throwsXml('', /No root element/, 1);
    throwsXml('  \n  ', /No root element/, 2);
    throwsXml('<a>\n  <b>\n</a>', /Closing tag <\/a> does not match <b> opened on line 2/, 3, 1);
    throwsXml('<a>\n<b>x</b>\n', /ends before <a> \(opened on line 1\) is closed/, 3);
    throwsXml('<a/>\n<b/>', /second root element <b>/, 2, 1);
    throwsXml('<a/>\ntext', /Text after the root element/, 2, 1);
    throwsXml('hello <a/>', /Text before the root element/, 1, 1);
    throwsXml('<a>\n<b x=1/></a>', /value of attribute x in <b> must be in quotes/, 2, 6);
    throwsXml('<a x="1" x="2"/>', /Attribute x appears twice in <a>/, 1, 10);
    throwsXml('<a x="1"y="2"/>', /must be separated by spaces/, 1, 9);
    throwsXml('<a x="<"/>', /'<' is not allowed in the value of attribute x/, 1, 7);
    throwsXml('<a>\n<!-- open', /Unterminated comment/, 2, 1);
    throwsXml('<a><![CDATA[x</a>', /Unterminated CDATA/, 1, 4);
    throwsXml('<![CDATA[x]]><a/>', /CDATA section outside the root/, 1, 1);
    throwsXml('<a>\n</b>', /Closing tag <\/b> does not match <a>/, 2);
    throwsXml('</a>', /without an opening tag/, 1);
    throwsXml('\n<?xml version="1.0"?><a/>', /only allowed at the very start/, 2);
    throwsXml('<a>fish & chips</a>', /'&' must start an entity/, 1, 9);
    throwsXml('<a>&nbsp;</a>', /Undefined entity &nbsp;/, 1, 4);
    throwsXml('<a>&#0;</a>', /Invalid character reference/, 1, 4);
    throwsXml('<1a/>', /Invalid element name "1a"/, 1, 1);
    throwsXml('<a>x < y</a>', /'<' must start a tag/, 1, 6);
    throwsXml('<a>x ]]> y</a>', /']]>' is not allowed in text/, 1, 6);
    throwsXml('<a', /Unterminated start tag <a>/, 1);
    throwsXml('<a b="x', /Unterminated value of attribute b/, 1);
    throwsXml('<a b/>', /Attribute b in <a> has no value/, 1);
    throwsXml('<a></a', /Unterminated closing tag/, 1);
    throwsXml('<!DOCTYPE a [ <!ENTITY x "y">', /Unterminated DOCTYPE/, 1);
    throwsXml('<a/><!DOCTYPE a>', /DOCTYPE after the root element/, 1);
    throwsXml('<a><!foo></a>', /Unexpected '<!'/, 1);
    // the line of an error far into a big file
    const big = '<r>\n' + '<x>1</x>\n'.repeat(5000) + '<y>\n</r>';
    throwsXml(big, /Closing tag <\/r> does not match <y> opened on line 5002/, 5003, 1);
  });

  await test('paths: /report/transaction[3]/…, [n] only among several same-named siblings (optional sample files)', () => {
    if (HAVE_SAMPLES) {
    const m = xml.parse(fs.readFileSync(SAMPLE1));
    const tx = tree.children(m, 0).filter(i => m.name[i] === 'transaction');
    assert.strictEqual(tx.length, 3);
    assert.strictEqual(tree.path(m, tx[2]), '/report/transaction[3]');
    const acct = find(m, '/report/transaction[3]/t_to/to_account/account');
    assert.ok(acct > 0, 'to_account/account of the third transaction');
    assert.strictEqual(tree.path(m, 0), '/report');
    assert.strictEqual(tree.path(m, find(m, '/report/location/city')), '/report/location/city', 'single child: no index');
    const p = xml.parse(fs.readFileSync(SAMPLE2));
    assert.strictEqual(p.name[0], 'report');
    assert.ok(find(p, '/report/transaction[2]') > 0 && find(p, '/report/transaction[3]') < 0);
    } else console.log('     (XMLVIEWER_SAMPLE / XMLVIEWER_SAMPLE2 not set: the generated file only)');
    const g = xml.parse(require('../scripts/make-big-sample').makeSample(5));
    const name = find(g, '/report/transaction[3]/t_to/to_account/t_entity/name');
    assert.ok(name > 0);
    assert.strictEqual(tree.value(g, name), 'Example Company 3 & Sons Ltd');
    assert.ok(find(g, '/report/transaction[5]/t_from_my_client/from_account/signatory/t_person/addresses/address/city') > 0);
  });

  await test('values: flattened to one line with ⏎ (tabs to spaces), at most 1000 characters shown, trimmed', () => {
    assert.strictEqual(tree.singleLine('a\r\nb\nc\rd\te'), 'a ⏎ b ⏎ c ⏎ d e');
    assert.strictEqual(tree.singleLine('plain'), 'plain');
    const m = mixed;
    assert.strictEqual(tree.displayValue(m, find(m, '/ga:report/multi')), 'line one ⏎  line two');
    const long = xml.parse(`<a>  ${'x'.repeat(1500)}\n</a>`);
    assert.strictEqual(tree.displayValue(long, 0).length, 1000);
    assert.strictEqual(tree.value(long, 0).length, 1500);
    assert.strictEqual(tree.attributeText(m, 0), 'xmlns:ga="urn:example:report"  xmlns="urn:default"  ga:version="5"  id="r&1"');
    assert.strictEqual(tree.displayValue(m, 0), '', 'an element with children has no value');
  });

  await test('Attributes column: has-attributes flag set once at parse time; text, runs (names dim) and Copy Attributes lines', () => {
    const m = mixed;
    assert.strictEqual(m.hasAttributes, true);
    assert.strictEqual(tree.hasAttributes(m), true);
    const none = xml.parse('<a><b>1</b><c><!-- x --></c></a>');
    assert.strictEqual(none.hasAttributes, false);
    assert.strictEqual(tree.hasAttributes(none), false);
    assert.strictEqual(tree.hasAttributes({ count: 1, attrStart: Int32Array.from([0, 2]) }), true, 'a model without the flag: from attrStart');
    if (HAVE_SAMPLES) assert.strictEqual(tree.hasAttributes(xml.parse(fs.readFileSync(SAMPLE1))), false, 'the sample has no attributes');
    assert.strictEqual(tree.attrCount(m, 0), 4);
    assert.strictEqual(tree.attrCount(m, find(m, '/ga:report/title')), 0);
    assert.strictEqual(tree.attributeText(m, find(m, '/ga:report/title')), '');
    const runs = tree.attributeRuns(m, 0);
    assert.strictEqual(runs.map(r => r.text).join(''), tree.attributeText(m, 0));
    assert.deepStrictEqual(runs.slice(0, 4), [{ text: 'xmlns:ga="', dim: true }, { text: 'urn:example:report', dim: false }, { text: '"', dim: true }, { text: '  xmlns="', dim: true }]);
    assert.strictEqual(tree.attributeLines(m, 0), 'xmlns:ga="urn:example:report"\nxmlns="urn:default"\nga:version="5"\nid="r&1"');
    assert.strictEqual(tree.attributeLines(m, find(m, '/ga:report/item[2]')), 'n="2"');
    const nl = xml.parse('<a t="x&#10;y" u="v"/>');
    assert.strictEqual(tree.attributeText(nl, 0), 't="x ⏎ y"  u="v"', 'one line in the cell');
    assert.strictEqual(tree.attributeLines(nl, 0), 't="x\ny"\nu="v"', 'as written when copied');
    // a schema: name, type, minOccurs, a prefixed attribute, in document order
    const el4 = '/xs:schema/xs:element/xs:complexType/xs:sequence/xs:element[4]';
    const fx = xml.parse(fs.readFileSync(path.join(root, 'test', 'fixtures', 'catalog-schema.xsd')));
    assert.strictEqual(tree.attributeText(fx, find(fx, el4)), 'name="promotions"  type="cat:promotions_type"  minOccurs="0"  cat:since="2.0"');
    assert.ok(tree.search(fx, 'minoccurs').matches.length > 10);
    if (process.env.XMLVIEWER_XSD && fs.existsSync(process.env.XMLVIEWER_XSD)) {
      const x = xml.parse(fs.readFileSync(process.env.XMLVIEWER_XSD));
      assert.match(tree.attributeText(x, find(x, el4)), /^name="[^"]+"  .*minOccurs="0"/);
    } else console.log('     (XMLVIEWER_XSD not set: the fixture schema only)');
  });

  await test('search highlight in the Attributes cell: ranges over the cell text, split into marked runs (also across a name and its value)', () => {
    const m = mixed;
    const runs = tree.attributeRuns(m, 0);
    const text = runs.map(r => r.text).join('');
    assert.deepStrictEqual(tree.search(m, 'version="5').matches.length, 1);
    const ranges = tree.highlightRanges(text, 'version="5');
    assert.deepStrictEqual(ranges, [[text.indexOf('version'), text.indexOf('version') + 10]]);
    const parts = tree.markRuns(runs, ranges);
    assert.strictEqual(parts.map(p => p.text).join(''), text, 'nothing lost or doubled');
    assert.deepStrictEqual(parts.filter(p => p.mark).map(p => [p.text, p.dim]), [['version="', true], ['5', false]]);
    const urn = tree.markRuns(runs, tree.highlightRanges(text, 'urn:'));
    assert.deepStrictEqual(urn.filter(p => p.mark).map(p => p.text), ['urn:', 'urn:']);
    assert.ok(urn.filter(p => p.mark).every(p => !p.dim), 'in the values');
    assert.deepStrictEqual(tree.markRuns(runs, []), runs.map(r => ({ ...r, mark: false })));
    assert.deepStrictEqual(tree.markRuns([], [[0, 3]]), []);
  });

  await test('Copy XML: pretty-printed with 4-space indent, escapes, CDATA written back as CDATA, empty elements self-closed; it parses back to the same tree', () => {
    const m = mixed;
    const out = tree.toXml(m, 0);
    const lines = out.split('\n');
    assert.strictEqual(lines[0], '<ga:report xmlns:ga="urn:example:report" xmlns="urn:default" ga:version="5" id="r&amp;1">');
    assert.ok(lines.includes('    <title>Q&amp;A čč &lt;ok&gt;</title>'));
    assert.ok(lines.includes('    <note><![CDATA[a <b> & c]]></note>'));
    assert.ok(lines.includes('    <empty/>') && lines.includes('    <flag on="yes"/>'));
    assert.ok(lines.includes('    <para>') && lines.includes('        Text before') && lines.includes('        <b>bold</b>') && lines.includes('        <!-- inside -->') && lines.includes('        <?pi data?>'));
    assert.strictEqual(lines[lines.length - 1], '</ga:report>');
    const back = xml.parse(out);
    assert.strictEqual(back.count, m.count);
    for (let i = 0; i < m.count; i++) {
      assert.strictEqual(tree.displayName(back, i), tree.displayName(m, i));
      assert.strictEqual(tree.value(back, i), tree.value(m, i), 'value of ' + tree.path(m, i));
      assert.deepStrictEqual(tree.attributes(back, i), tree.attributes(m, i));
    }
    // two CDATA sections (the only way to write "]]>" in one) come back as escaped text; a CDATA value holding "]]>" is split
    assert.strictEqual(tree.toXml(xml.parse('<a><![CDATA[x]]]]><![CDATA[>y]]></a>'), 0), '<a>x]]&gt;y</a>');
    const cd = xml.parse('<a><![CDATA[z]]></a>');
    cd.value[0] = 'x]]>y';
    assert.strictEqual(tree.toXml(cd, 0), '<a><![CDATA[x]]]]><![CDATA[>y]]></a>');
    assert.strictEqual(tree.toXml(xml.parse('<a t="x&#10;&quot;y&quot;">1 &lt; 2</a>'), 0), '<a t="x&#10;&quot;y&quot;">1 &lt; 2</a>');
  });

  await test('Copy (⌘C): a leaf copies its value; an element with children, or an empty one with attributes, its XML', () => {
    const m = mixed;
    assert.strictEqual(tree.copyText(m, find(m, '/ga:report/title')), 'Q&A čč <ok>');
    assert.strictEqual(tree.copyText(m, find(m, '/ga:report/flag')), '<flag on="yes"/>');
    assert.strictEqual(tree.copyText(m, find(m, '/ga:report/empty')), '');
    assert.strictEqual(tree.copyText(m, find(m, '/ga:report/item[1]')), 'first', 'attributes alone do not make a value element copy XML');
    assert.ok(tree.copyText(m, find(m, '/ga:report/para')).startsWith('<para>\n'));
    assert.strictEqual(tree.copyText(m, find(m, '/ga:report/para/text()')), 'Text before');
  });

  await test('rows: depth 1 / 2 / Expand All / Collapse All / one subtree; visibleRows skips closed branches', () => {
    const m = mixed;
    const e = tree.expandToDepth(m, tree.collapsedState(m), 1);
    assert.deepStrictEqual(Array.from(tree.visibleRows(m, e)), [0, ...tree.children(m, 0)]);
    tree.expandToDepth(m, e, 2);
    assert.strictEqual(tree.visibleRows(m, e).length, m.count, 'depth 2 shows everything here');
    assert.strictEqual(tree.visibleRows(m, tree.collapsedState(m)).length, 1, 'collapse all: the root alone');
    const all = tree.collapsedState(m).fill(1);
    assert.strictEqual(tree.visibleRows(m, all).length, m.count);
    const para = find(m, '/ga:report/para');
    const c = tree.expandToDepth(m, tree.collapsedState(m), 1);
    tree.setSubtree(m, c, para, true);
    assert.strictEqual(tree.visibleRows(m, c).length, 1 + tree.children(m, 0).length + tree.children(m, para).length);
    tree.setSubtree(m, c, para, false);
    assert.strictEqual(tree.visibleRows(m, c).length, 1 + tree.children(m, 0).length);
    const b = find(m, '/ga:report/para/b');
    const r = tree.collapsedState(m);
    tree.revealIn(m, r, b);
    assert.ok(Array.from(tree.visibleRows(m, r)).includes(b));
  });

  await test('search: case-insensitive over names, attributes and values; filter = matches + ancestors + their subtrees; highlights', () => {
    const m = mixed;
    assert.strictEqual(tree.search(m, '   '), null);
    const s = tree.search(m, '  SECOND ');
    assert.strictEqual(s.term, 'second');
    assert.deepStrictEqual(Array.from(s.matches), [find(m, '/ga:report/item[2]')]);
    const all = tree.collapsedState(m).fill(1);
    assert.deepStrictEqual(Array.from(tree.visibleRows(m, all, s.inFilter)), [0, find(m, '/ga:report/item[2]')]);
    const byAttr = tree.search(m, 'n="3"');
    assert.deepStrictEqual(Array.from(byAttr.matches), [find(m, '/ga:report/item[3]')]);
    const byName = tree.search(m, 'PARA');
    const para = find(m, '/ga:report/para');
    assert.deepStrictEqual(Array.from(byName.matches), [para]);
    assert.strictEqual(tree.visibleRows(m, all, byName.inFilter).length, 2 + tree.children(m, para).length, 'a matching node shows its whole subtree');
    assert.deepStrictEqual(Array.from(tree.search(m, 'ga:version').matches), [0]);
    assert.deepStrictEqual(Array.from(tree.search(m, '#comment').matches), [find(m, '/ga:report/para/comment()')]);
    assert.strictEqual(tree.search(m, 'zzz-none').matches.length, 0);
    assert.deepStrictEqual(tree.highlightRanges('Item and ITEM', 'item'), [[0, 4], [9, 13]]);
    assert.deepStrictEqual(tree.highlightRanges('abc', ''), []);
    assert.strictEqual(tree.nextMatchIndex([1, 2, 3], 2, 1), 0);
    assert.strictEqual(tree.nextMatchIndex([1, 2, 3], 0, -1), 2);
    assert.strictEqual(tree.nextMatchIndex([], 0, 1), -1);
  });

  await test('the ~5 MB generated goAML-like file: ~1,900 transactions, ~106k nodes, parse + Expand All + search fast in Node', () => {
    const { makeSample } = require('../scripts/make-big-sample');
    const text = makeSample();
    const bytes = Buffer.byteLength(text);
    assert.ok(bytes > 4.8 * 1048576 && bytes < 5.8 * 1048576, (bytes / 1048576).toFixed(2) + ' MB');
    let t0 = performance.now();
    const m = xml.parse(Buffer.from(text));
    const parseMs = performance.now() - t0;
    assert.ok(m.count > 100000 && m.count < 112000, m.count + ' nodes');
    assert.strictEqual(tree.children(m, 0).filter(i => m.name[i] === 'transaction').length, 1900);
    t0 = performance.now();
    const rows = tree.visibleRows(m, tree.collapsedState(m).fill(1));
    const expandMs = performance.now() - t0;
    assert.strictEqual(rows.length, m.count);
    t0 = performance.now();
    const idx = tree.searchIndex(m);
    const s = tree.search(m, 'primjerić', idx);
    const searchMs = performance.now() - t0;
    assert.ok(s.matches.length > 100);
    assert.ok(parseMs < 1500 && expandMs < 200 && searchMs < 800, `parse ${parseMs.toFixed(0)} ms, expand ${expandMs.toFixed(1)} ms, search ${searchMs.toFixed(0)} ms`);
    console.log(`     ${(bytes / 1048576).toFixed(2)} MB, ${m.count} nodes: parse ${parseMs.toFixed(0)} ms, Expand All rows ${expandMs.toFixed(1)} ms, first search (index + filter) ${searchMs.toFixed(0)} ms`);
    // the variant with attributes on most elements (the Attributes column's worst case)
    const at = makeSample(1900, { attributes: true });
    t0 = performance.now();
    const ma = xml.parse(Buffer.from(at));
    const aParse = performance.now() - t0;
    t0 = performance.now();
    const sa = tree.search(ma, 'required="no"');
    const aSearch = performance.now() - t0;
    assert.ok(ma.hasAttributes && ma.attrNames.length > 250000 && sa.matches.length > 10000, `${ma.attrNames.length} attributes, ${sa.matches.length} matches`);
    assert.ok(aParse < 2000 && aSearch < 1000, `parse ${aParse.toFixed(0)} ms, search ${aSearch.toFixed(0)} ms`);
    console.log(`     with attributes: ${(Buffer.byteLength(at) / 1048576).toFixed(2)} MB, ${ma.count} nodes, ${ma.attrNames.length} attributes: parse ${aParse.toFixed(0)} ms, first search ${aSearch.toFixed(0)} ms`);
    const occ = m.name.indexOf('occupation');
    assert.strictEqual(m.flags[occ] & xml.FLAG_CDATA, xml.FLAG_CDATA);
    assert.ok(m.attrNames.includes('xmlns:ga') && m.attrNames.includes('ga:seq'));
  });

  await test('shortcuts: macOS glyphs, Windows Ctrl labels and accelerators, the window commands per platform', () => {
    const s = require('../src/shared/shortcuts');
    assert.strictEqual(s.label('⇧⌘E', 'darwin'), '⇧⌘E');
    assert.strictEqual(s.label('⇧⌘E', 'win32'), 'Ctrl+Shift+E');
    assert.strictEqual(s.label('⌥⌘C', 'win32'), 'Ctrl+Shift+C');
    assert.strictEqual(s.label('⌘G', 'win32'), 'F3');
    assert.strictEqual(s.accelerator('Alt+CmdOrCtrl+C', 'win32'), 'Ctrl+Shift+C');
    assert.strictEqual(s.accelerator('Alt+CmdOrCtrl+C', 'darwin'), 'Alt+CmdOrCtrl+C');
    const ev = o => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
    const mac = e => s.windowShortcut(ev(e), 'darwin');
    const win = e => s.windowShortcut(ev(e), 'win32');
    assert.strictEqual(mac({ key: 'f', metaKey: true }), 'find');
    assert.strictEqual(mac({ key: 'g', metaKey: true }), 'findNext');
    assert.strictEqual(mac({ key: 'G', metaKey: true, shiftKey: true }), 'findPrevious');
    assert.strictEqual(mac({ key: 'e', metaKey: true }), 'expandAll');
    assert.strictEqual(mac({ key: 'E', metaKey: true, shiftKey: true }), 'collapseAll');
    assert.strictEqual(mac({ key: '3', code: 'Digit3', metaKey: true }), 'depth3');
    assert.strictEqual(mac({ key: 'ç', code: 'KeyC', metaKey: true, altKey: true }), 'copyPath');
    assert.strictEqual(mac({ key: 'c', metaKey: true }), null, '⌘C is the copy role');
    assert.strictEqual(mac({ key: 'f', ctrlKey: true }), null);
    assert.strictEqual(win({ key: 'F3' }), 'findNext');
    assert.strictEqual(win({ key: 'F3', shiftKey: true }), 'findPrevious');
    assert.strictEqual(win({ key: 'C', ctrlKey: true, shiftKey: true }), 'copyPath');
    assert.strictEqual(win({ key: 'c', ctrlKey: true, altKey: true }), null, 'Ctrl+Alt is AltGr');
    assert.strictEqual(win({ key: '1', code: 'Digit1', ctrlKey: true }), 'depth1');
    assert.strictEqual(win({ key: 'e', metaKey: true }), null);
  });

  await test('menu: File has only Open, Open Recent, Close (+ Settings and Exit on Windows); View has Expand/Collapse All and depth 1–4', () => {
    const { menuTemplate } = require('../src/main/menu');
    const t = k => k;
    const actions = { send: c => () => c, about() {}, settings() {}, open() {}, close() {} };
    const ids = list => list.filter(i => i.type !== 'separator').map(i => i.id || i.role);
    const mac = menuTemplate({ platform: 'darwin', t, actions, report: { id: 'reportProblem', label: 'r' }, update: { id: 'checkUpdates', label: 'u' } });
    assert.deepStrictEqual(mac.map(m => m.id || m.role || m.label), ['XML Prikaz', 'file', 'edit', 'view', 'windowMenu', 'help']);
    assert.deepStrictEqual(ids(mac[1].submenu), ['open', 'openRecent', 'close']);
    assert.deepStrictEqual(ids(mac[0].submenu).slice(0, 3), ['about', 'checkUpdates', 'settings']);
    assert.deepStrictEqual(ids(mac[2].submenu), ['cut', 'copy', 'copyPath', 'paste', 'selectAll', 'find', 'findNext', 'findPrevious']);
    assert.deepStrictEqual(ids(mac[3].submenu), ['expandAll', 'collapseAll', 'depth1', 'depth2', 'depth3', 'depth4', 'togglefullscreen', 'toggleDevTools']);
    const copyPath = mac[2].submenu.find(i => i.id === 'copyPath');
    assert.strictEqual(copyPath.accelerator, 'Alt+CmdOrCtrl+C');
    assert.strictEqual(copyPath.registerAccelerator, false);
    assert.strictEqual(copyPath.click(), 'copyPath');
    const win = menuTemplate({ platform: 'win32', t: k => (k === 'menu.file' ? 'File & more' : k), actions, report: { id: 'reportProblem', label: 'r' }, update: { id: 'checkUpdates', label: 'u' } });
    assert.deepStrictEqual(win.map(m => m.id), ['file', 'edit', 'view', 'help']);
    assert.strictEqual(win[0].label, 'File && more');
    assert.deepStrictEqual(ids(win[0].submenu), ['open', 'openRecent', 'close', 'settings', 'quit']);
    assert.deepStrictEqual(ids(win[3].submenu), ['about', 'checkUpdates', 'reportProblem']);
    assert.strictEqual(win[1].submenu.find(i => i.id === 'copyPath').accelerator, 'Ctrl+Shift+C');
    assert.strictEqual(win[1].submenu.find(i => i.id === 'findNext').accelerator, 'F3');
    const all = JSON.stringify(mac) + JSON.stringify(win);
    for (const no of ['"save"', '"saveAs"', '"new"', '"print"', '"undo"']) assert.ok(!all.includes('"id":' + no), 'no ' + no);
  });

  await test('strings: English and Bosnian have the same keys and placeholders; every key the code uses exists', () => {
    const en = require('../src/i18n/en.json');
    const bs = require('../src/i18n/bs.json');
    assert.deepStrictEqual(Object.keys(bs).sort(), Object.keys(en).sort());
    const ph = s => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const k of Object.keys(en)) assert.strictEqual(ph(bs[k]), ph(en[k]), k);
    const code = ['src/main/main.js', 'src/main/menu.js', 'src/main/open-file.js', 'src/renderer/src/app.js', 'src/renderer/index.html'].map(read).join('\n');
    const used = new Set([...code.matchAll(/\bt\('([a-zA-Z][\w.]+)'/g), ...code.matchAll(/(?:label|labelKey|tip|data-i18n(?:-label|-placeholder)?)[:=] ?['"]([a-z][\w.]+)['"]/g), ...code.matchAll(/i18n(?:Label|Placeholder)? = '([\w.]+)'/g)].map(x => x[1]));
    for (const k of used) if (/^[a-z]+\.[\w.]+$/.test(k)) assert.ok(k in en, 'missing string ' + k);
    for (const k of ['about.title', 'about.version', 'about.version.dev', 'about.licence', 'about.source.url', 'about.source.offer', 'about.button.licence', 'about.button.notices', 'about.viewer.licence', 'about.viewer.notices', 'about.viewer.missing']) assert.ok(en[k] && bs[k], k);
    for (const k of require('../src/renderer/src/help-card').HELP_CLUSTERS.flat().map(i => i.label)) assert.ok(en[k] && bs[k], k);
    i18n.setLanguage('bs');
    assert.strictEqual(i18n.t('menu.view.depth', { n: 3 }), 'Proširi do dubine 3');
    i18n.setLanguage('en');
  });

  await test('settings, Open Recent and opening files (pure parts)', () => {
    const schema = require('../src/main/settings-schema');
    const d = { ...schema.BASE, language: 'en' };
    const s = schema.sanitize({ language: 'de', nameColumn: 5, recent: ['/a.xml', 3], foo: 1 }, d);
    assert.deepStrictEqual(Object.keys(s).sort(), ['attrColumns', 'bookmarks', 'diagnostics', 'language', 'nameColumn', 'recent', 'updates']);
    assert.deepStrictEqual(s.bookmarks, {});
    assert.strictEqual(s.language, 'en');
    assert.strictEqual(s.nameColumn, 120);
    assert.deepStrictEqual(s.recent, ['/a.xml']);
    assert.strictEqual(schema.sanitize(null, d).nameColumn, 420);
    // the three-column split: settings from before it existed keep everything and get the default
    const old = { language: 'bs', nameColumn: 512, recent: ['/x/a.xml'], diagnostics: s.diagnostics, updates: s.updates, bookmarks: {} };
    const migrated = schema.sanitize(old, d);
    assert.deepStrictEqual(migrated.attrColumns, { name: 0.4, attrs: 0.35 });
    assert.strictEqual(migrated.nameColumn, 512);
    assert.strictEqual(migrated.language, 'bs');
    assert.deepStrictEqual(migrated.recent, ['/x/a.xml']);
    assert.deepStrictEqual(schema.sanitize({ ...old, attrColumns: { name: 0.3, attrs: 0.45 } }, d).attrColumns, { name: 0.3, attrs: 0.45 });
    for (const bad of [{ name: 0.6, attrs: 0.4 }, { name: 'x', attrs: 0.3 }, { name: 0.01, attrs: 0.3 }, [], 7])
      assert.deepStrictEqual(schema.sanitize({ ...old, attrColumns: bad }, d).attrColumns, { name: 0.4, attrs: 0.35 }, JSON.stringify(bad));
    // an update (as settings.js does: sanitize({ ...current, ...patch })) keeps the rest
    assert.deepStrictEqual(schema.sanitize({ ...migrated, attrColumns: { name: 0.35, attrs: 0.4 } }, d), { ...migrated, attrColumns: { name: 0.35, attrs: 0.4 } });
    const recent = require('../src/main/recent');
    assert.deepStrictEqual(recent.addRecent(['/x/b.xml'], '/x/a.xml', { pathImpl: path.posix }), ['/x/a.xml', '/x/b.xml']);
    assert.deepStrictEqual(recent.addRecent([], '/private/tmp/a.xml', { pathImpl: path.posix }), []);
    assert.deepStrictEqual(recent.addRecent([], '/Users/u/xmlviewer-smoke-1/a.xml', { pathImpl: path.posix }), []);
    assert.deepStrictEqual(recent.removeRecent(['C:\\A.xml', 'C:\\b.xml'], 'c:\\a.xml', { pathImpl: path.win32 }), ['C:\\b.xml']);
    const of = require('../src/main/open-file');
    const f = path.join(tmp, 'a.xml');
    fs.writeFileSync(f, '<a/>');
    assert.strictEqual(of.readXml(f).toString(), '<a/>');
    const err = fn => { try { fn(); } catch (e) { return e; } return null; };
    const t = (k, v) => k + (v ? JSON.stringify(v) : '');
    assert.strictEqual(of.openErrorDetail(err(() => of.readXml(path.join(tmp, 'missing.xml'))), t), 'dialog.openError.missing');
    assert.strictEqual(of.openErrorDetail(err(() => of.readXml(tmp)), t), 'dialog.openError.folder');
    assert.strictEqual(of.openErrorDetail(err(() => of.readXml(f, { max: 2 })), t), 'dialog.openError.tooLarge{"size":"1 KB","max":"1 KB"}');
    const platform = require('../src/main/platform');
    assert.strictEqual(platform.windowTitle({ platform: 'win32', name: 'a.xml', appName: 'XML Prikaz' }), 'a.xml - XML Prikaz');
  });

  await test('shared Dokumenti parts: generated copies are byte-identical to dokumenti-ui; the page loads them in order; accent, icons', () => {
    const { FILES, MAIN_FILES, TARGET, MAIN_TARGET, copyName } = require('../scripts/sync-ui');
    for (const f of FILES) assert.ok(fs.readFileSync(path.join(UI, f)).equals(fs.readFileSync(path.join(TARGET, copyName(f)))), f);
    for (const f of MAIN_FILES) assert.ok(fs.readFileSync(path.join(UI, f)).equals(fs.readFileSync(path.join(MAIN_TARGET, copyName(f)))), f);
    const skriptaSync = require('../../skripta/scripts/sync-ui');
    assert.deepStrictEqual(FILES, skriptaSync.FILES, 'the same shared renderer files as Skripta');
    // except the shared Mac App Store helpers: XML Prikaz (their pilot) keeps its own copy of the bookmark part,
    // src/main/bookmarks.js (dokumenti-ui/mas/mas-files.js says so)
    assert.deepStrictEqual(MAIN_FILES, skriptaSync.MAIN_FILES.filter(f => f !== 'mas/mas-files.js'), 'the same shared main-process files as Skripta');
    assert.ok(fs.existsSync(path.join(root, 'src', 'main', 'bookmarks.js')), 'its own bookmark helpers');
    const html = read('src/renderer/index.html');
    assert.match(html, /<html lang="en" class="dk-root dk-window" data-app="xmlviewer">/);
    const order = ['generated/tokens.css', 'generated/components.css', 'style.css', 'generated/icons.js', 'generated/toolbar.js', 'generated/filemenu.js', 'generated/support-settings.js', 'generated/update-settings.js', 'build/app.js'].map(f => `"${f}"`);
    for (let i = 1; i < order.length; i++) assert.ok(html.indexOf(order[i - 1]) < html.indexOf(order[i]), order[i]);
    assert.match(fs.readFileSync(path.join(UI, 'components.css'), 'utf8'), /\[data-app="xmlviewer"\]\{--accent:var\(--xmlviewer\)/);
    assert.match(fs.readFileSync(path.join(UI, 'tokens.css'), 'utf8'), /--xmlviewer: #0369a1;/);
    const Icons = require('../src/renderer/generated/icons.js');
    const app = read('src/renderer/src/app.js') + html;
    const names = new Set([...app.matchAll(/(?:iconName|data-dk-icon|dkIcon|icon): ?['"=]+([a-z-]+)['"]/g)].map(x => x[1]));
    for (const n of ['expand-all', 'collapse-all', 'copy', 'find', 'chevron-up', 'chevron-down', 'chevron-right', 'open', 'recent', 'close', 'settings']) names.add(n);
    for (const n of names) assert.ok(Icons.has(n), 'icon ' + n);
    assert.strictEqual(read('src/renderer/src/help-card.js'), fs.readFileSync(path.join(root, '..', 'skripta', 'src', 'renderer', 'src', 'help-card.js'), 'utf8').replace(/Skripta/g, 'Skripta'), 'the Help tab definition is Skripta\'s');
    for (const k of ['support-main', 'update-main', 'about-main']) assert.match(read('src/main/main.js'), new RegExp(`require\\('\\./generated/${k}'\\)`));
    assert.match(read('src/main/main.js'), /app: 'xmlviewer', pkg, dataApp: 'xmlviewer', testMode: TEST_MODE/);
    assert.ok(require('../src/main/generated/feedback-core').APPS.includes('xmlviewer') && require('../src/main/generated/update-core').APPS.includes('xmlviewer'));
  });

  await test('offered report: a failed read carries the offer in its box; a not-well-formed file is never offered (the user\'s file); file shapes without one name; leak test', () => {
    const main = read('src/main/main.js');
    assert.match(main, /code: 'EXML', name: 'XmlError', diagExpected: true \}/);
    assert.match(main, /if \(smokeDialog\) smokeDialog\(box\); else if \(!TEST_MODE\) await support\.failureBox\(null, box\);/);
    const app = read('src/renderer/src/app.js');
    assert.match(app, /support\.setReportContext\(\(\) => \{/);
    const rc = require('../src/main/generated/report-core');
    const fx = require('../../dokumenti-ui/support/report-fixtures');
    const broken = fx.markerXml().replace(/<\/Imenik>\s*$/, '<IvanHorvat a="Plata">');
    const sk = rc.fileSkeleton(Buffer.from(broken), { format: 'xml' });
    assert.strictEqual(sk.kind, 'xml');
    assert.ok(sk.shape.elements === '6-20' && sk.shape.unclosed === '2-5' && sk.shape.maxDepth === 3, JSON.stringify(sk.shape));
    assert.deepStrictEqual(rc.deepClean(sk), sk, 'every key survives the sanitiser (histograms are lists)');
    assert.deepStrictEqual(fx.leaks(sk), []);
    assert.ok(!/Imenik|Horvat|Adresa|email/i.test(JSON.stringify(sk)), 'no names at all');
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('support/report-core.js'));
  });

  await test('Windows installer: .xml "Open with" only (never the default), the shared wait block identical to Skripta\'s, the installer check knows the app', () => {
    const nsh = read('scripts/installer-win.nsh');
    const skripta = fs.readFileSync(path.join(root, '..', 'skripta', 'scripts', 'installer-win.nsh'), 'utf8');
    const block = s => s.slice(s.indexOf('; The app may still be running'));
    assert.ok(block(nsh).length > 1000);
    assert.strictEqual(block(nsh), block(skripta));
    assert.ok(!/Software\\Classes\\\.xml" ""/.test(nsh), 'never writes the default of .xml');
    assert.match(nsh, /!insertmacro XMLPrikazType "xml" "XML Document"/);
    for (const line of nsh.split('\n').filter(l => /nsExec::Exec/.test(l) && !/^\s*;/.test(l))) assert.match(line, /nsExec::Exec `/, 'nsExec quoted as one parameter: ' + line.trim());
    const facts = require('../../dokumenti-ui/scripts/win-installer-check').appFacts('xmlviewer');
    assert.deepStrictEqual({ exe: facts.exe, prog: facts.progIdPrefix, reg: facts.registeredName, types: facts.fileTypes, dataDir: facts.dataDir },
      { exe: 'XML Prikaz.exe', prog: 'XMLPrikaz', reg: 'XMLPrikaz', types: [{ ext: 'xml', name: 'XML Document' }], dataDir: 'XML Prikaz' });
    const cfg = require('../scripts/installer-win').config({ root, pkg: require('../package.json'), outDir: tmp });
    assert.strictEqual(cfg.nsis.perMachine, false);
    assert.strictEqual(cfg.nsis.artifactName, 'XMLPrikaz-1.0.2-win-x64-setup.${ext}', 'download names without a space');
    assert.ok(!cfg.fileAssociations);
  });

  await test('Microsoft Store copy: the shared updater is off (no Check for updates in the Help menu or Help tab), no AppUserModelId; store:win wired', () => {
    const core = require('../src/main/generated/update-core');
    assert.strictEqual(core.isStoreCopy({ platform: 'win32', windowsStore: true }), true);
    for (const p of [{ platform: 'win32' }, { platform: 'win32', windowsStore: false }, { platform: 'darwin', windowsStore: true }]) assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
    const main = read('src/main/main.js');
    assert.match(main, /require\('\.\/generated\/update-main'\)/, 'the shared updater (update-main.js decides on isStoreCopy)');
    assert.match(main, /update: updater\.menuItem\(\)/, 'the menu item comes from the updater (null in a Store copy)');
    assert.match(main, /if \(process\.platform === 'win32' && !require\('\.\/generated\/update-core'\)\.isStoreCopy\(\)\) app\.setAppUserModelId/);
    assert.match(read('src/main/preload.js'), /updatesInApp: ipcRenderer\.sendSync\('update:in-app'\)/);
    assert.match(read('src/renderer/src/app.js'), /helpClusters\(\{ updatesInApp: api\.updatesInApp !== false \}\)/);
    // what a Store copy then shows: Help menu and Help tab without Check for updates
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, open() {}, close() {} };
    const help = menuTemplate({ platform: 'win32', t: k => k, actions, report: { id: 'reportProblem', label: 'r' }, update: null }).find(m => m.id === 'help');
    assert.deepStrictEqual(help.submenu.filter(i => i.id).map(i => i.id), ['about', 'reportProblem']);
    const tab = require('../src/renderer/src/help-card').helpClusters({ updatesInApp: false }).flat().map(i => i.command);
    assert.ok(!tab.includes('checkUpdates') && tab.includes('about') && tab.includes('report'));
    // the shared updater itself, as a Store copy: no menu item, 'update:in-app' false (update-main.js)
    const um = fs.readFileSync(path.join(root, 'src', 'main', 'generated', 'update-main.js'), 'utf8');
    assert.match(um, /const store = core\.isStoreCopy\(opts\.proc \|\| process\);/);
    assert.match(um, /ipcMain\.on\('update:in-app', e => \{ e\.returnValue = !store; \}\);/);
    // npm run store:win: build.js --win --store through the shared store-win.js; file types from installer-win.nsh
    assert.strictEqual(require('../package.json').scripts['store:win'], 'node scripts/build.js --win --store');
    const sw = require('../../dokumenti-ui/scripts/store-win');
    assert.deepStrictEqual(sw.fileTypesFromNsh(path.join(root, 'scripts', 'installer-win.nsh'), 'XML Prikaz'), [{ ext: 'xml', name: 'XML Document' }]);
    const pre = sw.preflight({ root, pkg: require('../package.json'), env: { DOKUMENTI_STORE_IDENTITY_FILE: path.join(tmp, 'none.json'), DOKUMENTI_STORE_IDENTITY_NAME: 'Test.XMLPrikaz', DOKUMENTI_STORE_PUBLISHER: 'CN=TEST', DOKUMENTI_STORE_PUBLISHER_DISPLAY_NAME: 'Test', DOKUMENTI_STORE_DISPLAY_NAME: 'XML Prikaz – Reserved' } });
    const c = sw.config({ root, pkg: require('../package.json'), outDir: '/o', buildResources: '/b', id: pre.id, fileTypes: pre.fileTypes });
    assert.deepStrictEqual([pre.version, c.appx.applicationId, c.appx.displayName, c.appx.artifactName], ['1.0.2.0', 'XMLPrikaz', 'XML Prikaz – Reserved', 'XMLPrikaz-1.0.2-win-x64-store.${ext}']);
  });

  await test('Mac App Store copy (process.mas): the shared updater is off, About names the Mac App Store, no single-instance lock; store:mac wired', () => {
    const core = require('../src/main/generated/update-core');
    const mas = { platform: 'darwin', mas: true };
    assert.strictEqual(core.isStoreCopy(mas), true);
    assert.strictEqual(core.storeKind(mas), 'mac');
    for (const p of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }, { platform: 'win32', mas: true }]) assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
    // the macOS app menu then has no "Check for Updates…" (updater.menuItem() is null), the Help tab none either
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, open() {}, close() {} };
    const appMenu = menuTemplate({ platform: 'darwin', t: k => k, actions, report: { id: 'reportProblem', label: 'r' }, update: null })[0];
    assert.deepStrictEqual(appMenu.submenu.filter(i => i.id).map(i => i.id), ['about', 'settings']);
    const withUpdate = menuTemplate({ platform: 'darwin', t: k => k, actions, update: { id: 'checkForUpdates', label: 'u' } })[0];
    assert.deepStrictEqual(withUpdate.submenu.filter(i => i.id).map(i => i.id), ['about', 'checkForUpdates', 'settings'], 'the direct-download app keeps it');
    const tab = require('../src/renderer/src/help-card').helpClusters({ updatesInApp: false }).flat().map(i => i.command);
    assert.ok(!tab.includes('checkUpdates'));
    // About: each store names only itself (never the Microsoft Store in a Mac copy)
    const Module = require('module');
    const load = Module._load;
    Module._load = function (r, ...a) { return r === 'electron' ? { app: {}, BrowserWindow: function () {}, ipcMain: { handle() {} } } : load.call(this, r, ...a); };
    let about;
    try { about = require('../src/main/generated/about-main'); } finally { Module._load = load; }
    assert.strictEqual(about.installSource('en', mas), 'Installed from the Mac App Store');
    assert.strictEqual(about.installSource('bs', mas), 'Instalirano iz trgovine Mac App Store');
    assert.strictEqual(about.installSource('en', { platform: 'win32', windowsStore: true }), 'Installed from the Microsoft Store');
    assert.strictEqual(about.installSource('en', { platform: 'darwin' }), null);
    // single-instance lock: everywhere but a MAS copy
    const platform = require('../src/main/platform');
    assert.strictEqual(platform.useSingleInstanceLock({ mas: true }), false);
    assert.strictEqual(platform.useSingleInstanceLock({ mas: undefined }), true);
    assert.strictEqual(platform.useSingleInstanceLock(), true);
    const main = read('src/main/main.js');
    assert.match(main, /const MAS = process\.mas === true;/);
    assert.match(main, /if \(!SMOKE && platform\.useSingleInstanceLock\(\{ mas: MAS \}\)\) \{/);
    assert.match(main, /securityScopedBookmarks: MAS,/);
    assert.match(main, /bookmarks\.withAccess\(settings\.load\(\)\.bookmarks, file, \(\) => openFile\.readXml\(file\), bm => app\.startAccessingSecurityScopedResource\(bm\)\)/);
    // the page never sees the bookmarks, and cannot set them
    assert.match(main, /ipcMain\.handle\('settings:get', \(\) => forPage\(settings\.load\(\)\)\);/);
    assert.match(main, /const \{ bookmarks: _b, \.\.\.rest \} = patch \|\| \{\};/);
    // npm run store:mac (+ the sandbox test) through the shared store-mac.js
    const scripts = require('../package.json').scripts;
    assert.strictEqual(scripts['store:mac'], 'node scripts/build.js --mas');
    assert.strictEqual(scripts['store:mac:sandbox-test'], 'node scripts/build.js --mas --sandbox-test');
    assert.match(read('scripts/build.js'), /storeMac\(\)\.run\(\{ appName: NAME, fileBase: FILE_BASE, root, pkg, packageApp \}\)/);
  });

  await test('Mac App Store: security-scoped bookmarks for Open Recent (pure parts)', () => {
    const b = require('../src/main/bookmarks');
    const bm = Buffer.from('bookmark-bytes-for-a').toString('base64');
    const bm2 = Buffer.from('bookmark-bytes-for-b!').toString('base64');
    assert.ok(b.isBookmark(bm) && !b.isBookmark('') && !b.isBookmark('not base64!') && !b.isBookmark(null) && !b.isBookmark('A'.repeat(b.MAX_LEN + 4)));
    // only entries for paths on Open Recent, only well-formed ones
    assert.deepStrictEqual(b.sanitize({ '/x/a.xml': bm, '/x/gone.xml': bm, '/x/b.xml': 'nope!' }, ['/x/a.xml', '/x/b.xml']), { '/x/a.xml': bm });
    for (const bad of [null, [], 'x', 3]) assert.deepStrictEqual(b.sanitize(bad, ['/x/a.xml']), {});
    // remember: the dialog's '' (a failed bookmark) never replaces a good one; pruned to the list
    assert.deepStrictEqual(b.remember({}, '/x/a.xml', bm, ['/x/a.xml']), { '/x/a.xml': bm });
    assert.deepStrictEqual(b.remember({ '/x/a.xml': bm }, '/x/a.xml', '', ['/x/a.xml']), { '/x/a.xml': bm });
    assert.deepStrictEqual(b.remember({ '/x/a.xml': bm }, '/x/b.xml', bm2, ['/x/b.xml']), { '/x/b.xml': bm2 });
    assert.deepStrictEqual(b.forget({ '/x/a.xml': bm, '/x/b.xml': bm2 }, '/x/a.xml'), { '/x/b.xml': bm2 });
    // withAccess: start(bookmark) before the read, stop() after it, also when the read throws; no bookmark: plain read
    const calls = [];
    const start = m => { calls.push('start:' + m); return () => calls.push('stop'); };
    assert.strictEqual(b.withAccess({ '/x/a.xml': bm }, '/x/a.xml', () => { calls.push('read'); return 7; }, start), 7);
    assert.deepStrictEqual(calls, ['start:' + bm, 'read', 'stop']);
    calls.length = 0;
    assert.throws(() => b.withAccess({ '/x/a.xml': bm }, '/x/a.xml', () => { calls.push('read'); throw new Error('EPERM'); }, start), /EPERM/);
    assert.deepStrictEqual(calls, ['start:' + bm, 'read', 'stop']);
    calls.length = 0;
    assert.strictEqual(b.withAccess({}, '/x/a.xml', () => 'plain', start), 'plain');
    assert.strictEqual(b.withAccess({ '/x/a.xml': bm }, '/x/a.xml', () => 'no start', null), 'no start');
    assert.strictEqual(b.withAccess({ '/x/a.xml': bm }, '/x/a.xml', () => 'stale', () => { throw new Error('stale'); }), 'stale', 'a stale bookmark still tries the read');
    assert.deepStrictEqual(calls, []);
    // settings.json: bookmarks follow Open Recent (clearing or forgetting a file drops its bookmark)
    const schema = require('../src/main/settings-schema');
    const d = { ...schema.BASE, language: 'en' };
    const s = schema.sanitize({ recent: ['/x/a.xml', '/x/b.xml'], bookmarks: { '/x/a.xml': bm, '/x/b.xml': bm2 } }, d);
    assert.deepStrictEqual(s.bookmarks, { '/x/a.xml': bm, '/x/b.xml': bm2 });
    assert.deepStrictEqual(schema.sanitize({ ...s, recent: ['/x/b.xml'] }, d).bookmarks, { '/x/b.xml': bm2 });
    assert.deepStrictEqual(schema.sanitize({ ...s, recent: [] }, d).bookmarks, {});
  });

  await test('Mac App Store build: entitlements (app: sandbox, user-selected, bookmarks, network client; helpers: sandbox + inherit), inputs, profile checks', () => {
    const plist = require('plist');
    const sm = require('../../dokumenti-ui/scripts/store-mac');
    const app = plist.parse(read('build/entitlements.mas.plist'));
    assert.deepStrictEqual(Object.keys(app).sort(), ['com.apple.security.app-sandbox', 'com.apple.security.files.bookmarks.app-scope',
      'com.apple.security.files.user-selected.read-write', 'com.apple.security.network.client']);
    assert.ok(Object.values(app).every(v => v === true));
    assert.deepStrictEqual(plist.parse(read('build/entitlements.mas.inherit.plist')), { 'com.apple.security.app-sandbox': true, 'com.apple.security.inherit': true });
    // the store build adds the application group and the two identifier keys; a sandbox test without a profile only the group
    const ids = { teamId: 'TEAM123456', bundleId: 'app.omnitask.XMLPrikaz' };
    const full = sm.appEntitlements(app, { ...ids, restricted: true });
    assert.deepStrictEqual(full['com.apple.security.application-groups'], ['TEAM123456.app.omnitask.XMLPrikaz']);
    assert.strictEqual(full['com.apple.application-identifier'], 'TEAM123456.app.omnitask.XMLPrikaz');
    assert.strictEqual(full['com.apple.developer.team-identifier'], 'TEAM123456');
    const test = sm.appEntitlements(app, { ...ids, restricted: false });
    assert.ok(!('com.apple.application-identifier' in test) && !('com.apple.developer.team-identifier' in test) && test['com.apple.security.application-groups']);
    assert.throws(() => sm.appEntitlements({ 'com.apple.security.network.client': true }, { ...ids, restricted: true }), /app-sandbox/);
    assert.throws(() => sm.appEntitlements({ ...app, 'com.apple.security.cs.allow-jit': true }, { ...ids, restricted: true }), /do not belong/);
    assert.deepStrictEqual(sm.infoPlist({ teamId: 'TEAM123456' }), { ElectronTeamID: 'TEAM123456', ITSAppUsesNonExemptEncryption: false });
    assert.strictEqual(sm.pkgName('XMLPrikaz', '1.0.0', 'universal'), 'XMLPrikaz-1.0.0-mas.pkg');
    assert.strictEqual(sm.pkgName('XMLPrikaz', '1.0.0', 'arm64'), 'XMLPrikaz-1.0.0-mas-arm64.pkg');
    // files only their owner can read are refused by App Store Connect (90255): the build finds them
    if (WIN) skippedOnWindows('owner-only files by mode 0600 (POSIX permission bits; the Mac App Store build runs on macOS only)');
    else {
      const fsx = require('fs'), osx = require('os'), px = require('path');
      const d = fsx.mkdtempSync(px.join(osx.tmpdir(), 'mas-perm-'));
      fsx.mkdirSync(px.join(d, 'Contents'));
      fsx.writeFileSync(px.join(d, 'Contents', 'ok'), 'x'); fsx.chmodSync(px.join(d, 'Contents', 'ok'), 0o644);
      fsx.writeFileSync(px.join(d, 'Contents', 'embedded.provisionprofile'), 'x'); fsx.chmodSync(px.join(d, 'Contents', 'embedded.provisionprofile'), 0o600);
      assert.deepStrictEqual(sm.ownerOnlyFiles(d).map(f => px.relative(d, f)), [px.join('Contents', 'embedded.provisionprofile')]);
      fsx.rmSync(d, { recursive: true, force: true });
    }
    // modes and inputs
    assert.deepStrictEqual(sm.options({ argv: ['--mas'], env: {} }), { mode: 'store', arch: 'universal', dryRun: false, teamId: '22FX9VSZ3M', profile: null, appIdentity: '', installerIdentity: '' });
    assert.strictEqual(sm.options({ argv: ['--mas', '--profile', '/p/x.provisionprofile'], env: { DOKUMENTI_MAS_PROFILE: '/env.provisionprofile' } }).profile, '/p/x.provisionprofile');
    assert.strictEqual(sm.options({ argv: ['--mas'], env: { DOKUMENTI_MAS_PROFILE: '/env.provisionprofile' } }).profile, '/env.provisionprofile');
    const st = sm.options({ argv: ['--mas', '--sandbox-test'], env: { DOKUMENTI_MAS_PROFILE: '/store.provisionprofile', DOKUMENTI_MAS_DEV_PROFILE: '/dev.provisionprofile' } });
    assert.deepStrictEqual([st.mode, st.arch, st.profile, st.installerIdentity], ['sandbox-test', 'arm64', '/dev.provisionprofile', null]);
    assert.strictEqual(sm.options({ argv: ['--mas', '--arm64'], env: {} }).arch, 'arm64');
    // identities: exactly one per role and team, or the one named
    const H = c => c.repeat(40);
    const out = `  1) ${H('A')} "Developer ID Application: Org (TEAM123456)"\n  2) ${H('B')} "Apple Distribution: Org (TEAM123456)"\n` +
      `  3) ${H('C')} "Apple Development: Someone (PERSON1234)"\n  4) ${H('D')} "3rd Party Mac Developer Installer: Org (TEAM123456)"\n` +
      `  5) ${H('E')} "Apple Distribution: Other (OTHER12345)"\n  2) ${H('B')} "Apple Distribution: Org (TEAM123456)"\n     5 valid identities found`;
    assert.strictEqual(sm.parseIdentities(out).length, 5);
    assert.strictEqual(sm.pickIdentity(out, 'app', 'TEAM123456').identity.hash, H('B'));
    assert.strictEqual(sm.pickIdentity(out, 'installer', 'TEAM123456').identity.hash, H('D'));
    assert.strictEqual(sm.pickIdentity(out, 'dev', 'TEAM123456').identity.hash, H('C'));
    assert.match(sm.pickIdentity(out.replace(/.*Installer.*\n/, ''), 'installer', 'TEAM123456').problem, /no Mac App Store installer signing identity/);
    assert.match(sm.pickIdentity(out, 'app', 'TEAM123456', H('A')).problem, /not a valid/);
    assert.strictEqual(sm.pickIdentity(out, 'app', 'TEAM123456', 'Apple Distribution: Org (TEAM123456)').identity.hash, H('B'));
    // provisioning profiles: macOS, this app id and team, not expired, the right kind (and this Mac for development)
    const now = new Date('2026-12-17T00:00:00Z');
    const profile = (extra = {}) => sm.profileInfo({ Name: 'XML Prikaz MAS', UUID: 'u', Platform: ['OSX'], TeamIdentifier: ['TEAM123456'],
      ExpirationDate: new Date('2027-12-01T00:00:00Z'), Entitlements: { 'com.apple.application-identifier': 'TEAM123456.app.omnitask.XMLPrikaz' }, ...extra });
    const want = { ...ids, kind: 'app-store', now };
    assert.deepStrictEqual(sm.profileProblems(profile(), want), []);
    assert.strictEqual(profile().kind, 'app-store');
    assert.match(sm.profileProblems(profile({ Platform: ['iOS'] }), want).join(), /not a macOS profile/);
    assert.match(sm.profileProblems(profile({ ExpirationDate: new Date('2026-01-01T00:00:00Z') }), want).join(), /expired on 2026-01-01/);
    assert.match(sm.profileProblems(profile({ Entitlements: { 'com.apple.application-identifier': 'TEAM123456.other' } }), want).join(), /not TEAM123456\.app\.omnitask\.XMLPrikaz/);
    assert.match(sm.profileProblems(profile({ ProvisionedDevices: ['MAC-1'] }), want).join(), /development profile, not a Mac App Store distribution/);
    assert.match(sm.profileProblems(profile({ ProvisionsAllDevices: true }), want).join(), /developer-id/);
    const dev = profile({ ProvisionedDevices: ['MAC-1'] });
    assert.deepStrictEqual(sm.profileProblems(dev, { ...want, kind: 'development', deviceId: 'MAC-1' }), []);
    assert.match(sm.profileProblems(dev, { ...want, kind: 'development', deviceId: 'MAC-2' }).join(), /does not list this Mac/);
  });

  await test('notices: what ships is the app\'s own code, Electron and the Lucide-based icons; no exceptions needed', async () => {
    const b = await require('../scripts/bundle').analyse();
    const n = require('../scripts/notices').build({ bundle: b });
    assert.ok(!n.warnings.length, n.warnings.join('; '));
    const names = n.entries.map(e => e.name);
    assert.ok(names.some(x => /electron/i.test(x)) && names.some(x => /lucide/i.test(x)), names.join(', '));
    assert.ok(names.length <= 3, 'only Electron (+ Chromium) and Lucide: ' + names.join(', '));
    const inputs = Object.keys(b.metafile.inputs);
    assert.ok(inputs.every(f => !f.includes('node_modules')), 'no package in the renderer bundle: ' + inputs.filter(f => f.includes('node_modules')).join(', '));
  });

  const symbolicate = require(path.join(UI, 'scripts', 'symbolicate.js'));

  await test('symbolicate: base64 VLQ decoder and lookup on a hand-made source map (names, two sources, negative deltas)', () => {
    assert.deepStrictEqual(symbolicate.decodeVlq('AAgBC'), [0, 0, 16, 1]);
    assert.deepStrictEqual(symbolicate.decodeVlq('D'), [-1]);
    assert.deepStrictEqual(symbolicate.decodeVlq('2HwB'), [123, 24]);
    assert.throws(() => symbolicate.decodeVlq('g'), /truncated/);
    // line 1: col 0 -> a.js 1:1, col 5 -> a.js 1:6 "foo"; line 2: col 0 -> b.js 2:6, col 3 -> b.js 2:5; line 3: nothing
    const map = symbolicate.parseMap({ version: 3, sources: ['../src/a.js', '../../shared/b.js'], names: ['foo'], mappings: 'AAAA,KAAKA;ACCA,GAAD;' });
    assert.deepStrictEqual(symbolicate.originalPosition(map, 1, 1), { source: '../src/a.js', line: 1, column: 1, name: null });
    assert.deepStrictEqual(symbolicate.originalPosition(map, 1, 8), { source: '../src/a.js', line: 1, column: 6, name: 'foo' });
    assert.deepStrictEqual(symbolicate.originalPosition(map, 2, 1), { source: '../../shared/b.js', line: 2, column: 6, name: null });
    assert.deepStrictEqual(symbolicate.originalPosition(map, 2, 4), { source: '../../shared/b.js', line: 2, column: 5, name: null });
    assert.strictEqual(symbolicate.originalPosition(map, 3, 1), null);
    assert.strictEqual(symbolicate.appRelative('../../shared/b.js'), 'src/shared/b.js');
    const r = symbolicate.symbolicateStack('TypeError: x\n    at f (src/renderer/build/app.js:1:8)\n    at other.js:1:1\n    at node:internal/x:1:1',
      rel => (rel === 'app.js.map' ? map : null));
    assert.strictEqual(r.mapped, 1);
    assert.match(r.text, /at f \(src\/renderer\/build\/app\.js:1:8\)\n {6}-> src\/renderer\/src\/a\.js:1:6 \(foo\)\n {4}at other\.js:1:1\n/);
  });

  await test('symbolicate: a position in the minified bundle (app esbuild options + maps) maps back to its source line', async () => {
    const b = require('../scripts/bundle');
    const outdir = path.join(tmp, 'maps-build');
    await require('esbuild').build(b.options({ ...b.MAPS, outdir, logLevel: 'error' }));
    const js = fs.readFileSync(path.join(outdir, 'app.js'), 'utf8');
    assert.ok(!js.includes('sourceMappingURL'), 'external maps: no sourceMappingURL comment in the shipped JS');
    const raw = JSON.parse(fs.readFileSync(path.join(outdir, 'app.js.map'), 'utf8'));
    assert.ok(!raw.sourcesContent, 'no sourcesContent');
    // the one 'file:open-recent' literal, inside fileCommand()
    const srcLines = read('src/renderer/src/app.js').split('\n');
    const at = srcLines.map((l, i) => (l.includes("'file:open-recent'") ? i + 1 : 0)).filter(Boolean);
    assert.strictEqual(at.length, 1, 'one file:open-recent in app.js');
    assert.match(srcLines.slice(0, at[0]).reverse().find(l => /^function /.test(l)), /^function fileCommand\(/);
    const outLines = js.split('\n');
    const hits = outLines.flatMap((l, i) => [...l.matchAll(/"file:open-recent"/g)].map(m => ({ line: i + 1, column: m.index + 1 })));
    assert.strictEqual(hits.length, 1, 'one file:open-recent in the bundle');
    const map = symbolicate.parseMap(raw);
    const pos = symbolicate.originalPosition(map, hits[0].line, hits[0].column);
    assert.ok(pos, 'mapped');
    assert.strictEqual(path.resolve(outdir, pos.source), path.join(root, 'src', 'renderer', 'src', 'app.js'));
    assert.strictEqual(pos.line, at[0]);
    const r = symbolicate.symbolicateStack(`Error: x\n    at fileCommand (src/renderer/build/app.js:${hits[0].line}:${hits[0].column})`, symbolicate.dirLoader(outdir));
    assert.strictEqual(r.mapped, 1, r.text);
    assert.match(r.text, new RegExp(`-> \\S*src/renderer/src/app\\.js:${at[0]}:\\d+`));
  });

  await test('built macOS app (when present): Info.plist bundle id, version, .xml as Viewer / Alternate (never the owner), legal files', () => {
    const appDir = path.join(root, 'dist', 'XML Prikaz-darwin-arm64', 'XML Prikaz.app');
    if (!fs.existsSync(appDir)) { console.log('     (no build yet)'); return; }
    const plist = fs.readFileSync(path.join(appDir, 'Contents', 'Info.plist'), 'utf8');
    assert.ok(plist.includes('<string>app.omnitask.XMLPrikaz</string>'));
    assert.match(plist, /<key>CFBundleShortVersionString<\/key>\s*<string>1\.0\.0<\/string>/);
    assert.match(plist, /<key>CFBundleTypeRole<\/key>\s*<string>Viewer<\/string>/);
    assert.match(plist, /<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/);
    assert.ok(plist.includes('<string>public.xml</string>'));
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt']) assert.ok(fs.existsSync(path.join(appDir, 'Contents', 'Resources', f)), f);
    const listing = require('@electron/asar').listPackage(path.join(appDir, 'Contents', 'Resources', 'app.asar')).map(f => f.replace(/\\/g, '/'));
    assert.ok(listing.includes('/src/renderer/build/parse-worker.js') && listing.includes('/src/renderer/build/app.js'));
    assert.ok(!listing.some(f => f.startsWith('/mac-native') || f.startsWith('/samples') || f.startsWith('/test')), 'no sources, samples or tests');
    assert.ok(!listing.some(f => f.endsWith('.map')), 'no source maps in the app (they stay in dist/sourcemaps/)');
  });

  await test('built Windows app (when present): exe, resources, legal files, zip and installer', () => {
    const dir = path.join(root, 'dist', 'XML Prikaz-win32-x64');
    if (!fs.existsSync(dir)) { console.log('     (no Windows build yet)'); return; }
    for (const f of ['XML Prikaz.exe', 'resources/app.asar', 'resources/LICENSE', 'resources/THIRD-PARTY-NOTICES.txt', 'resources/SOURCE.txt', 'resources/build-number.txt']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const exe = fs.readFileSync(path.join(dir, 'XML Prikaz.exe'));
    assert.strictEqual(exe.slice(0, 2).toString(), 'MZ');
    assert.ok(exe.includes(Buffer.from('OMNITASK d.o.o. Sarajevo', 'utf16le')), 'version resource');
    const listing = require('@electron/asar').listPackage(path.join(dir, 'resources', 'app.asar')).map(f => f.replace(/\\/g, '/'));
    assert.ok(listing.includes('/src/main/generated/win-installer.js') && listing.includes('/src/renderer/build/parse-worker.js'));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
