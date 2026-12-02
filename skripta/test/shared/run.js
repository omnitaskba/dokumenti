'use strict';
// Tests for the Skripta shared format library. Plain Node, assert only.
// Prints one line per passed group; exits non-zero on the first failure.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src', 'shared');
const model = require(path.join(SRC, 'model'));
const fountain = require(path.join(SRC, 'fountain'));
const fdx = require(path.join(SRC, 'fdx'));
const layout = require(path.join(SRC, 'layout'));
const { paginate } = require(path.join(SRC, 'paginate'));
const stats = require(path.join(SRC, 'stats'));

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.fountain'), 'utf8');
let failed = false;

function group(name, fn) {
  if (failed) return;
  try {
    fn();
    console.log('ok   shared: ' + name);
  } catch (err) {
    failed = true;
    console.error('FAIL shared: ' + name);
    console.error(err && err.stack ? err.stack : err);
  }
}

const B = (type, text, attrs) => model.createBlock(type, text, attrs);
const txt = model.blockText;
const doc = (blocks) => ({ titlePage: model.createDoc().titlePage, blocks });
const lines = (n, word = 'x') => Array.from({ length: n }, () => word).join('\n');
const act = (n) => B('action', lines(n));
const PRINTING = (b) => !model.NON_PRINTING.has(b.type);

function checkInvariants(pag, paper) {
  const L = layout.linesPerPage(paper || 'letter');
  pag.pages.forEach((p, i) => {
    assert.strictEqual(p.number, i + 1);
    assert.ok(p.lines.length <= L, 'page ' + p.number + ' has ' + p.lines.length + ' lines > ' + L);
    if (p.lines.length) assert.notStrictEqual(p.lines[0].type, 'blank', 'blank line at top of page ' + p.number);
    const lastLine = p.lines[p.lines.length - 1];
    if (lastLine && i < pag.pages.length - 1) {
      assert.ok(!['scene', 'shot', 'parenthetical'].includes(lastLine.type), 'page ' + p.number + ' ends with ' + lastLine.type);
      assert.ok(!(lastLine.type === 'character' && !lastLine.generated), 'page ' + p.number + ' ends with a character cue');
    }
  });
}

// ---------------------------------------------------------------- model
group('model', () => {
  assert.strictEqual(model.TYPES.length, 12);
  const d = model.createDoc();
  assert.deepStrictEqual(d, { titlePage: { title: '', credit: '', author: '', source: '', version: '', draftDate: '', contact: '', extra: [] }, blocks: [] });
  const b = B('scene', 'INT. HOUSE - DAY', { sceneNumber: '12A' });
  assert.deepStrictEqual(b, { type: 'scene', runs: [{ text: 'INT. HOUSE - DAY' }], sceneNumber: '12A' });
  assert.deepStrictEqual(B('page_break'), { type: 'page_break', runs: [] });
  const n = model.normalizeDoc({ blocks: [{ type: 'action', runs: [{ text: 'a', bold: true }, { text: '' }, { text: 'b', bold: true, italic: false }, { text: 'c' }], dual: true }, { type: 'weird', runs: [] }] });
  assert.deepStrictEqual(n.blocks, [{ type: 'action', runs: [{ text: 'ab', bold: true }, { text: 'c' }] }, { type: 'action', runs: [] }]);
  assert.strictEqual(txt(n.blocks[0]), 'abc');
  assert.strictEqual(B('section', 'x').level, 1);
});

// ---------------------------------------------------------------- fountain parse
let parsed;
group('fountain: parse sample (every element)', () => {
  parsed = fountain.parse(SAMPLE);
  const tp = parsed.titlePage;
  assert.strictEqual(tp.title, '_THE LIGHTHOUSE LEDGER_\nA Coastal Comedy');
  assert.strictEqual(tp.credit, 'Written by');
  assert.strictEqual(tp.author, 'Mara Velkovic');
  assert.strictEqual(tp.source, 'Based on an idea by Tomo Ristic');
  assert.strictEqual(tp.draftDate, '1 December 2026');
  assert.strictEqual(tp.contact, 'Mara Velkovic\nmara@example.com\n+385 1 555 0101');
  assert.deepStrictEqual(tp.extra, [['Revision', 'Blue']]);

  const bl = parsed.blocks;
  const summary = bl.map((b) => b.type + ':' + txt(b));
  const expected = [
    'section:Act One', 'section:The Arrival', 'synopsis:Ivo arrives on the island and meets the keeper.',
    'action:FADE IN:', 'scene:EXT. HARBOUR - DAWN', null, null, 'note:Check the ferry timetable for 1987.',
    'character:IVO', 'parenthetical:(to himself)', 'dialogue:Three hours on a boat for this.',
    'character:KEEPER ANKA (O.S.)', "dialogue:You're late.", null,
    'character:IVO', 'dialogue:The ferry was late. I was on time.\n\nI was on time for all of it.',
    'character:ANKA', 'dialogue:Then the ferry owes me an apology.', 'transition:CUT TO:',
    'scene:int. lighthouse - kitchen - continuous', null, 'action:BANG. A shutter slams.',
    'character:McGREGOR', 'dialogue:Did someone say apology?',
    'scene:FLASHBACK - THE STORM', 'action:Rain hammers the glass.',
    'action:The ledger in close up: every page the same date.',
    'character:ANKA', 'dialogue:Count the ships.', 'character:IVO', 'dialogue:Count the what?',
    'character:ANKA', 'parenthetical:(patiently)', 'dialogue:The ships. Write them down.',
    'lyrics:Oh the light goes round and round,\nand the ships go up and down.',
    'transition:DISSOLVE TO:', "scene:I/E. ANKA'S TRUCK - NIGHT", 'action:Ivo drives. Anka sleeps.',
    'page_break:', 'scene:EXT. CLIFF PATH - LATER', 'action:Ivo walks alone, reading the ledger.',
    'character:IVO (V.O.)', 'dialogue:Day one. No ships. Plenty of gulls.', 'action:FADE OUT.'
  ];
  assert.strictEqual(bl.length, expected.length, summary.join('\n'));
  expected.forEach((e, i) => { if (e !== null) assert.strictEqual(summary[i], e, 'block ' + i); });
  assert.strictEqual(bl[5].type, 'action');
  assert.ok(!summary.join('\n').includes('OLD SCENE'), 'boneyard dropped');
  // sections / scene numbers / flags
  assert.strictEqual(bl[0].level, 1);
  assert.strictEqual(bl[1].level, 2);
  assert.strictEqual(bl[4].sceneNumber, '1');
  assert.strictEqual(bl[19].sceneNumber, '1A');
  assert.strictEqual(bl[24].sceneNumber, undefined);
  assert.strictEqual(bl[26].centered, true);
  assert.strictEqual(bl[29].dual, true);
  assert.strictEqual(bl[27].dual, undefined);
  // emphasis + escapes
  assert.deepStrictEqual(bl[6].runs, [
    { text: 'The wheel ' }, { text: 'squeaks', italic: true }, { text: '. A ' }, { text: 'very', bold: true },
    { text: ' loud squeak. ' }, { text: 'Unbearably', bold: true, italic: true }, { text: ' loud. The sign reads ' },
    { text: 'NO PARKING', underline: true }, { text: ' and the price is 5*3 euros.' }
  ]);
  // inline nesting
  assert.deepStrictEqual(fountain.parseInline('_**a** b_'), [{ text: 'a', bold: true, underline: true }, { text: ' b', underline: true }]);
  assert.deepStrictEqual(fountain.parseInline('2 * 3 and \\_x\\_'), [{ text: '2 * 3 and _x_' }]);
});

