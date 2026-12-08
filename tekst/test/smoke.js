'use strict';
// npm run smoke: runs the packaged app's hidden --smoke-test mode on sample.docx, then unzips the
// saved file in Node and checks that the edit landed and nothing structural was lost; then the save-all tests and the
// macOS self-rename Tekst.app -> Slova.app (renameTest). TEKST_SMOKE_ONLY=rename runs the rename test alone,
// TEKST_SMOKE_ONLY=editing the editing group alone (src/main/smoke-editing.js), TEKST_SMOKE_ONLY=pagenumbers the
// Insert ▸ Page Number group alone (src/main/smoke-pagenumbers.js, with the saved-file checks of test/page-number-check.js),
// TEKST_SMOKE_ONLY=textbox the Insert ▸ Text Box group alone (src/main/smoke-textbox.js, test/textbox-check.js).
// TEKST_SMOKE_ONLY=saveall the save-all-and-quit tests alone (pages-hidden check skipped while the Mac is locked).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { checkDocx, readDocx, plainText } = require('./docx-check');
const { MARKER_TEXT } = require('../scripts/make-sample');

const root = path.join(__dirname, '..');
const app = process.env.TEKST_APP || path.join(root, 'dist', 'Slova-darwin-arm64', 'Slova.app');
const bin = path.join(app, 'Contents', 'MacOS', 'Slova');
const MARKER = 'Tekst smoke marker čćžšđ ČĆŽŠĐ.';

if (!fs.existsSync(bin)) {
  console.error(`No packaged app at ${app} — run npm run build first.`);
  process.exit(1);
}
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-smoke-')), 'saved.docx');
const sample = path.join(root, 'sample.docx');
const before = fs.readFileSync(sample);
const shots = process.env.TEKST_SMOKE_SHOTS || path.join(path.dirname(out), 'shots');
const { countWords } = require('../src/shared/text-stats');
const { featureFileChecks } = require('./feature-file-check');
const { makePageNumberFixtures, pageNumberFileChecks } = require('./page-number-check');
const { makeTextboxFixtures, textboxFileChecks } = require('./textbox-check');

// The text box group's saved files (its TEXTBOX line), checked in Node; true if a check failed.
async function textboxFiles(stdout) {
  const line = (stdout || '').split('\n').find(l => l.startsWith('TEXTBOX: '));
  const files = line ? JSON.parse(line.slice(9)) : {};
  if (!files.created || !files.word || !files.pdf) { console.log('FAIL text box: the group saved no files ' + JSON.stringify(files)); return true; }
  return textboxFileChecks(files);
}

// The page-number group's saved files (its PAGENUM line), checked in Node; true if a check failed.
async function pageNumberFiles(stdout) {
  const line = (stdout || '').split('\n').find(l => l.startsWith('PAGENUM: '));
  const files = line ? JSON.parse(line.slice(9)) : {};
  if (!files.footer || !files.header || !files.pdf) { console.log('FAIL page numbers: the group saved no files ' + JSON.stringify(files)); return true; }
  return pageNumberFileChecks(files);
}

