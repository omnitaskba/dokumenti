'use strict';
// Hidden `--store-shots <en.fountain> <bs.fountain>` mode: the store screenshots, PNG, captured from the app's own
// window (webContents.capturePage, never the screen), in English and Bosnian, into SKRIPTA_STORE_SHOTS_DIR/<lang>/.
// Use only made-up scripts: samples/lonely-bot.fountain (en) and sample.fountain (bs). Runs like the smoke test
// (main.js: STORE_SHOTS is a SMOKE run): a throwaway profile, a transparent window that takes no input or focus.
// Nothing is sent anywhere: the scene summaries are in the files, no AI command is used. Per language:
//   1-script     the first page with the Scenes panel, the first scene selected
//   2-treatment  the Treatment view: every scene's heading and summary
//   3-characters dual dialogue on the page, the Characters list in the panel
//   4-statistics the script's statistics (pages, scenes, characters) over the script
// Size: 1920×1080 by default. SKRIPTA_STORE_SHOTS_SIZE=<w>x<h> sets the window's content size and
// SKRIPTA_STORE_SHOTS_OUT=<w>x<h> the PNG size (default: the content size). Mac App Store: SIZE=1280x800 OUT=2560x1600,
// captured at 2x on a Retina display (or scaled up to it on a 1x one).
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const size = (v, d) => { const m = /^(\d+)x(\d+)$/.exec(v || ''); return m ? [+m[1], +m[2]] : d; };
const wait = ms => new Promise(r => setTimeout(r, ms));

async function runStoreShots({ files, openPath, applySettings }) {
  const [W, H] = size(process.env.SKRIPTA_STORE_SHOTS_SIZE, [1920, 1080]);
  const [OW, OH] = size(process.env.SKRIPTA_STORE_SHOTS_OUT, [W, H]);
  const out = process.env.SKRIPTA_STORE_SHOTS_DIR;
  const scripts = { en: files[0], bs: files[1] };
  const done = (ok, msg) => { console.log((ok ? 'SHOTS OK: ' : 'SHOTS FAIL: ') + msg); app.exit(ok ? 0 : 1); };
  if (!out || !scripts.en || !scripts.bs) return done(false, 'usage: SKRIPTA_STORE_SHOTS_DIR=<dir> --store-shots <en.fountain> <bs.fountain>');
  setTimeout(() => done(false, 'timeout'), 180000);
  const written = [];
  try {
    for (const lang of ['en', 'bs']) {
      applySettings({ language: lang, paper: lang === 'en' ? 'letter' : 'a4', navigator: true, showTitlePage: false });
      const dir = path.join(out, lang);
      fs.mkdirSync(dir, { recursive: true });
      const doc = await openPath(scripts[lang]);
      if (!doc || !(await Promise.race([doc.ready, wait(30000).then(() => null)]))) throw new Error('could not open ' + scripts[lang]);
      doc.win.setContentSize(W, H);
      const js = c => doc.win.webContents.executeJavaScript(c);
      const until = async (code) => { for (let i = 0; i < 100; i++) { if (await js(code)) return; await wait(100); } throw new Error('timed out: ' + code); };
      await until('window.__skripta.pagination() && document.querySelectorAll(".pg-gap").length > 0');
      const shot = async (name) => {
        await js('new Promise(r => { const t = setTimeout(r, 2000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); })');
        await wait(500);
        let img = await doc.win.webContents.capturePage();
        const s = img.getSize();
        if (s.width !== OW || s.height !== OH) img = img.resize({ width: OW, height: OH, quality: 'best' });
        fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
        written.push(`${lang}/${name}.png (${s.width}×${s.height} captured)`);
      };

      // 1. the script with the Scenes panel
      await wait(600);
      await js('window.__skripta.goToBlock(0); document.getElementById("editor").scrollTop = 0; true');
      await shot('1-script');

      // 2. the Treatment view
      await js("window.__skripta.selectGroup('treatment'); true");
      await until("window.__skripta.mode() === 'treatment'");
      await js('document.activeElement && document.activeElement.blur(); true');
      await shot('2-treatment');

      // 3. dual dialogue, the Characters list
      await js("window.__skripta.selectGroup('home'); window.__skripta.setMode('script'); true");
      await until("window.__skripta.mode() === 'script'");
      // the caret on the dual dialogue, its scene's heading at the top of the view
      await js(`(() => { const b = window.__skripta.blocks(); const i = b.findIndex(x => x.dual);
        const scene = b.slice(0, i).filter(x => x.type === 'scene').length - 1;
        document.getElementById('navtab-characters').click(); window.__skripta.goToBlock(i);
        const h = document.querySelectorAll('#sheet .el-scene')[scene]; const ed = document.getElementById('editor');
        ed.scrollTop += h.getBoundingClientRect().top - ed.getBoundingClientRect().top - 40; return true; })()`);
      await shot('3-characters');

      // 4. statistics
      await js('document.getElementById("navtab-scenes").click(); window.__skripta.openStatistics(); true');
      await shot('4-statistics');
      await js('window.__skripta.closeModals(); true');
      doc.win.destroy();
    }
    done(true, written.join(', '));
  } catch (e) {
    done(false, (e && e.stack) || String(e));
  }
}

module.exports = { runStoreShots, size };