group('fountain: detection edge cases', () => {
  const d = fountain.parse([
    'Lowercase line', 'BOB', '', 'EXT. ROAD', 'Not a heading because no blank before.', '',
    'SMASH CUT TO:', '', 'HE SHOUTS LOUDLY', '', '.INSIDE THE BOX', '', '>FORCED TRANSITION', '',
    '@bob', 'Hi.', '', 'JANE', '(beat)', 'Hello.', '(smiles)', 'Bye.', '', '[[a note', 'over two lines]]', '',
    '====', '', 'Text with [[inline note]] stays.'
  ].join('\n'));
  const s = d.blocks.map((b) => b.type + ':' + txt(b));
  assert.deepStrictEqual(s, [
    'action:Lowercase line\nBOB', 'scene:EXT. ROAD', 'action:Not a heading because no blank before.',
    'transition:SMASH CUT TO:', 'action:HE SHOUTS LOUDLY', 'scene:INSIDE THE BOX', 'transition:FORCED TRANSITION',
    'character:bob', 'dialogue:Hi.', 'character:JANE', 'parenthetical:(beat)', 'dialogue:Hello.',
    'parenthetical:(smiles)', 'dialogue:Bye.', 'note:a note\nover two lines', 'page_break:',
    'action:Text with [[inline note]] stays.'
  ]);
  // no title page when the first block is not key: value with a known key
  assert.strictEqual(fountain.parse('FADE IN:\n\nINT. A - DAY\n').titlePage.title, '');
  assert.strictEqual(fountain.parse('FADE IN:\n\nINT. A - DAY\n').blocks[0].type, 'action');
});

// ---------------------------------------------------------------- fountain round trip
group('fountain: round trip stability', () => {
  const s1 = fountain.serialize(parsed);
  const d2 = fountain.parse(s1);
  assert.deepStrictEqual(d2, parsed);
  assert.strictEqual(fountain.serialize(d2), s1);
  // synthetic doc with text that needs forcing
  const tricky = doc([
    B('action', 'INT. is not a heading here'), B('action', 'BOB'), B('action', '#hashtag and *stars* and _under_'),
    B('action', '> arrow'), B('action', 'CUT TO:'), B('scene', 'Flashback to the farm', { sceneNumber: '7B' }),
    B('character', 'Bob (cont\'d)'), B('dialogue', 'Hey.'), B('character', 'LONELY'),
    B('transition', 'Later'), B('transition', 'CUT TO:'), B('action', '=== not a break'), B('action', 'centered', { centered: true }),
    B('lyrics', 'la la'), B('character', 'ANN'), B('parenthetical', 'quietly'), B('dialogue', 'Line one\n\nline three'),
    B('character', 'INT. NAME'), B('dialogue', 'odd'), B('action', '.dot start'), B('action', '[[not a note]]'),
    { type: 'action', runs: [{ text: 'BOLD', bold: true }, { text: ' then ' }, { text: 'it', italic: true }, { text: 'b', bold: true }] }
  ]);
  const out = fountain.parse(fountain.serialize(tricky));
  const want = model.normalizeDoc(tricky);
  want.blocks[15] = B('parenthetical', '(quietly)'); // parentheses are added on export
  assert.deepStrictEqual(out.blocks, want.blocks);
  const again = fountain.serialize(out);
  assert.deepStrictEqual(fountain.parse(again), out);
});