// Words in sample.docx's body, counted independently of the app (paragraph by paragraph from the XML).
async function sampleWords() {
  const { read } = await readDocx(sample);
  const body = (await read('word/document.xml')).replace(/<w:sectPr[\s\S]*?<\/w:sectPr>/g, '');
  const paras = [...body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(m => plainText(m[0]));
  return countWords(paras.join('\n'));
}

(async () => {
  if (process.env.TEKST_SMOKE_ONLY === 'rename') process.exit((await renameTest()) ? 1 : 0);
  if (process.env.TEKST_SMOKE_ONLY === 'saveall') process.exit((await saveAllTest()) ? 1 : 0); // save-all-and-quit, incl. obscured windows
  if (process.env.TEKST_SMOKE_ONLY === 'editing') { // the editing group alone (caret, selection, deletion, paste)
    const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 360000, env: { ...process.env, TEKST_SMOKE_SHOTS: shots } });
    const line = (r.stdout || '').split('\n').find(l => l.startsWith('SMOKE'));
    console.log(line || '(no SMOKE line)\n' + r.stdout + r.stderr);
    process.exit(r.status === 0 && line && line.startsWith('SMOKE OK') ? 0 : 1);
  }
  const textboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-textbox-'));
  await makeTextboxFixtures(textboxDir);
  if (process.env.TEKST_SMOKE_ONLY === 'textbox') { // the Insert ▸ Text Box group alone
    const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 360000, env: { ...process.env, TEKST_SMOKE_SHOTS: shots, TEKST_TEXTBOX_DIR: textboxDir } });
    const line = (r.stdout || '').split('\n').find(l => l.startsWith('SMOKE'));
    console.log(line || '(no SMOKE line)\n' + r.stdout + r.stderr);
    if (fs.existsSync(shots)) console.log('screenshots: ' + shots);
    const filesBad = await textboxFiles(r.stdout);
    process.exit(r.status === 0 && line && line.startsWith('SMOKE OK') && !filesBad ? 0 : 1);
  }
  const pagenumDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-pagenum-'));
  await makePageNumberFixtures(pagenumDir);
  if (process.env.TEKST_SMOKE_ONLY === 'pagenumbers') { // the Insert ▸ Page Number group alone
    const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 360000, env: { ...process.env, TEKST_SMOKE_SHOTS: shots, TEKST_PAGENUM_DIR: pagenumDir } });
    const line = (r.stdout || '').split('\n').find(l => l.startsWith('SMOKE'));
    console.log(line || '(no SMOKE line)\n' + r.stdout + r.stderr);
    if (fs.existsSync(shots)) console.log('screenshots: ' + shots);
    const filesBad = await pageNumberFiles(r.stdout);
    process.exit(r.status === 0 && line && line.startsWith('SMOKE OK') && !filesBad ? 0 : 1);
  }
  const expectWords = await sampleWords();
  const r = spawnSync(bin, ['--smoke-test', sample, '--smoke-out', out], { encoding: 'utf8', timeout: 360000, env: { ...process.env, TEKST_SMOKE_SHOTS: shots, TEKST_SMOKE_EXPECT_WORDS: String(expectWords), TEKST_PAGENUM_DIR: pagenumDir, TEKST_TEXTBOX_DIR: textboxDir } });
  const line = (r.stdout || '').split('\n').find(l => l.startsWith('SMOKE'));
  console.log(line || '(no SMOKE line)\n' + r.stdout + r.stderr);
  const featureLine = (r.stdout || '').split('\n').find(l => l.startsWith('FEATURES'));
  if (featureLine && process.env.TEKST_SMOKE_VERBOSE) console.log(featureLine);
  if (fs.existsSync(shots)) console.log('screenshots (groups, narrow, find/replace, comments, Bosnian, …): ' + shots);
  // a failed app run still has its saved file and PDF checked and the save-all tests run, when the run
  // got as far as saving (so one smoke run reports every failure)
  const appFailed = r.status !== 0 || !line || !line.startsWith('SMOKE OK');
  if (appFailed) console.error('smoke run failed, exit code ' + r.status);
  if (appFailed && !fs.existsSync(out)) process.exit(1);
  if (!before.equals(fs.readFileSync(sample))) {
    console.error('the input file was modified');
    process.exit(1);
  }

  const checks = await checkDocx(out, { mustContain: [MARKER, MARKER_TEXT.title, MARKER_TEXT.intro, 'čćžšđ ČĆŽŠĐ', 'Sarajevo', 'First bullet point', 'Step three', 'The end of the sample document.'] });
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} saved file: ${c.name}${c.detail ? ' (' + c.detail + ')' : ''}`);
  const bad = checks.filter(c => !c.ok);
  console.log(bad.length ? `\n${bad.length} saved-file check(s) failed` : `\nall ${checks.length} saved-file checks passed (${out})`);
  const appPages = Number(((featureLine || '').match(/"pdfPages":(\d+)/) || [])[1]);
  const featureBad = await featureFileChecks(out, out.replace(/\.docx$/, '.pdf'), appPages);
  const pagenumBad = await pageNumberFiles(r.stdout);
  const textboxBad = await textboxFiles(r.stdout);
  const saveAllBad = await saveAllTest();
  const renameBad = await renameTest();
  process.exit(appFailed || bad.length || featureBad || pagenumBad || textboxBad || saveAllBad || renameBad ? 1 : 0);
})();

// Page sizes of every section in a saved .docx, e.g. "11906x16838" ('' when unreadable).
async function pgSizes(f) {
  try {
    const { read } = await readDocx(f);
    const xml = await read('word/document.xml');
    return [...new Set([...xml.matchAll(/<w:pgSz\b[^>]*?w:w="(\d+)"[^>]*?w:h="(\d+)"/g)].map(m => m[1] + 'x' + m[2]))].join(',');
  } catch (e) { return ''; }
}

// --save-all-and-quit: a host instance (own temporary profile + Documents folder, so its
// single-instance lock is separate from any running user instance) opens a .docx, an .rtf
// (next to an existing <name>.docx) and an untitled window and types a marker into each.
// A second process then sends --save-all-and-quit; files on disk and the result JSON are checked.
async function saveAllTest() {
  const SA_MARKER = 'Save-all marker čćžšđ';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-saveall-'));
  const work = path.join(dir, 'work');
  const docsDir = path.join(dir, 'Documents');
  fs.mkdirSync(work);
  fs.mkdirSync(docsDir);
  const report = path.join(work, 'Report.docx');
  fs.copyFileSync(sample, report);
  const txt = path.join(dir, 'letter.txt');
  fs.writeFileSync(txt, 'Save-all RTF probe line\n');
  const rtf = path.join(work, 'Letter.rtf');
  execFileSync('/usr/bin/textutil', ['-convert', 'rtf', '-output', rtf, txt]);
  const rtfBefore = fs.readFileSync(rtf);
  const blocker = path.join(work, 'Letter.docx'); // must not be overwritten → "Letter 2.docx"
  fs.writeFileSync(blocker, 'existing file');
  const env = { ...process.env, TEKST_USER_DATA: path.join(dir, 'profile'), TEKST_DOCUMENTS_DIR: docsDir,
    TEKST_SAVEALL_MARKER: SA_MARKER, TEKST_SAVEALL_NEEDLES: JSON.stringify({ 'Report.docx': 'The end of the sample document', 'Letter.rtf': 'Save-all RTF probe line' }),
    TEKST_REGION: 'BA' }; // the new (untitled) document must be A4

  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} save-all: ${name}${detail ? ' (' + detail + ')' : ''}`); };

  const host = spawn(bin, ['--smoke-saveall-host', report, rtf], { env });
  let hostOut = '';
  const hostExit = new Promise(r => host.on('exit', code => r(code)));
  host.stdout.on('data', d => { hostOut += d; });
  host.stderr.on('data', d => { hostOut += d; });
  const ready = await Promise.race([
    new Promise(r => { const iv = setInterval(() => { if (/SAVEALL HOST (READY|FAIL)/.test(hostOut)) { clearInterval(iv); r(/SAVEALL HOST READY/.test(hostOut)); } }, 100); }),
    hostExit.then(() => false),
    new Promise(r => setTimeout(() => r(false), 120000)),
  ]);
  const hostLine = (hostOut.split('\n').find(l => l.startsWith('SAVEALL HOST')) || '(no host line)');
  check('host opened 3 documents and made them dirty', ready, hostLine);
  if (!ready) { host.kill('SIGKILL'); console.log(hostOut.slice(-3000)); return true; }

  const resultPath = path.join(dir, 'result.json');
  const r1 = spawnSync(bin, ['--save-all-and-quit', '--result', resultPath], { env, encoding: 'utf8', timeout: 130000 });
  check('--save-all-and-quit exits 0', r1.status === 0, `status ${r1.status}`);
  const exitCode = await Promise.race([hostExit, new Promise(r => setTimeout(() => r('still running after 30s'), 30000))]);
  if (exitCode === 'still running after 30s') host.kill('SIGKILL'); // SIGTERM would stop at the close prompt of its unsaved windows
  check('running instance quit after saving', exitCode === 0, `exit ${exitCode}`);

  let result = null;
  try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* checked below */ }
  console.log('     result: ' + JSON.stringify(result));
  const untitled = result && result.saved.find(s => s.from === null);
  const expectedSaved = [{ from: report, to: report }, { from: rtf, to: path.join(work, 'Letter 2.docx') }];
  check('result lists the .docx saved in place and the .rtf saved as "Letter 2.docx"',
    !!result && expectedSaved.every(e => result.saved.some(s => s.from === e.from && s.to === e.to)) && result.saved.length === 3);
  check('untitled saved as Documents/Untitled <YYYY-MM-DD HHmmss>.docx',
    !!untitled && path.dirname(untitled.to) === docsDir && /^Untitled \d{4}-\d{2}-\d{2} \d{6}\.docx$/.test(path.basename(untitled.to)), untitled && untitled.to);
  check('result.open = all documents after saving, errors empty',
    !!result && untitled && JSON.stringify([...result.open].sort()) === JSON.stringify([report, path.join(work, 'Letter 2.docx'), untitled.to].sort()) && result.errors.length === 0);
  const docText = async f => { try { const { read } = await readDocx(f); return plainText(await read('word/document.xml')); } catch (e) { return 'unreadable: ' + e.message; } };
  const reportText = await docText(report);
  check('Report.docx saved in place: marker and original text in word/document.xml', reportText.includes(SA_MARKER) && reportText.includes('Sarajevo'));
  const letterText = await docText(path.join(work, 'Letter 2.docx'));
  check('Letter 2.docx has the RTF text and the marker', letterText.includes(SA_MARKER) && letterText.includes('Save-all RTF probe line'), letterText.slice(0, 80));
  check('existing Letter.docx and the original Letter.rtf untouched', fs.readFileSync(blocker, 'utf8') === 'existing file' && rtfBefore.equals(fs.readFileSync(rtf)));
  if (untitled) check('untitled file has the marker', (await docText(untitled.to)).includes(SA_MARKER));
  if (untitled) check('new document in region BA saved as A4 (w:pgSz 11906 × 16838)', (await pgSizes(untitled.to)) === '11906x16838', await pgSizes(untitled.to));

  const result2 = path.join(dir, 'result2.json');
  const r2 = spawnSync(bin, ['--save-all-and-quit', '--result', result2], { env, encoding: 'utf8', timeout: 30000 });
  let empty = null;
  try { empty = JSON.parse(fs.readFileSync(result2, 'utf8')); } catch (e) { /* checked below */ }
  check('with no instance running: exit 0 and empty lists', r2.status === 0 && JSON.stringify(empty) === JSON.stringify({ saved: [], open: [], errors: [] }), `status ${r2.status} ${JSON.stringify(empty)}`);
  const bad = results.filter(ok => !ok).length;
  console.log(bad ? `\n${bad} save-all check(s) failed (${dir})` : `\nall ${results.length} save-all checks passed (${dir})`);
  let obscuredBad = false;
  for (const mode of ['hide', 'minimize', 'cover']) obscuredBad = (await saveAllObscured(mode)) || obscuredBad;
  return bad > 0 || obscuredBad;
}

