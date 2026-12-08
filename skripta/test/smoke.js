'use strict';
// npm run smoke: runs the packaged app's hidden --smoke-test mode on sample.fountain (src/main/smoke.js:
// typing with real key events into the app's own window, never OS-level input), then checks in Node what
// it wrote: the saved .fountain, the PDF (page count = paginate() + title page, Letter size, embedded
// Courier Prime, selectable text) and the .fdx. Then the --save-all-and-quit path.
// Temporary output goes to SKRIPTA_TMP (default: the system temp folder).
// SKRIPTA_SMOKE_ONLY=editing runs only the editing group (src/main/smoke-editing.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const fountain = require('../src/shared/fountain');
const fdx = require('../src/shared/fdx');
const { paginate } = require('../src/shared/paginate');

const root = path.join(__dirname, '..');
const TMP = process.env.SKRIPTA_TMP || os.tmpdir();
const appPath = process.env.SKRIPTA_APP || path.join(root, 'dist', 'Skripta-darwin-arm64', 'Skripta.app');
const bin = path.join(appPath, 'Contents', 'MacOS', 'Skripta');
if (!fs.existsSync(bin)) { console.error(`No packaged app at ${appPath}: run npm run build first.`); process.exit(1); }

const dir = fs.mkdtempSync(path.join(TMP, 'skripta-smoke-'));
const out = path.join(dir, 'saved.fountain');
const sample = path.join(root, 'sample.fountain');
const before = fs.readFileSync(sample);
const shots = path.join(dir, 'shots');
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' (' + detail + ')' : ''}`); };

(async () => {
  // SKRIPTA_SMOKE_ONLY=editing: only the editing group (src/main/smoke-editing.js: caret, selection, deletion,
  // Enter, paste, composition) on sample.fountain; every edit is undone, nothing is saved
  if (process.env.SKRIPTA_SMOKE_ONLY === 'editing') {
    const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 180000, env: { ...process.env, SKRIPTA_TMP: TMP } });
    const line = (r.stdout || '').split('\n').find(l => l.startsWith('SMOKE OK') || l.startsWith('SMOKE FAIL'));
    console.log(line || '(no SMOKE line)\n' + (r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
    check('editing group', r.status === 0 && line && line.startsWith('SMOKE OK'), 'exit ' + r.status);
    check('sample.fountain unchanged', before.equals(fs.readFileSync(sample)));
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  // SKRIPTA_SMOKE_ONLY=saveall[-hide] SKRIPTA_SMOKE_REPEAT=n: run only the save-all section, n times
  if (process.env.SKRIPTA_SMOKE_ONLY) {
    const mode = process.env.SKRIPTA_SMOKE_ONLY === 'saveall-hide' ? 'hide' : '';
    const n = Number(process.env.SKRIPTA_SMOKE_REPEAT) || 1;
    let failedRuns = 0;
    for (let i = 1; i <= n; i++) {
      const before = results.length;
      if (process.env.SKRIPTA_SMOKE_ONLY === 'quit') await quitTest(); else await saveAllTest(mode);
      const bad = results.slice(before).filter(ok => !ok).length;
      if (bad) failedRuns++;
      console.log(`iteration ${i}/${n}: ${bad ? 'FAIL' : 'ok'}`);
    }
    console.log(`\n${n - failedRuns}/${n} iterations passed`);
    process.exit(failedRuns ? 1 : 0);
  }
  const sampleDoc = fountain.parse(before.toString('utf8'));
  const expectPages = paginate(sampleDoc, { paper: 'letter' }).pageCount;
  const env = { ...process.env, SKRIPTA_SMOKE_SHOTS: shots, SKRIPTA_SMOKE_EXPECT_PAGES: String(expectPages), SKRIPTA_TMP: TMP };
  const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 300000, env });
  const lines = (r.stdout || '').split('\n');
  const line = lines.find(l => l.startsWith('SMOKE OK') || l.startsWith('SMOKE FAIL'));
  let data = {};
  try { data = JSON.parse((lines.find(l => l.startsWith('SMOKE DATA ')) || 'SMOKE DATA {}').slice(11)); } catch (e) { /* none */ }
  console.log(line || '(no SMOKE line)\n' + (r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
  const deskLine = lines.find(l => l.startsWith('DESK: '));
  if (deskLine) console.log(deskLine);
  check('app smoke run', r.status === 0 && line && line.startsWith('SMOKE OK'), 'exit ' + r.status);
  console.log('screenshots: ' + shots);
  check('sample.fountain unchanged', before.equals(fs.readFileSync(sample)));

  // saved Fountain
  if (fs.existsSync(out)) {
    const text = fs.readFileSync(out, 'utf8');
    const d = fountain.parse(text);
    const tail = d.blocks.slice(-12).map(b => b.type + ':' + b.runs.map(x => x.text).join(''));
    check('saved .fountain has the typed scene with its element types', ['scene:INT. TRAMVAJ BROJ 3 - NOĆ', 'character:AMRA', 'parenthetical:(tiho)', 'transition:CUT TO:', 'scene:EXT. MOST - DAN'].every(x => tail.includes(x)), tail.slice(0, 4).join(' | '));
    check('saved .fountain keeps the dual dialogue typed with ⌘D and the original script', d.blocks.filter(b => b.dual).length === 3 && d.titlePage.title === 'Zadnji tramvaj' && text.includes('Mujo se nasmiješi'));
    const typedPart = fountain.serialize({ titlePage: sampleDoc.titlePage, blocks: d.blocks.slice(0, sampleDoc.blocks.length) });
    check('the untouched part of the script is saved exactly as it was opened', typedPart === before.toString('utf8'));
  } else check('saved .fountain exists', false, out);

  // PDF
  const pdfPath = out.replace(/\.fountain$/, '.pdf');
  if (fs.existsSync(pdfPath)) {
    const bytes = fs.readFileSync(pdfPath);
    const saved = fountain.parse(fs.readFileSync(out, 'utf8'));
    const pages = paginate(saved, { paper: 'letter' }).pageCount + 1; // + title page
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
    const info = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const p = await pdf.getPage(i);
      const v = p.getViewport({ scale: 1 });
      info.push({ w: Math.round(v.width), h: Math.round(v.height), text: (await p.getTextContent()).items.map(x => x.str).join(' ').replace(/\s+/g, ' ') });
    }
    check('PDF page count = paginate() of the saved script + title page', pdf.numPages === pages, `${pdf.numPages} vs ${pages}`);
    check('PDF pages are US Letter (612 × 792 pt)', info.every(p => p.w === 612 && p.h === 792));
    // (pdf.js splits runs where the font subset changes, e.g. around č and ć: compare without spaces)
    const flat = info.map(p => p.text.replace(/\s+/g, ''));
    check('PDF text is selectable: title page (with "Version 2" above the draft date), scene headings, page numbers', flat[0].includes('Zadnjitramvaj') && flat[0].includes('Version2') && flat[0].indexOf('Version2') < flat[0].indexOf('1.12.2026.') && flat[1].includes('EXT.BAŠČARŠIJA-NOĆ') && /\b2\./.test(info[2].text) && flat.some(p => p.includes('EXT.MOST-DAN')), info[1].text.slice(0, 60));
    check('PDF embeds Courier Prime', /CourierPrime|Courier\s?Prime/.test(bytes.toString('latin1')));
    // every line of page 2 of the PDF is where paginate() put it: the first scene heading on line 1
    const p2 = await pdf.getPage(2);
    const items = (await p2.getTextContent()).items.filter(x => x.str.trim());
    const first = items[0];
    check('PDF line positions follow paginate(): first line 1 in from the top, scene heading 1.5 in from the left', first && Math.abs(first.transform[4] - 108) < 1.5 && Math.abs((792 - first.transform[5]) - 72 - 9) < 4, first && JSON.stringify(first.transform));
    // scene numbers once, left of the heading: "1" on the heading's line, nothing after the heading text
    const rowY = (items.find(x => /^EXT\./.test(x.str)) || {}).transform;
    const onRow = rowY ? items.filter(x => Math.abs(x.transform[5] - rowY[5]) < 1) : [];
    const nums = onRow.filter(x => /^\s*1\s*$/.test(x.str));
    check('PDF scene numbers: once, left of the heading', nums.length === 1 && nums[0].transform[4] < 108, JSON.stringify(onRow.map(x => [x.str, Math.round(x.transform[4])])));
  } else check('PDF exists', false, pdfPath);

  // the script PDF never prints summaries
  if (fs.existsSync(pdfPath)) {
    const txt = fs.readFileSync(pdfPath).length && (await pdfText(pdfPath)).replace(/\s+/g, '');
    check('script PDF does not contain the scene summaries', !txt.includes('Amratrčizazadnjim') && !txt.includes('UMujinojkafaniAmra'));
  }
  // the treatment PDF
  const trPath = out.replace(/\.fountain$/, '-treatment.pdf');
  if (fs.existsSync(trPath)) {
    const pages = await pdfPages(trPath);
    const flat = pages.map(p => p.replace(/\s+/g, ''));
    check('treatment PDF: title page with "Treatment", every page counted, headings, lengths, summaries (also the one typed in the Treatment view)',
      pages.length === data.treatmentPdf.pages && pages.length >= 2 && flat[0].includes('Zadnjitramvaj') && flat[0].includes('Treatment') &&
      flat[1].includes('EXT.BAŠČARŠIJA-NOĆ') && flat[1].includes('3/8') && flat.join('').includes('Amratrčizazadnjimtramvajem') &&
      flat.join('').includes('INT.MOST-NOĆ') && flat.join('').includes('Dinojojdajeključspremišta.') && flat.join('').includes('Kratkascena.') && !flat.join('').includes('Imalikoga?'),
      `${pages.length} pages; ${pages[1] && pages[1].slice(0, 80)}`);
  } else check('treatment PDF exists', false, trPath);

  // FDX
  const fdxPath = out.replace(/\.fountain$/, '.fdx');
  if (fs.existsSync(fdxPath)) {
    const d = fdx.parse(fs.readFileSync(fdxPath, 'utf8'));
    check('saved .fdx re-imports with the typed scene and dual dialogue', d.blocks.some(b => b.type === 'scene' && b.runs[0].text === 'EXT. MOST - DAN') && d.blocks.filter(b => b.dual).length === 3, d.blocks.length + ' blocks');
  } else check('FDX exists', false, fdxPath);

  if (data.statistics) console.log('     statistics: ' + JSON.stringify(data.statistics));
  if (data.pageShapes) console.log('     page heights (px): ' + data.pageShapes.heights.join(', '));

  await saveAllTest();
  await saveAllTest('hide');
  await quitTest();
  const bad = results.filter(ok => !ok).length;
  console.log(bad ? `\n${bad} smoke check(s) failed (${dir})` : `\nall ${results.length} smoke checks passed (${dir})`);
  process.exit(bad ? 1 : 0);
})();

// --save-all-and-quit: a host instance (own temporary profile + Documents folder) opens a .fountain, an
// .fdx (next to an existing <name>.fountain) and an untitled window and types a marker into each; a second
// process sends --save-all-and-quit; the files and the result JSON are checked.
async function pdfPages(file) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) out.push((await (await pdf.getPage(i)).getTextContent()).items.map(x => x.str).join(' '));
  return out;
}
const pdfText = async f => (await pdfPages(f)).join(' ');

// All-or-nothing quit: a host opens a clean A and two scripts it edits; dialogs answered through stubs (see
// smoke.js runQuitHost). A cancelled quit leaves all three windows open; the second quit exits 0 and writes B only.
async function quitTest() {
  const d = fs.mkdtempSync(path.join(TMP, 'skripta-quit-'));
  const files = ['A', 'B', 'C'].map(n => path.join(d, n + '.fountain'));
  for (const f of files) fs.writeFileSync(f, 'INT. ROOM - DAY\n\nSomething happens.\n');
  const env = { ...process.env, SKRIPTA_USER_DATA: path.join(d, 'profile'), SKRIPTA_DOCUMENTS_DIR: d };
  const host = spawn(bin, ['--smoke-quit-host', ...files], { env });
  let out = '';
  host.stdout.on('data', x => { out += x; });
  host.stderr.on('data', x => { out += x; });
  const code = await Promise.race([new Promise(res => host.on('exit', c => res(c))), new Promise(res => setTimeout(() => res('timeout'), 150000))]);
  if (code === 'timeout') host.kill('SIGKILL');
  const line = (p) => (out.split('\n').find(l => l.startsWith(p)) || '').trim();
  check('quit: cancelled at the third window -> nothing closes (clean A, saved B, dirty C stay open)', /^QUIT HOST ROUND1 /.test(line('QUIT HOST ROUND1')) && !/QUIT HOST FAIL: round 1/.test(out), line('QUIT HOST ROUND1') || out.slice(-600));
  const read = f => fs.readFileSync(f, 'utf8');
  check('quit: Save + Don\'t Save -> the app quits (exit 0), B written, C and A untouched', code === 0 && !/QUIT HOST FAIL/.test(out) && read(files[1]).includes('QUITMARK1') && read(files[1]).includes('QUITMARK2') &&
    !read(files[2]).includes('DISCARDME') && !/QUITMARK|DISCARDME/.test(read(files[0])), `exit ${code}; ${(line('QUIT HOST FAIL') || line('QUIT RESOLVED'))}`);
}

async function saveAllTest(mode = '') {
  const tag = mode ? ` (${mode})` : '';
  const marker = 'Save-all marker čćžšđ';
  const d = fs.mkdtempSync(path.join(TMP, 'skripta-saveall-'));
  const work = path.join(d, 'work');
  const docsDir = path.join(d, 'Documents');
  fs.mkdirSync(work);
  fs.mkdirSync(docsDir);
  const script = path.join(work, 'Script.fountain');
  fs.copyFileSync(sample, script);
  const fdxFile = path.join(work, 'Draft.fdx');
  fs.writeFileSync(fdxFile, fdx.serialize(fountain.parse(fs.readFileSync(sample, 'utf8'))));
  const fdxBefore = fs.readFileSync(fdxFile);
  const blocker = path.join(work, 'Draft.fountain');
  fs.writeFileSync(blocker, 'existing file');
  const env = { ...process.env, SKRIPTA_USER_DATA: path.join(d, 'profile'), SKRIPTA_DOCUMENTS_DIR: docsDir, SKRIPTA_SAVEALL_MARKER: marker, SKRIPTA_SAVEALL_OBSCURE: mode };
  const host = spawn(bin, ['--smoke-saveall-host', script, fdxFile], { env });
  let hostOut = '';
  const hostExit = new Promise(res => host.on('exit', code => res(code)));
  host.stdout.on('data', x => { hostOut += x; });
  host.stderr.on('data', x => { hostOut += x; });
  const ready = await Promise.race([
    new Promise(res => { const iv = setInterval(() => { if (/SAVEALL HOST (READY|FAIL)/.test(hostOut)) { clearInterval(iv); res(/SAVEALL HOST READY/.test(hostOut)); } }, 100); }),
    hostExit.then(() => false),
    new Promise(res => setTimeout(() => res(false), 120000)),
  ]);
  check('save-all' + tag + ': host opened 3 scripts and typed into each', ready, (hostOut.split('\n').find(l => l.startsWith('SAVEALL HOST')) || hostOut.slice(-500)).trim());
  if (!ready) { host.kill('SIGKILL'); return; }
  const resultPath = path.join(d, 'result.json');
  const r1 = spawnSync(bin, ['--save-all-and-quit', '--result', resultPath], { env, encoding: 'utf8', timeout: 130000 });
  const exitCode = await Promise.race([hostExit, new Promise(res => setTimeout(() => res('still running'), 30000))]);
  if (exitCode === 'still running') host.kill('SIGKILL');
  let result = null;
  try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* checked below */ }
  check('save-all' + tag + ': exits 0 and the instance quit', r1.status === 0 && exitCode === 0, `status ${r1.status}, host ${exitCode}`);
  const untitled = result && result.saved.find(s => s.from === null);
  check('save-all' + tag + ': .fountain in place, .fdx as "Draft 2.fountain", untitled in Documents',
    !!result && result.saved.length === 3 && result.saved.some(s => s.from === script && s.to === script) &&
    result.saved.some(s => s.from === fdxFile && s.to === path.join(work, 'Draft 2.fountain')) && !!untitled && path.dirname(untitled.to) === docsDir && /Untitled \d{4}-\d{2}-\d{2} \d{6}\.fountain$/.test(untitled.to),
    JSON.stringify(result));
  const has = f => { try { return fs.readFileSync(f, 'utf8').includes(marker); } catch (e) { return false; } };
  check('save-all' + tag + ': marker in every saved file, originals (.fdx, existing Draft.fountain) untouched',
    has(script) && has(path.join(work, 'Draft 2.fountain')) && untitled && has(untitled.to) && fdxBefore.equals(fs.readFileSync(fdxFile)) && fs.readFileSync(blocker, 'utf8') === 'existing file');
  if (!mode) {
    const r2 = spawnSync(bin, ['--save-all-and-quit', '--result', path.join(d, 'r2.json')], { env, encoding: 'utf8', timeout: 30000 });
    check('save-all: with no instance running, exit 0 and empty lists', r2.status === 0 && fs.readFileSync(path.join(d, 'r2.json'), 'utf8').includes('"saved": []'));
  }
}