// ---------------------------------------------------------------- fdx
group('fdx: round trip of printing blocks and title page', () => {
  const d = doc([
    B('scene', 'INT. CAFE & BAR <NIGHT>', { sceneNumber: '3A' }), B('action', 'Quotes "here" & \'there\'.'),
    { type: 'action', runs: [{ text: 'Mixed ' }, { text: 'bold', bold: true }, { text: 'italic', italic: true }, { text: 'all', bold: true, italic: true, underline: true }] },
    B('section', 'not exported'), B('character', 'MIA'), B('parenthetical', '(quiet)'), B('dialogue', 'Hi.'),
    B('character', 'LEO', { dual: true }), B('dialogue', 'Hey.'), B('lyrics', 'Sing.'),
    B('transition', 'CUT TO:'), B('page_break'), B('shot', 'CLOSE ON THE CUP'), B('action', 'The end', { centered: true }),
    B('note', 'skip me'), B('page_break')
  ]);
  d.titlePage = { title: 'THE CUP', credit: 'Written by', author: 'Ana Horvat', source: 'Based on a true story', version: '2.1', draftDate: 'Draft 2', contact: 'ana@example.com\n555 0100', extra: [['Copyright', '2026']] };
  const xml = fdx.serialize(d);
  assert.ok(/<FinalDraft DocumentType="Script" Template="No" Version="5">/.test(xml));
  assert.ok(/<ElementSettings Type="Scene Heading">/.test(xml) && /<TitlePage>/.test(xml));
  assert.ok(/<DualDialogue>/.test(xml));
  const back = fdx.parse(xml);
  const want = model.normalizeDoc(d);
  assert.deepStrictEqual(back.blocks, want.blocks.filter(PRINTING));
  assert.deepStrictEqual(back.titlePage, want.titlePage);
  // fountain sample through fdx: types survive (multi-line blocks become several paragraphs)
  const viaFdx = fdx.parse(fdx.serialize(parsed));
  assert.ok(viaFdx.blocks.filter((b) => b.type === 'scene').length === 5);
  assert.ok(viaFdx.blocks.some((b) => b.dual));
});

