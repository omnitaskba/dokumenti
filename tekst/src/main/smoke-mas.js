'use strict';
// Smoke run of a Mac App Store copy (npm run store:mac:sandbox-test; main.js calls it instead of smoke.js when MAS).
// The files must come through LaunchServices, as from the Finder (a path on the command line is not granted in the
// sandbox):
//   open -n -g -W --stdout <log> --stderr <log> -a dist/Slova-mas-arm64/Slova.app \
//     <dir>/tekst-smoke-mas.docx <dir>/tekst-smoke-mas.rtf --args --smoke-test
// (a copy of sample.docx, which is edited and saved, and any .rtf whose text holds RTF_MARKER; "tekst-smoke" keeps both
// off every recent list). It checks what the sandbox changes: the copy is sandboxed, the folder of an opened file is not
// writable (why Save writes in place), Save writes the .docx in place (same file; reopened, the edit is there), the .rtf
// opens through /usr/bin/textutil (run as a child process inside the sandbox), the user's name for comments
// (/usr/bin/id -F, else the account name), Export as PDF, the updater is off, About names the Mac App Store, no
// single-instance lock, no save-all, no self-rename, and the file's access ends with its window. Informational, not
// checked: whether textutil can also read the picked file directly (the app copies it into its temporary folder first,
// see main.js textutilToDocx). The full smoke run (smoke.js) needs local stub servers (incoming connections, not
// granted) and a second instance (--save-all-and-quit), which a Mac App Store copy does not have.
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const RTF_MARKER = 'RTF smoke čćžšđ';
const EDIT_MARKER = 'MAS smoke edit čćžšđ ';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    let v = false;
    try { v = await fn(); } catch (e) { v = false; }
    if (v || Date.now() > end) return v;
    await wait(step);
  }
}

