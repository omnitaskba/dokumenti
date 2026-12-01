'use strict';
// Copies the shared Dokumenti look (../dokumenti-ui: tokens.css = CSS variables, components.css = dk-
// classes, icons/icons.js = the icon pack, global DokumentiIcons; toolbar.js = the two-line toolbar layout,
// global DokumentiToolbar; about/about.html + about.js = the About window) into src/renderer/generated/, and
// about/about-main.js + about-preload.js (its main-process side) into src/main/generated/. Run by `npm start` and scripts/build.js. The copies are
// GENERATED: never edit them here; change dokumenti-ui and re-run this script. test/run.js checks that
// they match the source byte for byte.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SOURCE = path.join(root, '..', 'dokumenti-ui');
const TARGET = path.join(root, 'src', 'renderer', 'generated');
const FILES = ['tokens.css', 'components.css', 'icons/icons.js', 'toolbar.js', 'about/about.html', 'about/about.js']; // copied flat: generated/<basename>
// main-process side of the shared About window -> src/main/generated/<basename>
const MAIN_TARGET = path.join(root, 'src', 'main', 'generated');
const MAIN_FILES = ['about/about-main.js', 'about/about-preload.js'];
const target = f => path.join(MAIN_FILES.includes(f) ? MAIN_TARGET : TARGET, path.basename(f));

function sync({ quiet = false } = {}) {
  if (!fs.existsSync(SOURCE)) {
    if ([...FILES, ...MAIN_FILES].every(f => fs.existsSync(target(f)))) {
      console.warn(`[sync-ui] ${SOURCE} not found; keeping the existing copies`);
      return false;
    }
    throw new Error(`[sync-ui] ${SOURCE} not found and no copies in ${TARGET}`);
  }
  fs.mkdirSync(TARGET, { recursive: true });
  fs.mkdirSync(MAIN_TARGET, { recursive: true });
  for (const f of [...FILES, ...MAIN_FILES]) fs.copyFileSync(path.join(SOURCE, f), target(f));
  if (!quiet) console.log(`[sync-ui] copied ${[...FILES, ...MAIN_FILES].join(', ')} from ${SOURCE}`);
  return true;
}

if (require.main === module) {
  try { sync(); } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { sync, SOURCE, TARGET, FILES, MAIN_TARGET, MAIN_FILES, target };