group('fdx: parse Final Draft style snippet', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<!DOCTYPE FinalDraft>
<FinalDraft DocumentType="Script" Template="No" Version="4">
  <Content>
    <Paragraph Number="12" Type="Scene Heading">
      <SceneProperties Length="1" Page="1" Title=""/>
      <Text>EXT. PIER - NIGHT</Text>
    </Paragraph>
    <Paragraph Type="Action">
      <Text>Waves. A </Text><Text Style="Bold+Underline">flare</Text><Text> goes up &amp; dies &#8212; </Text><Text Style="Italic"><![CDATA[fast <ok>]]></Text>
    </Paragraph>
    <Paragraph>
      <DualDialogue>
        <Paragraph Type="Character"><Text>NINA</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Look!</Text></Paragraph>
        <Paragraph Type="Character"><Text>OTTO</Text></Paragraph>
        <Paragraph Type="Parenthetical"><Text>(squinting)</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Where?</Text></Paragraph>
      </DualDialogue>
    </Paragraph>
    <Paragraph Type="Cast List"><Text>NINA, OTTO</Text></Paragraph>
    <Paragraph Type="Transition" StartsNewPage="Yes"><Text>CUT TO:</Text></Paragraph>
    <Paragraph Type="General" Alignment="Center"><Text>THE END</Text></Paragraph>
    <Paragraph Type="Shot"/>
  </Content>
  <TitlePage>
    <Content>
      <Paragraph Alignment="Center"><Text>PIER NINE</Text></Paragraph>
      <Paragraph Alignment="Center"><Text></Text></Paragraph>
      <Paragraph Alignment="Center"><Text>Written by</Text></Paragraph>
      <Paragraph Alignment="Center"><Text>Ivana Kos</Text></Paragraph>
      <Paragraph Alignment="Left"><Text>ivana@example.com</Text></Paragraph>
    </Content>
  </TitlePage>
</FinalDraft>`;
  const d = fdx.parse(xml);
  assert.deepStrictEqual(d.blocks, [
    { type: 'scene', runs: [{ text: 'EXT. PIER - NIGHT' }], sceneNumber: '12' },
    { type: 'action', runs: [{ text: 'Waves. A ' }, { text: 'flare', bold: true, underline: true }, { text: ' goes up & dies — ' }, { text: 'fast <ok>', italic: true }] },
    { type: 'character', runs: [{ text: 'NINA' }] },
    { type: 'dialogue', runs: [{ text: 'Look!' }] },
    { type: 'character', runs: [{ text: 'OTTO' }], dual: true },
    { type: 'parenthetical', runs: [{ text: '(squinting)' }] },
    { type: 'dialogue', runs: [{ text: 'Where?' }] },
    { type: 'action', runs: [{ text: 'NINA, OTTO' }] },
    { type: 'page_break', runs: [] },
    { type: 'transition', runs: [{ text: 'CUT TO:' }] },
    { type: 'action', runs: [{ text: 'THE END' }], centered: true },
    { type: 'shot', runs: [] }
  ]);
  assert.strictEqual(d.titlePage.title, 'PIER NINE');
  assert.strictEqual(d.titlePage.credit, 'Written by');
  assert.strictEqual(d.titlePage.author, 'Ivana Kos');
  assert.strictEqual(d.titlePage.contact, 'ivana@example.com');
});

group('fdx: title page fields stay separate', () => {
  // (a) Skripta's own FDX: every combination of credit/author/source, wording that defeats keyword guesses
  const words = { credit: ['Lorem ipsum', 'Written by', 'by\nand for'], author: ['Ana Horvat', 'by the river\nMarko Kos', 'Based on nothing'], source: ['Based on a novel', 'Napisao Mujo', 'x'] };
  let n = 0;
  for (let mask = 0; mask < 16; mask++) {
    for (let w = 0; w < 3; w++) {
      const tp = { title: mask & 8 ? 'THE CUP\nPART TWO' : '', credit: mask & 1 ? words.credit[w] : '', author: mask & 2 ? words.author[w] : '', source: mask & 4 ? words.source[w] : '', version: w === 1 ? '3' : '', draftDate: w ? 'June 2026' : '', contact: w === 2 ? 'ana@example.com\n555 0100' : '', extra: w === 1 ? [['Copyright', '2026']] : [] };
      if (!tp.title && !tp.credit && !tp.author && !tp.source) continue;
      const d = doc([B('action', 'x')]);
      d.titlePage = tp;
      assert.deepStrictEqual(fdx.parse(fdx.serialize(d)).titlePage, model.normalizeDoc(d).titlePage, JSON.stringify(tp));
      n++;
    }
  }
  assert.ok(n > 40);
  // (b) Final Draft style page: centred title, blank, credit, blank, author; lower-left contact; lower-right date
  const P = (align, text) => '<Paragraph Alignment="' + align + '"><Text>' + text + '</Text></Paragraph>';
  const page = (body) => '<?xml version="1.0"?><FinalDraft DocumentType="Script" Version="5"><Content><Paragraph Type="Action"><Text>x</Text></Paragraph></Content><TitlePage><Content>' + body.join('') + '</Content></TitlePage></FinalDraft>';
  const blank = (k, align = 'Center') => Array(k).fill(P(align, ''));
  let tp = fdx.parse(page([...blank(14), P('Center', 'HARBOUR LIGHTS'), P('Center', ''), P('Center', 'Written by'), P('Center', ''), P('Center', 'Lejla Begić'), ...blank(20, 'Left'),
    P('Left', 'Agent Name'), P('Left', 'agent@example.com'), P('Right', 'Revised 12/2/2026')])).titlePage;
  assert.deepStrictEqual(tp, { title: 'HARBOUR LIGHTS', credit: 'Written by', author: 'Lejla Begić', source: '', version: '', draftDate: 'Revised 12/2/2026', contact: 'Agent Name\nagent@example.com', extra: [] });
  // unusual credit wording is still a credit when an author block follows it
  tp = fdx.parse(page([P('Center', 'T'), P('Center', ''), P('Center', 'Priča i scenarij'), P('Center', ''), P('Center', 'A. B.'), P('Center', ''), P('Center', ''), P('Center', 'Based on the play')])).titlePage;
  assert.deepStrictEqual([tp.credit, tp.author, tp.source], ['Priča i scenarij', 'A. B.', 'Based on the play']);
  // credit and author on adjacent lines
  tp = fdx.parse(page([P('Center', 'T'), P('Center', ''), P('Center', 'Written by'), P('Center', 'Jane Doe'), P('Center', 'John Roe')])).titlePage;
  assert.deepStrictEqual([tp.credit, tp.author], ['Written by', 'Jane Doe\nJohn Roe']);
  // author alone
  tp = fdx.parse(page([P('Center', 'T'), P('Center', ''), P('Center', 'Jane Doe')])).titlePage;
  assert.deepStrictEqual([tp.credit, tp.author], ['', 'Jane Doe']);
  // (c) Fountain -> FDX -> Fountain keeps the title page keys and values
  const src = 'Title: THE CUP\nCredit: Story and screenplay\nAuthor: Ana Horvat\n    Marko Kos\nSource: Based on a true story\nVersion: 2\nDraft date: 1 June 2026\nContact:\n    ana@example.com\n    555 0100\nCopyright: 2026\n\nINT. CAFE - DAY\n\nHi.\n';
  const keys = (text) => text.split('\n\n')[0].split('\n').filter((l) => !/^\s/.test(l)).map((l) => l.split(':')[0]);
  const back = fountain.serialize(fdx.parse(fdx.serialize(fountain.parse(src))));
  assert.deepStrictEqual(keys(back), keys(src));
  assert.deepStrictEqual(fountain.parse(back).titlePage, fountain.parse(src).titlePage);
});

group('fdx: Author: and Authors: in one Fountain title page come back as one multi-line Author: (intended, pinned)', () => {
  const src = 'Title: T\nAuthor: Ana Horvat\nAuthors: Marko Kos\nRevision: blue\n\nINT. A - DAY\n';
  const back = fountain.serialize(fdx.parse(fdx.serialize(fountain.parse(src))));
  assert.strictEqual(back.split('\n\n')[0], 'Title: T\nAuthor:\n    Ana Horvat\n    Marko Kos\nRevision: blue');
  assert.strictEqual(fountain.parse(back).titlePage.author, 'Ana Horvat\nMarko Kos');
});

group('fdx: checkFile refuses damaged files, accepts real ones (LF, CRLF, BOM, DOCTYPE)', () => {
  const good = fdx.serialize(fountain.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'samples', 'lonely-bot.fountain'), 'utf8')));
  for (const t of [good, good.replace(/\n/g, '\r\n'), '\uFEFF' + good,
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<!DOCTYPE FinalDraft>\n<FinalDraft DocumentType="Script" Template="No" Version="4"><Content><Paragraph Type="Action"><Text>a &amp; b &#8212; <![CDATA[<x>]]></Text></Paragraph></Content></FinalDraft>\n',
    '<FinalDraft><Content/></FinalDraft>']) assert.deepStrictEqual(fdx.checkFile(t), { ok: true }, t.slice(0, 60));
  const bad = {
    truncated: '<?xml version="1.0"?>\n<FinalDraft DocumentType="Script" Version="5"><Content><Paragraph Type="Action"><Text>Half',
    binary: '\u0000\u0001\u0002PK\u0003\u0004\uFFFD\uFFFD',
    html: '<html><body>x</body></html>',
    empty: '',
    blank: '  \n',
    'no content': '<FinalDraft DocumentType="Script"><TitlePage/></FinalDraft>',
    'two roots': '<FinalDraft><Content/></FinalDraft><FinalDraft/>',
    mismatched: '<FinalDraft><Content></FinalDraft></Content>',
    'broken entity': '<FinalDraft><Content><Paragraph><Text>a & b</Text></Paragraph></Content></FinalDraft>',
    'cut in a tag': '<FinalDraft><Content><Paragraph Type="Act',
    'trailing text': '<FinalDraft><Content/></FinalDraft> junk',
  };
  for (const [name, t] of Object.entries(bad)) { const r = fdx.checkFile(t); assert.strictEqual(r.ok, false, name); assert.strictEqual(r.kind, 'unreadable', name); }
  assert.strictEqual(fdx.checkFile(good.replace('DocumentType="Script"', 'DocumentType="Template"')).kind, 'unsupported');
  // the tolerant parser alone would have opened these (why the check is needed)
  assert.strictEqual(fdx.parse(bad.truncated).blocks.length, 1);
  assert.strictEqual(fdx.parse(bad.html).blocks.length, 0);
});

group('fountain: frame keeps outer blank lines on save', () => {
  const save = (src, edit) => { const d = fountain.parse(src); if (edit) edit(d); return fountain.applyFrame(fountain.serialize(d), fountain.frame(src)); };
  const cases = [
    'Title: A\nAuthor: B\n\n\nINT. ROOM - DAY\n\nHi.\n', // double blank line after the title page
    'Title: A\n\n\n\n\nINT. ROOM - DAY\n',
    '\n\n  \nTitle: A\n\nINT. ROOM - DAY\n', // blank lines before the first key
    'Title: A\n\nINT. ROOM - DAY\n\nHi.', // no final newline
    'Title: A\n\nINT. ROOM - DAY\n\nHi.\n\n\n', // trailing blank lines
    'Title: A\n\t\n   \nINT. ROOM - DAY\n\nHi.\n \t\n', // tabs/spaces on blank lines
    '\nINT. ROOM - DAY\n\nHi.\n\n', // no title page
    'INT. ROOM - DAY\n\nHi.' // no title page, no final newline
  ];
  for (const src of cases) assert.strictEqual(save(src), src, JSON.stringify(src));
  // an edit keeps the frame; a title page added to a file without one gets the default single blank line
  assert.strictEqual(save(cases[0], (d) => { d.blocks[1].runs = [{ text: 'Bye.' }]; }), 'Title: A\nAuthor: B\n\n\nINT. ROOM - DAY\n\nBye.\n');
  assert.strictEqual(save(cases[7], (d) => { d.titlePage.title = 'New'; }), 'Title: New\n\nINT. ROOM - DAY\n\nHi.');
  // title page removed: the old gap is not applied to the body
  assert.strictEqual(save(cases[1], (d) => { d.titlePage.title = ''; }), 'INT. ROOM - DAY\n');
  // empty file, and new documents (no frame) stay as serialize writes them
  assert.strictEqual(fountain.frame(''), null);
  assert.strictEqual(fountain.applyFrame('INT. A - DAY\n', null), 'INT. A - DAY\n');
  // blank lines between body elements are normalised to one (documented)
  assert.strictEqual(save('INT. ROOM - DAY\n\n\n\nHi.\n'), 'INT. ROOM - DAY\n\nHi.\n');
});

// ---------------------------------------------------------------- layout
group('layout', () => {
  assert.strictEqual(layout.linesPerPage('letter'), 55);
  assert.strictEqual(layout.linesPerPage('a4'), 59);
  assert.strictEqual(layout.CHARS_PER_INCH, 10);
  assert.strictEqual(layout.LINES_PER_INCH, 6);
  const E = layout.ELEMENTS;
  assert.deepStrictEqual([E.scene.col, E.scene.width, E.character.col, E.character.width, E.parenthetical.col, E.parenthetical.width, E.dialogue.col, E.dialogue.width],
    [15, 60, 37, 38, 31, 25, 25, 35]);
  assert.deepStrictEqual([E.scene.spaceBefore, E.action.spaceBefore, E.character.spaceBefore, E.parenthetical.spaceBefore, E.dialogue.spaceBefore, E.transition.spaceBefore, E.shot.spaceBefore], [2, 1, 1, 0, 0, 1, 1]);
  assert.strictEqual(layout.lineCol(E.transition, 7), 68); // ends at col 75 = 7.5in
  assert.strictEqual(layout.lineCol(E.centered, 10), 40);
  const D = layout.DUAL;
  assert.ok(D.left.dialogue.col + D.left.dialogue.width <= D.right.dialogue.col);
  assert.ok(D.right.dialogue.col + D.right.dialogue.width <= 75);
});

// ---------------------------------------------------------------- paginate
group('paginate: basics, wrapping, scene numbers', () => {
  const p = paginate(parsed, { sceneNumbers: true });
  checkInvariants(p);
  assert.strictEqual(p.pageCount, 3); // page 1 full (speech split with MORE), page 2, forced page break
  assert.strictEqual(p.blockPage[0], 1); // section -> page of next printing block
  assert.strictEqual(p.blockPage[34], 2);
  assert.strictEqual(p.blockPage[38], 3); // page_break -> page of the next printing block
  assert.strictEqual(p.blockPage[39], 3);
  const sceneLines = p.pages.flatMap((pg) => pg.lines).filter((l) => l.type === 'scene');
  assert.deepStrictEqual(sceneLines.map((l) => l.sceneNumber), ['1', '1A', '3', '4', '5']);
  const off = paginate(parsed);
  assert.ok(off.pages[0].lines.every((l) => l.sceneNumber === undefined));
  // wrapping keeps formatting and breaks long words
  const w = paginate(doc([
    { type: 'action', runs: [{ text: 'aaaa '.repeat(10) }, { text: 'bold words that wrap over the edge', bold: true }] },
    B('action', 'z'.repeat(130))
  ]));
  const ls = w.pages[0].lines;
  assert.strictEqual(ls[0].runs.map((r) => r.text).join(''), 'aaaa '.repeat(10) + 'bold words');
  assert.deepStrictEqual(ls[1].runs, [{ text: 'that wrap over the edge', bold: true }]);
  assert.deepStrictEqual(ls.slice(3).map((l) => l.runs[0].text.length), [60, 60, 10]);
  ls.forEach((l) => assert.ok(l.runs.reduce((n, r) => n + r.text.length, 0) <= 60));
  // columns
  const c = paginate(doc([B('character', 'BOB'), B('parenthetical', '(beat)'), B('dialogue', 'Hi.'), B('transition', 'CUT TO:'), B('action', 'mid', { centered: true })])).pages[0].lines;
  assert.deepStrictEqual(c.map((l) => l.col), [37, 31, 25, 0, 68, 0, 15 + Math.floor(57 / 2)]);
  assert.strictEqual(c[3].type, 'blank');
  assert.strictEqual(c[3].blockIndex, -1);
  // empty doc
  assert.deepStrictEqual(paginate(doc([])), { pages: [{ number: 1, lines: [] }], blockPage: [], pageCount: 1, paper: 'letter', linesPerPage: 55 });
});

group('paginate: no blank lines at the top of a page, line counts', () => {
  const p = paginate(doc([act(55), B('scene', 'INT. A - DAY'), act(3)]));
  checkInvariants(p);
  assert.strictEqual(p.pages[1].lines[0].type, 'scene');
  const a4 = paginate(doc([act(70)]), { paper: 'a4' });
  checkInvariants(a4, 'a4');
  assert.strictEqual(a4.pages[0].lines.length, 59);
});

group('paginate: scene heading / shot never last on a page', () => {
  let p = paginate(doc([act(52), B('scene', 'INT. A - DAY'), act(3)]));
  checkInvariants(p);
  assert.strictEqual(p.blockPage[1], 2);
  assert.strictEqual(p.pages[0].lines.length, 52);
  // heading fits with exactly 2 lines of a splittable action following
  p = paginate(doc([act(49), B('scene', 'INT. A - DAY'), act(4)]));
  checkInvariants(p);
  assert.strictEqual(p.blockPage[1], 1);
  assert.strictEqual(p.pages[0].lines.filter((l) => l.blockIndex === 2).length, 2);
  // one line too few: heading moves
  p = paginate(doc([act(50), B('scene', 'INT. A - DAY'), act(4)]));
  assert.strictEqual(p.blockPage[1], 2);
  // shot followed by a 3-line action (cannot split) moves
  p = paginate(doc([act(50), B('shot', 'ANGLE ON THE DOOR'), act(3)]));
  checkInvariants(p);
  assert.strictEqual(p.blockPage[1], 2);
  assert.strictEqual(p.pages[1].lines[0].type, 'shot');
});

group('paginate: character cue stays with its dialogue', () => {
  const p = paginate(doc([act(53), B('character', 'BOB'), B('dialogue', 'Hello.')]));
  checkInvariants(p);
  assert.strictEqual(p.pages[0].lines.length, 53);
  assert.strictEqual(p.pages[1].lines[0].type, 'character');
  assert.strictEqual(p.pages[1].lines[1].type, 'dialogue');
});

group("paginate: dialogue split at sentence end with (MORE) / (CONT'D)", () => {
  const dl = [];
  for (let k = 1; k <= 20; k++) dl.push('line ' + k + (k === 5 || k === 9 ? ' ends.' : ' goes on and'));
  const p = paginate(doc([act(40), B('character', 'BOB (V.O.)'), B('dialogue', dl.join('\n')), act(1)]));
  checkInvariants(p);
  const p1 = p.pages[0].lines;
  const p2 = p.pages[1].lines;
  const d1 = p1.filter((l) => l.blockIndex === 2);
  assert.strictEqual(d1.length, 9); // largest sentence end that fits (room for 12)
  assert.deepStrictEqual(p1[p1.length - 1], { blockIndex: -1, type: 'character', runs: [{ text: '(MORE)' }], col: 37, generated: 'more' });
  assert.strictEqual(p2[0].generated, 'contd');
  assert.strictEqual(p2[0].runs[0].text, "BOB (V.O.) (CONT'D)");
  assert.strictEqual(p2[0].col, 37);
  assert.strictEqual(p2.filter((l) => l.blockIndex === 2).length, 11);
  assert.strictEqual(p.blockPage[2], 1);
  // no sentence end available: still split with >= 2 lines each side
  const q = paginate(doc([act(49), B('character', 'BOB'), B('dialogue', lines(6, 'word and'))]));
  checkInvariants(q);
  const before = q.pages[0].lines.filter((l) => l.blockIndex === 2).length;
  assert.ok(before >= 2 && 6 - before >= 2, 'split ' + before);
  assert.strictEqual(before, 3); // largest valid split that fits
  // too little room for 2 + 2: whole speech moves
  const r = paginate(doc([act(51), B('character', 'BOB'), B('dialogue', lines(6, 'word.'))]));
  assert.strictEqual(r.blockPage[1], 2);
  // a speech longer than a page spans several pages
  const long = paginate(doc([B('character', 'BOB'), B('dialogue', lines(130, 'Talk.'))]));
  checkInvariants(long);
  assert.strictEqual(long.pageCount, 3);
  assert.strictEqual(long.pages.flatMap((pg) => pg.lines).filter((l) => l.blockIndex === 1).length, 130);
});

group('paginate: parenthetical never last on a page', () => {
  const p = paginate(doc([act(50), B('character', 'BOB'), B('parenthetical', '(beat)'), B('dialogue', lines(5, 'word'))]));
  checkInvariants(p);
  assert.strictEqual(p.blockPage[2], 2);
  // split between a speech and a following parenthetical: MORE after dialogue, CONT'D then parenthetical
  const q = paginate(doc([act(45), B('character', 'BOB'), B('dialogue', lines(4, 'Yes.')), B('parenthetical', '(beat)'), B('dialogue', lines(4, 'and more'))]));
  checkInvariants(q);
  const last = q.pages[0].lines[q.pages[0].lines.length - 1];
  assert.strictEqual(last.generated, 'more');
  assert.strictEqual(q.pages[0].lines[q.pages[0].lines.length - 2].type, 'dialogue');
  assert.strictEqual(q.pages[1].lines[1].type, 'parenthetical');
});

group('paginate: action split keeps 2 lines on each side', () => {
  let p = paginate(doc([act(50), act(10)]));
  checkInvariants(p);
  assert.strictEqual(p.pages[0].lines.filter((l) => l.blockIndex === 1).length, 4);
  assert.strictEqual(p.pages[1].lines.filter((l) => l.blockIndex === 1).length, 6);
  p = paginate(doc([act(50), act(5)]));
  assert.strictEqual(p.pages[0].lines.filter((l) => l.blockIndex === 1).length, 3);
  assert.strictEqual(p.pages[1].lines.length, 2);
  p = paginate(doc([act(53), act(10)]));
  assert.strictEqual(p.blockPage[1], 2);
  assert.strictEqual(p.pages[1].lines.length, 10);
  p = paginate(doc([act(52), act(3)]));
  assert.strictEqual(p.blockPage[1], 2); // a 3-line action cannot split 2/2
});

group('paginate: transition keeps the last 2 lines of the preceding action', () => {
  const p = paginate(doc([act(50), act(4), B('transition', 'CUT TO:')]));
  checkInvariants(p);
  assert.strictEqual(p.pages[0].lines.filter((l) => l.blockIndex === 1).length, 2);
  assert.deepStrictEqual(p.pages[1].lines.map((l) => l.type), ['action', 'action', 'blank', 'transition']);
  // short previous action moves whole
  const q = paginate(doc([act(51), act(3), B('transition', 'CUT TO:')]));
  checkInvariants(q);
  assert.strictEqual(q.blockPage[1], 2);
  assert.deepStrictEqual(q.pages[1].lines.map((l) => l.type), ['action', 'action', 'action', 'blank', 'transition']);
});

group('paginate: page_break forces a new page', () => {
  const p = paginate(doc([act(3), B('page_break'), act(3), B('page_break'), B('page_break'), B('note', 'n'), act(1)]));
  checkInvariants(p);
  assert.strictEqual(p.pageCount, 3);
  assert.deepStrictEqual(p.blockPage, [1, 2, 2, 3, 3, 3, 3]);
  assert.strictEqual(p.pages[1].lines[0].type, 'action');
});

group('paginate: dual dialogue side by side and kept together', () => {
  const dd = [B('character', 'ANN'), B('dialogue', 'Left side speech that wraps across a few lines in the narrow column.'), B('character', 'BEN', { dual: true }), B('parenthetical', '(at once)'), B('dialogue', 'Right.')];
  let p = paginate(doc(dd));
  checkInvariants(p);
  const rows = p.pages[0].lines;
  assert.ok(rows.every((r) => r.dualSide === 'left'));
  assert.strictEqual(rows[0].type, 'character');
  assert.strictEqual(rows[0].col, layout.DUAL.left.character.col);
  assert.strictEqual(rows[0].right.type, 'character');
  assert.strictEqual(rows[0].right.dualSide, 'right');
  assert.strictEqual(rows[0].right.col, layout.DUAL.right.character.col);
  assert.strictEqual(rows[1].right.type, 'parenthetical');
  assert.strictEqual(rows.length, Math.max(1 + 3, 3));
  assert.ok(rows[rows.length - 1].right === undefined || rows.length === 3);
  assert.deepStrictEqual(p.blockPage, [1, 1, 1, 1, 1]);
  // kept together: does not fit at the bottom of a page -> whole group moves
  p = paginate(doc([act(51)].concat(dd)));
  checkInvariants(p);
  assert.strictEqual(p.blockPage[1], 2);
  assert.strictEqual(p.blockPage[3], 2);
  // taller than a page: sequential fallback
  const big = [B('character', 'ANN'), B('dialogue', lines(70, 'Words.')), B('character', 'BEN', { dual: true }), B('dialogue', 'Short.')];
  p = paginate(doc(big));
  checkInvariants(p);
  const all = p.pages.flatMap((pg) => pg.lines);
  assert.ok(all.every((l) => l.dualSide === undefined));
  assert.strictEqual(all.filter((l) => l.blockIndex === 1).length, 70);
});

group('paginate: 120-page script under 50 ms, invariants hold', () => {
  const blocks = [];
  const words = 'the quick brown fox jumps over a lazy dog while ships pass the harbour light at dawn'.split(' ');
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const sentence = (min, max) => {
    const n = min + rnd(max - min);
    const w = [];
    for (let k = 0; k < n; k++) w.push(words[rnd(words.length)]);
    return w.join(' ') + '.';
  };
  let scene = 0;
  while (blocks.length < 6000) {
    blocks.push(B('scene', 'INT. ROOM ' + (++scene) + ' - DAY'));
    blocks.push(B('action', sentence(8, 40)));
    for (let k = 0; k < 6; k++) {
      blocks.push(B('character', k % 2 ? 'ANN' : 'BEN', k === 3 ? { dual: true } : {}));
      if (rnd(4) === 0) blocks.push(B('parenthetical', '(quietly)'));
      blocks.push(B('dialogue', sentence(3, 30) + ' ' + sentence(3, 20)));
    }
    if (rnd(3) === 0) blocks.push(B('transition', 'CUT TO:'));
    if (rnd(5) === 0) blocks.push(B('shot', 'ANGLE ON THE WINDOW'));
  }
  const d = doc(blocks);
  let pag;
  for (let k = 0; k < 3; k++) pag = paginate(d); // warm up
  let best = Infinity;
  for (let k = 0; k < 7; k++) {
    const t0 = process.hrtime.bigint();
    pag = paginate(d);
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
  }
  checkInvariants(pag);
  assert.ok(pag.pageCount >= 100, 'pages ' + pag.pageCount);
  assert.ok(best < 50, 'paginate took ' + best.toFixed(1) + ' ms for ' + pag.pageCount + ' pages');
  console.log('     (' + blocks.length + ' blocks, ' + pag.pageCount + ' pages, ' + best.toFixed(1) + ' ms)');
  // every printing block placed, in order
  const seen = new Set();
  let lastBi = -1;
  for (const pg of pag.pages) for (const l of pg.lines) {
    for (const x of [l, l.right]) if (x && x.blockIndex >= 0) seen.add(x.blockIndex);
    if (l.blockIndex >= 0 && !l.dualSide) { assert.ok(l.blockIndex >= lastBi); lastBi = l.blockIndex; }
  }
  assert.strictEqual(seen.size, blocks.length);
  for (let i = 1; i < blocks.length; i++) assert.ok(pag.blockPage[i] >= pag.blockPage[i - 1]);
});

// ---------------------------------------------------------------- stats
group('stats', () => {
  const pag = paginate(parsed);
  const sc = stats.scenes(parsed, pag);
  assert.deepStrictEqual(sc.map((s) => [s.blockIndex, s.heading, s.number]), [
    [4, 'EXT. HARBOUR - DAWN', '1'], [19, 'int. lighthouse - kitchen - continuous', '1A'], [24, 'FLASHBACK - THE STORM', '3'],
    [36, "I/E. ANKA'S TRUCK - NIGHT", '4'], [39, 'EXT. CLIFF PATH - LATER', '5']
  ]);
  sc.forEach((s) => assert.ok(s.lengthEighths >= 1 && s.lengthEighths <= 8 * pag.pageCount));
  const withSyn = stats.scenes({ blocks: [B('scene', 'INT. A - DAY'), B('synopsis', 'Setup.'), act(55)] });
  assert.strictEqual(withSyn[0].synopsis, 'Setup.');
  assert.strictEqual(withSyn[0].lengthEighths, 8); // 57 lines on 55-line pages = 8.3 eighths
  const ch = stats.characters(parsed);
  assert.deepStrictEqual(ch.slice(0, 2), [{ name: 'IVO', speeches: 4, words: 33, scenes: 3 }, { name: 'ANKA', speeches: 3, words: 29, scenes: 2 }]);
  assert.deepStrictEqual(ch.map((c) => c.name).sort(), ['ANKA', 'IVO', 'KEEPER ANKA', 'MCGREGOR']);
  const loc = stats.locations(parsed);
  assert.deepStrictEqual(loc.map((l) => l.name).sort(), ["ANKA'S TRUCK", 'CLIFF PATH', 'FLASHBACK', 'HARBOUR', 'LIGHTHOUSE - KITCHEN']);
  assert.deepStrictEqual(loc.find((l) => l.name === 'HARBOUR'), { name: 'HARBOUR', scenes: 1, prefixes: ['EXT.'], times: ['DAWN'] });
  const c = stats.counts(parsed);
  assert.strictEqual(c.scenes, 5);
  assert.strictEqual(c.characters, 4);
  assert.strictEqual(c.blocks, parsed.blocks.length);
  assert.ok(c.words > 150 && c.words < 260, 'words ' + c.words);
  const sg = stats.suggest(doc([B('character', 'ANN'), B('character', 'BEN (O.S.)'), B('character', 'BEN'), B('scene', 'INT. HOUSE - NIGHT'), B('scene', 'EXT. HOUSE - NIGHT'), B('scene', 'EXT. ROAD - DAY'), B('transition', 'SMASH CUT TO:'), B('transition', 'cut to:'), B('transition', 'SMASH CUT TO:')]));
  assert.deepStrictEqual(sg.characters, ['BEN', 'ANN']);
  assert.deepStrictEqual(sg.locations, ['HOUSE', 'ROAD']);
  assert.deepStrictEqual(sg.times.slice(0, 4), ['NIGHT', 'DAY', 'CONTINUOUS', 'LATER']);
  assert.deepStrictEqual(sg.transitions.slice(0, 3), ['SMASH CUT TO:', 'CUT TO:', 'FADE OUT.']);
  assert.strictEqual(new Set(sg.transitions).size, sg.transitions.length);
});

group('textfile: CRLF and BOM read as LF, written back byte for byte; new files LF', () => {
  const textfile = require(path.join(SRC, 'textfile'));
  // the app's sample opens and saves byte for byte (LF); the same script in CRLF / with a BOM must too
  const LF = fs.readFileSync(path.join(__dirname, '..', '..', 'sample.fountain'), 'utf8');
  assert.strictEqual(fountain.serialize(fountain.parse(LF)), LF);
  const crlf = LF.replace(/\n/g, '\r\n');
  for (const [raw, eol, bom] of [[LF, '\n', false], [crlf, '\r\n', false], ['\ufeff' + crlf, '\r\n', true], ['\ufeff' + LF, '\n', true]]) {
    const d = textfile.decode(raw);
    assert.strictEqual(d.eol, eol);
    assert.strictEqual(d.bom, bom);
    assert.ok(!/\r/.test(d.text) && d.text.charCodeAt(0) !== 0xfeff);
    // a CRLF / BOM file parses exactly like the LF one
    assert.deepStrictEqual(fountain.parse(d.text), fountain.parse(LF));
    assert.deepStrictEqual(fountain.parse(raw), fountain.parse(LF));
    // open -> save without edits gives the same bytes
    assert.strictEqual(textfile.encode(fountain.serialize(fountain.parse(d.text)), d), raw);
  }
  const x = fdx.serialize(fountain.parse(SAMPLE));
  const xc = '\ufeff' + x.replace(/\n/g, '\r\n');
  const dx = textfile.decode(xc);
  assert.deepStrictEqual(fdx.parse(dx.text), fdx.parse(x));
  assert.deepStrictEqual(fdx.parse(xc), fdx.parse(x));
  assert.strictEqual(textfile.encode(fdx.serialize(fdx.parse(dx.text)), dx), '\ufeff' + fdx.serialize(fdx.parse(x)).replace(/\n/g, '\r\n'));
  assert.strictEqual(textfile.encode('a\nb\n'), 'a\nb\n');
  assert.deepStrictEqual(textfile.decode('a\rb'), { text: 'a\nb', eol: '\n', bom: false });
});

if (failed) process.exit(1);