// The installer's situation: Tekst is in the background. The host's windows (a dirty .docx and a
// dirty untitled document) are hidden, minimised or covered by another window (and their pages
// report visibilityState "hidden") when --save-all-and-quit arrives; both must be saved.
// macOS: is the login session locked (screen saver lock, lock screen)? Read-only (ioreg), no input.
function screenLocked() {
  if (process.platform !== 'darwin') return false;
  try { return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(execFileSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' })); } catch (e) { return false; }
}

async function saveAllObscured(mode) {
  const SA_MARKER = `Obscured ${mode} marker čćž`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tekst-saveall-${mode}-`));
  const docsDir = path.join(dir, 'Documents');
  fs.mkdirSync(docsDir);
  const report = path.join(dir, 'Report.docx');
  fs.copyFileSync(sample, report);
  const env = { ...process.env, TEKST_USER_DATA: path.join(dir, 'profile'), TEKST_DOCUMENTS_DIR: docsDir, TEKST_SAVEALL_MARKER: SA_MARKER,
    TEKST_SAVEALL_NEEDLES: JSON.stringify({ 'Report.docx': 'The end of the sample document' }), TEKST_SAVEALL_OBSCURE: mode,
    TEKST_REGION: mode === 'hide' ? 'US' : 'BA' }; // US: the new document is Letter, the opened A4 sample stays A4
  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} save-all (${mode}): ${name}${detail ? ' (' + detail + ')' : ''}`); };
  const host = spawn(bin, ['--smoke-saveall-host', report], { env });
  let hostOut = '';
  const hostExit = new Promise(r => host.on('exit', code => r(code)));
  host.stdout.on('data', d => { hostOut += d; });
  host.stderr.on('data', d => { hostOut += d; });
  const ready = await Promise.race([
    new Promise(r => { const iv = setInterval(() => { if (/SAVEALL HOST (READY|FAIL)/.test(hostOut)) { clearInterval(iv); r(/SAVEALL HOST READY/.test(hostOut)); } }, 100); }),
    hostExit.then(() => false),
    new Promise(r => setTimeout(() => r(false), 120000)),
  ]);
  const state = (hostOut.match(/save-all host: windows \w+: (.*)/) || [])[1] || '';
  const pagesHidden = /"page":"hidden"/.test(state) && !/"page":"visible"/.test(state);
  if (ready && !pagesHidden && screenLocked()) {
    // a locked Mac sends no window occlusion changes: even a bare Electron window keeps reporting
    // "visible" after hide()/minimize(), so the pages-hidden part says nothing about Slova; the
    // save-all checks below still run. With the screen unlocked this check stays strict.
    console.log(`skip save-all (${mode}): pages hidden not checked: the macOS screen is locked (${state})`);
  } else {
    check('host made a .docx and an untitled document dirty, then obscured its windows (pages hidden)',
      ready && pagesHidden, state || hostOut.split('\n').find(l => l.startsWith('SAVEALL HOST')));
  }
  if (!ready) { host.kill('SIGKILL'); console.log(hostOut.slice(-3000)); return true; }
  const resultPath = path.join(dir, 'result.json');
  const t0 = Date.now();
  const r = spawnSync(bin, ['--save-all-and-quit', '--result', resultPath], { env, encoding: 'utf8', timeout: 130000 });
  const ms = Date.now() - t0;
  const exitCode = await Promise.race([hostExit, new Promise(res => setTimeout(() => res('still running after 30s'), 30000))]);
  if (exitCode === 'still running after 30s') host.kill('SIGKILL');
  let result = null;
  try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { /* checked below */ }
  check('--save-all-and-quit exits 0, no errors, and the host quit', r.status === 0 && exitCode === 0 && !!result && result.errors.length === 0,
    `status ${r.status}, host ${exitCode}, ${ms} ms${result && result.errors.length ? ', errors: ' + result.errors.join('; ') : ''}`);
  const untitled = result && result.saved.find(s => s.from === null);
  check('result: .docx saved in place + untitled saved to Documents, nothing else',
    !!result && result.saved.length === 2 && result.saved.some(s => s.from === report && s.to === report) && !!untitled && path.dirname(untitled.to) === docsDir);
  const docText = async f => { try { const { read } = await readDocx(f); return plainText(await read('word/document.xml')); } catch (e) { return 'unreadable: ' + e.message; } };
  const reportText = await docText(report);
  const untitledText = untitled ? await docText(untitled.to) : '';
  check('files on disk have the marker', reportText.includes(SA_MARKER) && reportText.includes('Sarajevo') && untitledText.includes(SA_MARKER));
  if (mode === 'hide') {
    const newSz = untitled ? await pgSizes(untitled.to) : '';
    const openedSz = await pgSizes(report);
    check('region US: new document saved as Letter (12240 × 15840), opened A4 document still A4', newSz === '12240x15840' && openedSz === '11906x16838', `new ${newSz}, opened ${openedSz}`);
  }
  return results.some(ok => !ok);
}