async function runMasSmoke({ files, openPath, docs, createWindow, fullUserName, access, updater, noLock, saveAll, renamePlan }) {
  const checks = [];
  const check = (name, ok, info = '') => { checks.push(`${name} ${ok ? 'ok' : 'FAIL'}${info !== '' ? ' (' + info + ')' : ''}`); return ok; };
  const note = (name, info) => checks.push(`${name}: ${info}`);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    const ok = checks.length > 0 && checks.every(c => !/ FAIL( |$)/.test(c));
    console.log((ok ? 'SMOKE OK: ' : 'SMOKE FAIL: ') + 'Mac App Store copy: ' + checks.join('; '));
    try { fs.rmSync(app.getPath('userData'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(ok ? 0 : 1);
  };
  setTimeout(() => { check('finished in 180 s', false); finish(); }, 180000);
  try {
    const container = process.env.APP_SANDBOX_CONTAINER_ID || '';
    check('sandboxed', process.mas === true && (!!container || os.homedir().includes('/Library/Containers/')), container || os.homedir());
    check('no single-instance lock, no save-all', noLock === true && saveAll === false);
    check('updater off', updater.menuItem() === null && updater.store === true);
    const source = require('./generated/about-main').installSource('en');
    check('About install source', source === 'Installed from the Mac App Store', source);
    const plan = renamePlan();
    check('no self-rename', plan.action === 'skip' && plan.reason === 'Mac App Store copy', plan.reason);

    // the name on comments: /usr/bin/id -F inside the sandbox, else the account name
    let short = '';
    try { short = os.userInfo().username; } catch (e) { short = ''; }
    let idF;
    try { idF = JSON.stringify(execFileSync('/usr/bin/id', ['-F', short], { encoding: 'utf8', timeout: 2000 }).trim()); } catch (e) { idF = 'failed: ' + (e.code || e.status || e.message); }
    note('id -F', idF);
    const name = fullUserName();
    check('user name', typeof name === 'string' && name.length > 0, JSON.stringify(name));

    // the files, as LaunchServices delivered them (open-file before or after 'ready')
    for (const f of files) await openPath(f);
    const byExt = e => [...docs.values()].find(d => d.filePath && path.extname(d.filePath).toLowerCase() === e);
    await until(() => byExt('.docx') && byExt('.rtf'), 10000);
    let doc = byExt('.docx');
    const rtfDoc = byExt('.rtf');
    if (!check('open .docx (Finder grant)', !!doc, doc ? path.basename(doc.filePath) : `no .docx came by open-file (${JSON.stringify(files)})`)) return finish();
    const input = doc.filePath;

    // .rtf through textutil
    if (check('open .rtf (Finder grant, textutil)', !!rtfDoc, rtfDoc ? 'format ' + rtfDoc.format : 'not opened')) {
      await rtfDoc.ready;
      const text = await until(async () => {
        const s = await rtfDoc.win.webContents.executeJavaScript("document.getElementById('editor').innerText");
        return s.includes(RTF_MARKER) ? s : false;
      }, 15000);
      check('.rtf converted text shown', !!text && rtfDoc.canSaveInPlace === false);
      // informational: textutil reading the picked file itself (no copy), as the direct-download app does
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-smoke-direct-'));
      const direct = await new Promise(resolve => execFile('/usr/bin/textutil', ['-convert', 'docx', '-output', path.join(outDir, 'd.docx'), rtfDoc.filePath],
        (err, _o, stderr) => resolve(err ? 'failed: ' + String(stderr || err.message).trim().slice(0, 160) : 'ok')));
      let size = 0;
      try { size = fs.statSync(path.join(outDir, 'd.docx')).size; } catch (e) { /* none */ }
      fs.rmSync(outDir, { recursive: true, force: true });
      note('textutil on the picked file directly', `${direct}, ${size} bytes`);
    }

    // the opened file's folder: not writable in the sandbox
    await doc.ready;
    let sibling = 'created';
    const probe = path.join(path.dirname(input), `.tekst-smoke-mas-probe-${process.pid}`);
    try { fs.writeFileSync(probe, 'x'); fs.unlinkSync(probe); } catch (e) { sibling = e.code || String(e); }
    check('folder not writable', sibling === 'EPERM' || sibling === 'EACCES', sibling);

    // Save in place: edit, save through the renderer (export) and main (writeInPlace), then reopen
    const ino = fs.statSync(input).ino;
    const before = fs.statSync(input).size;
    const wc = doc.win.webContents;
    const pasted = await wc.executeJavaScript(`window.__tekst.pastePlain(${JSON.stringify(EDIT_MARKER)})`);
    await until(() => doc.dirty, 5000);
    doc.savedTo = null;
    const saved = await wc.executeJavaScript('window.__tekst.save(false)');
    const st = fs.statSync(input);
    check('save in place', pasted && saved && doc.savedTo === input && st.ino === ino && st.size !== before && !doc.dirty,
      `${before} -> ${st.size} bytes, same inode ${st.ino === ino}`);

    // Export as PDF (target preset: the Save dialog cannot be driven), into the container's temporary folder
    const pdf = path.join(os.tmpdir(), `tekst-smoke-mas-${process.pid}.pdf`);
    doc.smokePdfTarget = pdf;
    doc.lastPrint = null;
    await wc.executeJavaScript("window.__tekst.command('exportPdf')");
    await until(() => doc.lastPrint, 60000);
    let pdfSize = 0;
    try { pdfSize = fs.statSync(pdf).size; fs.unlinkSync(pdf); } catch (e) { /* missing */ }
    check('export as PDF', !!doc.lastPrint && doc.lastPrint.ok === true && pdfSize > 1000, pdfSize + ' bytes');

    // close the window: its access ends; reopen the saved file (still granted until quit): the edit is there
    const keep = createWindow(); // so closing the document's windows does not end the run
    const closing = [doc, rtfDoc].filter(Boolean);
    for (const d of closing) { d.forceClose = true; d.win.close(); }
    await until(() => closing.every(d => d.win.isDestroyed()), 5000);
    check('access released with the window', closing.every(d => access.count(d) === 0));
    doc = await openPath(input);
    let reopened = false;
    if (doc) {
      await doc.ready;
      reopened = !!(await until(async () => (await doc.win.webContents.executeJavaScript("document.getElementById('editor').innerText")).includes(EDIT_MARKER.trim()), 15000));
    }
    check('reopened, edit saved', reopened);
    if (doc) { doc.forceClose = true; doc.win.close(); }
    keep.forceClose = true;
  } catch (e) {
    check('exception', false, String(e && e.stack || e).slice(0, 400));
  }
  finish();
}

module.exports = { runMasSmoke, RTF_MARKER };
