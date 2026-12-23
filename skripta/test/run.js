'use strict';
// npm test: everything that can be checked in plain Node (no Electron). Also runs the format library's own
// tests (test/shared/run.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const i18n = require('../src/i18n');

const root = path.join(__dirname, '..');
const TMP_BASE = process.env.SKRIPTA_TMP || os.tmpdir();
const tmp = fs.mkdtempSync(path.join(TMP_BASE, 'skripta-test-'));
let failed = 0;
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 4).join('\n     '));
  }
}

const read = f => fs.readFileSync(path.join(root, f), 'utf8');
// a check that only means something on macOS / POSIX: said on the test's output, never a silent pass
const WIN = process.platform === 'win32';
const skippedOnWindows = reason => console.log('     skipped on Windows: ' + reason);

(async () => {
  const fountain = require('../src/shared/fountain');
  const fdx = require('../src/shared/fdx');
  const model = require('../src/shared/model');
  const { paginate } = require('../src/shared/paginate');
  const stats = require('../src/shared/stats');
  const { schema } = require('../src/renderer/src/schema');
  const convert = require('../src/renderer/src/convert');
  const flow = require('../src/renderer/src/flow');
  const { EditorState, TextSelection } = require('prosemirror-state');
  const { makeSample, SAMPLE, MARKERS } = require('../scripts/make-sample');
  const samplePath = path.join(root, 'sample.fountain');
  const B = (type, text, attrs) => model.createBlock(type, text, attrs);

  await test('page and scene panel (desk-fit.js): the page is never cut off; the panel floats over it when both do not fit', () => {
    const { deskFit } = require('../src/shared/desk-fit');
    const PANEL = 282; // #navigator: 270 px + its 12 px left margin
    const letter = 8.5, a4 = 8.27;
    // default window (1240): side by side, actual size
    assert.deepStrictEqual(deskFit({ workspace: 1240, panel: PANEL, pageIn: letter }), { overlay: false, fit: 1, scale: 1, shift: 0, inset: 0 });
    // just below the breakpoint the page moves right into the free room: the floating panel covers nothing yet
    assert.strictEqual(deskFit({ workspace: 1129, panel: PANEL, pageIn: letter }).shift, 1129 - 32 - 816);
    assert.strictEqual(deskFit({ workspace: 1000, panel: PANEL, pageIn: letter }).shift, 1000 - 32 - 816);
    assert.strictEqual(deskFit({ workspace: 720, panel: PANEL, pageIn: letter }).shift <= 1, true, 'no room left at 720 px');
    assert.strictEqual(deskFit({ workspace: 720, pageIn: letter }).shift, 0);
    // breakpoint: panel + 816 + 2 × 16 = 1130 (Letter), 1108 (A4); a Windows scrollbar moves it
    assert.strictEqual(deskFit({ workspace: 1130, panel: PANEL, pageIn: letter }).overlay, false);
    assert.strictEqual(deskFit({ workspace: 1129, panel: PANEL, pageIn: letter }).overlay, true);
    assert.strictEqual(deskFit({ workspace: 1129, panel: PANEL, pageIn: letter }).fit, 1, 'the page keeps its size under the floating panel');
    assert.strictEqual(deskFit({ workspace: 1108, panel: PANEL, pageIn: a4 }).overlay, false);
    assert.strictEqual(deskFit({ workspace: 1130, panel: PANEL, scrollbar: 17, pageIn: letter }).overlay, true);
    // minimum window (720): the page fits the whole width, panel open (floating) or closed
    for (const panel of [PANEL, 0]) {
      for (const scrollbar of [0, 17]) {
        const r = deskFit({ workspace: 720, panel, scrollbar, pageIn: letter });
        assert.strictEqual(r.overlay, panel > 0);
        assert.ok(r.fit < 1 && 816 * r.fit + 32 <= 720 - scrollbar && 816 * r.fit + 32 > 720 - scrollbar - 2, JSON.stringify(r));
      }
    }
    // no panel: actual size from 848 px on
    assert.strictEqual(deskFit({ workspace: 848, pageIn: letter }).fit, 1);
    assert.ok(deskFit({ workspace: 847, pageIn: letter }).fit < 1);
    // the chosen zoom multiplies the fit: 100 % is as large as fits, 200 % twice that (scrolls, as asked for)
    const z = deskFit({ workspace: 720, panel: PANEL, pageIn: letter, zoom: 2 });
    assert.strictEqual(z.scale, 2 * z.fit);
    assert.ok(deskFit({ workspace: 100, pageIn: letter }).fit >= 0.25);
    // the Treatment view: with the panel floating, its cards keep clear of the whole panel (they reflow to the room
    // left); beside the panel (>= the breakpoint) or with the panel hidden nothing changes
    for (const w of [720, 1000, 1129]) {
      for (const scrollbar of [0, 17]) assert.strictEqual(deskFit({ workspace: w, panel: PANEL, scrollbar, pageIn: letter }).inset, PANEL, `${w}/${scrollbar}`);
      assert.strictEqual(deskFit({ workspace: w, pageIn: letter }).inset, 0);
      assert.strictEqual(deskFit({ workspace: w, panel: PANEL, pageIn: letter, zoom: 2 }).inset, PANEL, 'in window px, whatever the zoom');
    }
    for (const w of [1130, 1240, 1600]) assert.strictEqual(deskFit({ workspace: w, panel: PANEL, pageIn: letter }).inset, 0);
    assert.strictEqual(deskFit({ workspace: 1000, panel: 282.4, pageIn: letter }).inset, 283, 'rounded up: never a fraction under the panel');
    // wired in the renderer: the sheet and title sheet use the fitted zoom, pagination measures with it, the workspace's
    // size and the panel re-fit it; the floating panel and the clipped desk strips are in style.css
    const app = read('src/renderer/src/app.js');
    const css = read('src/renderer/style.css');
    assert.ok(/zoom: pageScale/.test(app) && /\$\('sheet'\)\.style\.zoom = String\(pageScale\)/.test(app) && /\$\('title-sheet'\)\.style\.zoom = String\(pageScale\)/.test(app));
    assert.ok(/ro\.observe\(\$\('workspace'\)\)/.test(app) && /function setNavigator\(on\) \{[^}]*fitDesk\(\)/.test(app) && /style\.textContent = elementCss\(\);\n\s+fitDesk\(\)/.test(app));
    assert.ok(/#workspace\.nav-overlay #navigator \{ position: absolute;/.test(css) && /#desk \{[^}]*overflow-x: clip;/.test(css) && /var\(--desk-shift, 0px\)/.test(css) && /--desk-shift', r\.shift/.test(app));
    assert.ok(/#treatment-wrap \{ padding-left: var\(--tr-inset, 0px\); \}/.test(css) && /\$\('treatment-wrap'\)\.style\.setProperty\('--tr-inset', \(r\.inset \/ \(ui\.zoom \/ 100\)\) \+ 'px'\)/.test(app));
  });

  await test('format library: its own tests (test/shared/run.js)', () => {
    const r = spawnSync(process.execPath, [path.join(root, 'test', 'shared', 'run.js')], { encoding: 'utf8', cwd: root });
    const tail = (r.stdout + r.stderr).trim().split('\n').slice(-3).join(' | ');
    assert.strictEqual(r.status, 0, 'test/shared/run.js failed: ' + tail);
    console.log('     ' + tail);
  });

  await test('sample.fountain is (re)generated; it has a title page and every element Fountain can hold', () => {
    makeSample(samplePath);
    const d = fountain.parse(fs.readFileSync(samplePath, 'utf8'));
    assert.strictEqual(d.titlePage.title, MARKERS.title);
    const types = new Set(d.blocks.map(b => b.type));
    for (const tp of model.TYPES.filter(x => x !== 'shot' && x !== 'section')) assert.ok(types.has(tp), 'sample lacks ' + tp);
    assert.ok(!types.has('section'), 'no sections in the sample (not a screenplay element)');
    assert.ok(d.blocks.some(b => b.type === 'character' && b.dual), 'dual dialogue');
    assert.ok(d.blocks.some(b => b.type === 'action' && b.centered), 'centred action');
    assert.ok(d.blocks.some(b => b.type === 'scene' && b.sceneNumber), 'forced scene number');
    for (const m of ['bold', 'italic', 'underline']) assert.ok(d.blocks.some(b => b.runs.some(r => r[m])), m);
    const pages = paginate(d, { paper: 'letter' }).pageCount;
    assert.ok(pages >= 4 && pages <= 6, 'sample is ' + pages + ' pages');
  });

  await test('samples/lonely-bot.fountain: parses as intended, saves byte for byte, 4–5 pages, a summary for every scene', () => {
    const text = read('samples/lonely-bot.fountain');
    const d = fountain.parse(text);
    assert.strictEqual(fountain.serialize(d), text);
    const pages = paginate(d, { paper: 'letter' }).pageCount;
    assert.ok(pages >= 4 && pages <= 5, pages + ' pages');
    const tp = d.titlePage;
    assert.deepStrictEqual([tp.title, tp.author, tp.version], ['Out of Office', 'Skripta sample', '1']);
    assert.ok(tp.credit && tp.source && tp.draftDate && tp.contact && !tp.extra.length);
    const sc = stats.scenes(d);
    assert.ok(sc.length >= 6 && sc.length <= 8, sc.length + ' scenes');
    assert.ok(sc.every(s => s.summary), 'every scene has a summary');
    assert.strictEqual(sc.filter(s => s.summary.includes('\n')).length, 1, 'one two-paragraph summary');
    const types = new Set(d.blocks.map(b => b.type));
    for (const t of ['scene', 'synopsis', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'note']) assert.ok(types.has(t), t);
    assert.ok(!types.has('shot') && !types.has('section'));
    assert.strictEqual(d.blocks.filter(b => b.dual).length, 1);
    assert.strictEqual(d.blocks.filter(b => b.centered).length, 1);
    const cues = d.blocks.filter(b => b.type === 'character').map(model.blockText);
    assert.ok(cues.some(c => /\(V\.O\.\)/.test(c)) && cues.some(c => /\(O\.S\.\)/.test(c)));
    const heads = sc.map(s => s.heading);
    assert.ok(heads.some(h => /^INT/.test(h)) && heads.some(h => /^EXT/.test(h)) && heads.some(h => / DAY$/.test(h)) && heads.some(h => / NIGHT$/.test(h)));
    assert.ok(['italic', 'bold', 'underline'].every(m => d.blocks.some(b => b.runs.some(r => r[m]))));
  });

  await test('Fountain: open → save without edits gives the sample back byte for byte (through the editor document too)', () => {
    const d = fountain.parse(SAMPLE);
    assert.strictEqual(fountain.serialize(d), SAMPLE);
    const pm = convert.toPM(d);
    const again = { titlePage: d.titlePage, blocks: convert.fromPM(pm, { dropEmpty: true }) };
    assert.strictEqual(fountain.serialize(again), SAMPLE);
  });

  await test('title page version: Fountain round trip with and without, written before Draft date, never in extra', () => {
    const d = fountain.parse(SAMPLE);
    assert.strictEqual(d.titlePage.version, '2');
    assert.ok(!d.titlePage.extra.some(([k]) => /version/i.test(k)));
    assert.ok(/\nVersion: 2\nDraft date: /.test(fountain.serialize(d)));
    const lower = fountain.parse('Title: X\nversion: Blue revision\n\nINT. A - DAY\n');
    assert.strictEqual(lower.titlePage.version, 'Blue revision');
    const without = 'Title: X\nDraft date: 1. 1. 2026.\n\nINT. A - DAY\n';
    const w = fountain.parse(without);
    assert.strictEqual(w.titlePage.version, '');
    assert.strictEqual(fountain.serialize(w), without, 'no version: byte-identical');
    assert.strictEqual(model.normalizeDoc({}).titlePage.version, '');
    for (const v of ['3', '2.1', 'Blue revision', 'Verzija 4']) {
      const back = fdx.parse(fdx.serialize({ titlePage: { title: 'T', version: v, draftDate: 'D' }, blocks: [] })).titlePage;
      assert.strictEqual(back.version, v, 'FDX ' + v);
      assert.strictEqual(back.draftDate, 'D');
    }
  });

  await test('title page version: a plain number gets the label, anything else prints as typed', () => {
    const { versionText } = require('../src/renderer/src/print');
    const bs = n => i18n.translate('bs', 'tp.versionN', { v: n });
    assert.strictEqual(versionText('3'), 'Version 3');
    assert.strictEqual(versionText('2.1', bs), 'Verzija 2.1');
    assert.strictEqual(versionText('Blue revision'), 'Blue revision');
    assert.strictEqual(versionText('v3'), 'v3');
    assert.strictEqual(versionText('3a'), '3a');
    assert.strictEqual(i18n.translate('en', 'tp.field.version'), 'Version');
    assert.strictEqual(i18n.translate('bs', 'tp.field.version'), 'Verzija');
  });

  // a document with every type, attribute and mark, multi-line text, Bosnian letters
  const every = model.normalizeDoc({
    titlePage: { title: 'T', credit: 'by', author: 'A', source: 'S', version: '3', draftDate: 'D', contact: 'C\nD', extra: [['Revision', 'Blue']] },
    blocks: [
      { type: 'section', runs: [{ text: 'Act One' }], level: 2 },
      { type: 'synopsis', runs: [{ text: 'Short.' }] },
      { type: 'scene', runs: [{ text: 'INT. KUĆA - DAN' }], sceneNumber: '12A' },
      { type: 'action', runs: [{ text: 'Plain ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'all', bold: true, italic: true, underline: true }, { text: '\nsecond line čćžšđ' }] },
      { type: 'action', runs: [{ text: 'THE END' }], centered: true },
      { type: 'shot', runs: [{ text: 'CLOSE ON THE KEY' }] },
      { type: 'character', runs: [{ text: 'AMRA (V.O.)' }] },
      { type: 'parenthetical', runs: [{ text: '(tiho)' }] },
      { type: 'dialogue', runs: [{ text: 'Zdravo.' }] },
      { type: 'character', runs: [{ text: 'DINO' }], dual: true },
      { type: 'dialogue', runs: [{ text: 'Ćao.', italic: true }] },
      { type: 'lyrics', runs: [{ text: 'La la' }] },
      { type: 'note', runs: [{ text: 'fix this' }] },
      { type: 'page_break', runs: [] },
      { type: 'transition', runs: [{ text: 'CUT TO:' }] },
      { type: 'action', runs: [] },
    ],
  });

  await test('editor document ⇄ script: exact round trip (every type, attribute, mark, newline, empty element)', () => {
    const pm = convert.toPM(every);
    assert.strictEqual(pm.childCount, every.blocks.length);
    assert.deepStrictEqual(convert.fromPM(pm), every.blocks);
    const sample = fountain.parse(SAMPLE);
    assert.deepStrictEqual(convert.fromPM(convert.toPM(sample)), sample.blocks);
    // dropEmpty leaves out only the empty text element
    assert.deepStrictEqual(convert.fromPM(pm, { dropEmpty: true }), every.blocks.slice(0, -1));
    // an empty script starts as one empty scene heading
    const empty = convert.toPM(model.createDoc());
    assert.strictEqual(empty.childCount, 1);
    assert.strictEqual(empty.firstChild.type.name, 'scene');
    // the schema is valid for every converted document
    pm.check();
  });

  await test('Final Draft: export → import keeps types, text, marks, dual and scene numbers (FDX limits per the library README)', () => {
    const d = fountain.parse(SAMPLE);
    const xml = fdx.serialize(d);
    assert.ok(/<FinalDraft[^>]*DocumentType="Script"/.test(xml), 'FinalDraft root');
    const back = fdx.parse(xml);
    // FDX keeps scene summaries (synopses right after a heading); other synopses, sections and notes are not written
    const isSummary = (bs, i) => { let k = i; while (k > 0 && bs[k - 1].type === 'synopsis') k--; return k > 0 && bs[k - 1].type === 'scene'; };
    const printing = d.blocks.filter((b, i) => !['section', 'note'].includes(b.type) && (b.type !== 'synopsis' || isSummary(d.blocks, i)));
    const strip = bs => bs.map(b => ({ type: b.type, text: model.blockText(b).replace(/\n/g, ' '), dual: !!b.dual, centered: !!b.centered, sceneNumber: b.sceneNumber || null }));
    const flat = bs => strip(bs.flatMap(b => (b.runs.some(r => r.text.includes('\n')) ? model.blockText(b).split('\n').map(t => ({ ...b, runs: [{ text: t }] })) : [b])));
    assert.deepStrictEqual(flat(back.blocks), flat(printing));
    assert.strictEqual(back.titlePage.title, d.titlePage.title);
    // and the editor document of the imported file round-trips exactly
    assert.deepStrictEqual(convert.fromPM(convert.toPM(back)), model.normalizeDoc(back).blocks);
  });

  await test('scene summaries: get/set on a doc, stats summary, Fountain byte identity with multi-paragraph summaries', () => {
    const S = require('../src/shared/summary');
    const d = fountain.parse(SAMPLE);
    const sc = stats.scenes(d);
    assert.strictEqual(sc.filter(s => s.summary).length, sc.length - 1, 'all but one sample scene have a summary');
    const two = sc.find(s => s.summary.includes('\n'));
    assert.ok(two, 'a two-paragraph summary');
    assert.strictEqual(two.synopsis, two.summary.split('\n')[0]);
    assert.strictEqual(S.getSummary(d, two.blockIndex), two.summary);
    const set = S.setSummary(d, two.blockIndex, 'One.\n\nTwo.\nThree.');
    assert.strictEqual(S.getSummary(set, two.blockIndex), 'One.\nTwo.\nThree.');
    assert.strictEqual(set.blocks.length, d.blocks.length + 1);
    const removed = S.setSummary(d, two.blockIndex, '  ');
    assert.strictEqual(S.getSummary(removed, two.blockIndex), '');
    assert.strictEqual(removed.blocks.length, d.blocks.length - 2);
    assert.strictEqual(fountain.serialize(fountain.parse(fountain.serialize(set))), fountain.serialize(set));
    const text = 'INT. A - DAY\n\n= First.\n\n= Second.\n\nAction.\n';
    assert.strictEqual(fountain.serialize(fountain.parse(text)), text);
    assert.throws(() => S.setSummary(d, 0, 'x'));
  });

  await test('scene summaries: FDX writes them as Final Draft scene properties and reads them back', () => {
    const d = { titlePage: model.createTitlePage(), blocks: [B('scene', 'INT. A - DAY'), B('synopsis', 'First & <one>.'), B('synopsis', 'Second.'), B('action', 'Text.'), B('synopsis', 'Not a summary.'), B('scene', 'EXT. B - NIGHT')] };
    const xml = fdx.serialize(d);
    assert.ok(xml.includes('<SceneProperties Title=""><Summary><Paragraph><Text>First &amp; &lt;one&gt;.</Text></Paragraph><Paragraph><Text>Second.</Text></Paragraph></Summary></SceneProperties>'), xml);
    assert.ok(!xml.includes('Not a summary'));
    const back = fdx.parse(xml);
    assert.deepStrictEqual(back.blocks.map(b => b.type + ':' + model.blockText(b)), ['scene:INT. A - DAY', 'synopsis:First & <one>.', 'synopsis:Second.', 'action:Text.', 'scene:EXT. B - NIGHT']);
  });

  await test('treatment layout: every scene listed, summaries at action width, a heading never alone at the bottom of a page', () => {
    const { layoutTreatment } = require('../src/shared/treatment');
    const r = layoutTreatment(fountain.parse(SAMPLE), { paper: 'letter' });
    const heads = r.pages.flatMap(p => p.lines).filter(l => l.kind === 'heading');
    assert.strictEqual(heads.length, 8);
    assert.ok(heads.every(h => h.bold && h.col === 15 && h.extra && /\d/.test(h.extra.text)));
    assert.ok(!r.pages.some(p => p.lines.some(l => l.kind === 'act')), 'no act titles');
    // many scenes with long summaries: check every page end
    const blocks = [];
    for (let i = 0; i < 60; i++) { blocks.push(B('scene', 'INT. ROOM ' + i + ' - DAY')); blocks.push(B('synopsis', 'Something happens here that takes a few words to tell, and then a few more. '.repeat(1 + (i % 4)))); blocks.push(B('action', 'x')); }
    const big = layoutTreatment({ blocks }, { paper: 'letter' });
    assert.ok(big.pageCount > 3);
    for (const p of big.pages) {
      assert.ok(p.lines.length <= big.linesPerPage);
      const last = p.lines.filter(l => l.kind !== 'blank').pop();
      assert.notStrictEqual(last.kind, 'heading', 'page ' + p.number + ' ends with a heading');
    }
    assert.strictEqual(big.pages.flatMap(p => p.lines).filter(l => l.kind === 'heading').length, 60);
  });

  // ---- hidden summaries in the script view (ProseMirror level)
  const sumDoc = () => convert.toPM({ blocks: [B('action', 'Before.'), B('scene', 'INT. A - DAY'), B('synopsis', 'Sum one.'), B('synopsis', 'Sum two.'), B('action', 'After.'), B('section', 'Act'), B('synopsis', 'Outline note.')] });
  const guarded = (doc, pos) => EditorState.create({ doc, selection: TextSelection.create(doc, pos), plugins: [require('../src/renderer/src/summaries').guardPlugin()] });
  const run1 = (st, cmd) => { let n = st; cmd(st, (tr) => { n = st.applyTransaction(tr).state; }); return n; };
  const list = s => { const o = []; s.doc.forEach(n => o.push(n.type.name + ':' + n.textContent)); return o; };

  await test('hidden summaries: the caret never rests in one (moving forward skips it, backward lands at the heading end)', () => {
    const d = sumDoc(); const st = convert.blockStarts(d);
    let s = guarded(d, st[1] + 13);
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, st[2] + 3)));
    assert.strictEqual(flow.currentBlock(s).node.textContent, 'After.');
    s = guarded(d, st[4] + 1);
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, st[3] + 2)));
    assert.strictEqual(flow.currentBlock(s).node.type.name, 'scene');
    s = guarded(d, st[1] + 1); // a selection extended across it keeps both ends outside
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, st[1] + 1, st[2] + 2)));
    assert.ok(![2, 3].includes(s.doc.resolve(s.selection.head).index(0)));
  });

  await test('hidden summaries: arrow keys step over them (right/down from the heading end, left/up back to it)', () => {
    const S = require('../src/renderer/src/summaries');
    const d = sumDoc(); const st = convert.blockStarts(d);
    let s = guarded(d, st[1] + 13);
    s = run1(s, S.arrow('right'));
    assert.strictEqual(s.selection.head, st[4] + 1);
    s = run1(s, S.arrow('left'));
    assert.strictEqual(s.selection.head, st[1] + 13);
    assert.strictEqual(S.arrow('right')(guarded(d, st[0] + 2), () => {}), false, 'elsewhere the default applies');
  });

  await test('hidden summaries: Enter at the end of a heading puts the new element after the summary; Tab and page break too', () => {
    const d = sumDoc(); const st = convert.blockStarts(d);
    let s = guarded(d, st[1] + 13);
    s = run1(s, flow.enter);
    assert.deepStrictEqual(list(s).slice(1, 5), ['scene:INT. A - DAY', 'synopsis:Sum one.', 'synopsis:Sum two.', 'action:']);
    s = guarded(d, st[1] + 13);
    s = run1(s, flow.insertPageBreak);
    assert.deepStrictEqual(list(s).slice(1, 5), ['scene:INT. A - DAY', 'synopsis:Sum one.', 'synopsis:Sum two.', 'page_break:']);
  });

  await test('hidden summaries: Backspace/Delete never join into them; deleting a heading deletes its summary (one step); converting keeps it visible', () => {
    const S = require('../src/renderer/src/summaries');
    const { joinBackward } = require('prosemirror-commands');
    const d = sumDoc(); const st = convert.blockStarts(d);
    let s = guarded(d, st[4] + 1);
    s = run1(s, S.backspace);
    assert.deepStrictEqual(list(s), list({ doc: d }), 'Backspace at the start of the next element changes nothing');
    assert.strictEqual(flow.currentBlock(s).node.type.name, 'scene');
    s = guarded(d, st[1] + 13);
    assert.ok(S.deleteForward(s, () => {}));
    // an empty heading joined away: its summary goes in the same transaction group
    const d2 = convert.toPM({ blocks: [B('action', 'Before.'), B('scene', ''), B('synopsis', 'Sum.'), B('action', 'After.')] });
    s = guarded(d2, convert.blockStarts(d2)[1] + 1);
    joinBackward(s, (tr) => { s = s.applyTransaction(tr).state; });
    assert.deepStrictEqual(list(s), ['action:Before.', 'action:After.']);
    // converted to action: the summary stays, now a visible synopsis
    s = guarded(d, st[1] + 2);
    s = run1(s, flow.setElement('action'));
    assert.deepStrictEqual(list(s).slice(1, 4), ['action:INT. A - DAY', 'synopsis:Sum one.', 'synopsis:Sum two.']);
  });

  await test('hidden summaries: find and replace-all skip them; other synopses are found; a copied scene carries its summary', () => {
    const { findAll } = require('../src/renderer/src/find');
    const d = sumDoc();
    assert.strictEqual(findAll(d, 'Sum').length, 0);
    assert.strictEqual(findAll(d, 'Outline').length, 0, 'a stray synopsis is hidden too');
    assert.strictEqual(findAll(d, 'Act').length, 0, 'sections are hidden');
    assert.strictEqual(findAll(d, 'Sum', { includeHidden: true }).length, 2);
    const st = convert.blockStarts(d);
    const slice = d.slice(st[1], st[5]);
    const names = []; slice.content.forEach(n => names.push(n.type.name));
    assert.deepStrictEqual(names, ['scene', 'synopsis', 'synopsis', 'action']);
  });

  await test('sections and stray synopses: kept byte for byte, hidden, never reached by the caret, never joined into, carried with their scene', () => {
    const S = require('../src/renderer/src/summaries');
    const { findAll } = require('../src/renderer/src/find');
    const text = read('test/fixtures/sections.fountain');
    const fx = fountain.parse(text);
    assert.deepStrictEqual(fx.blocks.filter(b => b.type === 'section').map(b => b.level), [1, 2, 3, 1]);
    assert.strictEqual(fountain.serialize(fx), text);
    const pm = convert.toPM(fx);
    assert.strictEqual(fountain.serialize({ titlePage: fx.titlePage, blocks: convert.fromPM(pm, { dropEmpty: true }) }), text, 'through the editor document');
    const st = convert.blockStarts(pm);
    // the caret at the very start (a hidden section at the top) moves to the first visible element
    let s = guarded(pm, st[3] + 1);
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1)));
    assert.strictEqual(flow.currentBlock(s).node.type.name, 'scene');
    // arrows step over a hidden run; Backspace at the start of the scene after it changes nothing
    const i6 = fx.blocks.findIndex(b => b.type === 'action' && model.blockText(b) === 'A train pulls in.');
    const iPlat = fx.blocks.findIndex(b => b.type === 'scene' && /PLATFORM/.test(model.blockText(b)));
    s = guarded(pm, st[i6] + 1 + 'A train pulls in.'.length);
    s = run1(s, S.arrow('right'));
    assert.strictEqual(s.selection.head, st[iPlat] + 1);
    const before = list(s);
    s = run1(s, S.backspace);
    assert.deepStrictEqual(list(s), before);
    assert.strictEqual(s.selection.head, st[i6] + 1 + 'A train pulls in.'.length);
    assert.ok(S.deleteForward(s, () => {}), 'Delete before a hidden run does not join');
    // find never sees them
    assert.strictEqual(findAll(pm, 'ACT').length, 0);
    assert.strictEqual(findAll(pm, 'stray').length, 0);
    // a scene's range (heading to next heading) carries the hidden elements inside it
    const slice = pm.slice(st[i6 - 2], st[iPlat]);
    const names = []; slice.content.forEach(n => names.push(n.type.name));
    assert.deepStrictEqual(names, ['scene', 'synopsis', 'action', 'section', 'synopsis']);
  });

  await test('scene numbers: always on; numbering changes no line wrapping or page break', () => {
    const d = fountain.parse(SAMPLE);
    const strip = r => r.pages.map(p => p.lines.map(l => [l.blockIndex, l.type, l.col, (l.runs || []).map(x => x.text).join(''), l.right ? l.right.col : null]));
    const a = paginate(d, { paper: 'letter', sceneNumbers: true }), b = paginate(d, { paper: 'letter' });
    assert.deepStrictEqual(strip(a), strip(b));
    assert.deepStrictEqual(a.blockPage, b.blockPage);
    const nums = a.pages.flatMap(p => p.lines).filter(l => l.sceneNumber).map(l => l.sceneNumber);
    assert.deepStrictEqual(nums, ['1', '2', '7A', '4', '5', '6', '7', '8']);
    const app = read('src/renderer/src/app.js');
    assert.ok(/const SCENE_NUMBERS = true;/.test(app) && !/settings\.sceneNumbers/.test(app));
    // once, in the left margin only (no right-margin number on screen or in print)
    assert.ok(!/numbered::after/.test(app + read('src/renderer/style.css')), 'no right-margin number on screen');
    assert.ok(!/TEXT_RIGHT \+ 1/.test(read('src/renderer/src/print.js')), 'no right-margin number in print');
  });

  await test('treatment view helpers: summary run of each scene on the editor document; replacing it is one step', () => {
    const { sceneSummaries, setSummaryTr } = require('../src/renderer/src/summaries');
    const pm = convert.toPM(fountain.parse(SAMPLE));
    const sums = sceneSummaries(pm);
    assert.strictEqual(sums.length, 8);
    assert.strictEqual(sums.filter(s => s.paragraphs.length).length, 7);
    const st = EditorState.create({ doc: pm });
    const tr = setSummaryTr(st.tr, sums[0].index, 'Nova.\n\nDruga.');
    assert.strictEqual(tr.steps.length, 1);
    assert.deepStrictEqual(sceneSummaries(tr.doc)[0].paragraphs, ['Nova.', 'Druga.']);
  });

  // ------------------------------------------------------------------ AI "Suggest summary" (opt-in)
  await test('AI summary: scene text is the scene up to the next heading as plain text, without its summary, notes or sections', () => {
    const A = require('../src/shared/ai-summary');
    const blocks = [B('action', 'Before any scene.'), B('scene', 'int. kitchen - night'), B('synopsis', 'Hidden summary.'), B('synopsis', 'Second paragraph.'),
      B('action', 'Amra pours tea.'), B('character', 'amra'), B('parenthetical', 'quietly'), B('dialogue', 'Is he coming?'), B('note', 'Check this.'),
      B('section', 'Act Two'), B('synopsis', 'Stray outline.'), B('character', 'MUJO (V.O.)'), B('dialogue', 'No.'), B('page_break'), B('transition', 'cut to:'),
      B('scene', 'EXT. BRIDGE - DAY'), B('action', 'Rain.')];
    const r = A.sceneText(blocks, 1);
    assert.strictEqual(r.heading, 'INT. KITCHEN - NIGHT');
    assert.strictEqual(r.text, 'Amra pours tea.\n\nAMRA\n(quietly)\nIs he coming?\n\nMUJO (V.O.)\nNo.\n\nCUT TO:');
    for (const x of ['Hidden summary', 'Second paragraph', 'Check this', 'Act Two', 'Stray outline', 'Rain', 'Before any scene']) assert.ok(!r.text.includes(x), x);
    assert.deepStrictEqual(A.sceneText(blocks, 15), { heading: 'EXT. BRIDGE - DAY', text: 'Rain.' });
    assert.deepStrictEqual(A.sceneText(blocks, 0), { heading: '', text: '' }, 'not a heading');
    assert.strictEqual(A.sceneText([B('scene', 'X'.repeat(300))], 0).heading.length, 200);
    // the same on the editor document (index for index)
    assert.strictEqual(A.sceneText(convert.fromPM(convert.toPM({ blocks })), 1).text, r.text);
    assert.strictEqual(A.textCheck(' '.repeat(50) + 'x'.repeat(19)), 'empty');
    assert.strictEqual(A.textCheck('x'.repeat(20)), 'ok');
    assert.strictEqual(A.textCheck('x'.repeat(24000)), 'ok');
    assert.strictEqual(A.textCheck('x'.repeat(24001)), 'long');
  });

  await test('AI summary: scriptSample is the script\'s action and dialogue (no headings, names, summaries), 1200 characters cut at a word, none when empty', () => {
    const A = require('../src/shared/ai-summary');
    assert.strictEqual(A.SAMPLE_CHARS, 1200);
    assert.strictEqual(A.MAX_SAMPLE, 1500);
    const blocks = [B('action', '  Before any scene. '), B('scene', 'INT. KUHINJA - NOĆ'), B('synopsis', 'Skriveni tretman.'), B('action', 'Amra sipa čaj.'),
      B('character', 'AMRA'), B('parenthetical', 'tiho'), B('dialogue', 'Dolazi li?'), B('note', 'Provjeri.'), B('section', 'Drugi čin'), B('transition', 'CUT TO:'),
      B('shot', 'CLOSE ON AMRA'), B('lyrics', 'La la.'), B('page_break'), B('scene', 'EXT. MOST - DAN'), B('action', 'Kiša.')];
    assert.strictEqual(A.scriptSample(blocks), 'Before any scene.\nAmra sipa čaj.\nDolazi li?\nKiša.');
    for (const x of ['KUHINJA', 'Skriveni', 'AMRA', 'tiho', 'Provjeri', 'Drugi', 'CUT TO', 'CLOSE', 'La la', 'MOST']) assert.ok(!A.scriptSample(blocks).includes(x), x);
    // the same on the editor document
    assert.strictEqual(A.scriptSample(convert.fromPM(convert.toPM({ blocks }))), A.scriptSample(blocks));
    // none: no action or dialogue at all, or only whitespace
    assert.strictEqual(A.scriptSample([B('scene', 'INT. A - DAY'), B('character', 'AMRA'), B('synopsis', 'Summary.')]), '');
    assert.strictEqual(A.scriptSample([B('action', '   ')]), '');
    assert.strictEqual(A.scriptSample([]), '');
    // 1200 characters (code points), cut after the last whole word
    const word = 'čajnik ';
    const long = A.scriptSample([B('action', word.repeat(400))]);
    assert.ok(Array.from(long).length <= 1200, String(long.length));
    assert.ok(Array.from(long).length > 1190);
    assert.ok(/^(čajnik )*čajnik$/.test(long), 'whole words only');
    assert.strictEqual(A.scriptSample([B('action', 'a'.repeat(1199) + ' bcd')]), 'a'.repeat(1199));
    assert.strictEqual(A.scriptSample([B('action', 'a'.repeat(1200) + ' bcd')]), 'a'.repeat(1200), 'ends exactly at a word');
    assert.strictEqual(A.scriptSample([B('action', 'x'.repeat(2000))]), 'x'.repeat(1200), 'one word longer than the sample: cut hard');
    assert.strictEqual(Array.from(A.scriptSample([B('action', '🎬'.repeat(1300))])).length, 1200, 'code points, never half a surrogate pair');
  });

  await test('AI summary: the answer is untrusted text: control and bidi characters gone, 600 characters, at most 3 paragraphs, plain text', () => {
    const { sanitizeSummary: S, MAX_SUMMARY } = require('../src/shared/ai-summary');
    assert.deepStrictEqual(S('Amra waits.\u0000\u0007 Mujo‮ never​ comes.'), ['Amra waits. Mujo never comes.']);
    assert.deepStrictEqual(S('One\nline\r\nbroken.\n\n\nTwo.\n \nThree.\n\nFour.\n\nFive.'), ['One line broken.', 'Two.', 'Three. Four. Five.']);
    assert.deepStrictEqual(S('<b>bold</b> & "quotes"'), ['<b>bold</b> & "quotes"'], 'kept as literal text (inserted as a text node)');
    const long = S('word '.repeat(400));
    assert.ok(long.join(' ').length <= MAX_SUMMARY && long.join(' ').length > 590);
    assert.ok(S('ž'.repeat(1000))[0].length === 600, 'characters, not bytes');
    for (const v of [null, undefined, 42, {}, '', '  \n\n \u0001 ']) assert.deepStrictEqual(S(v), []);
  });

  await test('AI summary: every answer of the contract maps to what the batch does (go on, wait and retry, stop)', () => {
    const { mapResponse: M, nextStep } = require('../src/shared/ai-summary');
    const ok = M({ status: 200, json: { ok: true, summary: 'Amra waits.\n\nMujo leaves.', remaining: 41, limit: 50 } });
    assert.deepStrictEqual(ok, { kind: 'ok', paragraphs: ['Amra waits.', 'Mujo leaves.'], remaining: 41, limit: 50 });
    const kind = (status, json) => M({ status, json }).kind;
    assert.strictEqual(kind(200, { ok: true, summary: ' \u0000 ' }), 'declined', 'an empty answer is no summary');
    assert.strictEqual(kind(200, { ok: false }), 'unavailable');
    assert.strictEqual(kind(422, { ok: false, error: 'declined' }), 'declined');
    assert.strictEqual(kind(400, { ok: false, error: 'invalid', field: 'scene.text' }), 'invalid');
    assert.strictEqual(kind(413, { ok: false, error: 'too_large' }), 'too_large');
    assert.strictEqual(kind(429, { error: 'rate_limited' }), 'rate_limited');
    assert.deepStrictEqual(M({ status: 429, json: { error: 'quota', limit: 50, remaining: 0, resetAt: '2026-12-14T00:00:00Z' } }), { kind: 'quota', remaining: 0, limit: 50, resetAt: '2026-12-14T00:00:00Z' });
    assert.strictEqual(kind(503, { error: 'budget' }), 'budget');
    assert.strictEqual(kind(503, null), 'unavailable');
    assert.strictEqual(kind(502, { error: 'upstream' }), 'unavailable');
    assert.strictEqual(M({ status: 0, networkError: 'timeout' }).kind, 'unavailable');
    assert.strictEqual(M({ cancelled: true }).kind, 'cancelled');
    assert.deepStrictEqual(M({ status: 200, json: { ok: true, summary: 'x', remaining: -1, limit: 'many' } }).remaining, null);
    assert.deepStrictEqual(['ok', 'declined', 'invalid', 'too_large', 'cancelled', 'rate_limited', 'quota', 'budget', 'unavailable', 'disabled'].map(nextStep),
      ['apply', 'skip', 'skip', 'skip', 'skip', 'retry', 'stop', 'stop', 'stop', 'stop']);
  });

  await test('AI summary queue: at most 2 in flight, in order; rate limit pauses then retries; a stop or Cancel drops the rest', async () => {
    const { createQueue } = require('../src/shared/ai-summary');
    const tick = () => new Promise(r => setImmediate(r));
    const make = (answers, extra = {}) => {
      const log = { asked: [], results: [], maxActive: 0, active: 0, slept: [] };
      const pendingAnswers = [];
      const q = createQueue({
        request: (job) => { log.asked.push(job.id); log.active++; log.maxActive = Math.max(log.maxActive, log.active); return new Promise(r => pendingAnswers.push(() => { log.active--; r(answers(job, log)); })); },
        onResult: (job, a) => log.results.push(job.id + ':' + a.kind + (a.again ? '!' : '')),
        sleep: async (ms) => { log.slept.push(ms); },
        now: () => 0,
        ...extra,
      });
      const answerAll = async () => { for (let i = 0; i < 50 && (pendingAnswers.length || q.state().busy); i++) { while (pendingAnswers.length) pendingAnswers.shift()(); await tick(); } };
      return { q, log, answerAll, pendingAnswers };
    };
    const jobs = n => Array.from({ length: n }, (_, i) => ({ id: 'j' + i }));
    // plain run
    let m = make(() => ({ kind: 'ok' }));
    m.q.add(jobs(5));
    assert.strictEqual(m.log.asked.length, 2, 'two in flight');
    await m.answerAll();
    assert.deepStrictEqual(m.log.results, ['j0:ok', 'j1:ok', 'j2:ok', 'j3:ok', 'j4:ok']);
    assert.strictEqual(m.log.maxActive, 2);
    assert.deepStrictEqual(m.q.state(), { total: 5, done: 5, active: 0, waiting: 0, stopped: null, busy: false, paused: false });
    // declined goes on; rate limited once: pause 20 s and retry (then paced); always: six pauses, then stop
    m = make((job, log) => (job.id === 'j1' ? { kind: 'declined' } : job.id === 'j2' && log.asked.filter(x => x === 'j2').length === 1 ? { kind: 'rate_limited' } : { kind: 'ok' }));
    m.q.add(jobs(4));
    await m.answerAll();
    assert.deepStrictEqual(m.log.results.sort(), ['j0:ok', 'j1:declined', 'j2:ok', 'j3:ok']);
    assert.strictEqual(m.log.slept[0], 20000);
    m = make(job => (job.id === 'j0' ? { kind: 'rate_limited' } : { kind: 'ok' }), { concurrency: 1 });
    m.q.add(jobs(3));
    await m.answerAll();
    assert.deepStrictEqual(m.log.results, ['j0:rate_limited!']);
    assert.strictEqual(m.q.state().stopped, 'rate_limited');
    // quota stops: nothing new starts
    for (const stop of ['quota', 'budget', 'unavailable']) {
      m = make(job => (job.id === 'j0' ? { kind: stop } : { kind: 'ok' }), { concurrency: 1 });
      m.q.add(jobs(4));
      await m.answerAll();
      assert.deepStrictEqual(m.log.results, ['j0:' + stop], stop);
      assert.deepStrictEqual(m.log.asked, ['j0'], stop);
    }
    // Cancel: the answers on their way are discarded, the rest never asked
    m = make(() => ({ kind: 'ok' }));
    m.q.add(jobs(5));
    m.q.cancel();
    await m.answerAll();
    assert.deepStrictEqual(m.log.results, []);
    assert.deepStrictEqual(m.log.asked, ['j0', 'j1']);
    assert.strictEqual(m.q.state().busy, false);
    // a single suggestion joins a running batch and still keeps to 2 in flight
    m = make(() => ({ kind: 'ok' }));
    m.q.add(jobs(3));
    m.q.add([{ id: 'one' }]);
    assert.strictEqual(m.q.state().total, 4);
    await m.answerAll();
    assert.strictEqual(m.log.maxActive, 2);
    assert.deepStrictEqual(m.log.results, ['j0:ok', 'j1:ok', 'j2:ok', 'one:ok']);
  });

  await test('AI summary queue and the burst limit (fake timers, fake fetch): pauses, honours Retry-After, paces itself and runs to the end; the daily cap stops at once; Cancel during a pause; the safety stop', async () => {
    const A = require('../src/shared/ai-summary');
    const ai = require('../src/main/ai');
    const tick = () => new Promise(r => setImmediate(r));
    // a fake clock: sleep(ms) resolves when the clock is advanced past it
    const clock = () => {
      const c = { t: 0, timers: [], slept: [] };
      c.now = () => c.t;
      c.sleep = ms => new Promise((r) => { c.slept.push(ms); c.timers.push({ at: c.t + ms, r }); });
      c.fire = () => { c.timers.sort((x, y) => x.at - y.at); const x = c.timers.shift(); c.t = Math.max(c.t, x.at); x.r(); };
      return c;
    };
    // a fake service behind the real requestSummary: the burst limit allows `limit` requests per 60 s window
    const service = (c, { limit = 20, header = '60', body = 60, daily = () => false } = {}) => {
      const s = { log: [], starts: [] };
      s.fetch = async (url, init) => {
        const heading = JSON.parse(init.body).scene.heading;
        const t = c.now();
        s.starts.push(t);
        const inWindow = s.starts.filter(x => x > t - 60000 && x <= t).length;
        const reply = (status, json, headers = {}) => ({ status, json: async () => json, headers: { get: k => headers[k.toLowerCase()] ?? null } });
        if (daily(heading, s)) { s.log.push(heading + ':quota'); return reply(429, { ok: false, error: 'quota', limit: 300, resetAt: '2026-12-22T00:00:00.000Z' }, { 'retry-after': '40000' }); }
        if (inWindow > limit) { s.log.push(heading + ':429'); return reply(429, body === null ? { ok: false, error: 'rate_limited' } : { ok: false, error: 'rate_limited', retryAfter: body }, header === null ? {} : { 'retry-after': header }); }
        s.log.push(heading + ':ok');
        return reply(200, { ok: true, summary: 'Summary of ' + heading + '.', remaining: 100, limit: 300 });
      };
      return s;
    };
    const run = async (n, c, svc, extra = {}) => {
      const results = [], states = [];
      const q = A.createQueue({
        request: job => ai.requestSummary({ appVersion: '1', installId: ai.newInstallId(), locale: 'en', heading: job.id, text: 'Amra pours the tea and waits.' }, { fetchImpl: svc.fetch, env: { DOKUMENTI_AI_URL: 'http://127.0.0.1:9' } }),
        onResult: (job, a) => results.push(job.id + ':' + a.kind + (a.again ? '!' : '')),
        onChange: st => states.push(st),
        sleep: c.sleep, now: c.now, ...extra,
      });
      q.add(Array.from({ length: n }, (_, i) => ({ id: 'S' + i })));
      const drive = async (until = () => false) => {
        for (let i = 0; i < 5000 && !until(); i++) {
          for (let k = 0; k < 5; k++) await tick();
          if (!q.state().busy) break;
          if (c.timers.length) c.fire();
        }
      };
      return { q, results, states, drive };
    };
    // Retry-After parsing: seconds, an HTTP date, the body's retryAfter; nothing -> null
    assert.strictEqual(A.retryAfterMs('60'), 60000);
    assert.strictEqual(A.retryAfterMs(new Date(70000).toUTCString(), undefined, 10000), 60000);
    assert.strictEqual(A.retryAfterMs(null, 30), 30000);
    assert.strictEqual(A.retryAfterMs('soon'), null);
    assert.strictEqual(A.retryAfterMs(undefined, undefined), null);
    // today's Worker (no Retry-After) and the new one (Retry-After, retryAfter) map to a burst wait; 'quota' is the daily cap
    assert.deepStrictEqual(A.mapResponse({ status: 429, json: { ok: false, error: 'rate_limited' } }), { kind: 'rate_limited', remaining: null, limit: null });
    assert.strictEqual(A.mapResponse({ status: 429, json: { ok: false, error: 'rate_limited', retryAfter: 60 }, retryAfter: '60' }).retryAfterMs, 60000);
    assert.strictEqual(A.mapResponse({ status: 429, json: { ok: false, error: 'burst' }, retryAfter: '12' }).retryAfterMs, 12000);
    assert.strictEqual(A.mapResponse({ status: 429, json: null }).kind, 'rate_limited', 'an unreadable 429: wait, bounded');
    assert.strictEqual(A.mapResponse({ status: 429, json: { error: 'quota', resetAt: 'x' }, retryAfter: '40000' }).kind, 'quota');
    assert.strictEqual(A.mapResponse({ status: 429, json: { error: 'quota_ip' } }).kind, 'quota');

    // 1. a burst 429 with Retry-After: the queue pauses 60 s, then finishes every scene
    let c = clock();
    let svc = service(c, { limit: 20 });
    let r = await run(30, c, svc);
    await r.drive();
    assert.strictEqual(r.results.length, 30);
    assert.ok(r.results.every(x => /:ok$/.test(x)), r.results.join());
    assert.ok(c.slept.includes(60000), 'Retry-After honoured: ' + c.slept.slice(0, 5));
    assert.ok(r.states.some(st => st.paused), 'state says it is waiting');
    assert.strictEqual(r.q.state().stopped, null);
    assert.strictEqual(r.q.state().paused, false);
    assert.deepStrictEqual(r.results.map(x => x.split(':')[0]).sort(), Array.from({ length: 30 }, (_, i) => 'S' + i).sort(), 'every scene, the 429 one included');

    // 2. 60 scenes against today's Worker (no Retry-After, plain rate_limited) and a tight limit: many 429s, no stop
    c = clock();
    svc = service(c, { limit: 12, header: null, body: null });
    r = await run(60, c, svc);
    await r.drive();
    assert.strictEqual(r.results.length, 60, r.results.length + ' results');
    assert.ok(r.results.every(x => /:ok$/.test(x)));
    const n429 = svc.log.filter(x => /:429$/.test(x)).length;
    assert.ok(n429 >= 2, n429 + ' burst answers');
    assert.ok(c.slept.includes(A.RATE_LIMIT_WAIT_MS), 'no Retry-After: the default pause');
    assert.ok(c.slept.every(ms => ms <= A.MAX_WAIT_MS));
    // after the first burst answer the starts are paced: never more than one per PACE_MS
    const first429 = svc.starts[svc.log.findIndex(x => /:429$/.test(x))];
    const later = svc.starts.filter(t => t > first429);
    for (let i = 1; i < later.length; i++) assert.ok(later[i] - later[i - 1] >= A.PACE_MS, 'paced at ' + later[i]);
    // and with the new Worker (Retry-After 60) over 60 scenes: no stop either
    c = clock();
    svc = service(c, { limit: 20 });
    r = await run(60, c, svc);
    await r.drive();
    assert.strictEqual(r.results.filter(x => /:ok$/.test(x)).length, 60);

    // 3. the daily cap: stops at once, nothing more is asked, even while another request waits out a pause
    c = clock();
    svc = service(c, { limit: 3, daily: (h, s) => s.log.length >= 4 });
    r = await run(20, c, svc);
    await r.drive();
    assert.strictEqual(r.q.state().stopped, 'quota');
    assert.strictEqual(r.results.filter(x => /:quota$/.test(x)).length, 1, r.results.join());
    assert.ok(svc.log.length <= 6, svc.log.join());
    assert.ok(!r.q.state().busy);
    assert.ok(!c.slept.includes(40000000), 'the daily Retry-After is never waited for');

    // 4. Cancel during a pause: no more requests, nothing reported, the queue idle at once
    c = clock();
    svc = service(c, { limit: 4 });
    r = await run(10, c, svc);
    await r.drive(() => r.q.state().paused);
    assert.ok(r.q.state().paused, 'paused');
    const asked = svc.log.length;
    const reported = r.results.length;
    r.q.cancel();
    assert.deepStrictEqual([r.q.state().busy, r.q.state().paused], [false, false]);
    for (let k = 0; k < 10; k++) await tick();
    while (c.timers.length) { c.fire(); for (let k = 0; k < 5; k++) await tick(); }
    assert.strictEqual(svc.log.length, asked, 'nothing asked after Cancel');
    assert.strictEqual(r.results.length, reported, 'nothing reported after Cancel');
    // the queue takes a new run afterwards
    r.q.add([{ id: 'again' }]);
    c.t += 120000;
    await r.drive();
    assert.deepStrictEqual(r.results.slice(-1), ['again:ok']);

    // 5. the safety stop: the service never lets anything through -> MAX_PAUSES pauses in a row, then "busy"
    c = clock();
    svc = service(c, { limit: 0, header: null, body: null });
    r = await run(10, c, svc);
    await r.drive();
    assert.strictEqual(r.q.state().stopped, 'rate_limited');
    assert.deepStrictEqual(r.results.filter(x => /!$/.test(x)).length, 1, r.results.join());
    assert.strictEqual(r.results.length, 1, 'only the scene that stopped it is reported');
    const pauses = c.slept.filter(ms => ms >= A.RATE_LIMIT_WAIT_MS);
    assert.deepStrictEqual(pauses, [20000, 40000, 60000, 65000, 65000, 65000]);
    assert.ok(!r.q.state().busy);
    // one answer getting through between pauses resets the count: no stop
    c = clock();
    let calls = 0;
    const flaky = { fetch: async () => ({ status: (++calls % 2) ? 429 : 200, json: async () => (calls % 2 ? { error: 'rate_limited' } : { ok: true, summary: 'Ok.' }), headers: { get: () => null } }) };
    r = await run(12, c, flaky, { concurrency: 1 });
    await r.drive();
    assert.strictEqual(r.results.filter(x => /:ok$/.test(x)).length, 12);
  });

  await test('AI summary in the window: written as one undo step per scene, never over a summary, discarded when one was typed or the scene deleted', async () => {
    const { createAiSuggest } = require('../src/renderer/src/ai-suggest');
    const S = require('../src/renderer/src/summaries');
    const { history, undo, undoDepth } = require('prosemirror-history');
    const tick = () => new Promise(r => setImmediate(r));
    const text = 'Amra pours the tea and waits for the tram that never comes.';
    const blocks = [B('scene', 'INT. A - DAY'), B('action', text), B('scene', 'INT. B - DAY'), B('synopsis', 'Already written.'), B('action', text),
      B('scene', 'INT. C - DAY'), B('action', 'Short.'), B('scene', 'INT. D - DAY'), B('action', 'x'.repeat(24001)), B('scene', 'INT. E - DAY'), B('action', text)];
    const setup = (opts = {}) => {
      const v = { state: EditorState.create({ doc: convert.toPM({ blocks }), plugins: [history()] }) };
      const calls = [], answers = [], alerts = [];
      let enabled = opts.enabled !== false;
      const ai = createAiSuggest({
        getView: () => v, t: k => k, enabled: () => enabled,
        askConsent: async () => { calls.push('consent'); enabled = !!opts.consent; return enabled; },
        alert: (m, d) => alerts.push(m + '|' + d),
        invoke: (channel, req) => { calls.push(channel + (req ? ':' + req.heading : '')); return channel === 'ai:summary' ? new Promise(r => answers.push({ req, r })) : Promise.resolve(true); },
        onChange: () => {},
      });
      v.dispatch = (tr) => { v.state = v.state.apply(tr); ai.mapThrough(tr); };
      const sums = () => S.sceneSummaries(v.state.doc).map(s => s.paragraphs.join('/'));
      const status = k => ai.statusAt(S.sceneSummaries(v.state.doc)[k].pos);
      return { v, ai, calls, answers, alerts, sums, status };
    };
    // off and the consent dialog cancelled: nothing is sent
    let w = setup({ enabled: false, consent: false });
    assert.strictEqual(await w.ai.suggest([0]), 0);
    assert.deepStrictEqual(w.calls, ['consent']);
    w = setup({ enabled: false, consent: true });
    assert.strictEqual(await w.ai.suggest([0]), 1);
    assert.deepStrictEqual(w.calls, ['consent', 'ai:summary:INT. A - DAY']);
    // all five scenes: B has a summary (never asked), C is too short, D too long; A and E are asked
    w = setup();
    assert.strictEqual(await w.ai.suggest([0, 1, 2, 3, 4]), 2);
    assert.deepStrictEqual(w.calls, ['ai:summary:INT. A - DAY', 'ai:summary:INT. E - DAY']);
    // one sample of the whole script (action and dialogue, cut at a word before the 24,001 x's) for every scene of the call
    const sample = [text, text, 'Short.'].join('\n');
    assert.deepStrictEqual(w.answers[0].req, { id: w.answers[0].req.id, heading: 'INT. A - DAY', text, scriptSample: sample });
    assert.strictEqual(w.answers[1].req.scriptSample, sample);
    assert.deepStrictEqual([0, 1, 2, 3, 4].map(w.status), ['pending', null, 'empty', 'long', 'pending']);
    // a scene is inserted before E meanwhile (positions move); A's answer is written as its own undo step
    const before = undoDepth(w.v.state);
    w.answers[0].r({ kind: 'ok', paragraphs: ['Amra waits.', 'Nobody comes.'], remaining: 9, limit: 10 });
    await tick();
    assert.deepStrictEqual(w.sums(), ['Amra waits./Nobody comes.', 'Already written.', '', '', '']);
    assert.strictEqual(undoDepth(w.v.state), before + 1);
    assert.deepStrictEqual(w.ai.progress().remaining, 9);
    // the user types a summary into E while its request is on its way: the answer is discarded
    const e = S.sceneSummaries(w.v.state.doc)[4];
    w.v.dispatch(S.setSummaryTr(w.v.state.tr, e.index, 'Mine.'));
    w.answers[1].r({ kind: 'ok', paragraphs: ['AI text.'] });
    await tick();
    assert.deepStrictEqual(w.sums(), ['Amra waits./Nobody comes.', 'Already written.', '', '', 'Mine.']);
    // undo takes back the typed summary, then the AI one: one step each
    let st = w.v.state;
    undo(st, tr => { st = st.apply(tr); });
    undo(st, tr => { st = st.apply(tr); });
    assert.deepStrictEqual(S.sceneSummaries(st.doc).map(s => s.paragraphs.join('/')), ['', 'Already written.', '', '', '']);
    // a scene deleted while asked gets nothing; one moved by an insertion before it still gets its answer
    w = setup();
    await w.ai.suggest([0, 4]);
    const a = S.sceneSummaries(w.v.state.doc)[0];
    w.v.dispatch(w.v.state.tr.insert(0, schema.nodes.action.create(null, schema.text('New first line.'))));
    const eNow = S.sceneSummaries(w.v.state.doc)[4];
    w.v.dispatch(w.v.state.tr.delete(eNow.pos, w.v.state.doc.content.size));
    w.answers[0].r({ kind: 'ok', paragraphs: ['For A.'] });
    w.answers[1].r({ kind: 'ok', paragraphs: ['For E.'] });
    await tick();
    assert.deepStrictEqual(S.sceneSummaries(w.v.state.doc).map(s => s.paragraphs.join('/')), ['For A.', 'Already written.', '', '']);
    assert.ok(a);
    // declined: the card says so and the batch goes on; quota: one alert, the batch stops
    w = setup();
    await w.ai.suggest([0, 4]);
    w.answers[0].r({ kind: 'declined' });
    await tick();
    assert.strictEqual(w.status(0), 'failed');
    w.answers[1].r({ kind: 'quota', limit: 10, remaining: 0 });
    await tick();
    assert.deepStrictEqual(w.alerts, ['ai.stop.quota|ai.stop.quotaDetail']);
    assert.strictEqual(w.status(4), null);
    // Cancel: the main process is told, answers on their way are dropped
    w = setup();
    await w.ai.suggest([0, 4]);
    w.ai.cancel();
    assert.ok(w.calls.includes('ai:cancel'));
    w.answers[0].r({ kind: 'ok', paragraphs: ['Late.'] });
    await tick();
    assert.deepStrictEqual(w.sums(), ['', 'Already written.', '', '', '']);
    assert.strictEqual(w.ai.progress().busy, false);
  });

  await test('AI summary, main process (ai.js): checked IPC input, the fixed request against a local mock (DOKUMENTI_AI_URL), timeout and cancel', async () => {
    const ai = require('../src/main/ai');
    const http = require('http');
    assert.strictEqual(ai.AI_BASE, 'https://dokumenti-ai.dokumenti-ai.workers.dev');
    assert.strictEqual(ai.aiBase({}), ai.AI_BASE);
    assert.strictEqual(ai.aiBase({ DOKUMENTI_AI_URL: 'http://127.0.0.1:9/' }), 'http://127.0.0.1:9');
    assert.strictEqual(ai.aiBase({ DOKUMENTI_AI_URL: 'file:///etc' }), ai.AI_BASE);
    assert.strictEqual(ai.TIMEOUT_MS, 40000);
    assert.strictEqual(ai.networkAllowed({ testMode: true, env: {} }), false);
    assert.strictEqual(ai.networkAllowed({ testMode: true, env: { DOKUMENTI_AI_URL: 'http://127.0.0.1:9' } }), true);
    // settings: off by default, a v4 install id of its own
    const id = ai.newInstallId();
    assert.ok(ai.isInstallId(id));
    assert.deepStrictEqual(ai.sanitizeState(undefined), { enabled: false, installId: null });
    assert.deepStrictEqual(ai.sanitizeState({ enabled: true, installId: 'not-a-uuid' }), { enabled: false, installId: null });
    assert.deepStrictEqual(ai.sanitizeState({ enabled: true, installId: id }), { enabled: true, installId: id });
    const { sanitize, BASE } = require('../src/main/settings-schema');
    assert.deepStrictEqual(sanitize(null, { ...BASE, language: 'en', paper: 'a4' }).ai, { enabled: false, installId: null });
    // IPC input
    const good = { id: 's1', heading: 'INT. A - DAY', text: 'x'.repeat(20) };
    assert.deepStrictEqual(ai.checkRequest(good), good);
    for (const bad of [null, 'x', { ...good, id: '../x' }, { ...good, id: 7 }, { ...good, heading: 'H'.repeat(201) }, { ...good, text: ' '.repeat(30) + 'x'.repeat(19) },
      { ...good, text: 'x'.repeat(24001) }, { ...good, text: ['x'.repeat(30)] }, { ...good, scriptSample: 7 }, { ...good, scriptSample: ['x'] },
      { ...good, scriptSample: 'x'.repeat(1501) }]) assert.strictEqual(ai.checkRequest(bad), null, JSON.stringify(bad).slice(0, 60));
    // scriptSample (optional): up to 1500 code points, control and bidi characters removed (line breaks kept), empty left out
    assert.deepStrictEqual(ai.checkRequest({ ...good, scriptSample: 'Amra sipa čaj.\r\nDolazi li?' }), { ...good, scriptSample: 'Amra sipa čaj.\nDolazi li?' });
    assert.deepStrictEqual(ai.checkRequest({ ...good, scriptSample: 'A\u0007b\u202Ec\u0000\td' }), { ...good, scriptSample: 'Abcd' });
    assert.deepStrictEqual(ai.checkRequest({ ...good, scriptSample: '🎬'.repeat(1500) }).scriptSample.length, 3000, '1500 code points (3000 UTF-16 units) pass');
    assert.deepStrictEqual(ai.checkRequest({ ...good, scriptSample: ' \u0007 ' }), good);
    assert.deepStrictEqual(ai.checkRequest({ ...good, scriptSample: '' }), good);
    assert.ok(!('scriptSample' in ai.body({ appVersion: '1', installId: id, locale: 'en', heading: 'H', text: 't' })));
    assert.strictEqual(ai.body({ appVersion: '1', installId: id, locale: 'en', heading: 'H', text: 't' }).platform, process.platform, 'the operating system goes with every request');
    // the local mock: answers by the scene heading
    const seen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], body: j });
        const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        const h = j.scene && j.scene.heading;
        if (h === 'SLOW') return setTimeout(() => reply(200, { ok: true, summary: 'late' }), 400);
        if (h === 'OK') return reply(200, { ok: true, summary: 'Amra waits.\u0007\n\nMujo leaves.', remaining: 7, limit: 10 });
        if (h === 'DECLINED') return reply(422, { ok: false, error: 'declined' });
        if (h === 'RATE') return reply(429, { error: 'rate_limited' });
        if (h === 'QUOTA') return reply(429, { error: 'quota', limit: 10, resetAt: '2026-12-14T00:00:00Z' });
        if (h === 'BUDGET') return reply(503, { error: 'budget' });
        if (h === 'BROKEN') { res.writeHead(502); return res.end('<html>bad gateway</html>'); }
        reply(400, { ok: false, error: 'invalid', field: 'scene.heading' });
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const env = { DOKUMENTI_AI_URL: 'http://127.0.0.1:' + server.address().port };
    const input = heading => ({ appVersion: '1.0.4', installId: id, locale: 'bs', heading, text: 'Amra pours the tea and waits.' });
    try {
      assert.deepStrictEqual(await ai.requestSummary(input('OK'), { env }), { kind: 'ok', paragraphs: ['Amra waits.', 'Mujo leaves.'], remaining: 7, limit: 10 });
      assert.deepStrictEqual(seen[0], { method: 'POST', url: '/summary', type: 'application/json',
        body: { app: 'skripta', appVersion: '1.0.4', installId: id, locale: 'bs', platform: process.platform, scene: { heading: 'OK', text: 'Amra pours the tea and waits.' } } });
      // with a script sample: the top-level scriptSample field, locale still sent
      await ai.requestSummary({ ...input('OK'), scriptSample: 'Amra sipa čaj.\nDolazi li?' }, { env });
      assert.deepStrictEqual(seen[1].body, { app: 'skripta', appVersion: '1.0.4', installId: id, locale: 'bs', platform: process.platform, scene: { heading: 'OK', text: 'Amra pours the tea and waits.' }, scriptSample: 'Amra sipa čaj.\nDolazi li?' });
      seen.length = 1;
      const kinds = [];
      for (const h of ['DECLINED', 'RATE', 'QUOTA', 'BUDGET', 'BROKEN', 'OTHER']) kinds.push((await ai.requestSummary(input(h), { env })).kind);
      assert.deepStrictEqual(kinds, ['declined', 'rate_limited', 'quota', 'budget', 'unavailable', 'invalid']);
      assert.strictEqual((await ai.requestSummary(input('SLOW'), { env, timeoutMs: 100 })).kind, 'unavailable', 'timeout');
      const ctrl = new AbortController();
      const p = ai.requestSummary(input('SLOW'), { env, signal: ctrl.signal });
      setTimeout(() => ctrl.abort(), 50);
      assert.strictEqual((await p).kind, 'cancelled');
    } finally { await new Promise(r => server.close(r)); }
    assert.strictEqual((await ai.requestSummary(input('OK'), { env })).kind, 'unavailable', 'nothing listening');
  });

  await test('AI summary wiring: off by default, menu commands with usage ids, IPC in main only, Settings switch, consent dialog, strings', () => {
    const main = read('src/main/main.js');
    assert.match(main, /handle\('ai:summary', \(doc, req\) => aiSummary\(doc, req\)\)/);
    assert.match(main, /const r = ai\.checkRequest\(req\);/);
    assert.match(main, /if \(!s\.enabled\) return \{ kind: 'disabled' \};/);
    assert.match(main, /if \(!ai\.networkAllowed\(\{ testMode: TEST_MODE \}\)\)/);
    assert.match(main, /win\.on\('closed', \(\) => \{ for \(const c of doc\.aiRequests\.values\(\)\) c\.abort\(\);/, 'closing the window cancels');
    assert.match(main, /delete p\.ai;/, 'the AI switch only through ai:set-enabled');
    assert.ok(!/fetch|ai:summary/.test(read('src/renderer/src/ai-suggest.js').replace(/^\/\/.*$/gm, '').replace(/'ai:summary'/, '')), 'the page never fetches');
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setting() {} };
    for (const platform of ['darwin', 'win32']) {
      const tpl = menuTemplate({ platform, t: k => i18n.translate('en', k), actions });
      const ins = tpl.find(m => m.id === 'treatmentMenu').submenu;
      const ids = ins.map(i => i.id || i.type);
      assert.deepStrictEqual(ids.slice(ids.indexOf('aiSuggestSummary'), ids.indexOf('aiSuggestSummary') + 3), ['aiSuggestSummary', 'aiSuggestAllSummaries', 'addSummary'], platform);
      assert.deepStrictEqual(ins.filter(i => /^ai/.test(i.id)).map(i => i.click()), ['aiSuggestSummary', 'aiSuggestAllSummaries']);
      assert.ok(!tpl.find(m => m.id === 'insert').submenu.some(i => /^ai|addSummary/.test(i.id || '')), 'no longer in Insert');
    }
    const app = read('src/renderer/src/app.js');
    assert.match(app, /aiSuggestSummary: 'ai\.suggest-summary', aiSuggestAllSummaries: 'ai\.suggest-all-summaries'/);
    assert.match(app, /case 'aiSuggestSummary': return aiCommand\('one'\);/);
    assert.match(app, /case 'aiSuggestAllSummaries': return aiCommand\('all'\);/);
    const html = read('src/renderer/index.html');
    for (const idAttr of ['id="ai-consent"', 'id="settings-ai"']) assert.ok(html.includes(idAttr), idAttr);
    for (const id of ['btn-tr-suggest-all', 'tr-ai-run', 'tr-ai-progress', 'tr-ai-cancel']) assert.ok(app.includes(`'${id}'`), id);
    const src = read('src/renderer/src/ai-suggest.js') + read('src/renderer/src/treatment-view.js') + app;
    const keys = new Set([...src.matchAll(/\bt\('(ai\.[\w.]+)'/g)].map(m => m[1]).concat(['ai.status.pending', 'ai.status.empty', 'ai.status.long', 'ai.status.failed', 'menu.insert.aiSuggestSummary', 'menu.insert.aiSuggestAllSummaries']));
    assert.ok(keys.size >= 20, 'found ' + keys.size);
    for (const k of keys) for (const l of ['en', 'bs']) assert.ok(i18n.DICTIONARIES[l][k], l + ' ' + k);
    assert.match(i18n.DICTIONARIES.bs['ai.consent.body'], /Anthropic/);
    assert.match(i18n.DICTIONARIES.en['ai.consent.body'], /The Dokumenti AI service does not store your scene text or the sample/);
    assert.match(i18n.DICTIONARIES.bs['ai.consent.body'], /Dokumenti AI servis ne čuva tekst scene ni uzorak/);
    // App Review 5.1.2: before the first send, all of what goes out (heading, text, the script sample), to whom (the
    // Dokumenti AI service) and the third-party AI (Anthropic's Claude); the Settings hint says the same
    for (const k of ['ai.consent.body', 'ai.settings.hint']) {
      assert.match(i18n.DICTIONARIES.en[k], /heading and text[\s\S]*short sample of the script's action and dialogue[\s\S]*Dokumenti AI service[\s\S]*Anthropic's Claude/, 'en ' + k);
      assert.match(i18n.DICTIONARIES.bs[k], /zaglavljem i kratak uzorak radnje i dijaloga[\s\S]*Dokumenti AI servisu[\s\S]*Claude kompanije Anthropic/, 'bs ' + k);
      assert.ok(!/only that scene|samo tekst/.test(i18n.DICTIONARIES.en[k] + i18n.DICTIONARIES.bs[k]), k);
    }
    // only the Dokumenti AI service does not store the scene text and the sample (it keeps scrambled identifiers for the
    // daily limit), and Anthropic may keep them for a limited time (privacy policy, App Store label): no broader claim
    for (const k of ['ai.consent.body', 'ai.settings.hint']) {
      assert.match(i18n.DICTIONARIES.en[k], /The Dokumenti AI service does not store your scene text or the sample; Anthropic may keep them for a limited time under its terms[\s\S]*https:\/\/dokumenti\.omnitask\.ba\/privacy/, k);
      assert.match(i18n.DICTIONARIES.bs[k], /Dokumenti AI servis ne čuva tekst scene ni uzorak; Anthropic ih može čuvati ograničeno vrijeme prema svojim uslovima[\s\S]*https:\/\/dokumenti\.omnitask\.ba\/privacy\?lang=bs/, k);
      assert.ok(!/is not stored|se ne čuva\. Ne čuva/.test(i18n.DICTIONARIES.en[k] + i18n.DICTIONARIES.bs[k]), k);
    }
    for (const l of ['en', 'bs']) for (const [k, v] of Object.entries(i18n.DICTIONARIES[l])) assert.ok(!/nothing is stored|ništa se ne čuva/i.test(v), l + ' ' + k);
    // the script sample goes from the page through main's check into the request
    assert.match(read('src/renderer/src/ai-suggest.js'), /const scriptSample = shared\.scriptSample\(blocks\);/);
    assert.match(main, /heading: r\.heading, text: r\.text, scriptSample: r\.scriptSample \}/);
  });

  await test('Scenes panel: no Export treatment button (the Treatment tab and the File menu have it); no AI button', () => {
    const html = read('src/renderer/index.html');
    const app = read('src/renderer/src/app.js');
    assert.ok(!/id="nav-export"|class="nav-actions"/.test(html), 'no export button in the Scenes panel');
    assert.ok(!/nav-export|nav-actions|nav-suggest/.test(app + read('src/renderer/style.css') + read('src/main/smoke.js')), 'nothing left of it');
    assert.match(app, /makeButton\(\{ id: 'btn-tr-export', iconName: 'export-pdf', label: 'tr\.export', option: true, onClick: \(\) => command\('exportTreatment'\) \}\)/);
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n\];/.exec(app)[1];
    assert.ok(/id: 'printTreatment'/.test(fileMenu) && /id: 'exportTreatmentPdf'/.test(fileMenu));
    // the panel keeps "Add summary" under a scene without one
    assert.match(app, /syn\.className = sum \? 'syn' : 'syn add';\s*syn\.textContent = sum \|\| t\('nav\.addSummary'\);/);
  });

  await test('Bosnian: a scene\'s summary is its "Treatment" (always a capital T, Bosnian endings; no "sažetak", no "tretman"); English keeps "summary"', () => {
    const bs = i18n.DICTIONARIES.bs, en = i18n.DICTIONARIES.en;
    assert.deepStrictEqual(Object.entries(bs).filter(([, v]) => /sažet/i.test(String(v))).map(([k]) => k), []);
    assert.deepStrictEqual(Object.entries(bs).filter(([, v]) => /tretman/i.test(String(v))).map(([k]) => k), [], 'no "tretman"');
    assert.deepStrictEqual(Object.entries(bs).filter(([, v]) => /treatment/.test(String(v))).map(([k]) => k), [], 'no lowercase "treatment"');
    assert.deepStrictEqual(['menu.insert.summary', 'menu.insert.aiSuggestSummary', 'menu.insert.aiSuggestAllSummaries', 'ai.suggest', 'ai.suggestAll', 'tr.export', 'ai.settings.switch', 'tr.summary', 'st.withSummary', 'nav.addSummary'].map(k => bs[k]),
      ['Uredi Treatment scene', 'Predloži Treatment scene (AI)', 'Predloži Treatment za sve scene (AI)', 'Predloži Treatment', 'Predloži Treatment za sve scene', 'Izvezi Treatment', 'Predlaži Treatmente scena pomoću AI', 'Treatment scene', 'Scene s Treatmentom', 'Dodaj Treatment']);
    assert.deepStrictEqual(['ai.status.pending', 'ai.status.empty', 'ai.status.long', 'ai.status.failed'].map(k => bs[k]), ['Pisanje Treatmenta…', 'Nema teksta za Treatment', 'Scena je preduga za Treatment', 'Treatment ove scene nije uspio']);
    assert.deepStrictEqual(['group.treatment', 'menu.treatment', 'tr.printTitle', 'tr.fileSuffix'].map(k => bs[k]), ['Treatment', 'Treatment', 'Treatment', 'Treatment']);
    assert.match(bs['ai.consent.body'], /^Da bi napisala Treatment scene, Skripta šalje tekst scene /);
    assert.deepStrictEqual(['menu.insert.summary', 'ai.suggest', 'nav.addSummary'].map(k => en[k]), ['Edit Scene Summary', 'Suggest summary', 'Add summary']);
    assert.ok(!/sažet/i.test(read('src/renderer/index.html')), 'index.html');
  });

  await test('Treatment tab: after Page, it is the view switch (no other switch); export, suggest (current, all) and the run line; the Treatment menu', () => {
    const app = read('src/renderer/src/app.js');
    const html = read('src/renderer/index.html');
    const css = read('src/renderer/style.css');
    // the tab row: Treatment after Page; no Script | Treatment buttons anywhere, no bar inside the view
    assert.deepStrictEqual([...html.matchAll(/role="tab" id="tab-(\w+)"/g)].map(m => m[1]), ['home', 'insert', 'page', 'treatment', 'review', 'help']);
    assert.match(html, /id="tab-treatment" data-group="treatment" aria-controls="options" aria-selected="false" tabindex="-1" data-i18n="group\.treatment">/);
    assert.ok(!/btn-mode-|tr-bar|tr-ai-all|id="tr-export"/.test(html + app + css), 'no separate switch, no bar in the view');
    assert.match(html, /<div id="treatment-wrap" hidden><div id="treatment" hidden><\/div><\/div>/);
    const ids = name => [...new RegExp(`GROUPS\\.${name} = \\[([\\s\\S]*?)\\n {2}\\];`).exec(app)[1].matchAll(/id: '(btn-[\w-]+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(ids('home'), ['btn-undo', 'btn-redo', 'btn-element', 'btn-bold', 'btn-italic', 'btn-underline', 'btn-dual', 'btn-centered']);
    assert.deepStrictEqual(ids('page'), ['btn-paper', 'btn-navigator']);
    // exactly two actions: suggest for every scene without one, then Export (the per-scene suggest is on the cards)
    assert.match(app, /GROUPS\.treatment = \[\n {4}aiGroup,\n {4}cluster\(makeButton\(\{ id: 'btn-tr-export'[^\n]*\n {2}\];/);
    const ai = /const aiGroup = cluster\(([\s\S]*?)\n {2}\);/.exec(app)[1];
    assert.deepStrictEqual([...ai.matchAll(/id: '(btn-[\w-]+)'/g)].map(m => m[1]), ['btn-tr-suggest-all']);
    assert.ok(!/'btn-tr-suggest'|ai\.suggestCurrentTip/.test(app), 'no current-scene button in the tab');
    assert.ok(!('ai.suggestCurrentTip' in i18n.DICTIONARIES.en) && !('ai.suggestCurrentTip' in i18n.DICTIONARIES.bs), 'unused string left');
    assert.match(read('src/renderer/src/treatment-view.js'), /suggest\.append\(el\('span', 'label', t\('ai\.suggest'\)\)\);/);
    assert.match(ai, /onClick: \(\) => runAi\(\(\) => command\('aiSuggestAllSummaries'\)\)/);
    assert.match(ai, /aiStatus,\s*$/);
    // the tab is the view: selecting it shows the Treatment view, any other the script; setMode selects the tab (and back)
    const sel = /function selectGroup\(name, \{ focusTab = false, fromMode = false \} = \{\}\) \{([\s\S]*?)\n\}/.exec(app)[1];
    assert.match(sel, /if \(name === 'treatment' && ui\.group !== 'treatment'\) ui\.prevGroup = ui\.group;/);
    assert.match(sel, /const want = name === 'treatment' \? 'treatment' : 'script';\s*if \(ui\.mode !== want\) \{ const usageId = want === 'treatment' \? 'tabTreatment' : 'tabScript'; track\(USAGE\[usageId\]\); setMode\(want, \{ focus: !focusTab \}\); \}/);
    const mode = /function setMode\(mode, \{ focus = true \} = \{\}\) \{([\s\S]*?)\n\}/.exec(app)[1];
    assert.match(mode, /if \(ui\.group !== 'treatment'\) selectGroup\('treatment', \{ fromMode: true \}\);/);
    assert.match(mode, /if \(ui\.group === 'treatment'\) selectGroup\(ui\.prevGroup && ui\.prevGroup !== 'treatment' \? ui\.prevGroup : 'home', \{ fromMode: true \}\);/);
    assert.match(app, /tabScript: 'view\.script', tabTreatment: 'view\.treatment'/);
    // the run line: out of the measured layout, in the place of the (invisible) "Suggest scene summaries", cut with an ellipsis
    assert.match(css, /#tr-ai-run \{ position: absolute;[^}]*white-space: nowrap; overflow: hidden; \}/);
    assert.match(css, /#tr-ai-progress \{[^}]*overflow: hidden; text-overflow: ellipsis;/);
    assert.match(app, /all\.parentElement\.style\.visibility = busy \? 'hidden' : '';/);
    assert.match(app, /out\.title = aiPreview !== null \? aiPreview : parts\.join/);
    // the run line takes exactly the suggest button's box (Export follows it)
    assert.match(app, /st\.style\.left = place\.offsetLeft \+ 'px';\s*st\.style\.width = place\.offsetWidth \+ 'px';/);
    // strings
    const want = { en: ['Treatment', 'Treatment', 'Treatment View', 'Suggest summary', 'Suggest scene summaries', 'Export treatment'], bs: ['Treatment', 'Treatment', 'Prikaz Treatmenta', 'Predloži Treatment', 'Predloži Treatment za sve scene', 'Izvezi Treatment'] };
    for (const l of ['en', 'bs']) assert.deepStrictEqual(['group.treatment', 'menu.treatment', 'menu.treatment.view', 'ai.suggest', 'ai.suggestAll', 'tr.export'].map(k => i18n.DICTIONARIES[l][k]), want[l], l);
    for (const k of ['mode.script', 'mode.scriptTip', 'mode.treatmentTip']) assert.ok(!(k in i18n.DICTIONARIES.en) && !(k in i18n.DICTIONARIES.bs), 'unused string left: ' + k);
    // the menu bar: Treatment after View (as the tab after Page); View ▸ Treatment stays; Insert without the AI items
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setting() {} };
    for (const platform of ['darwin', 'win32']) {
      const tpl = menuTemplate({ platform, t: k => i18n.translate('en', k), actions, state: { treatment: true } });
      assert.deepStrictEqual(tpl.map(m => m.id || m.role).filter(Boolean), platform === 'darwin' ? ['file', 'edit', 'insert', 'format', 'view', 'treatmentMenu', 'windowMenu', 'help'] : ['file', 'edit', 'insert', 'format', 'view', 'treatmentMenu', 'help'], platform);
      const view = tpl.find(m => m.id === 'view').submenu.find(i => i.id === 'treatment');
      assert.deepStrictEqual([view.accelerator, view.click(), view.checked], ['Shift+CmdOrCtrl+T', 'toggleTreatment', true], platform);
      const tm = tpl.find(m => m.id === 'treatmentMenu');
      assert.strictEqual(tm.label, 'Treatment');
      assert.deepStrictEqual(tm.submenu.map(i => i.id || i.type), ['treatmentView', 'separator', 'aiSuggestSummary', 'aiSuggestAllSummaries', 'addSummary', 'separator', 'treatmentExportPdf', 'treatmentPrint'], platform);
      assert.deepStrictEqual(tm.submenu.filter(i => i.click).map(i => i.click()), ['toggleTreatment', 'aiSuggestSummary', 'aiSuggestAllSummaries', 'addSummary', 'exportTreatmentPdf', 'printTreatment']);
      const tv = tm.submenu[0];
      assert.deepStrictEqual([tv.type, tv.checked, tv.accelerator, tv.registerAccelerator], ['checkbox', true, 'Shift+CmdOrCtrl+T', false]);
      assert.deepStrictEqual(tm.submenu.find(i => i.id === 'addSummary').accelerator, platform === 'darwin' ? 'Alt+CmdOrCtrl+S' : 'Ctrl+Shift+Y');
      assert.deepStrictEqual(tm.submenu.slice(-2).map(i => i.label), ['Export Treatment as PDF…', 'Print Treatment…']);
      assert.deepStrictEqual(tpl.find(m => m.id === 'insert').submenu.map(i => i.id || i.type), ['pageBreak', 'separator', 'note']);
      const file = tpl.find(m => m.id === 'file').submenu.map(i => i.id);
      assert.ok(file.includes('printTreatment') && file.includes('export'), 'File keeps export / print');
    }
    assert.strictEqual(menuTemplate({ platform: 'darwin', t: k => i18n.translate('bs', k), actions }).find(m => m.id === 'treatmentMenu').label, 'Treatment');
    // the smoke checks the tab ⇄ view sync and the run line at every width (and 200 %)
    const smoke = read('src/main/smoke.js');
    assert.match(smoke, /const GROUPS = \['home', 'insert', 'page', 'treatment', 'review', 'help'\];/);
    assert.match(smoke, /check\('tab-follows-view'/);
    assert.match(smoke, /const runLineCheck = async \(tag\) =>/);
  });

  // ---- Final Draft flow (Enter / Tab) on real editor states (no DOM needed)
  const stateOf = (blocks, caretBlock = blocks.length - 1, at = 'end') => {
    const doc = convert.toPM({ blocks });
    const starts = convert.blockStarts(doc);
    const node = doc.child(caretBlock);
    const pos = starts[caretBlock] + 1 + (at === 'end' ? node.content.size : at);
    return EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
  };
  const apply = (state, cmd) => { let next = state; cmd(state, tr => { next = state.apply(tr); }); return next; };
  const types = s => { const out = []; s.doc.forEach(n => out.push(n.type.name)); return out; };
  const caret = s => flow.currentBlock(s).node.type.name;

  await test('flow: the Enter/Tab tables match Final Draft', () => {
    assert.deepStrictEqual(['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition'].map(flow.nextOnEnter), ['action', 'action', 'dialogue', 'dialogue', 'action', 'scene']);
    assert.strictEqual(flow.tabTarget('action'), 'character');
    assert.strictEqual(flow.tabTarget('character'), 'transition');
    assert.strictEqual(flow.tabTarget('transition'), 'scene');
    assert.deepStrictEqual(flow.SHORTCUT_TYPES, ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot']);
  });

  await test('flow: Enter after scene → action → action; character → dialogue; parenthetical → dialogue; dialogue → action; empty → action', () => {
    let s = stateOf([B('scene', 'INT. KUĆA - DAN')]);
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'action');
    s = apply(s, flow.insertText ? flow.insertText : (st, d) => d(st.tr.insertText('Ana ulazi.')));
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'action');
    s = apply(s, flow.tab); assert.strictEqual(caret(s), 'character'); // Tab on an empty action
    s = apply(s, (st, d) => d(st.tr.insertText('ANA')));
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'dialogue');
    s = apply(s, flow.tab); assert.strictEqual(caret(s), 'parenthetical'); // Tab in an empty dialogue
    assert.strictEqual(flow.currentBlock(s).node.textContent, '()');
    s = apply(s, (st, d) => d(st.tr.insertText('tiho')));
    assert.strictEqual(flow.currentBlock(s).node.textContent, '(tiho)');
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'dialogue'); // Enter before ")" leaves the parenthetical
    s = apply(s, (st, d) => d(st.tr.insertText('Dobro jutro.')));
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'action');
    s = apply(s, flow.tab); s = apply(s, flow.tab); assert.strictEqual(caret(s), 'transition'); // empty character → transition
    s = apply(s, flow.tab); assert.strictEqual(caret(s), 'scene'); // empty transition → scene
    s = apply(s, flow.enter); assert.strictEqual(caret(s), 'action'); // Enter on an empty element: back to action
    assert.deepStrictEqual(types(s), ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'action']);
  });

  await test('flow: typing int./ext. at the start of an action makes a scene heading; "CUT TO:" a transition; "(" in an empty dialogue a parenthetical; caps in cues', () => {
    const fakeView = (state) => { const v = { state, dispatch: tr => { v.state = v.state.apply(tr); } }; return v; };
    const type = (v, text) => { for (const ch of text) { const { from, to } = v.state.selection; if (!flow.textInput(v, from, to, ch)) v.dispatch(v.state.tr.insertText(ch, from, to)); } };
    let v = fakeView(stateOf([B('action', '')]));
    type(v, 'int. kuća - noć');
    assert.strictEqual(caret(v.state), 'scene');
    assert.strictEqual(flow.currentBlock(v.state).node.textContent, 'INT. KUĆA - NOĆ');
    v = fakeView(stateOf([B('action', '')]));
    type(v, 'SMASH CUT TO:');
    assert.strictEqual(caret(v.state), 'transition');
    v = fakeView(stateOf([B('action', '')]));
    type(v, 'He went to: the shop');
    assert.strictEqual(caret(v.state), 'action', 'lower-case text ending in to: stays action');
    v = fakeView(stateOf([B('character', 'ANA'), B('dialogue', '')]));
    type(v, '(beat');
    assert.strictEqual(caret(v.state), 'parenthetical');
    assert.strictEqual(flow.currentBlock(v.state).node.textContent, '(beat)');
    v = fakeView(stateOf([B('character', '')]));
    type(v, 'dino');
    assert.strictEqual(flow.currentBlock(v.state).node.textContent, 'DINO');
  });

  // ---- editing defects found by the smoke "editing" group (src/main/smoke-editing.js checks the same in the app)
  const fakeView = (state, composing = false) => { const v = { state, composing, dispatch: tr => { v.state = v.state.apply(tr); } }; return v; };
  const typeIn = (v, text) => { for (const ch of text) { const { from, to } = v.state.selection; if (!flow.textInput(v, from, to, ch)) v.dispatch(v.state.tr.insertText(ch, from, to)); } };
  const caretText = s => { const $h = s.selection.$head; const t = $h.parent.textContent; const o = s.selection.head - $h.start(); return t.slice(0, o) + '‸' + t.slice(o); };

  await test('editing: typing over a selection in a heading or cue replaces it with every typed letter (caret after, nothing left selected)', () => {
    let s = stateOf([B('scene', 'INT. KAFANA - NOĆ')], 0, 5);
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 6, 12)));
    const v = fakeView(s);
    typeIn(v, 'bar');
    assert.strictEqual(caretText(v.state), 'INT. BAR‸ - NOĆ');
    assert.ok(v.state.selection.empty);
    const c = fakeView(EditorState.create({ doc: convert.toPM({ blocks: [B('character', 'MUJO')] }), selection: TextSelection.create(convert.toPM({ blocks: [B('character', 'MUJO')] }), 1, 5) }));
    typeIn(c, 'ana');
    assert.strictEqual(caretText(c.state), 'ANA‸');
  });

  await test('editing: an IME / dead-key composition is never replaced while it runs (´ e gave ÉÉ in a heading)', () => {
    const v = fakeView(stateOf([B('scene', 'INT. KAFANA')], 0, 5), true);
    assert.strictEqual(flow.textInput(v, 6, 6, 'é'), false, 'left to ProseMirror while composing');
    v.composing = false;
    assert.strictEqual(flow.textInput(v, 6, 6, 'é'), true, 'upper-cased when typed');
  });

  await test('editing: changing the element keeps the caret and the selection (they jumped to the end of the element)', () => {
    let s = stateOf([B('action', 'Snijeg pada na ulice.')], 0, 3);
    s = apply(s, flow.setElement('character'));
    assert.strictEqual(caretText(s), 'SNI‸JEG PADA NA ULICE.');
    s = stateOf([B('action', 'Snijeg pada na ulice.')], 0, 0);
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 8, 12)));
    s = apply(s, flow.setElement('scene'));
    assert.deepStrictEqual([s.selection.anchor, s.selection.head, caret(s)], [8, 12, 'scene']);
  });

  await test('editing: pasted, dropped or composed text in headings, cues, transitions and shots is stored in capitals (screen showed caps, PDF and file lower case)', () => {
    const { history, undo } = require('prosemirror-history');
    const doc = convert.toPM({ blocks: [B('scene', 'INT. KAFANA'), B('dialogue', 'Da.')] });
    let s = EditorState.create({ doc, selection: TextSelection.create(doc, 6), plugins: [flow.capsPlugin(), history()] });
    s = s.apply(s.tr.insertText('mala ', 6).setMeta('uiEvent', 'paste'));
    assert.strictEqual(s.doc.child(0).textContent, 'INT. MALA KAFANA');
    assert.strictEqual(caretText(s), 'INT. MALA ‸KAFANA', 'caret after the pasted text');
    undo(s, tr => { s = s.apply(tr); });
    assert.strictEqual(s.doc.child(0).textContent, 'INT. KAFANA', 'one undo step');
    const dlg = s.doc.child(0).nodeSize + 1;
    s = s.apply(s.tr.insertText('ne ', dlg).setMeta('uiEvent', 'paste'));
    assert.strictEqual(s.doc.child(1).textContent, 'ne Da.', 'dialogue keeps its case');
    s = s.apply(s.tr.insertText('é', 6).setMeta('composition', 1));
    assert.strictEqual(s.doc.child(0).textContent, 'INT. ÉKAFANA', 'a finished composition');
    s = s.apply(s.tr.insertText('x', 6));
    assert.strictEqual(s.doc.child(0).textContent, 'INT. xÉKAFANA', 'other changes (typing goes through textInput) are left alone');
  });

  await test('editing: Enter in a heading with a locked scene number never gives two headings that number', () => {
    const num = s => { const o = []; s.doc.forEach(n => o.push(n.textContent + '#' + n.attrs.sceneNumber)); return o; };
    assert.deepStrictEqual(num(apply(stateOf([B('scene', 'EXT. MOST - NOĆ', { sceneNumber: '7A' })], 0, 0), flow.enter)), ['#null', 'EXT. MOST - NOĆ#7A']);
    assert.deepStrictEqual(num(apply(stateOf([B('scene', 'EXT. MOST - NOĆ', { sceneNumber: '7A' })], 0, 5), flow.enter)), ['EXT. #7A', 'MOST - NOĆ#null']);
  });

  await test('editing: several elements pasted at the very start of an element keep their own types; the element keeps its own', () => {
    const { Slice, Fragment } = require('prosemirror-model');
    const pasted = (...bs) => new Slice(Fragment.from(bs.map(convert.blockToNode)), 1, 1);
    const run = (slice, whole, at = 0) => {
      const s = stateOf([B('action', 'Prije.'), B('dialogue', 'Hello')], 1, at);
      const tr = flow.pasteAtStartTr(s, slice, whole);
      if (!tr) return null;
      const n = s.apply(tr);
      return list(n).join(' | ') + ' @ ' + caretText(n);
    };
    const three = pasted(B('scene', 'INT. KUĆA - DAN'), B('character', 'ANA'), B('dialogue', 'Zdravo.'));
    assert.strictEqual(run(three, true), 'action:Prije. | scene:INT. KUĆA - DAN | character:ANA | dialogue:Zdravo. | dialogue:Hello @ ‸Hello', 'whole elements: before it, caret at its start');
    assert.strictEqual(run(three, false), 'action:Prije. | scene:INT. KUĆA - DAN | character:ANA | dialogue:Zdravo.Hello @ Zdravo.‸Hello', 'same type: the last line joins it');
    assert.strictEqual(run(pasted(B('scene', 'INT. KUĆA - DAN'), B('action', 'Ana gleda.')), false), 'action:Prije. | scene:INT. KUĆA - DAN | action:Ana gleda. | dialogue:Hello @ Ana gleda.‸', 'other type: the last line stays its own element');
    assert.strictEqual(run(pasted(B('action', 'kratko')), false), null, 'one element: the default (joins inline)');
    assert.strictEqual(run(three, false, 2), null, 'middle of an element: the default');
    assert.strictEqual(run(three, false, 5), null, 'end of an element: the default');
    assert.match(read('src/renderer/src/app.js'), /handlePaste,/);
  });

  await test('editing: pasted elements at the end of an element: the last keeps its type and no empty element is left behind (ProseMirror default, checked)', () => {
    const { Slice, Fragment } = require('prosemirror-model');
    for (const openEnd of [0, 1]) {
      let s = stateOf([B('dialogue', 'Hello')]);
      s = s.apply(s.tr.replaceSelection(new Slice(Fragment.from([B('scene', 'INT. KUĆA'), B('action', 'Ana gleda.')].map(convert.blockToNode)), 1, openEnd)));
      assert.deepStrictEqual(list(s), ['dialogue:HelloINT. KUĆA', 'action:Ana gleda.']);
    }
  });

  await test('editing: Enter inside a dual-dialogue cue keeps the flag on the cue that keeps the dialogue (the pair stays a pair; undo restores it)', () => {
    const { history, undo } = require('prosemirror-history');
    const duals = s => { const o = []; s.doc.forEach(n => o.push(n.textContent + (n.attrs.dual ? '^' : ''))); return o.join(' | '); };
    for (const [off, expect] of [[2, 'AMRA | Da. | DI | NO^ | Ne.'], [0, 'AMRA | Da. |  | DINO^ | Ne.']]) {
      const doc = convert.toPM({ blocks: [B('character', 'AMRA'), B('dialogue', 'Da.'), B('character', 'DINO', { dual: true }), B('dialogue', 'Ne.')] });
      let s = EditorState.create({ doc, selection: TextSelection.create(doc, convert.blockStarts(doc)[2] + 1 + off), plugins: [history()] });
      s = apply(s, flow.enter);
      assert.strictEqual(duals(s), expect);
      const right = flow.speechAt(s.doc, 3), left = flow.speechAt(s.doc, 2);
      assert.ok(right && left && s.doc.child(right.charIndex).attrs.dual && !s.doc.child(left.charIndex).attrs.dual, 'one right column with a plain cue before it');
      undo(s, tr => { s = s.apply(tr); });
      assert.strictEqual(duals(s), 'AMRA | Da. | DINO^ | Ne.');
    }
  });

  await test('editing: every Backspace / Delete variant ProseMirror binds (⌥⌫ ⌘⌫ ⇧⌫ ⌃H, ⌥⌦ ⌘⌦ ⌃D ⌥D, Ctrl+⌫ / Ctrl+Del) is guarded against hidden summaries', () => {
    const S = require('../src/renderer/src/summaries');
    const { pcBaseKeymap, macBaseKeymap } = require('prosemirror-commands');
    for (const [platform, base] of [['darwin', macBaseKeymap], ['win32', pcBaseKeymap]]) {
      const keys = S.guardKeys(platform);
      for (const [k, cmd] of Object.entries(base)) {
        if (cmd === pcBaseKeymap.Backspace) assert.strictEqual(keys[k], S.backspace, platform + ' ' + k);
        if (cmd === pcBaseKeymap.Delete) assert.strictEqual(keys[k], S.deleteForward, platform + ' ' + k);
      }
      for (const k of Object.keys(keys)) assert.ok(k in base, platform + ': ' + k + ' is a ProseMirror binding');
    }
    assert.ok(!('Ctrl-d' in S.guardKeys('win32')), 'Ctrl+D stays dual dialogue on Windows');
    assert.match(read('src/renderer/src/app.js'), /\.\.\.summariesMod\.guardKeys\(PLATFORM\)/);
  });

  await test('flow: ⌘D makes the current speech the right side of a dual dialogue (and back); ⌘1…⌘7 change the element', () => {
    let s = stateOf([B('character', 'ANA'), B('dialogue', 'Da.'), B('character', 'DINO'), B('dialogue', 'Ne.')], 3);
    s = apply(s, flow.toggleDual);
    assert.strictEqual(s.doc.child(2).attrs.dual, true);
    s = apply(s, flow.toggleDual);
    assert.strictEqual(s.doc.child(2).attrs.dual, false);
    s = stateOf([B('action', 'int. house')]);
    s = apply(s, flow.setElement('scene'));
    assert.strictEqual(s.doc.child(0).type.name, 'scene');
    assert.strictEqual(s.doc.child(0).textContent, 'INT. HOUSE');
    s = apply(s, flow.insertPageBreak);
    assert.deepStrictEqual(types(s), ['scene', 'page_break', 'action']);
  });

  await test('autocomplete: previous-but-one speaker first, scene prefixes, locations and times', () => {
    const { context } = require('../src/renderer/src/autocomplete');
    const sugg = { characters: ['AMRA', 'DINO', 'MUJO', 'ADNAN'], locations: ['KAFANA', 'KUĆA'], times: ['DAN', 'NOĆ', 'DAY'], transitions: ['CUT TO:'] };
    let s = stateOf([B('character', 'AMRA'), B('dialogue', 'x'), B('character', 'ADNAN'), B('dialogue', 'y'), B('character', 'A')]);
    let c = context(s, sugg, ['INT.', 'EXT.']);
    assert.deepStrictEqual(c.items, ['AMRA', 'ADNAN'], 'AMRA (spoke before last) first');
    s = stateOf([B('scene', 'E')]);
    c = context(s, sugg, ['INT.', 'EXT.', 'EST.']);
    assert.deepStrictEqual(c.items, ['EXT. ', 'EST. ']);
    s = stateOf([B('scene', 'INT. K')]);
    assert.deepStrictEqual(context(s, sugg, ['INT.']).items, ['KAFANA', 'KUĆA']);
    s = stateOf([B('scene', 'INT. KUĆA - N')]);
    assert.deepStrictEqual(context(s, sugg, ['INT.']).items, ['NOĆ']);
    s = stateOf([B('scene', 'INT. KUĆA')], 0, 3);
    assert.strictEqual(context(s, sugg, ['INT.']), null, 'only at the end of an element');
  });

  await test('find: match case and whole words, across elements, positions inside each element', () => {
    const { findAll } = require('../src/renderer/src/find');
    const doc = convert.toPM({ blocks: [B('action', 'Ana i ana. Banana.'), B('dialogue', 'ANA!')] });
    assert.strictEqual(findAll(doc, 'ana').length, 4); // Ana, ana, Banana (once, no overlaps), ANA
    assert.strictEqual(findAll(doc, 'ana', { wholeWord: true }).length, 3);
    assert.strictEqual(findAll(doc, 'ana', { wholeWord: true, caseSensitive: true }).length, 1);
    const m = findAll(doc, 'ANA', { caseSensitive: true })[0];
    assert.strictEqual(doc.textBetween(m.from, m.to), 'ANA');
    assert.strictEqual(findAll(doc, 'čć').length, 0);
  });

  await test('page view: one break widget per page after the first, inside a dialogue when it continues (MORE)/(CONT\'D)', () => {
    const { buildDecorations } = require('../src/renderer/src/pages');
    const d = fountain.parse(SAMPLE);
    const pm = convert.toPM(d);
    const result = paginate({ blocks: convert.fromPM(pm) }, { paper: 'letter', sceneNumbers: true });
    const set = buildDecorations(pm, result, { paper: 'letter', sceneNumbers: true });
    const all = set.find();
    const gaps = all.filter(x => x.spec && x.spec.key && x.spec.key.startsWith('gap:'));
    assert.strictEqual(gaps.length, result.pageCount - 1);
    assert.ok(all.some(x => x.spec && x.spec.key && x.spec.key.startsWith('end:')));
    const nums = all.filter(x => x.type && x.type.attrs && x.type.attrs['data-num']).map(x => x.type.attrs['data-num']);
    assert.ok(nums.includes('7A') && nums.includes('1'), 'scene numbers ' + nums.join(','));
    // a long speech that has to continue on the next page
    const long = { blocks: [B('scene', 'INT. X - DAY')] };
    for (let i = 0; i < 40; i++) long.blocks.push(B('action', 'Line ' + i));
    long.blocks.push(B('character', 'ANA'));
    for (let i = 0; i < 12; i++) long.blocks.push(B('dialogue', 'This is a sentence that goes on. Another one here, and still more words to wrap.'));
    const pm2 = convert.toPM(long);
    const r2 = paginate(long, { paper: 'letter' });
    const deco2 = buildDecorations(pm2, r2, { paper: 'letter' }).find().filter(x => x.spec && x.spec.key && x.spec.key.startsWith('gap:'));
    assert.ok(deco2.some(x => /CONT'D/.test(x.spec.key) && /MORE/.test(x.spec.key)), 'a gap with (MORE)/(CONT\'D): ' + deco2.map(x => x.spec.key).join(' | '));
  });

  await test('performance: a 120-page script converts, paginates and gets its page decorations quickly', () => {
    const { buildDecorations } = require('../src/renderer/src/pages');
    const base = fountain.parse(SAMPLE).blocks;
    const blocks = [];
    while (blocks.length < base.length * 21) blocks.push(...base);
    const pm = convert.toPM({ blocks });
    const t0 = process.hrtime.bigint();
    const runs = 5;
    let pages = 0;
    for (let i = 0; i < runs; i++) {
      const bl = convert.fromPM(pm);
      const r = paginate({ blocks: bl }, { paper: 'letter' });
      buildDecorations(pm, r, { paper: 'letter' });
      stats.suggest({ blocks: bl });
      pages = r.pageCount;
    }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6 / runs;
    console.log(`     ${pages} pages, ${blocks.length} elements: ${ms.toFixed(1)} ms per repagination (debounced, not per keystroke)`);
    assert.ok(pages >= 110, 'only ' + pages + ' pages');
    assert.ok(ms < 250, ms + ' ms');
  });

  await test('i18n: en.json and bs.json have identical key sets, nothing empty', () => {
    const en = Object.keys(i18n.DICTIONARIES.en).sort();
    const bs = Object.keys(i18n.DICTIONARIES.bs).sort();
    assert.deepStrictEqual(bs.filter(k => !en.includes(k)), [], 'only in bs');
    assert.deepStrictEqual(en.filter(k => !bs.includes(k)), [], 'only in en');
    for (const k of bs) assert.ok(String(i18n.DICTIONARIES.bs[k]).length > 0, 'empty bs value ' + k);
  });

  await test('i18n: every key used by index.html, app.js and main.js exists; agreed Bosnian element names', () => {
    const html = read('src/renderer/index.html');
    const src = read('src/renderer/src/app.js') + read('src/main/main.js') + read('src/renderer/src/treatment-view.js') + read('src/renderer/src/ai-suggest.js');
    const keys = new Set([
      ...[...html.matchAll(/data-i18n(?:-label|-placeholder)?="([^"]+)"/g)].map(m => m[1]),
      ...[...src.matchAll(/\bt\('([a-zA-Z][\w.]*)'(?!\s*\+)/g)].map(m => m[1]),
      ...[...src.matchAll(/\b(?:label|labelKey|tip): '([a-z][\w]*\.[\w.]+)'/g)].map(m => m[1]),
      ...model.TYPES.map(x => 'el.' + x),
      ...['letter', 'a4'].flatMap(k => ['page.paper.' + k, 'page.paper.' + k + '.size']),
    ]);
    assert.ok(keys.size > 120, 'found only ' + keys.size + ' keys');
    const missing = [...keys].filter(k => !['en', 'bs'].every(l => String(i18n.DICTIONARIES[l][k] || '').length > 0));
    assert.deepStrictEqual(missing, []);
    const bs = i18n.DICTIONARIES.bs;
    assert.deepStrictEqual(['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot'].map(k => bs['el.' + k]),
      ['Naslov scene', 'Radnja', 'Lik', 'Zagrada', 'Dijalog', 'Prijelaz', 'Kadar']);
    assert.deepStrictEqual(['group.home', 'group.insert', 'group.page', 'group.review'].map(k => bs[k]), ['Početna', 'Umetni', 'Stranica', 'Pregled']);
    i18n.setLanguage('bs');
    assert.strictEqual(i18n.t('status.page', { page: 1, pages: 3 }), 'Stranica 1 od 3');
    i18n.setLanguage('en');
  });

  await test('Dokumenti UI: synced files match ../dokumenti-ui byte for byte; root is dk-root dk-window data-app=skripta', () => {
    const { sync, SOURCE, TARGET, FILES, copyName, MAIN_TARGET, MAIN_FILES } = require('../scripts/sync-ui');
    if (!FILES.every(f => fs.existsSync(path.join(TARGET, copyName(f))))) sync({ quiet: true });
    for (const f of FILES) {
      const copy = fs.readFileSync(path.join(TARGET, copyName(f)));
      if (fs.existsSync(SOURCE)) assert.ok(copy.equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs from ' + SOURCE + ' (run node scripts/sync-ui.js)');
    }
    for (const f of MAIN_FILES) assert.ok(fs.readFileSync(path.join(MAIN_TARGET, copyName(f))).equals(fs.readFileSync(path.join(SOURCE, f))), f + ' differs');
    const html = read('src/renderer/index.html');
    assert.ok(/<html[^>]*class="dk-root dk-window"[^>]*data-app="skripta"/.test(html));
    const at = href => html.indexOf(`href="${href}"`);
    assert.ok(at('build/app.css') < at('generated/tokens.css') && at('generated/tokens.css') < at('generated/components.css') && at('generated/components.css') < at('style.css'));
    const css = fs.readFileSync(path.join(TARGET, 'components.css'), 'utf8') + fs.readFileSync(path.join(TARGET, 'tokens.css'), 'utf8');
    assert.ok(/\[data-app="skripta"\]\{--accent:var\(--skripta\)/.test(css), 'accent mapping for skripta');
    assert.ok(/--skripta: #a4461a;/.test(css), 'skripta accent token');
    // no quick-access icons: every file action is in the File menu (and on its shortcut)
    assert.strictEqual(html.match(/<button[^>]*data-cmd="[^"]+"[^>]*>/g), null);
  });

  await test('Dokumenti UI: style.css uses token variables only; no icon markup in the renderer; every icon name exists in the pack', () => {
    const css = read('src/renderer/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepStrictEqual(css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(white|black|gray|grey)(?![\w-])/g), null);
    const files = ['src/renderer/index.html', 'src/renderer/style.css', ...fs.readdirSync(path.join(root, 'src/renderer/src')).map(f => 'src/renderer/src/' + f)];
    for (const f of files) assert.ok(!/<path\b|<svg\b|<circle\b|<polyline\b/i.test(read(f)), 'icon markup in ' + f);
    const Icons = require('../src/renderer/generated/icons.js');
    const names = new Set([...read('src/renderer/index.html').matchAll(/data-dk-icon="([^"]+)"/g)].map(m => m[1]).concat([...read('src/renderer/src/app.js').matchAll(/iconName: '([^']+)'/g)].map(m => m[1])));
    assert.ok(names.size > 25, names.size + ' icons');
    assert.deepStrictEqual([...names].filter(n => !Icons.has(n)), []);
  });

  await test('Open Recent: newest first, unique, max 10, no temporary files', () => {
    const r = require('../src/main/recent');
    const mac = { pathImpl: path.posix }; // macOS paths on every platform (the Windows rules: 'windows: …' tests)
    let list = [];
    for (let i = 1; i <= 12; i++) list = r.addRecent(list, `/Users/x/Documents/s${i}.fountain`, mac);
    assert.strictEqual(list.length, 10);
    assert.strictEqual(list[0], '/Users/x/Documents/s12.fountain');
    list = r.addRecent(list, '/Users/x/Documents/s5.fountain', mac);
    assert.strictEqual(list[0], '/Users/x/Documents/s5.fountain');
    for (const t of ['/var/folders/xy/T/a.fountain', '/private/var/folders/xy/T/a.fountain', '/tmp/a.fountain', '/Users/x/skripta-smoke-1/a.fountain']) assert.strictEqual(r.addRecent([], t, mac).length, 0, t);
    // this machine's temp folder, as main.js passes it (on macOS it is also one of the built-in folders)
    assert.strictEqual(r.addRecent([], path.join(os.tmpdir(), 'a.fountain'), { tmpDirs: [os.tmpdir()] }).length, 0);
    if (!WIN) assert.strictEqual(r.addRecent([], path.join(os.tmpdir(), 'a.fountain')).length, 0);
  });

  await test('save-all targets: Fountain in place; an .fdx not kept as .fdx and untitled scripts get a new .fountain', () => {
    const { saveTarget, untitledName } = require('../src/main/save-target');
    const exists = f => ['/w/Draft.fountain', '/docs/' + untitledName(new Date(2026, 0, 2, 3, 4, 5)) + '.fountain'].includes(f);
    const pathImpl = path.posix; // macOS paths on every platform (the Windows rules: 'windows: …' tests)
    assert.strictEqual(saveTarget({ filePath: '/w/a.fountain', canSaveInPlace: true }, { exists, pathImpl }), '/w/a.fountain');
    assert.strictEqual(saveTarget({ filePath: '/w/Draft.fdx', canSaveInPlace: false }, { exists, pathImpl }), '/w/Draft 2.fountain');
    assert.strictEqual(saveTarget({ filePath: '/w/Kept.fdx', canSaveInPlace: true }, { exists, pathImpl }), '/w/Kept.fdx');
    assert.strictEqual(saveTarget({ filePath: null }, { documentsDir: '/docs', now: new Date(2026, 0, 2, 3, 4, 5), exists, pathImpl }), '/docs/Untitled 2026-01-02 030405 2.fountain');
  });

  await test('settings: show title page and show summaries default on, saved and read back; bad values fall back', () => {
    const { sanitize, BASE } = require('../src/main/settings-schema');
    const d = { ...BASE, language: 'en', paper: 'a4' };
    const fresh = sanitize(null, d);
    assert.strictEqual(fresh.showTitlePage, true);
    assert.ok(!('showSummaries' in sanitize({ showSummaries: false }, d)), 'the old Show summaries setting is dropped');
    assert.ok(!('sceneNumbers' in sanitize({ sceneNumbers: false }, d)), 'the old Scene numbers setting is dropped');
    const saved = JSON.parse(JSON.stringify(sanitize({ ...fresh, showTitlePage: false }, d)));
    assert.strictEqual(sanitize(saved, d).showTitlePage, false);
    assert.strictEqual(sanitize({ showTitlePage: 'no' }, d).showTitlePage, true);
    for (const lang of ['en', 'bs']) for (const k of ['menu.view.showTitlePage', 'review.titlePage', 'review.showTitlePage', 'ins.titlePageTip', 'tp.placeholder']) assert.ok(i18n.DICTIONARIES[lang][k], lang + ' ' + k);
    assert.strictEqual(i18n.DICTIONARIES.bs['menu.view.showTitlePage'], 'Prikaži naslovnu stranicu');
    assert.strictEqual(i18n.DICTIONARIES.bs['review.showTitlePage'], 'Prikaži naslovnu stranicu');
    assert.strictEqual(i18n.DICTIONARIES.bs['review.titlePage'], 'Naslovna stranica');
    // the Review button opens the dialog; the checkbox is the only toggle
    const app = read('src/renderer/src/app.js');
    assert.ok(/id: 'btn-review-titlepage'[^\n]*onClick: openTitlePage/.test(app));
    assert.ok(/makeCheckbox\(\{ id: 'chk-titlesheet'[^\n]*showTitlePage: on/.test(app));
  });

  await test('default paper: Letter in the US and Canada, A4 elsewhere', () => {
    const { defaultPaper } = require('../src/main/paper');
    assert.strictEqual(defaultPaper(['en-US']), 'letter');
    assert.strictEqual(defaultPaper(['fr-CA']), 'letter');
    assert.strictEqual(defaultPaper(['bs-BA']), 'a4');
    assert.strictEqual(defaultPaper(['en-GB']), 'a4');
    assert.strictEqual(defaultPaper(['en']), 'a4');
  });

  await test('package.json: GPL-3.0-only, bundle id, Electron 45, ProseMirror and the font bundled (devDependencies); LICENSE is the GPL v3 text', () => {
    const pkg = require('../package.json');
    assert.strictEqual(pkg.license, 'GPL-3.0-only');
    assert.strictEqual(pkg.bundleId, 'app.omnitask.Skripta');
    assert.strictEqual(pkg.productName, 'Skripta');
    assert.strictEqual(pkg.version, '1.1.5');
    assert.strictEqual(pkg.author, 'OMNITASK d.o.o. Sarajevo');
    assert.ok(/^\^?45\./.test(pkg.devDependencies.electron));
    for (const d of ['prosemirror-model', 'prosemirror-state', 'prosemirror-view', 'prosemirror-history', 'prosemirror-keymap', 'prosemirror-commands', '@fontsource/courier-prime']) assert.ok(pkg.devDependencies[d], d);
    assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length, 'no runtime dependencies');
    const lic = read('LICENSE');
    assert.ok(/GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/.test(lic) && !/AFFERO/.test(lic));
    assert.strictEqual(require('crypto').createHash('sha256').update(lic).digest('hex'), '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986', 'gnu.org gpl-3.0.txt');
    assert.strictEqual(pkg.copyright, 'Copyright © 2026 OMNITASK d.o.o. Sarajevo');
    assert.deepStrictEqual(pkg.repository, { type: 'git', url: 'https://github.com/omnitaskba/dokumenti' });
    // a fresh clone: `npm ci && npm test` copies the shared files and fetches Electron's binary first
    assert.strictEqual(pkg.scripts.test, 'node scripts/sync-ui.js && node node_modules/electron/install.js && node test/run.js');
  });

  await test('third-party notices: every bundled package with its licence (ProseMirror MIT, Courier Prime OFL-1.1); no AGPL', async () => {
    const b = await require('../scripts/bundle').analyse();
    const n = require('../scripts/notices').build({ bundle: b, publicRelease: true });
    const names = n.entries.map(e => e.name);
    for (const p of ['prosemirror-model', 'prosemirror-view', '@fontsource/courier-prime']) assert.ok(names.includes(p), p + ' missing from notices');
    assert.ok(/SIL OPEN FONT LICENSE/i.test(n.text));
    assert.ok(!n.entries.some(e => /AGPL/.test(e.licence || '')), 'AGPL in the bundle');
    assert.ok(/GNU General Public License/.test(n.source));
    // SOURCE.txt (and the About window) name the repository
    assert.ok(n.source.includes(require('../package.json').repository.url), 'SOURCE.txt names the repository');
  });

  await test('bundle: exactly one copy of each ProseMirror package (two copies break decorations)', async () => {
    const b = await require('../scripts/bundle').analyse();
    const files = Object.keys(b.metafile.inputs).filter(f => /node_modules\/prosemirror-[a-z]+\/dist\/index\./.test(f));
    const pkgs = files.map(f => f.match(/prosemirror-[a-z]+/)[0]);
    assert.strictEqual(new Set(pkgs).size, pkgs.length, files.join(', '));
  });

  await test('About: About strings present in en and bs', () => {
    for (const lang of ['en', 'bs']) for (const k of ['about.title', 'about.version', 'about.version.dev', 'about.licence', 'about.source.url', 'about.source.offer', 'about.button.licence', 'about.button.notices', 'about.viewer.licence', 'about.viewer.notices', 'about.viewer.missing']) assert.ok(i18n.DICTIONARIES[lang][k], lang + ' ' + k);
    assert.ok(/General Public License v3/.test(i18n.DICTIONARIES.en['about.licence']) && !/Affero/.test(i18n.DICTIONARIES.en['about.licence']));
  });

  // ------------------------------------------------------------------ report form + opt-in diagnostics (shared support module)
  const { execFileSync } = require('child_process');
  const gen = p => require(path.join(root, 'src', 'main', 'generated', p));

  await test('support: shared self-test (validation, fallback URL, allow-list, scrubbing, queue, batches, opt-out, delete, stub integration)', () => {
    const script = path.join(root, '..', 'dokumenti-ui', 'support', 'test.js');
    if (!fs.existsSync(script)) return;
    const out = execFileSync(process.execPath, [script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.match(out, /support self-test: \d+ passed, 0 failed/);
  });

  await test('support: generated copies against a local stub (feedback + diagnostics for app=skripta; never the real server)', async () => {
    const server = gen('support-server.js'), fbc = gen('feedback-core.js'), dc = gen('diagnostics-core.js'), stubs = gen('stub-server.js');
    const stub = await stubs.start();
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      const payload = fbc.buildPayload({ app: 'skripta', type: 'problem', title: 'Crash on save', description: 'Saving a script with dual dialogue closes the app.', appVersion: require('../package.json').version, os: 'macOS 15.1', locale: 'en' });
      const o = fbc.outcome(await server.request('POST', server.serverBase(env) + '/api/feedback', payload));
      assert.strictEqual(o.kind, 'ok');
      let st = {};
      const dir = path.join(tmp, 'diag');
      const client = dc.createClient({ app: 'skripta', dir, getState: () => st, setState: s => { st = s; },
        info: () => ({ appVersion: require('../package.json').version, build: '', os: 'macOS 15.1', arch: 'arm64', locale: 'bs' }), env, allowNetwork: () => true });
      client.track('file.save');
      assert.ok(!fs.existsSync(dir), 'off: nothing written');
      client.optIn();
      client.track('format.bold');
      client.file({ action: 'save', format: 'fountain', ok: true, size: 2000 });
      client.file({ action: 'save', format: 'pdf', ok: true, size: 90000 });
      client.file({ action: 'open', format: 'fdx', ok: false, errorClass: 'SyntaxError', size: 100 });
      assert.ok(gen('feedback-core.js').APPS.includes('skripta'));
      assert.deepStrictEqual(await client.flush(), { sent: 1 });
      const body = stub.requests.find(r => r.path === '/api/diagnostics').body;
      assert.deepStrictEqual(stubs.checkDiagnostics(body), { accepted: 5, dropped: 0 });
      assert.deepStrictEqual(await client.deleteData(), { ok: true });
    } finally { await stub.close(); }
  });

  await test('support: the offered report in Skripta (failed open/save/print boxes carry the offer; element sequence around the cursor without text; leak test)', () => {
    const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
    assert.match(main, /if \(!TEST_MODE \|\| SMOKE\) await support\.failureBox\(null, \{ type: 'error', message: t\('dialog\.openFailed'/);
    assert.match(main, /else await support\.failureBox\(doc\.win, \{ type: 'error', message: t\('dialog\.saveFailed'\), detail \}\);/);
    assert.match(main, /if \(!TEST_MODE\) await support\.failureBox\(doc\.win, \{ type: 'error', message: t\(kind === 'pdf'/);
    const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'app.js'), 'utf8');
    assert.match(app, /support\.setReportContext\(\(\) => \(\{\s*script: support\.pmSequence \? support\.pmSequence\(view && view\.state, \{ around: 20 \}\)/);
    // the real schema, a script full of markers: the sequence has types and lengths only
    const vm = require('vm');
    const sandbox = { document: { visibilityState: 'visible', hasFocus: () => true }, devicePixelRatio: 1, innerWidth: 1000, innerHeight: 700 };
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'src', 'renderer', 'generated', 'support-settings.js'), 'utf8'), sandbox);
    const fx = require(path.join(root, '..', 'dokumenti-ui', 'support', 'report-fixtures.js'));
    const { Schema } = require('prosemirror-model');
    const { EditorState, TextSelection } = require('prosemirror-state');
    const schema = new Schema({ nodes: { doc: { content: 'block+' }, text: { group: 'inline' },
      scene: { group: 'block', content: 'text*' }, action: { group: 'block', content: 'text*' }, character: { group: 'block', content: 'text*' }, dialogue: { group: 'block', content: 'text*' } } });
    const blocks = [];
    for (let i = 0; i < 30; i++) for (const [n, x] of [['scene', 'INT. KUĆA IVANA HORVATA - NOĆ'], ['character', 'IVAN HORVAT'], ['dialogue', 'Plata Ivan 58302917, Sarajevo, ivan@example.com'], ['action', 'Tajna Povjerljivo Zmajevac']]) blocks.push(schema.node(n, null, [schema.text(x)]));
    const doc = schema.node('doc', null, blocks);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, doc.content.size - 3) });
    const seq = JSON.parse(JSON.stringify(sandbox.DokumentiSupport.pmSequence(state, { around: 20 })));
    assert.deepStrictEqual(fx.leaks(seq), []);
    assert.strictEqual(seq.count, 120);
    assert.ok(seq.items.length === 21 && seq.items.every(it => /^(scene|character|dialogue|action)$/.test(it.n) && Number.isInteger(it.x)));
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('support/report-core.js'));
  });

  await test('support: Skripta wiring (Help menu, About button, file events, fixed usage ids, settings entry default off, Settings section)', () => {
    const main = read('src/main/main.js');
    assert.match(main, /report: support\.menuItem\(\)/); // Help ▸ Report… (src/main/menu.js puts it in Help on every platform)
    assert.match(read('src/main/menu.js'), /id: 'help', role: 'help', label: t\('menu\.help'\), submenu: report \? \[report\] : \[\]/);
    assert.match(main, /report: support\.aboutReport\(\)/);
    assert.match(main, /app: 'skripta'/);
    assert.match(main, /support\.afterLaunch\(/);
    assert.ok(main.indexOf('support.afterLaunch(') > main.indexOf("if (SMOKE_HOST) return"), 'no prompt in smoke / save-all runs');
    // every file event: only action, format, ok, error, size, plus for a failure the stage, the window, the path and
    // box (the path only lets support-main read the file's structural fingerprint; it is never sent; box: the app shows
    // its own message box, where the offer to send a report goes)
    const events = [...main.matchAll(/support\.fileEvent\((\{[^}]*\})\)/g)].map(m => m[1]);
    assert.ok(events.length >= 5, events.length + ' file events');
    for (const ev of events) {
      const keys = [...ev.matchAll(/(\w+):/g)].map(m => m[1]);
      assert.deepStrictEqual(keys.filter(k => !['action', 'format', 'ok', 'error', 'size', 'stage', 'window', 'path', 'box'].includes(k)), [], ev);
      if (/path:/.test(ev)) assert.match(ev, /ok: false/, 'a path only with a failure');
      assert.match(ev, /action: '(open|save)'/);
    }
    assert.ok(events.some(e => /format: 'pdf'/.test(e)));
    // usage ids: a static table of fixed strings matching the module's pattern (no argument ever reaches track())
    const app = read('src/renderer/src/app.js');
    const usage = Function('return ' + /const USAGE = (\{[\s\S]*?\});/.exec(app)[1])();
    const { COMMAND_RE } = gen('diagnostics-core.js');
    const ids = [...new Set(Object.values(usage))];
    for (const id of ids) { assert.match(id, COMMAND_RE); assert.match(id, /^[a-z0-9._-]{1,60}$/); }
    for (const id of ['file.save', 'format.bold', 'element.scene-heading', 'view.treatment', 'file.export-pdf', 'file.export-treatment-pdf', 'titlepage.open']) assert.ok(ids.includes(id), id);
    const buttons = Function('return ' + /const BUTTON_COMMAND = (\{[\s\S]*?\});/.exec(app)[1])();
    for (const c of Object.values(buttons)) assert.ok(usage[c], 'button command without a usage id: ' + c);
    for (const call of app.match(/(?<!\.)\btrack\([^)]*\)/g)) assert.match(call, /^track\(USAGE\[[\w'\[\]: +]+\]\)$/, call); // always a lookup in the static table
    const html = read('src/renderer/index.html');
    assert.ok(html.indexOf('generated/support-settings.js') > 0 && html.indexOf('generated/support-settings.js') < html.indexOf('build/app.js'));
    assert.match(html, /id="settings-diagnostics"/);
    const { sanitize, BASE } = require('../src/main/settings-schema');
    const d = sanitize(null, { ...BASE, language: 'en', paper: 'a4', diagnostics: { asked: false, enabled: false, installId: null } });
    assert.deepStrictEqual(d.diagnostics, { asked: false, enabled: false, installId: null }, 'diagnostics off by default');
    assert.deepStrictEqual(sanitize({ diagnostics: { enabled: true, installId: 'x' } }, d).diagnostics, { asked: false, enabled: true, installId: null });
    assert.strictEqual(i18n.DICTIONARIES.bs['menu.help'], 'Pomoć');
    assert.match(read('src/main/smoke.js'), /generated\/support-smoke/);
  });

  // ------------------------------------------------------------------ Microsoft Store package (shared store-win.js)
  await test('store: npm run store:win builds the Store package via the shared store-win.js (self-test: identity, version, file types, assets)', () => {
    const script = path.join(root, '..', 'dokumenti-ui', 'scripts', 'store-win.js');
    if (!fs.existsSync(script)) return;
    assert.match(execFileSync(process.execPath, [script, '--self-test'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), /store self-test: \d+ passed/);
    const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pj.scripts['store:win'], 'node scripts/build.js --win --store');
    const build = fs.readFileSync(path.join(root, 'scripts', 'build.js'), 'utf8');
    assert.ok(build.includes("const store = process.argv.includes('--store') ? storeWin().preflight({ root, pkg }) : null;"), 'identity checked before packaging');
    assert.ok(build.includes("if (store) { await storeWin().build({ root, pkg, appDir: dir, pre: store }); return; }"));
    // the same "Open with" types as the setup.exe
    const types = require(script).fileTypesFromNsh(path.join(root, 'scripts', 'installer-win.nsh'), 'Skripta').map(t => t.ext);
    assert.ok(types.length > 0);
  });

  // ------------------------------------------------------------------ in-app updater (shared update module)
  await test('update: shared self-test (versions, parsing, allow-lists, schedule, prompt policy, state machine, Windows download, stub)', () => {
    const script = path.join(root, '..', 'dokumenti-ui', 'update', 'test.js');
    if (!fs.existsSync(script)) return;
    assert.match(execFileSync(process.execPath, [script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), /update self-test: \d+ passed, 0 failed/);
  });

  await test('update: generated copies against the local update stub (no real server); only version/platform/arch in the query', async () => {
    const core = gen('update-core.js'), server = gen('support-server.js'), stubs = gen('update-stub-server.js');
    const version = require('../package.json').version;
    const stub = await stubs.start({ latest: '99.0.0' });
    try {
      const env = { DOKUMENTI_SERVER: stub.base };
      for (const [platform, arch, kind] of [['darwin', 'arm64', 'squirrel-mac'], ['win32', 'x64', 'installer']]) {
        stub.latest = '99.0.0';
        const r = core.parseResponse(await server.request('GET', core.checkUrl({ app: 'skripta', version, platform, arch }, env), undefined, { timeoutMs: 5000 }), { app: 'skripta', current: version, platform }, env);
        assert.strictEqual(r.update, true, platform);
        assert.strictEqual(r.auto && r.auto.kind, kind, platform);
        assert.match(r.download, /^https:\/\/github\.com\/omnitaskba\/dokumenti\/releases\/.*Skripta-99\.0\.0/);
      }
      stub.latest = null;
      assert.deepStrictEqual(core.parseResponse(await server.request('GET', core.checkUrl({ app: 'skripta', version, platform: 'darwin', arch: 'arm64' }, env)), { app: 'skripta', current: version, platform: 'darwin' }, env),
        { ok: true, update: false, latest: version });
      for (const q of stub.requests) { assert.match(q.path, /^\/api\/updates\/skripta$/); assert.deepStrictEqual(Object.keys(q.query).sort(), ['arch', 'platform', 'version']); }
      assert.strictEqual(server.networkAllowed({ testMode: true, env: {} }), false);
    } finally { await stub.close(); }
  });

  await test('update: Skripta wiring (menu item after About on both platforms, one save-all routine, Settings block, smoke, sync lists, report button)', () => {
    const main = read('src/main/main.js');
    assert.match(main, /require\('\.\/generated\/update-main'\)\(\{\s*app: 'skripta', pkg: require\('\.\.\/\.\.\/package\.json'\), dataApp: 'skripta', testMode: TEST_MODE/);
    assert.match(main, /settings: \{ get: \(\) => settings\.load\(\)\.updates, set: u => settings\.update\(\{ updates: u \}\) \}/);
    assert.match(main, /saveAll: \(\) => saveAllDocs\(\),/);
    assert.match(main, /prepareQuit: \(\) => \{ quitConfirmed = true; for \(const d of docs\.values\(\)\) d\.forceClose = true; \}/);
    assert.match(main, /async function saveAllAndQuit\(resultPath\) \{[\s\S]{0,120}const result = await saveAllDocs\(\);/);
    assert.strictEqual((main.match(/window\.__skripta\.save\(false\)/g) || []).length, 2, 'one routine (plus the close prompt)');
    assert.match(main, /update: updater\.menuItem\(\)/);
    assert.match(main, /updater\.refresh\(\)/);
    assert.ok(main.indexOf('updater.afterLaunch(') > main.indexOf("if (SMOKE_HOST) return require('./smoke')"), 'no update checks in test runs');
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setting() {} };
    const update = { id: 'checkForUpdates', label: 'Check for Updates…', click() {} };
    const report = { id: 'reportProblem', label: 'Report…', click() {} };
    const tt = k => i18n.translate('en', k);
    const mac = menuTemplate({ platform: 'darwin', t: tt, actions, report, update });
    assert.deepStrictEqual(mac[0].submenu.slice(0, 2).map(i => i.id), ['about', 'checkForUpdates']);
    const win = menuTemplate({ platform: 'win32', t: tt, actions, report, update });
    assert.deepStrictEqual(win.find(m => m.id === 'help').submenu.map(i => i.id || i.type), ['about', 'checkForUpdates', 'separator', 'reportProblem']);
    const { sanitize, BASE } = require('../src/main/settings-schema');
    assert.deepStrictEqual(Object.entries(sanitize(null, { ...BASE, language: 'en', paper: 'a4' }).updates).filter(([k]) => ['auto', 'skipped', 'prompted'].includes(k)), [['auto', true], ['skipped', null], ['prompted', null]]);
    assert.strictEqual(sanitize({ updates: { auto: false } }, { ...BASE }).updates.auto, false);
    const smoke = read('src/main/smoke.js');
    assert.match(smoke, /require\('\.\/generated\/update-smoke'\)\(updater/);
    assert.match(smoke, /async function updateSettingsCheck\(/);
    const html = read('src/renderer/index.html');
    assert.ok(html.indexOf('<div id="settings-updates"></div>') > 0 && html.indexOf('<div id="settings-updates"></div>') < html.indexOf('<div id="settings-diagnostics"></div>'));
    assert.ok(html.indexOf('generated/update-settings.js') > 0 && html.indexOf('generated/update-settings.js') < html.indexOf('build/app.js'));
    const app = read('src/renderer/src/app.js');
    assert.strictEqual((app.match(/mountUpdates\(/g) || []).length, 1);
    const { FILES, MAIN_FILES } = require('../scripts/sync-ui');
    for (const f of ['update.html', 'update.js', 'update-settings.js']) assert.ok(FILES.includes('update/' + f), f);
    for (const f of ['update-main.js', 'update-preload.js', 'update-core.js', 'win-installer.js', 'update-strings.json', 'update-stub-server.js', 'update-smoke.js']) assert.ok(MAIN_FILES.includes('update/' + f), f);
    assert.ok(MAIN_FILES.includes('support/support-server.js'));
    assert.ok(require('../src/renderer/generated/icons.js').has('report'));
  });

  await test('Help tab: last tab of the primary menu, labelled buttons in order, form types; no report button in the tab row', () => {
    const { HELP_CLUSTERS, helpInvoke } = require('../src/renderer/src/help-card');
    assert.deepStrictEqual(HELP_CLUSTERS.map(c => c.map(i => i.id)), [['btn-help-report', 'btn-help-feature'], ['btn-help-updates', 'btn-help-about']]);
    assert.deepStrictEqual(HELP_CLUSTERS.flat().map(i => i.icon), ['report', 'idea', 'update', 'info']);
    assert.deepStrictEqual(helpInvoke(HELP_CLUSTERS[0][0].action), ['support:open-feedback', 'problem']);
    assert.deepStrictEqual(helpInvoke(HELP_CLUSTERS[0][1].action), ['support:open-feedback', 'request']);
    assert.deepStrictEqual(gen('feedback-core.js').TYPES, ['problem', 'request']);
    for (const i of HELP_CLUSTERS.flat()) assert.ok(require('../src/renderer/generated/icons.js').has(i.icon), 'icon ' + i.icon);
    assert.deepStrictEqual(helpInvoke(HELP_CLUSTERS[1][0].action), ['update:check-now']);
    assert.deepStrictEqual(helpInvoke(HELP_CLUSTERS[1][1].action), ['help:about']);
    const usage = Function('return ' + /const USAGE = (\{[\s\S]*?\});/.exec(read('src/renderer/src/app.js'))[1])();
    assert.deepStrictEqual(HELP_CLUSTERS.flat().map(i => i.command && usage[i.command]), ['app.report', 'app.request-feature', 'app.check-updates', 'app.about']);
    const want = { en: ['Help', 'Report a problem', 'Request a feature', 'Check for updates…', 'About Skripta'], bs: ['Pomoć', 'Prijavi problem', 'Zatraži funkciju', 'Provjeri ažuriranja…', 'O aplikaciji Skripta'] };
    for (const lang of ['en', 'bs']) assert.deepStrictEqual(['group.help', ...HELP_CLUSTERS.flat().map(i => i.label)].map(k => i18n.DICTIONARIES[lang][k]), want[lang], lang);
    const html = read('src/renderer/index.html');
    const tabs = [...html.matchAll(/role="tab" id="tab-(\w+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(tabs, ['home', 'insert', 'page', 'treatment', 'review', 'help']);
    assert.match(html, /id="tab-help" data-group="help" aria-controls="options" aria-selected="false" tabindex="-1"/);
    assert.ok(!/data-cmd="report"|tip-report/.test(html), 'no report button in the tab row');
    const app = read('src/renderer/src/app.js');
    assert.match(app, /GROUPS\.help = helpCard\.helpClusters\(\{ updatesInApp: api\.updatesInApp !== false \}\)\.map\(items => cluster\(\.\.\.items\.map\(makeLabelButton\)\)\);/);
    // a Microsoft Store copy (preload updatesInApp false): no "Check for updates…"; otherwise all four
    const { helpClusters } = require('../src/renderer/src/help-card');
    assert.deepStrictEqual(helpClusters().map(c => c.map(i => i.id)), HELP_CLUSTERS.map(c => c.map(i => i.id)));
    assert.deepStrictEqual(helpClusters({ updatesInApp: false }).map(c => c.map(i => i.id)), [['btn-help-report', 'btn-help-feature'], ['btn-help-about']]);
    assert.match(read('src/main/preload.js'), /updatesInApp: ipcRenderer\.sendSync\('update:in-app'\),/);
    assert.match(app, /b\.className = 'dk-labelbtn';/);
    const main = read('src/main/main.js');
    assert.match(main, /handle\('help:about', \(\) => \{ about\.open\(\); return true; \}\);/);
    assert.match(main, /report: support\.menuItem\(\)/);
    assert.match(main, /update: updater\.menuItem\(\)/);
  });

  await test('primary menu layout (shared toolbar.js): rows per tab, balanced, groups whole, at most three rows, then More', () => {
    const { plan, greedy } = require('../src/renderer/generated/toolbar.js');
    // Skripta's Home groups at about their measured widths (px, separator included except on the last): undo / redo,
    // element picker, bold / italic / underline, dual / centred, Script | Treatment; drop = app.js data-dk-drop (the group's index)
    const SEP = 13;
    const W = [70, 160, 106, 330, 190];
    const items = W.map((w, i) => ({ w: i === W.length - 1 ? w : w + SEP, sep: i === W.length - 1 ? 0 : SEP, drop: i }));
    const seq = items.map((it, i) => ({ i, w: i === items.length - 1 ? it.w - it.sep : it.w }));
    for (let avail = 200; avail <= 1400; avail += 10) {
      const r = plan({ items, gap: 4, available: avail, maxRows: 3, moreWidth: 76 });
      assert.ok(r.rows.length >= 1 && r.rows.length <= 3, avail + 'px: ' + r.rows.length + ' rows');
      const shown = r.rows.flat().filter(i => i !== 'more');
      assert.deepStrictEqual([...shown, ...r.hidden].sort((a, b) => a - b), [0, 1, 2, 3, 4], avail + 'px: every group once');
      assert.deepStrictEqual(shown, [...shown].sort((a, b) => a - b), avail + 'px: order kept');
      if (r.hidden.length) {
        assert.strictEqual(r.rows.flat().pop(), 'more', avail + 'px: More ends the last row');
        assert.ok(!r.hidden.includes(0), avail + 'px: undo / redo stay in the strip');
      } else {
        assert.strictEqual(r.rows.length, greedy(seq, avail, 4).length, avail + 'px');
        if (r.width !== null) assert.deepStrictEqual(greedy(seq, r.width, 4), r.rows, avail + 'px');
      }
    }
    assert.deepStrictEqual(plan({ items, gap: 4, available: 576 }), plan({ items, gap: 4, available: 576 }));
    // the old "same layout on every tab" rule is gone from the shared code
    assert.strictEqual(require('../src/renderer/generated/toolbar.js').decide, undefined);
    const css = read('src/renderer/generated/components.css');
    assert.ok(!/dk-toolbar__primary|dk-toolbar__groups|data-multirow|data-stacked/.test(css));
  });

  await test('primary menu: the old file panel is gone; its actions are in the File menu (en/bs), no quick access, Home starts with undo / redo', () => {
    const html = read('src/renderer/index.html');
    const app = read('src/renderer/src/app.js');
    const css = read('src/renderer/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/id="filebar"|id="groups"|dk-toolbar__primary|dk-toolbar__groups|role="tabpanel"/.test(html), 'no file panel / old layout any more');
    assert.ok(!/#filebar|#groups|data-stacked|data-multirow/.test(css + app), 'no old layout CSS or code');
    // the strip: never padding-right, flex-wrap or align-content from app CSS (the shared layout owns them)
    for (const rule of css.match(/#options[^{]*\{[^}]*\}/g) || []) {
      const [sel, body] = rule.split('{');
      if (/^#options\s*$/.test(sel.trim()) || /^#options\s*,/.test(sel.trim())) assert.ok(!/padding-right|padding:|flex-wrap|align-content/.test(body), rule);
    }
    assert.match(html, /<header id="bar" class="dk-toolbar">\s*<div id="tabrow" class="dk-tabrow">\s*<button type="button" id="filebtn" class="dk-filebtn">/);
    assert.match(html, /<div id="options" class="dk-panel dk-toolbar__options" role="toolbar"/);
    assert.ok(html.indexOf('generated/toolbar.js') < html.indexOf('generated/filemenu.js') && html.indexOf('generated/filemenu.js') < html.indexOf('build/app.js'));
    const { FILES } = require('../scripts/sync-ui');
    assert.ok(FILES.includes('filemenu.js') && FILES.includes('toolbar.js'));
    // no quick-access icons: the tab row is the File button and the tabs only
    assert.ok(!/id="quick"|dk-quick|data-dk-quick/.test(html), 'no quick-access icons');
    assert.match(html, /id="tab-help"[^\n]*\n\s*<\/div>\s*<\/div>/);
    // the File menu: every action of the old file panel plus treatment print / export; three groups; labels in en and bs
    const fileMenu = /const FILE_MENU = \[([\s\S]*?)\n\];/.exec(app)[1];
    const ids = [...fileMenu.matchAll(/id: '(\w+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(ids, ['new', 'open', 'save', 'saveAs', 'print', 'exportPdf', 'printTreatment', 'exportTreatmentPdf', 'settings']);
    assert.strictEqual((fileMenu.match(/separatorBefore: true/g) || []).length, 2, 'three groups');
    for (const id of ids.filter(i => i !== 'new' && i !== 'open')) assert.ok(new RegExp(`case '${id}'`).test(app), 'command ' + id);
    const keys = [...fileMenu.matchAll(/labelKey: '([\w.]+)'/g)].map(m => m[1]);
    const want = {
      en: ['New', 'Open…', 'Save', 'Save As…', 'Print…', 'Export as PDF…', 'Print Treatment…', 'Export Treatment as PDF…', 'Settings…'],
      bs: ['Novo', 'Otvori…', 'Sačuvaj', 'Sačuvaj kao…', 'Štampaj…', 'Izvezi kao PDF…', 'Štampaj Treatment…', 'Izvezi Treatment kao PDF…', 'Postavke…'],
    };
    for (const lang of ['en', 'bs']) assert.deepStrictEqual(keys.map(k => i18n.DICTIONARIES[lang][k]), want[lang], lang);
    assert.deepStrictEqual(['menu.file', 'toolbar.more'].map(k => i18n.DICTIONARIES.bs[k]), ['Datoteka', 'Više']);
    assert.ok(!('toolbar.quick' in i18n.DICTIONARIES.en) && !('toolbar.quick' in i18n.DICTIONARIES.bs), 'unused string left: toolbar.quick');
    // Home starts with undo / redo; every tab's groups get a More priority; the strip is the shared layout's
    const home = /GROUPS\.home = \[([\s\S]*?)\n {2}\];/.exec(app)[1];
    assert.deepStrictEqual([...home.matchAll(/id: '(btn-[\w-]+)'/g)].map(m => m[1]).slice(0, 2), ['btn-undo', 'btn-redo']);
    assert.match(app, /window\.DokumentiToolbar\.attach\(strip, \{ maxRows: 3, moreLabel: \(\) => t\('toolbar\.more'\) \}\)/);
    assert.match(app, /window\.DokumentiFileMenu\.attach\(\$\('filebtn'\)/);
    // the find bar follows the strip's height (it changes without a window resize)
    assert.match(app, /new ResizeObserver\(\(\) => \{ if \(!findbar\.hidden\) placeFindbar\(\); \}\)\.observe\(\$\('bar'\)\)/);
    // the old smoke check of the two-panel toolbar is gone; the new one checks rows, the tab row and the File menu
    const smoke = read('src/main/smoke.js');
    assert.ok(!/toolbarWidthCheck|data-multirow|#filebar|#groups/.test(smoke));
    assert.match(smoke, /async function primaryMenuCheck\(/);
  });

  await test('test runs never take the focus: windows shown inactive, reveal() does not focus in test mode', () => {
    const main = read('src/main/main.js');
    const reveal = /function reveal\(win\) \{([\s\S]*?)\n\}/.exec(main)[1];
    assert.strictEqual(reveal.split('\n')[1].trim(), 'if (TEST_MODE) { win.showInactive(); return; }');
    // the only .show() / .focus() on a window in main.js are reveal()'s own
    const outside = main.replace(/function reveal\(win\) \{[\s\S]*?\n\}/, '');
    assert.deepStrictEqual(outside.match(/\.win\.(show|focus)\(\)|\bwin\.focus\(\)|[^.]\bwin\.show\(\)(?!;?\s*\)\))/g) || [], [], 'show/focus outside reveal()');
    assert.ok(!/app\.focus\(|moveTop\(|osascript|System Events/.test(main + read('src/main/smoke.js')));
    for (const m of main.matchAll(/once\('ready-to-show', \(\) => ([^\n]+)/g)) assert.ok(/TEST_MODE \? \w+\.showInactive\(\)/.test(m[1]), m[1]);
    // the smoke drives the page with sendInputEvent / executeJavaScript only, never webContents.focus()
    assert.ok(!/wc\.focus\(\)|webContents\.focus\(\)|\.win\.focus\(\)/.test(read('src/main/smoke.js').replace(/\/\/.*$/gm, '')));
  });

  // ------------------------------------------------------------------ Windows port (pure parts; nothing runs on Windows here)
  await test('windows: menu template per platform (no app menu, Settings + Exit in File, About in Help, no Window menu, & doubled)', () => {
    const { menuTemplate } = require('../src/main/menu');
    const actions = { send: c => () => c, about() {}, settings() {}, newDoc() {}, open() {}, close() {}, setting() {} };
    const tt = (k) => (k === 'menu.file.titlePage' ? 'Title & cover…' : i18n.translate('en', k));
    const report = { id: 'reportProblem', label: 'Report a problem or request a feature…', click() {} };
    const mac = menuTemplate({ platform: 'darwin', t: tt, actions, report });
    const win = menuTemplate({ platform: 'win32', t: tt, actions, report });
    assert.strictEqual(mac[0].label, 'Skripta');
    assert.ok(mac.some(m => m.role === 'windowMenu'));
    assert.ok(!win.some(m => m.label === 'Skripta' || m.role === 'windowMenu'));
    const file = win.find(m => m.id === 'file').submenu;
    assert.deepStrictEqual(file.slice(-3).map(i => i.id || i.type), ['settings', 'separator', 'quit']);
    assert.strictEqual(file.find(i => i.id === 'quit').label, 'Exit');
    const help = win.find(m => m.id === 'help').submenu;
    assert.deepStrictEqual(help.map(i => i.id || i.type), ['about', 'separator', 'reportProblem']);
    assert.strictEqual(file.find(i => i.id === 'titlePage').label, 'Title && cover…');
    assert.strictEqual(mac.find(m => m.id === 'file').submenu.find(i => i.id === 'titlePage').label, 'Title & cover…');
    const accel = (tpl, id) => { let hit = null; const walk = items => items.forEach(i => { if (i.id === id) hit = i; if (Array.isArray(i.submenu)) walk(i.submenu); }); walk(tpl); return hit && hit.accelerator; };
    assert.deepStrictEqual(['redo', 'findReplace', 'findNext', 'findPrevious', 'addSummary', 'el-scene', 'dual', 'treatment', 'pageBreak'].map(id => accel(win, id)),
      ['Ctrl+Y', 'Ctrl+H', 'F3', 'Shift+F3', 'Ctrl+Shift+Y', 'CmdOrCtrl+1', 'CmdOrCtrl+D', 'Shift+CmdOrCtrl+T', 'CmdOrCtrl+Enter']);
    assert.deepStrictEqual(['redo', 'findReplace', 'addSummary'].map(id => accel(mac, id)), ['Shift+CmdOrCtrl+Z', 'Alt+CmdOrCtrl+F', 'Alt+CmdOrCtrl+S']);
    assert.strictEqual(i18n.DICTIONARIES.bs['menu.file.exit'], 'Izlaz');
  });

  await test('windows: shortcut labels and keys (Ctrl for ⌘, no Ctrl+Alt = AltGr, F3, Ctrl+H, Ctrl+Shift+Y)', () => {
    const sc = require('../src/shared/shortcuts');
    assert.deepStrictEqual(['⌘1', '⌘7', '⌘D', '⇧⌘T', '⌥⌘S', '⌥⌘F', '⇧⌘Z', '⌘↩', '⇧⌘E', '⌘,', '⌘G', '⇧⌘G', '⌘−'].map(m => sc.label(m, 'win32')),
      ['Ctrl+1', 'Ctrl+7', 'Ctrl+D', 'Ctrl+Shift+T', 'Ctrl+Shift+Y', 'Ctrl+H', 'Ctrl+Y', 'Ctrl+Enter', 'Ctrl+Shift+E', 'Ctrl+,', 'F3', 'Shift+F3', 'Ctrl+-']);
    assert.strictEqual(sc.label('⌥⌘S', 'darwin'), '⌥⌘S');
    const ev = (o) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
    assert.strictEqual(sc.windowShortcut(ev({ key: 'h', code: 'KeyH', ctrlKey: true }), 'win32'), 'findReplace');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'F3' }), 'win32'), 'findNext');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'F3', shiftKey: true }), 'win32'), 'findPrevious');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true }), 'win32'), 'addSummary');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true }), 'win32', { inEditor: true }), null);
    assert.strictEqual(sc.windowShortcut(ev({ key: 'f', code: 'KeyF', ctrlKey: true, altKey: true }), 'win32'), null, 'AltGr+F types a character');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'f', code: 'KeyF', metaKey: true }), 'win32'), null);
    assert.strictEqual(sc.windowShortcut(ev({ key: 'ƒ', code: 'KeyF', metaKey: true, altKey: true }), 'darwin'), 'findReplace');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'f', code: 'KeyF', ctrlKey: true }), 'darwin'), null);
    assert.strictEqual(sc.summaryKey('win32'), 'Mod-Shift-y');
    assert.strictEqual(sc.summaryKey('darwin'), 'Mod-Alt-s');
  });

  await test('windows: command-line files (Explorer "Open with", second instance), paths with drive letters', () => {
    const platform = require('../src/main/platform');
    const exists = new Set(['C:\\Scripts\\Film.fountain', 'D:\\Draft.fdx']);
    const files = platform.argvFiles(['C:\\Program Files\\Skripta\\Skripta.exe', '--allow-file-access-from-files', 'C:\\Scripts\\Film.fountain', '..\\Draft.fdx', '--result', 'C:\\r.json', 'missing.fountain'],
      { cwd: 'D:\\Work', isFile: f => exists.has(f), platform: 'win32' });
    assert.deepStrictEqual(files, ['C:\\Scripts\\Film.fountain', 'D:\\Draft.fdx']);
    assert.strictEqual(platform.quitWhenAllWindowsClosed('win32'), true);
    assert.strictEqual(platform.quitWhenAllWindowsClosed('darwin'), false);
    const r = require('../src/main/recent');
    assert.deepStrictEqual(r.addRecent(['C:\\Users\\a\\Film.fountain'], 'c:\\users\\a\\film.fountain', { pathImpl: path.win32 }), ['c:\\users\\a\\film.fountain']);
    assert.ok(r.isTempPath('C:\\Users\\a\\AppData\\Local\\Temp\\x.fountain', ['c:\\users\\a\\appdata\\local\\temp'], path.win32));
    const { saveTarget } = require('../src/main/save-target');
    assert.strictEqual(saveTarget({ filePath: 'D:\\Scripts\\Draft.fdx' }, { pathImpl: path.win32, exists: f => f === 'D:\\Scripts\\Draft.fountain' }), 'D:\\Scripts\\Draft 2.fountain');
    assert.match(saveTarget({ filePath: null }, { pathImpl: path.win32, documentsDir: 'C:\\Users\\a\\Documents', exists: () => false }), /^C:\\Users\\a\\Documents\\Untitled \d{4}-\d{2}-\d{2} \d{6}\.fountain$/);
    const { defaultPaper } = require('../src/main/paper');
    assert.deepStrictEqual(['en-US', 'en_US', 'fr-CA', 'bs-BA', 'hr-HR', 'de-DE', 'en-GB'].map(l => defaultPaper([l])), ['letter', 'letter', 'letter', 'a4', 'a4', 'a4', 'a4']);
  });

  await test('windows: CRLF + BOM files keep their style when saved (main uses src/shared/textfile.js); --save-all-and-quit and --install are macOS only', () => {
    const main = read('src/main/main.js');
    assert.match(read('src/main/open-file.js'), /textfile\.decode\(decodeUtf8\(buf\)\)/);
    assert.match(main, /const body = format === 'fdx' \? payload\.fdx : fountain\.applyFrame\(payload\.fountain, style\.frame\);\n  const text = textfile\.encode\(body, style\);/);
    assert.match(read('src/main/open-file.js'), /fountain\.frame\(text\)/);
    assert.match(main, /if \(SAVE_ALL && process\.platform !== 'darwin'\)/);
    // not in a Microsoft Store copy (the package gives the identity there; shared update-core isStoreCopy)
    assert.match(main, /if \(process\.platform === 'win32' && !require\('\.\/generated\/update-core'\)\.isStoreCopy\(\)\) app\.setAppUserModelId\(require\('\.\.\/\.\.\/package\.json'\)\.bundleId\);/);
    assert.match(main, /if \(process\.platform === 'darwin'\) \{\s*doc\.win\.setDocumentEdited/);
    const build = read('scripts/build.js');
    assert.match(build, /if \(process\.platform !== 'darwin'\) throw new Error\('the macOS build, --release and --install need macOS/);
    const textfile = require('../src/shared/textfile');
    const raw = '\ufeffINT. A - DAY\r\n\r\nText.\r\n';
    const d = textfile.decode(raw);
    assert.strictEqual(textfile.encode(fountain.serialize(fountain.parse(d.text)), d), raw);
  });

  await test('windows: installer registers .fountain and .fdx as "Open with" candidates only; build scripts and test checklist present', () => {
    const nsh = read('scripts/installer-win.nsh');
    for (const ext of ['fountain', 'fdx']) assert.match(nsh, new RegExp(`SkriptaType "${ext}"`));
    assert.match(nsh, /OpenWithProgids/);
    assert.ok(!/WriteRegStr SHCTX "Software\\Classes\\\.\$\{EXT\}" ""/.test(nsh), 'never the default value of .<ext>');
    const cfg = require('../scripts/installer-win').config({ root, pkg: require('../package.json'), outDir: tmp });
    assert.strictEqual(cfg.appId, 'app.omnitask.Skripta');
    assert.strictEqual(cfg.nsis.perMachine, false);
    assert.ok(!cfg.fileAssociations);
    const pkg = require('../package.json');
    assert.strictEqual(pkg.devDependencies['electron-builder'], '26.18.1');
    for (const s of ['build:win', 'installer:win', 'icon:win']) assert.ok(pkg.scripts[s], s);
    assert.ok(fs.existsSync(path.join(root, 'docs', 'WINDOWS-TESTING.md')));
  });

  await test('closing a window: closes only when clean, saved, or after Don\'t Save (lifecycle.js, wired in main.js)', () => {
    const lc = require('../src/main/lifecycle');
    assert.strictEqual(lc.onClose({ dirty: false }), 'close');
    assert.strictEqual(lc.onClose({ dirty: true }), 'prompt');
    assert.strictEqual(lc.onClose({ dirty: true, prompting: true }), 'wait', 'a second close while the prompt is open does nothing');
    assert.strictEqual(lc.onClose({ dirty: true, forceClose: true }), 'close');
    // every window kind (untitled / titled .fountain / .fdx) goes through the same answer: the save result decides
    for (const kind of ['untitled', 'fountain', 'fdx']) {
      assert.strictEqual(lc.afterPrompt({ response: lc.SAVE, saved: true }), 'close', kind + ': saved');
      assert.strictEqual(lc.afterPrompt({ response: lc.SAVE, saved: false }), 'stay', kind + ': Save As cancelled, fdx question cancelled or write failed');
      assert.strictEqual(lc.afterPrompt({ response: lc.DONT_SAVE }), 'close', kind + ": Don't Save");
      assert.strictEqual(lc.afterPrompt({ response: lc.CANCEL }), 'stay', kind + ': Cancel / Esc');
    }
    assert.strictEqual(lc.afterPrompt({ response: lc.SAVE, saved: 'yes' }), 'stay');
    assert.strictEqual(lc.afterPrompt({ response: undefined }), 'stay');
    assert.strictEqual(lc.afterPrompt({}), 'stay');
    // empty untitled window reuse
    assert.strictEqual(lc.canReuseUntitled({ pristine: true }), true);
    assert.strictEqual(lc.canReuseUntitled({ pristine: false }), false, 'undo history or title page data');
    assert.strictEqual(lc.canReuseUntitled({ pristine: null }), false, 'page did not answer');
    assert.strictEqual(lc.canReuseUntitled({ touched: true, pristine: true }), false, 'edited, then undone');
    assert.strictEqual(lc.canReuseUntitled({ dirty: true, pristine: true }), false);
    assert.strictEqual(lc.canReuseUntitled({ filePath: '/a.fountain', pristine: true }), false);
    const main = read('src/main/main.js');
    assert.match(main, /decision = lifecycle\.afterPrompt\(\{ response, saved \}\)/);
    assert.match(main, /if \(decision !== 'close' \|\| doc\.win\.isDestroyed\(\)\) return;\n  doc\.forceClose = true;/);
    assert.match(main, /const reuse = await freshUntitled\(\);/);
    assert.match(main, /if \(dirty\) doc\.touched = true;/);
    assert.match(read('src/renderer/src/app.js'), /isPristine: \(\) => .*undoDepth\(view\.state\) === 0 && redoDepth\(view\.state\) === 0/);
    // the updater installs only after every script was saved; a failed save keeps the app running
    assert.match(read('src/main/generated/update-main.js'), /if \(!r\.ok\) \{\n      dispatch\(\{ type: 'saveFailed'/);
    assert.match(main, /isDirty: \(\) => anyDirty\(\),/);
  });

  await test('quit is all or nothing: lifecycle.resolveQuit over several windows', async () => {
    const lc = require('../src/main/lifecycle');
    const run = async (wins) => {
      const asked = [];
      const r = await lc.resolveQuit(wins, {
        isDirty: w => w.dirty,
        ask: async w => { asked.push(w.name); if (w.answer === 'throw') throw new Error('x'); return w.answer; },
        save: async w => { if (w.save === 'throw') throw new Error('disk'); return w.save; },
      });
      return { quit: r.quit, saved: r.saved.map(w => w.name), discarded: r.discarded.map(w => w.name), stoppedAt: r.stoppedAt && r.stoppedAt.name, asked };
    };
    const W = (name, dirty, answer, save) => ({ name, dirty, answer, save });
    assert.deepStrictEqual(await run([W('a', false), W('b', true, lc.SAVE, true), W('c', true, lc.CANCEL)]), { quit: false, saved: ['b'], discarded: [], stoppedAt: 'c', asked: ['b', 'c'] });
    assert.deepStrictEqual(await run([W('a', false), W('b', true, lc.SAVE, true), W('c', true, lc.DONT_SAVE)]), { quit: true, saved: ['b'], discarded: ['c'], stoppedAt: null, asked: ['b', 'c'] });
    assert.deepStrictEqual(await run([W('a', true, lc.DONT_SAVE), W('b', true, lc.SAVE, false), W('c', true, lc.SAVE, true)]), { quit: false, saved: [], discarded: ['a'], stoppedAt: 'b', asked: ['a', 'b'] }, 'Save As cancelled = Cancel; c never asked');
    assert.deepStrictEqual(await run([W('a', true, lc.SAVE, 'throw')]), { quit: false, saved: [], discarded: [], stoppedAt: 'a', asked: ['a'] }, 'failed write = Cancel');
    assert.deepStrictEqual(await run([W('a', true, 'throw')]), { quit: false, saved: [], discarded: [], stoppedAt: 'a', asked: ['a'] });
    assert.deepStrictEqual(await run([W('a', false), W('b', false)]), { quit: true, saved: [], discarded: [], stoppedAt: null, asked: [] });
    assert.deepStrictEqual(await run([]), { quit: true, saved: [], discarded: [], stoppedAt: null, asked: [] });
    const main = read('src/main/main.js');
    assert.match(main, /app\.on\('before-quit', \(e\) => \{\n  if \(quitConfirmed \|\| secondary \|\| SMOKE\) return;/);
    assert.match(main, /e\.preventDefault\(\);\n  if \(!resolvingQuit\) resolveQuitThenQuit\(\);/);
    assert.match(main, /if \(!result\.quit\) return;\n  quitConfirmed = true;\n  for \(const d of docs\.values\(\)\) d\.forceClose = true;\n  app\.quit\(\);/);
    assert.match(main, /prepareQuit: \(\) => \{ quitConfirmed = true;/);
  });

  await test('updater isDirty: asks every page now (lifecycle.anyDirty); main\'s cached flag only when a page does not answer', async () => {
    const lc = require('../src/main/lifecycle');
    const run = (docs) => lc.anyDirty(docs, { askPage: async d => { if (d.page === 'throw') throw new Error('timeout'); return d.page; }, cached: d => d.cached });
    assert.strictEqual(await run([{ page: false, cached: false }, { page: true, cached: false }]), true, 'an edit main has not heard of yet');
    assert.strictEqual(await run([{ page: false, cached: true }]), false, 'undone back to the saved text: the page is right, the cache is stale');
    assert.strictEqual(await run([{ page: 'throw', cached: true }]), true);
    assert.strictEqual(await run([{ page: null, cached: false }, { page: 'throw', cached: false }]), false);
    assert.strictEqual(await run([]), false);
    const main = read('src/main/main.js');
    assert.match(main, /isDirty: \(\) => anyDirty\(\),/);
    assert.match(main, /askPage: d => withTimeout\(d\.win\.webContents\.executeJavaScript\('window\.__skripta \? window\.__skripta\.isDirty\(\) : null'\)/);
    assert.match(main, /support\.afterLaunch\(docWindow\);/);
    assert.match(main, /updater\.afterLaunch\(docWindow\);/);
    assert.match(main, /report: support\.menuItem\(\)/);
  });

  await test('undo / redo from anywhere in the window except text fields with their own undo', () => {
    const sc = require('../src/shared/shortcuts');
    const ev = (o) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
    const z = { key: 'z', code: 'KeyZ' };
    for (const [platform, mod] of [['darwin', { metaKey: true }], ['win32', { ctrlKey: true }]]) {
      assert.strictEqual(sc.windowShortcut(ev({ ...z, ...mod }), platform), 'undo', platform);
      assert.strictEqual(sc.windowShortcut(ev({ ...z, ...mod, shiftKey: true, key: 'Z' }), platform), 'redo', platform);
      assert.strictEqual(sc.windowShortcut(ev({ ...z, ...mod }), platform, { inEditor: true }), null, 'ProseMirror handles it');
      assert.strictEqual(sc.windowShortcut(ev({ ...z, ...mod }), platform, { inField: true }), null, 'the field undoes');
    }
    assert.strictEqual(sc.windowShortcut(ev({ key: 'y', code: 'KeyY', ctrlKey: true }), 'win32'), 'redo');
    assert.strictEqual(sc.windowShortcut(ev({ key: 'y', code: 'KeyY', metaKey: true }), 'darwin'), null);
    assert.strictEqual(sc.windowShortcut(ev({ key: 'z', code: 'KeyZ', ctrlKey: true }), 'darwin'), null);
    assert.strictEqual(sc.windowShortcut(ev({ key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true }), 'win32'), 'addSummary');
    const app = read('src/renderer/src/app.js');
    assert.match(app, /case 'undo': return inTextField\(\) \? document\.execCommand\('undo'\) : run\(undo\);/);
    assert.match(app, /inField: inTextField\(\)/);
  });

  await test('unsaved marker: dirty means "differs from the last opened or saved state" (saved-state.js)', () => {
    const { EditorState } = require('prosemirror-state');
    const { history, undo, redo } = require('prosemirror-history');
    const convert = require('../src/renderer/src/convert');
    const fountain = require('../src/shared/fountain');
    const { createSavedState } = require('../src/renderer/src/saved-state');
    const src = fs.readFileSync(path.join(root, 'samples', 'lonely-bot.fountain'), 'utf8');
    const parsed = fountain.parse(src);
    let state = EditorState.create({ doc: convert.toPM(parsed), plugins: [history()] });
    const saved = createSavedState();
    const tp = { ...parsed.titlePage };
    saved.mark(state.doc, tp);
    const apply = cmd => { cmd(state, tr => { state = state.apply(tr); }); };
    assert.strictEqual(saved.differs(state.doc, tp), false);
    state = state.apply(state.tr.insertText('x', 3));
    assert.strictEqual(saved.differs(state.doc, tp), true);
    apply(undo);
    assert.strictEqual(saved.differs(state.doc, tp), false, 'undo back to the saved text is clean');
    apply(redo);
    assert.strictEqual(saved.differs(state.doc, tp), true, 'redo is dirty again');
    state = state.apply(state.tr.delete(3, 4)); // typed then deleted by hand: same text, clean
    assert.strictEqual(saved.differs(state.doc, tp), false);
    assert.strictEqual(saved.differs(state.doc, { ...tp, title: 'Other' }), true, 'title page edit');
    assert.strictEqual(saved.differs(state.doc, { ...tp, extra: [...(tp.extra || [])] }), false);
    state = state.apply(state.tr.insertText('y', 3));
    saved.mark(state.doc, tp); // saved with the edit
    apply(undo);
    assert.strictEqual(saved.differs(state.doc, tp), true, 'undo past a save is dirty');
    // cheap enough for a 120-page script: one comparison after a one-character edit
    const big = { titlePage: parsed.titlePage, blocks: Array.from({ length: 40 }, () => parsed.blocks).flat() };
    let bs = EditorState.create({ doc: convert.toPM(big) });
    const s2 = createSavedState();
    s2.mark(bs.doc, big.titlePage);
    bs = bs.apply(bs.tr.insertText('x', bs.doc.child(0).nodeSize + 1));
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < 100; i++) s2.differs(bs.doc, big.titlePage);
    const ms = Number(process.hrtime.bigint() - t0) / 1e8;
    console.log(`     (${bs.doc.childCount} elements: ${ms.toFixed(3)} ms per comparison)`);
    assert.ok(ms < 2, ms + ' ms');
    const app = read('src/renderer/src/app.js');
    assert.match(app, /if \(tr\.docChanged\) \{\n    refreshDirty\(\);/);
    assert.match(app, /if \(ok\) \{ markSaved\(snapshot\.doc, snapshot\.titlePage\); refreshDirty\(true\); \}/);
  });

  await test('save and open errors: a friendly line with the file name only (save-error.js, en/bs)', () => {
    const se = require('../src/main/save-error');
    const E = (code) => Object.assign(new Error(code + ": operation not permitted, rename '/Users/x/.a.fountain.skripta-1.tmp' -> '/Users/x/a.fountain'"), { code });
    const want = { EACCES: 'permission', EPERM: 'permission', EROFS: 'permission', EBUSY: 'busy', ETXTBSY: 'busy', ENOSPC: 'full', EDQUOT: 'full', ENOENT: 'missing', EIO: 'generic', '': 'generic' };
    for (const [code, k] of Object.entries(want)) assert.strictEqual(se.saveErrorKey(code ? E(code) : new Error('x')), 'dialog.saveError.' + k, code);
    assert.strictEqual(se.saveErrorKey(null), 'dialog.saveError.generic');
    assert.strictEqual(se.openErrorKey(E('ENOENT')), 'dialog.openError.missing');
    assert.strictEqual(se.openErrorKey(E('EACCES')), 'dialog.openError.permission');
    assert.strictEqual(se.openErrorKey({ skriptaUnsupported: true }), 'dialog.openError.unsupported');
    assert.strictEqual(se.openErrorKey({ skriptaUnreadable: true, code: 'ENOENT' }), 'dialog.openError.unreadable');
    assert.strictEqual(se.openErrorKey(new Error('x')), 'dialog.openError.generic');
    for (const lang of ['en', 'bs']) {
      const strings = JSON.parse(read(`src/i18n/${lang}.json`));
      const t = (key, vars) => strings[key].replace(/\{(\w+)\}/g, (_m, v) => vars[v]);
      for (const key of [...se.SAVE_ERROR_KEYS, ...se.OPEN_ERROR_KEYS]) {
        assert.ok(strings[key], lang + ' ' + key);
        const line = t(key, { name: 'a.fountain' });
        assert.ok(!/\/Users|EPERM|rename '|\{name\}/.test(line), line);
      }
      assert.ok(se.saveErrorDetail(E('EPERM'), 'a.fountain', t).includes('a.fountain'));
    }
    const main = read('src/main/main.js');
    assert.ok(!/detail: e\.message/.test(main), 'no raw system message in a dialog');
    assert.match(main, /const detail = saveError\.openErrorDetail\(e, path\.basename\(file\), t\)/);
    assert.match(main, /const detail = saveError\.saveErrorDetail\(e, path\.basename\(target\), t\);/);
    assert.match(main, /result\.errors\.push\(e\.friendly \? e\.message : saveError\.saveErrorDetail\(e, path\.basename\(label\), t\)\);/);
    assert.match(main, /try \{ writeOut\(target, pdf\); \}/); // writeAtomic, or in a Mac App Store copy writeInPlace
  });

  await test('a failed save leaves no temp file and the original byte for byte (write-file.js); leftovers never in Open Recent', () => {
    const { writeAtomic, tempName, isTempFile } = require('../src/main/write-file');
    const dir = fs.mkdtempSync(path.join(tmp, 'ro-'));
    const target = path.join(dir, 'readonly-a3.fountain');
    const original = Buffer.from('Title: Keep\r\n\r\nINT. A - DAY\r\n', 'utf8');
    fs.writeFileSync(target, original);
    // rename fails (injected), as when the target is locked or read-only on Windows
    const failing = { ...fs, renameSync: () => { throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); } };
    assert.throws(() => writeAtomic(target, 'new text', { fsImpl: failing }), /EPERM/);
    assert.ok(fs.readFileSync(target).equals(original));
    assert.deepStrictEqual(fs.readdirSync(dir), ['readonly-a3.fountain'], 'temp file removed');
    // a read-only folder on macOS: the temp write itself fails, nothing is left either
    if (process.platform !== 'win32') {
      fs.chmodSync(dir, 0o555);
      try {
        let err = null;
        try { writeAtomic(target, 'new text'); } catch (e) { err = e; }
        assert.ok(err && ['EACCES', 'EPERM'].includes(err.code), String(err));
      } finally { fs.chmodSync(dir, 0o755); }
      assert.ok(fs.readFileSync(target).equals(original));
      assert.deepStrictEqual(fs.readdirSync(dir), ['readonly-a3.fountain']);
    }
    writeAtomic(target, 'saved');
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'saved');
    assert.deepStrictEqual(fs.readdirSync(dir), ['readonly-a3.fountain']);
    assert.ok(isTempFile(tempName(target, 4242)) && !isTempFile(target));
    const r = require('../src/main/recent');
    assert.deepStrictEqual(r.addRecent([], path.join(dir, '.a.fountain.skripta-123.tmp')), []);
    assert.deepStrictEqual(r.existingRecent(['/x/.a.fountain.skripta-9.tmp', '/x/a.fountain'], () => true), ['/x/a.fountain']);
    assert.match(read('src/main/open-file.js'), /if \(!OPENABLE\.includes\(e\) \|\| isTempFile\(file\)\)/);
  });

  await test('opening: one checked entry point (open-file.js readScript) for every route; refused files open nothing', () => {
    const of = require('../src/main/open-file');
    const dir = fs.mkdtempSync(path.join(tmp, 'open-'));
    const w = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
    const fdxText = require('../src/shared/fdx').serialize(require('../src/shared/fountain').parse(read('samples/lonely-bot.fountain')));
    const refused = {
      'trunc.fdx': '<?xml version="1.0"?>\n<FinalDraft DocumentType="Script" Version="5"><Content><Paragraph Type="Action"><Text>Half',
      'bin.fdx': Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x12, 0x99, 0x00, 0x01, 0x02]),
      'html.fdx': '<html><body>x</body></html>',
      'empty.fdx': '',
      'bin.fountain': Buffer.from([0x49, 0x4e, 0x54, 0x00, 0xff]),
      'latin1.fountain': Buffer.from('INT. CAFÉ - DAN\n', 'latin1'),
      'template.fdx': fdxText.replace('DocumentType="Script"', 'DocumentType="Template"'),
      'x.docx': 'PK',
      '.a.fountain.skripta-12.tmp': 'INT. A - DAY\n',
    };
    for (const [name, data] of Object.entries(refused)) {
      const f = w(name, data);
      const before = fs.readFileSync(f);
      let err = null;
      try { of.readScript(f); } catch (e) { err = e; }
      assert.ok(err && (err.skriptaUnreadable || err.skriptaUnsupported), name + ' refused');
      assert.ok(fs.readFileSync(f).equals(before), name + ' untouched');
    }
    let missing = null; try { of.readScript(path.join(dir, 'gone.fountain')); } catch (e) { missing = e; }
    assert.strictEqual(missing.code, 'ENOENT');
    // accepted: Fountain LF / CRLF / BOM, an empty Fountain file, FDX LF / CRLF / BOM
    const lf = 'Title: T\n\nINT. A - DAY\n\nHi.\n';
    assert.strictEqual(of.readScript(w('lf.fountain', lf)).text, lf);
    const crlf = of.readScript(w('crlf.fountain', '\uFEFF' + lf.replace(/\n/g, '\r\n')));
    assert.deepStrictEqual([crlf.text, crlf.style.eol, crlf.style.bom], [lf, '\r\n', true]);
    const empty = of.readScript(w('empty.fountain', ''));
    assert.deepStrictEqual([empty.text, empty.format, empty.canSaveInPlace], ['', 'fountain', true]);
    for (const [name, t] of [['a.fdx', fdxText], ['b.fdx', fdxText.replace(/\n/g, '\r\n')], ['c.fdx', '\uFEFF' + fdxText]]) {
      const r = of.readScript(w(name, t));
      assert.deepStrictEqual([r.format, r.canSaveInPlace, r.importedEmpty], ['fdx', false, false], name);
    }
    assert.strictEqual(of.readScript(w('hollow.fdx', '<FinalDraft DocumentType="Script"><Content><Paragraph Type="Action"><Text></Text></Paragraph></Content></FinalDraft>')).importedEmpty, true);
    // an empty import is never written over its source except through the Save dialog
    const lc = require('../src/main/lifecycle');
    assert.strictEqual(lc.blocksEmptyImportOverwrite({ emptyImportOf: '/s/a.fdx' }, '/s/a.fdx'), true);
    assert.strictEqual(lc.blocksEmptyImportOverwrite({ emptyImportOf: '/s/a.fdx' }, '/s/a.fountain'), false);
    assert.strictEqual(lc.blocksEmptyImportOverwrite({ emptyImportOf: null }, '/s/a.fdx'), false);
    assert.strictEqual(lc.blocksEmptyImportOverwrite({ emptyImportOf: 'C:\\S\\A.fdx' }, 'c:\\s\\a.FDX', path.win32), true);
    // every route goes through openPath -> loadFile -> readScript, and nothing else reads a script
    const main = read('src/main/main.js');
    const routes = {
      'File ▸ Open (dialog)': /if \(!r\.canceled\) for \(const \[i, f\] of r\.filePaths\.entries\(\)\) await openPath\(f, \{ bookmark: \(r\.bookmarks \|\| \[\]\)\[i\] \|\| null \}\);/,
      'command line (launch)': /await openFiles\(files\);/,
      'second launch': /if \(files\.length\) \{ openFiles\(files\); return; \}/,
      'macOS open-file / Dock drop': /if \(appReady\) openFiles\(\[file\]\);\n  else pendingOpen\.push\(file\);/,
      'drag and drop onto a window': /handle\('file:open-dropped', async \(_doc, paths\) => \{\n    for \(const f of [^\n]*\) await openPath\(f\);/,
      'Open Recent': /click: \(\) => openPath\(f\),/,
      'files delivered before ready': /const files = \[\.\.\.pendingOpen, \.\.\.argvFiles\(process\.argv\)\];/,
    };
    for (const [name, re] of Object.entries(routes)) assert.match(main, re, name);
    assert.match(main, /async function openFiles\(files\) \{\n  for \(const f of files\) await openPath\(f\);\n  if \(docs\.size === 0 && !SMOKE\) createWindow\(\);/);
    assert.match(main, /const loadFile = file => openFile\.readScript\(file\);/);
    assert.strictEqual((main.match(/[^.]loadFile\(/g) || []).length, 1, 'loadFile called only in openPath');
    assert.match(main, /async function openPath\(file, \{ bookmark = null \} = \{\}\) \{[\s\S]*?loaded = loadFile\(file\);/);
    assert.deepStrictEqual((main.match(/readFileSync\([^)]*\)/g) || []).sort(), ["readFileSync(path.join(__dirname, '..', 'renderer', 'generated', 'tokens.css')", "readFileSync(resultPath, 'utf8')"].sort(), 'no other file reads in main.js');
    assert.ok(!/fdxLib|fdx\.parse/.test(main));
    assert.match(read('src/main/preload.js'), /openDropped: \(files\) => ipcRenderer\.invoke\('file:open-dropped'/);
    assert.match(read('src/renderer/src/app.js'), /if \(window\.skripta\.openDropped\) window\.skripta\.openDropped\(\[\.\.\.e\.dataTransfer\.files\]\);/);
    // refused: no window, no Open Recent entry (noteRecent comes after the check), friendly message
    assert.match(main, /return null;\n  \}\n  noteRecent\(file, bookmark\);/);
  });

  await test('Save dialogs: default name, folder, extension and filters for every path (save-dialog.js), both platforms', () => {
    const { saveDialogOptions, withExtension, safeName } = require('../src/main/save-dialog');
    const t = k => ({ 'tr.fileSuffix': 'Treatment', 'filter.pdf': 'PDF', 'filter.fountain': 'Fountain', 'filter.fdx': 'Final Draft' }[k]);
    const cases = [
      // [platform path, kind, doc, want defaultPath, want first filter ext]
      [path.posix, 'script', { filePath: null }, '/Users/a/Documents/Untitled 2.fountain', 'fountain'],
      [path.posix, 'script', { filePath: '/s/Film.fountain', format: 'fountain', canSaveInPlace: true }, '/s/Film.fountain', 'fountain'],
      [path.posix, 'script', { filePath: '/s/Draft.fdx', format: 'fdx', canSaveInPlace: false }, '/s/Draft.fountain', 'fountain'],
      [path.posix, 'script', { filePath: '/s/Draft.fdx', format: 'fdx', canSaveInPlace: true }, '/s/Draft.fdx', 'fdx'],
      [path.posix, 'pdf', { filePath: '/s/Film.fountain' }, '/s/Film.pdf', 'pdf'],
      [path.posix, 'treatment', { filePath: '/s/Film.fountain' }, '/s/Film - Treatment.pdf', 'pdf'],
      [path.posix, 'pdf', { filePath: null }, '/Users/a/Documents/Untitled 2.pdf', 'pdf'],
      [path.win32, 'script', { filePath: null }, 'C:\\Users\\a\\Documents\\Untitled 2.fountain', 'fountain'],
      [path.win32, 'script', { filePath: 'D:\\S\\Draft.FDX', format: 'fdx', canSaveInPlace: true }, 'D:\\S\\Draft.fdx', 'fdx'],
      [path.win32, 'script', { filePath: 'D:\\S\\Draft.fdx', format: 'fdx', canSaveInPlace: false }, 'D:\\S\\Draft.fountain', 'fountain'],
      [path.win32, 'treatment', { filePath: 'D:\\S\\Film.fountain' }, 'D:\\S\\Film - Treatment.pdf', 'pdf'],
    ];
    for (const [p, kind, doc, want, ext] of cases) {
      const docs = p === path.win32 ? 'C:\\Users\\a\\Documents' : '/Users/a/Documents';
      const o = saveDialogOptions({ kind, doc, untitledName: 'Untitled 2', documentsDir: docs, t, pathImpl: p });
      assert.strictEqual(o.defaultPath, want, JSON.stringify(doc));
      assert.strictEqual(o.filters[0].extensions[0], ext);
      assert.strictEqual(o.ext, ext);
    }
    assert.strictEqual(withExtension('/s/Draft', 'fdx'), '/s/Draft.fdx');
    assert.strictEqual(withExtension('/s/Draft.fountain', 'fdx'), '/s/Draft.fountain');
    assert.strictEqual(withExtension('/s/Out', 'pdf'), '/s/Out.pdf');
    assert.strictEqual(withExtension('/s/Out.PDF', 'pdf'), '/s/Out.PDF');
    assert.strictEqual(safeName('A: B / C?.'), 'A- B - C-');
    const main = read('src/main/main.js');
    assert.ok(!/base \+ \(keepFdx/.test(main));
    assert.strictEqual((main.match(/saveDialogOptions\(\{ kind:/g) || []).length, 2, 'scripts and PDFs use it');
  });

  await test('Open Recent: a refused or vanished file is removed, said in the same message', () => {
    const r = require('../src/main/recent');
    assert.deepStrictEqual(r.removeRecent(['/a/x.fdx', '/a/y.fountain'], '/a/x.fdx'), ['/a/y.fountain']);
    assert.deepStrictEqual(r.removeRecent(['C:\\S\\X.fdx', 'C:\\S\\y.fountain'], 'c:\\s\\x.FDX', { pathImpl: path.win32 }), ['C:\\S\\y.fountain']);
    const main = read('src/main/main.js');
    assert.match(main, /const forgotten = forgetRecent\(file\);\n    const detail = saveError\.openErrorDetail\(e, path\.basename\(file\), t\) \+ \(forgotten \? '\\n\\n' \+ t\('dialog\.openError\.removedFromRecent'\) : ''\);/);
    for (const lang of ['en', 'bs']) assert.ok(JSON.parse(read(`src/i18n/${lang}.json`))['dialog.openError.removedFromRecent']);
  });

  await test('window title: one pure function; Windows "*name.fountain - Skripta", macOS "name — Edited"', () => {
    const { windowTitle } = require('../src/main/platform');
    assert.strictEqual(windowTitle({ platform: 'win32', name: 'Film.fountain' }), 'Film.fountain - Skripta');
    assert.strictEqual(windowTitle({ platform: 'win32', name: 'Film.fountain', dirty: true }), '*Film.fountain - Skripta');
    assert.strictEqual(windowTitle({ platform: 'win32', name: 'Bez naslova', dirty: true }), '*Bez naslova - Skripta');
    assert.strictEqual(windowTitle({ platform: 'linux', name: 'a.fdx' }), 'a.fdx - Skripta');
    assert.strictEqual(windowTitle({ platform: 'darwin', name: 'Film.fountain' }), 'Film.fountain');
    assert.strictEqual(windowTitle({ platform: 'darwin', name: 'Film.fountain', dirty: true, edited: 'Izmijenjeno' }), 'Film.fountain — Izmijenjeno');
    const main = read('src/main/main.js');
    assert.match(main, /win\.on\('page-title-updated', e => e\.preventDefault\(\)\)/);
    assert.match(main, /doc\.win\.setTitle\(platform\.windowTitle\(/);
    assert.strictEqual((main.match(/\.setTitle\(/g) || []).length, 1, 'the title is set in one place');
    assert.match(main, /if \(process\.platform === 'darwin'\) \{\n    doc\.win\.setDocumentEdited\(doc\.dirty\);[^\n]*\n    doc\.win\.setRepresentedFilename/);
  });

  await test('Windows installer: InstallLocation in the uninstall entry, product-name folder on a clean install', () => {
    const nsh = read('scripts/installer-win.nsh');
    assert.match(nsh, /!macro customInstall\n[\s\S]*?WriteRegStr SHCTX "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
    assert.match(nsh, /!macro customInit\n  ReadRegStr \$0 HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\n  !insertmacro GetDParameter \$1/);
    assert.match(nsh, /\$\{AndIf\} \$2 S== "\$\{APP_FILENAME\}"\n    \$\{GetParent\} \$INSTDIR \$2\n    StrCpy \$INSTDIR "\$2\\\$\{PRODUCT_NAME\}"/);
  });

  await test('built Windows app (when present): exe, resources, legal files, fonts, zip and installer', () => {
    const dir = path.join(root, 'dist', 'Skripta-win32-x64');
    if (!fs.existsSync(dir)) { console.log('     (no Windows build yet)'); return; }
    for (const f of ['Skripta.exe', 'resources/app.asar', 'resources/LICENSE', 'resources/THIRD-PARTY-NOTICES.txt', 'resources/SOURCE.txt', 'resources/LICENSE.electron.txt', 'resources/LICENSES.chromium.html', 'resources/build-number.txt']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const exe = fs.readFileSync(path.join(dir, 'Skripta.exe'));
    assert.strictEqual(exe.slice(0, 2).toString(), 'MZ');
    assert.ok(exe.includes(Buffer.from('OMNITASK d.o.o. Sarajevo', 'utf16le')), 'version resource');
    const asar = require('@electron/asar');
    const listing = asar.listPackage(path.join(dir, 'resources', 'app.asar')).map(f => f.replace(/\\/g, '/'));
    assert.ok(listing.some(f => /src\/renderer\/build\/fonts\/courier-prime-latin-ext-400-normal-.*\.woff2$/.test(f)), 'Courier Prime in the bundle');
    // asar looks a file up by the platform's separator (backslashes on Windows)
    const css = asar.extractFile(path.join(dir, 'resources', 'app.asar'), path.join('src', 'renderer', 'build', 'app.css')).toString();
    assert.ok(/url\("?\.\/fonts\//.test(css) && !/file:|\/Users\//.test(css), 'fonts referenced relatively');
    assert.match(read(path.join('dist', 'Skripta-win32-x64', 'resources', 'THIRD-PARTY-NOTICES.txt')), /resources/);
    assert.ok(listing.includes('/src/main/generated/win-installer.js') && listing.includes('/src/main/generated/update-main.js'), 'updater in the Windows build');
  });

  // ------------------------------------------------------------------ Mac App Store copy (process.mas, App Sandbox)
  const execNode = (script, args = []) => require('child_process').execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  await test('Mac App Store copy: updater off, About names the Mac App Store, shared file-access helpers (self-test), synced', () => {
    const core = require('../src/main/generated/update-core');
    const mas = { platform: 'darwin', mas: true };
    assert.strictEqual(core.isStoreCopy(mas), true);
    assert.strictEqual(core.storeKind(mas), 'mac');
    for (const p of [{ platform: 'darwin' }, { platform: 'darwin', mas: false }]) assert.strictEqual(core.isStoreCopy(p), false, JSON.stringify(p));
    // the macOS app menu has no "Check for Updates…" when the updater's menuItem() is null (a store copy)
    const { menuTemplate } = require('../src/main/menu');
    const actions = new Proxy({}, { get: () => () => () => {} });
    const ids = update => menuTemplate({ platform: 'darwin', t: k => k, actions, update })[0].submenu.filter(i => i.id).map(i => i.id);
    assert.ok(!ids(null).includes('checkForUpdates'));
    assert.ok(ids({ id: 'checkForUpdates', label: 'u', click() {} }).includes('checkForUpdates'), 'the direct-download app keeps it');
    const Module = require('module');
    const load = Module._load;
    Module._load = function (r, ...a) { return r === 'electron' ? { app: {}, BrowserWindow: function () {}, ipcMain: { handle() {} } } : load.call(this, r, ...a); };
    let about;
    try { about = require('../src/main/generated/about-main'); } finally { Module._load = load; }
    assert.strictEqual(about.installSource('en', mas), 'Installed from the Mac App Store');
    assert.strictEqual(about.installSource('en', { platform: 'darwin' }), null);
    // the shared helpers: their own self-test, and the generated copy is in the sync list and up to date
    assert.match(execNode(path.join(root, '..', 'dokumenti-ui', 'mas', 'test.js')), /mas self-test: \d+ passed, 0 failed/);
    assert.ok(require('../scripts/sync-ui').MAIN_FILES.includes('mas/mas-files.js'));
    assert.ok(fs.readFileSync(path.join(root, 'src', 'main', 'generated', 'mas-files.js')).equals(fs.readFileSync(path.join(root, '..', 'dokumenti-ui', 'mas', 'mas-files.js'))));
  });

  await test('Mac App Store copy: main.js wiring (no lock, no save-all, bookmarks in Open and Save, access held per window, in-place writes)', () => {
    const main = read('src/main/main.js');
    assert.match(main, /const MAS = masFiles\.isMas\(\);/);
    assert.match(main, /const access = masFiles\.createAccess\(\{ start: MAS \? bm => app\.startAccessingSecurityScopedResource\(bm\) : null \}\);/);
    assert.match(main, /const SAVE_ALL = !MAS && process\.argv\.includes\('--save-all-and-quit'\);/);
    assert.match(main, /const LOCKED = !SMOKE && masFiles\.useSingleInstanceLock\(\{ mas: MAS \}\);\nif \(LOCKED\) \{/);
    assert.equal((main.match(/requestSingleInstanceLock\(/g) || []).length, 1);
    // bookmarks asked for in the Open dialog and the script's Save dialog (not in Export as PDF, which is not reopened)
    assert.equal((main.match(/securityScopedBookmarks: MAS,/g) || []).length, 2);
    assert.match(main, /for \(const \[i, f\] of r\.filePaths\.entries\(\)\) await openPath\(f, \{ bookmark: \(r\.bookmarks \|\| \[\]\)\[i\] \|\| null \}\);/);
    assert.match(main, /bookmark = target === r\.filePath \? r\.bookmark \|\| null : null;/);
    // access: started on open, held by the window, released when it closes and at quit; Save As replaces it
    assert.match(main, /const stop = MAS \? access\.acquire\(/);
    assert.match(main, /access\.hold\(doc, stop\);/);
    assert.match(main, /docs\.delete\(id\); access\.release\(doc\); \}\);/);
    assert.match(main, /if \(MAS && bookmark\) access\.replace\(doc, access\.acquire\(bookmark\)\);/);
    assert.match(main, /app\.on\('will-quit', \(\) => \{ access\.releaseAll\(\); \}\);/);
    // every script and PDF write goes through writeOut (in place in a MAS copy); no direct atomic write left
    assert.match(main, /const writeOut = writerFor\(\{ mas: MAS \}\);/);
    assert.equal((main.match(/writeOut\(target, /g) || []).length, 2);
    assert.ok(!/writeAtomic\(/.test(main));
    // save-all never picks a new file there; untitled Save dialogs never start in the container
    assert.equal((main.match(/documentsDir: app\.getPath\('documents'\), mas: MAS \}\)/g) || []).length, 2);
    assert.match(main, /const dialogDocumentsDir = \(\) => \(MAS \? '' : app\.getPath\('documents'\)\);/);
    assert.equal((main.match(/documentsDir: dialogDocumentsDir\(\)/g) || []).length, 2);
    // no access to a file (e.g. a dropped one): Save falls back to the Save dialog, once
    assert.match(main, /if \(MAS && !saveAs && !doc\.silent && !doc\.forcedTarget[^\n]*\n[^\n]*\n\s*return saveDoc\(doc, payload, true\);/);
    // Open Recent by bookmarks in a MAS copy, never fs.existsSync
    assert.match(main, /const list = MAS \? masFiles\.recentVisible\(s\.recent, s\.bookmarks, \{ mas: true \}\) : recent\.existingRecent\(s\.recent, f => fs\.existsSync\(f\)\);/);
    assert.match(main, /settings\.update\(MAS \? \{ recent: \[\], bookmarks: \{\} \} : \{ recent: \[\] \}\);/);
    // pages never see or set the bookmarks
    assert.match(main, /ipcMain\.handle\('settings:get', \(\) => settings\.forPage\(settings\.load\(\)\)\);/);
    assert.match(main, /delete p\.ai; delete p\.bookmarks; return settings\.forPage\(applySettings\(p\)\);/);
    assert.match(main, /webContents\.send\('settings:changed', settings\.forPage\(s\)\)/);
    assert.match(main, /if \(SMOKE && MAS\) return require\('\.\/smoke'\)\.runMasSmoke\(/);
    assert.equal(typeof require('../src/main/smoke').runMasSmoke, 'function');
  });

  await test('Mac App Store copy: save-all saves in place only; untitled and converted scripts need the Save dialog; the dialog gets no container folder', () => {
    const { saveTarget } = require('../src/main/save-target');
    const { saveDialogOptions } = require('../src/main/save-dialog');
    const exists = () => false;
    const docsDir = '/Users/x/Documents';
    const pathImpl = path.posix; // a Mac App Store copy runs on macOS only: its paths on every platform
    assert.equal(saveTarget({ filePath: '/a/b.fountain', canSaveInPlace: true }, { documentsDir: docsDir, exists, mas: true, pathImpl }), '/a/b.fountain');
    assert.equal(saveTarget({ filePath: '/a/b.fdx', canSaveInPlace: true }, { documentsDir: docsDir, exists, mas: true, pathImpl }), '/a/b.fdx');
    for (const d of [{ filePath: null }, { filePath: '/a/b.fdx', canSaveInPlace: false }]) assert.equal(saveTarget(d, { documentsDir: docsDir, exists, mas: true, pathImpl }), null, JSON.stringify(d));
    // other copies unchanged
    assert.equal(saveTarget({ filePath: '/a/b.fdx', canSaveInPlace: false }, { documentsDir: docsDir, exists, pathImpl }), '/a/b.fountain');
    assert.match(saveTarget({ filePath: null }, { documentsDir: docsDir, exists, pathImpl }), /^\/Users\/x\/Documents\/Untitled /);
    // an untitled script's Save / Export dialog in a MAS copy (documentsDir ''): the file name only
    assert.equal(saveDialogOptions({ kind: 'script', doc: {}, untitledName: 'Untitled 2', documentsDir: '', pathImpl }).defaultPath, 'Untitled 2.fountain');
    assert.equal(saveDialogOptions({ kind: 'pdf', doc: {}, untitledName: 'Untitled', documentsDir: '', pathImpl }).defaultPath, 'Untitled.pdf');
    assert.equal(saveDialogOptions({ kind: 'script', doc: { filePath: '/a/b.fountain' }, documentsDir: '', pathImpl }).defaultPath, '/a/b.fountain');
  });

  await test('Mac App Store copy: writeInPlace writes the same file without a temporary file next to it (works in a folder it may not write)', () => {
    const { writeAtomic, writeInPlace, writerFor } = require('../src/main/write-file');
    assert.strictEqual(writerFor({ mas: true }), writeInPlace);
    assert.strictEqual(writerFor({ mas: false }), writeAtomic);
    assert.strictEqual(writerFor(), writeAtomic);
    const dir = fs.mkdtempSync(path.join(tmp, 'inplace-'));
    const file = path.join(dir, 'script.fountain');
    writeAtomic(file, 'first\n');
    const ino = fs.statSync(file).ino;
    // like the sandbox: the file may be written, its folder may not (a folder's mode bits mean nothing on Windows)
    if (WIN) skippedOnWindows('a read-only folder by mode 0555 (POSIX permission bits); the in-place write is checked');
    else fs.chmodSync(dir, 0o555);
    try {
      if (!WIN) {
        assert.throws(() => writeAtomic(file, 'second\n'), e => ['EACCES', 'EPERM'].includes(e.code), 'the temporary-file save needs the folder');
        assert.equal(fs.readFileSync(file, 'utf8'), 'first\n');
      }
      writeInPlace(file, Buffer.from('second\n'));
      assert.equal(fs.readFileSync(file, 'utf8'), 'second\n');
      assert.equal(fs.statSync(file).ino, ino, 'same file (its bookmark stays valid)');
      assert.deepEqual(fs.readdirSync(dir), ['script.fountain']);
    } finally { if (!WIN) fs.chmodSync(dir, 0o755); }
  });

  await test('Mac App Store copy: settings keep bookmarks (validated, only for Open Recent entries, only in a MAS copy), pages never see them', () => {
    const schema = require('../src/main/settings-schema');
    const d = { ...schema.BASE, language: 'en', paper: 'a4' };
    const bm = Buffer.from('bookmark-bytes-for-a').toString('base64');
    const stored = { language: 'en', recent: ['/x/a.fountain', '/x/b.fountain'], bookmarks: { '/x/a.fountain': bm, '/x/b.fountain': 'not a bookmark!', '/x/gone.fountain': bm } };
    assert.ok(!('bookmarks' in schema.sanitize(stored, d)), 'other copies have no bookmarks setting');
    assert.ok(!('bookmarks' in schema.sanitize(stored, d, { mas: false })));
    const m = schema.sanitize(stored, d, { mas: true });
    assert.deepEqual(m.bookmarks, { '/x/a.fountain': bm });
    assert.deepEqual(schema.sanitize({ ...stored, bookmarks: [] }, d, { mas: true }).bookmarks, {}, 'a damaged value falls back to none');
    assert.deepEqual(schema.sanitize(null, d, { mas: true }).bookmarks, {});
    // dropping an entry from Open Recent drops its bookmark
    assert.deepEqual(schema.sanitize({ ...m, recent: ['/x/b.fountain'] }, d, { mas: true }).bookmarks, {});
    const page = schema.forPage(m);
    assert.ok(!('bookmarks' in page) && 'recent' in page && 'ai' in page);
    assert.match(read('src/main/settings.js'), /return schema\.sanitize\(s, defaults\(\), \{ mas: MAS \}\);/);
  });

  await test('Mac App Store build: entitlements (sandbox, user-selected, bookmarks, network client, print; helpers inherit), npm scripts, build.js --mas', () => {
    const plist = require('plist');
    const ent = plist.parse(read('build/entitlements.mas.plist'));
    assert.deepEqual(Object.keys(ent).sort(), ['com.apple.security.app-sandbox', 'com.apple.security.files.bookmarks.app-scope',
      'com.apple.security.files.user-selected.read-write', 'com.apple.security.network.client', 'com.apple.security.print']);
    assert.ok(Object.values(ent).every(v => v === true));
    assert.deepEqual(plist.parse(read('build/entitlements.mas.inherit.plist')), { 'com.apple.security.app-sandbox': true, 'com.apple.security.inherit': true });
    // the build adds the application group and (with a profile) the identifiers, for this app's bundle id
    const sm = require('../../dokumenti-ui/scripts/store-mac');
    const pkg = require('../package.json');
    assert.equal(pkg.bundleId, 'app.omnitask.Skripta');
    const full = sm.appEntitlements(ent, { teamId: '22FX9VSZ3M', bundleId: pkg.bundleId, restricted: true });
    assert.deepEqual(full['com.apple.security.application-groups'], ['22FX9VSZ3M.app.omnitask.Skripta']);
    assert.equal(full['com.apple.application-identifier'], '22FX9VSZ3M.app.omnitask.Skripta');
    assert.equal(full['com.apple.developer.team-identifier'], '22FX9VSZ3M');
    assert.equal(sm.pkgName('Skripta', pkg.version, 'universal'), `Skripta-${pkg.version}-mas.pkg`);
    assert.equal(pkg.scripts['store:mac'], 'node scripts/build.js --mas');
    assert.equal(pkg.scripts['store:mac:sandbox-test'], 'node scripts/build.js --mas --sandbox-test');
    const build = read('scripts/build.js');
    assert.match(build, /storeMac\(\)\.run\(\{ appName: 'Skripta', fileBase: 'Skripta', root, pkg, packageApp \}\)/);
    assert.match(build, /async function packageApp\(\{ arch = 'arm64', publicRelease = false, platform = 'darwin', extendInfo = \{\} \} = \{\}\)/);
    assert.match(build, /\/\^\\\/build\\\/entitlements\\\.\[\\w\.\]\+\\\.plist\$\//, 'no entitlements file inside the app');
  });

  await test('store screenshots (--store-shots): sizes from SKRIPTA_STORE_SHOTS_SIZE / _OUT, a smoke-like run', () => {
    const { size, runStoreShots } = require('../src/main/store-shots');
    assert.strictEqual(typeof runStoreShots, 'function');
    assert.deepStrictEqual(size('1280x800', [1920, 1080]), [1280, 800]);
    assert.deepStrictEqual(size('2560x1600', [1, 1]), [2560, 1600]);
    for (const bad of [undefined, '', '1280', '1280×800', 'x800', '12.5x8']) assert.deepStrictEqual(size(bad, [1920, 1080]), [1920, 1080], String(bad));
    const main = read('src/main/main.js');
    // a store-shots run is a smoke run: throwaway profile, transparent windows shown inactive, no lock
    assert.match(main, /const STORE_SHOTS = process\.argv\.includes\('--store-shots'\);/);
    assert.match(main, /const SMOKE = process\.argv\.includes\('--smoke-test'\) \|\| STORE_SHOTS;/);
    assert.match(main, /if \(STORE_SHOTS\) return require\('\.\/store-shots'\)\.runStoreShots\(\{ files, openPath, applySettings \}\);/);
    // nothing is sent: no AI command in the shots run
    assert.doesNotMatch(read('src/main/store-shots.js'), /suggest|aiRequest|\.ai\(/i);
  });

  await test('built app (when present): legal files in Resources, Info.plist metadata and file types', () => {
    const appDir = path.join(root, 'dist', 'Skripta-darwin-arm64', 'Skripta.app');
    if (!fs.existsSync(appDir)) { console.log('     (no build yet)'); return; }
    for (const f of ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt']) assert.ok(fs.existsSync(path.join(appDir, 'Contents', 'Resources', f)), f);
    const plist = fs.readFileSync(path.join(appDir, 'Contents', 'Info.plist'), 'utf8');
    assert.ok(plist.includes('app.omnitask.Skripta'));
    assert.ok(plist.includes('<string>fountain</string>') && plist.includes('<string>fdx</string>'));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