// macOS update from Tekst 1.0.x: Squirrel puts Slova into the old Tekst.app. A copy of the built app named Tekst.app
// in a temporary folder (never /Applications) runs `--smoke-rename`: it renames itself to Slova.app and relaunches,
// and the relaunched copy (`--smoke-rename-done`) reports its paths and settings. TEKST_APP_DATA gives both runs a
// throwaway appData folder whose Tekst/settings.json stands in for an existing user's settings: the run shows that
// the app named Slova uses <appData>/Tekst (settings read, single-instance lock there) and creates no Slova folder.
// No windows, no Dock icon, no focus.
async function renameTest() {
  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} rename: ${name}${detail ? ' (' + detail + ')' : ''}`); };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-rename-')));
  const legacyApp = path.join(dir, 'Tekst.app');
  const renamed = path.join(dir, 'Slova.app');
  execFileSync('ditto', [app, legacyApp]);
  const appData = path.join(dir, 'appdata');
  const userData = path.join(appData, 'Tekst');
  fs.mkdirSync(userData, { recursive: true });
  const recentFile = path.join(dir, 'Stari izvještaj.docx');
  const before = { language: 'bs', spelling: false, recent: [recentFile] };
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(before));
  const resultPath = path.join(dir, 'result.json');
  const env = { ...process.env, TEKST_APP_DATA: appData };
  delete env.TEKST_USER_DATA;
  const r = spawnSync(path.join(legacyApp, 'Contents', 'MacOS', 'Slova'), ['--smoke-rename', '--result', resultPath], { env, encoding: 'utf8', timeout: 60000 });
  check('the copy named Tekst.app ran and exited 0', r.status === 0, `status ${r.status}${r.status ? ': ' + (r.stdout + r.stderr).slice(-600) : ''}`);
  let result = null;
  for (let i = 0; i < 300 && !(result && result.stage); i++) {
    try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (e) { result = null; }
    if (!(result && result.stage)) await new Promise(res => setTimeout(res, 100));
  }
  console.log('     result: ' + JSON.stringify(result));
  check('Tekst.app renamed to Slova.app', !fs.existsSync(legacyApp) && fs.existsSync(path.join(renamed, 'Contents', 'MacOS', 'Slova')));
  check('relaunched from Slova.app', !!result && result.stage === 'done' && result.execPath === path.join(renamed, 'Contents', 'MacOS', 'Slova'), result && result.execPath);
  check('app name Slova', !!result && result.name === 'Slova', result && result.name);
  check('settings folder pinned to <appData>/Tekst, no <appData>/Slova', !!result && result.userData === userData && !fs.existsSync(path.join(appData, 'Slova')), result && result.userData);
  check('existing settings read (language, spelling, recent)', !!result && JSON.stringify(result.settings) === JSON.stringify(before), result && JSON.stringify(result.settings));
  check('single-instance lock in the Tekst folder', !!result && result.lock === true);
  check('no second rename from Slova.app', !!result && result.again && result.again.action === 'skip', result && JSON.stringify(result.again));
  if (fs.existsSync(renamed)) {
    const v = spawnSync('codesign', ['-v', '--deep', '--strict', renamed], { encoding: 'utf8' });
    check('signature still valid after the rename', v.status === 0, (v.stderr || '').trim());
  }
  // the relaunched copy quits right after writing the result: its lock goes, then the copy is removed
  const lockGone = () => { try { fs.lstatSync(path.join(userData, 'SingletonLock')); return false; } catch (e) { return true; } };
  for (let i = 0; i < 100 && !lockGone(); i++) await new Promise(res => setTimeout(res, 100));
  check('relaunched copy quit (lock released)', lockGone());
  const bad = results.filter(ok => !ok).length;
  console.log(bad ? `\n${bad} rename check(s) failed (${dir})` : `\nall ${results.length} rename checks passed`);
  if (!bad) fs.rmSync(dir, { recursive: true, force: true });
  return bad > 0;
}
