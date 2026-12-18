'use strict';
// Hidden `--store-shots <english.docx> <bosnian.docx>` mode: the store screenshots, PNG, captured from the app's own
// window (webContents.capturePage, never the screen), in English and Bosnian, into TEKST_STORE_SHOTS_DIR/<lang>/.
// Use only made-up documents (scripts/make-demo-files.js). Runs like the smoke test: a throwaway profile and a
// transparent window that takes no input or focus (main.js). Per language:
//   1-document  the document on the Type tab: title, headings, coloured text, a list (comments panel hidden)
//   2-table     the Insert tab, scrolled to the table and the chart (comments panel hidden)
//   3-review    the Review tab with the comments panel: two comments and a tracked change
//   4-page      the Page tab, zoomed out to whole pages
// Size: Microsoft Store 1920×1080 by default. TEKST_STORE_SHOTS_SIZE=<w>x<h> sets the window's content size and
// TEKST_STORE_SHOTS_OUT=<w>x<h> the PNG size (default: the content size). Mac App Store: SIZE=1280x800 OUT=2560x1600,
// captured at 2x on a Retina display (or scaled up to it on a 1x one).
const fs = require('fs');
const path = require('path');

const size = (v, d) => { const m = /^(\d+)x(\d+)$/.exec(v || ''); return m ? [+m[1], +m[2]] : d; };
const wait = ms => new Promise(r => setTimeout(r, ms));

// Scrolls the editor so the first painted occurrence of `needle` is near the top.
const scrollTo = needle => `(() => {
  const root = document.getElementById('editor');
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!n.nodeValue.includes(${JSON.stringify(needle)})) continue;
    const el = n.parentElement;
    if (!el.getClientRects().length) continue;
    root.scrollTop += el.getBoundingClientRect().top - root.getBoundingClientRect().top - 40;
    return true;
  }
  return false;
})()`;

async function runStoreShots({ files, openPath, applySettings }) {
  const { app } = require('electron');
  const { makeDemoFiles, TEXT } = require('../../scripts/make-demo-files');
  const [W, H] = size(process.env.TEKST_STORE_SHOTS_SIZE, [1920, 1080]);
  const [OW, OH] = size(process.env.TEKST_STORE_SHOTS_OUT, [W, H]);
  const out = process.env.TEKST_STORE_SHOTS_DIR;
  const done = (ok, msg) => { console.log((ok ? 'SHOTS OK: ' : 'SHOTS FAIL: ') + msg); app.exit(ok ? 0 : 1); };
  if (!out) return done(false, 'usage: TEKST_STORE_SHOTS_DIR=<dir> --store-shots [<english.docx> <bosnian.docx>]');
  setTimeout(() => done(false, 'timeout'), 240000);
  const written = [];
  try {
    // no files given: the made-up demo documents, written next to the screenshots' folder
    if (files.length < 2) { const d = await makeDemoFiles(path.join(out, 'demo')); files = [d.en, d.bs]; }
    for (const [i, lang] of ['en', 'bs'].entries()) {
      applySettings({ language: lang, spelling: false }); // no spelling marks over the demo text
      const x = TEXT[lang];
      const dir = path.join(out, lang);
      fs.mkdirSync(dir, { recursive: true });
      const doc = await openPath(files[i]);
      if (!doc || !(await Promise.race([doc.ready, wait(30000).then(() => null)]))) throw new Error('could not open ' + files[i]);
      doc.win.setContentSize(W, H);
      const js = c => doc.win.webContents.executeJavaScript(c);
      for (let k = 0; k < 100 && !(await js(`document.getElementById('editor').innerText.includes(${JSON.stringify(x.close)})`)); k++) await wait(150);
      for (let k = 0; k < 30 && !(await js("[...document.querySelectorAll('#editor .superdoc-page img')].some(i => i.complete && i.naturalWidth > 0)")); k++) await wait(100);
      await wait(1200);
      const shot = async (name) => {
        await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
        await wait(500);
        let img = await doc.win.webContents.capturePage();
        const s = img.getSize();
        if (s.width !== OW || s.height !== OH) img = img.resize({ width: OW, height: OH, quality: 'best' });
        fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
        written.push(`${lang}/${name}.png (${s.width}×${s.height} captured)`);
      };

      // 1. the document on the Type tab
      const panel = on => js(`(async () => { if ((window.__tekst.commentsLayout() === 'sidebar') !== ${on}) document.getElementById('btn-comments-panel').click(); await new Promise(r => setTimeout(r, 400)); return window.__tekst.commentsLayout(); })()`);
      await panel(false);
      await js("window.__tekst.selectGroup('home'); document.getElementById('editor').scrollTop = 0");
      await shot('1-document');

      // 2. the table and the chart, Insert tab
      await js("window.__tekst.selectGroup('insert')");
      await js(scrollTo(x.h3.split(' ')[0])); // one word: a text node never spans two
      await shot('2-table');

      // 3. comments and tracked changes, Review tab
      await panel(true);
      await js("window.__tekst.selectGroup('review'); document.getElementById('editor').scrollTop = 0");
      await wait(600);
      await shot('3-review');

      // 4. whole pages, Page tab
      await js("window.__tekst.selectGroup('page'); window.__tekst.setZoom(60); document.getElementById('editor').scrollTop = 0");
      await wait(800);
      await shot('4-page');

      doc.forceClose = true;
      doc.win.destroy();
      await wait(300);
    }
    done(true, written.join(', '));
  } catch (e) {
    done(false, (e && e.stack) || String(e));
  }
}

module.exports = { runStoreShots, size };
