'use strict';
// Hidden `--store-shots <catalog.xml> <large.xml>` mode: the store screenshots, PNG, captured from
// the app's own window (webContents.capturePage, never the screen), in English and Bosnian, into
// XMLVIEWER_STORE_SHOTS_DIR/<lang>/. Use only made-up data (scripts/make-demo-files.js). Runs like the smoke test:
// a throwaway profile, a transparent window that takes no input or focus (main.js). Per language:
//   1-tree     the catalogue at depth 3, a price selected: Element | Value | Attributes and the path
//   2-search   a search with its highlights and "1 of N matches"
//   3-large    a large file, Expand All, scrolled into the middle, a row selected
//   4-dark     the catalogue in dark mode, a product open
// Size: Microsoft Store 1920×1080 by default. XMLVIEWER_STORE_SHOTS_SIZE=<w>x<h> sets the window's content size and
// XMLVIEWER_STORE_SHOTS_OUT=<w>x<h> the PNG size (default: the content size). Mac App Store: SIZE=1440x900 OUT=2880x1800,
// captured at 2x on a Retina display (or scaled up to it on a 1x one).
const { app, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');

const size = (v, d) => { const m = /^(\d+)x(\d+)$/.exec(v || ''); return m ? [+m[1], +m[2]] : d; };
const [W, H] = size(process.env.XMLVIEWER_STORE_SHOTS_SIZE, [1920, 1080]);
const [OW, OH] = size(process.env.XMLVIEWER_STORE_SHOTS_OUT, [W, H]);
const wait = ms => new Promise(r => setTimeout(r, ms));

async function runStoreShots({ files, openPath, applySettings }) {
  const out = process.env.XMLVIEWER_STORE_SHOTS_DIR;
  const [catalog, large] = files;
  const done = (ok, msg) => { console.log((ok ? 'SHOTS OK: ' : 'SHOTS FAIL: ') + msg); try { nativeTheme.themeSource = 'system'; } catch (e) { /* ignore */ } app.exit(ok ? 0 : 1); };
  if (!out || !catalog || !large) return done(false, 'usage: XMLVIEWER_STORE_SHOTS_DIR=<dir> --store-shots <catalog.xml> <large.xml>');
  setTimeout(() => done(false, 'timeout'), 180000);
  const written = [];
  try {
    for (const lang of ['en', 'bs']) {
      applySettings({ language: lang });
      nativeTheme.themeSource = 'light';
      const dir = path.join(out, lang);
      fs.mkdirSync(dir, { recursive: true });
      const open = async (file) => {
        const doc = await openPath(file);
        if (!doc || !(await Promise.race([doc.ready, wait(30000).then(() => null)]))) throw new Error('could not open ' + file);
        doc.win.setContentSize(W, H);
        await wait(400);
        return doc;
      };
      const settle = js => js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').then(() => wait(300));
      const shot = async (doc, name) => {
        const js = c => doc.win.webContents.executeJavaScript(c);
        await settle(js);
        let img = await doc.win.webContents.capturePage();
        const s = img.getSize();
        if (s.width !== OW || s.height !== OH) img = img.resize({ width: OW, height: OH, quality: 'best' });
        const f = path.join(dir, name + '.png');
        fs.writeFileSync(f, img.toPNG());
        written.push(`${lang}/${name}.png (${s.width}×${s.height} captured)`);
      };

      // 1. the tree with three columns
      let doc = await open(catalog);
      let js = c => doc.win.webContents.executeJavaScript(c);
      await js('window.__xv.command("depth3"); window.__xv.selectPath("/catalog/products/product[2]/price")');
      await shot(doc, '1-tree');

      // 2. search with highlights and "N of M"
      await js('document.getElementById("search").value = "lamp"; window.__xv.timed("search", "lamp")');
      await shot(doc, '2-search');
      doc.win.destroy();

      // 3. a larger file, everything expanded
      doc = await open(large);
      js = c => doc.win.webContents.executeJavaScript(c);
      await js('window.__xv.timed("expandAll")');
      const target = '/catalog/products/product[2481]/dimensions';
      await js(`window.__xv.selectPath(${JSON.stringify(target)})`);
      await shot(doc, '3-large');
      doc.win.destroy();

      // 4. dark mode
      nativeTheme.themeSource = 'dark';
      doc = await open(catalog);
      js = c => doc.win.webContents.executeJavaScript(c);
      await js('window.__xv.command("depth2")');
      await js('window.__xv.selectPath("/catalog/supplier/contact"); window.__xv.selectPath("/catalog/products/product[3]/rating")');
      await shot(doc, '4-dark');
      doc.win.destroy();
    }
    done(true, written.join(', '));
  } catch (e) {
    done(false, (e && e.stack) || String(e));
  }
}

module.exports = { runStoreShots };
