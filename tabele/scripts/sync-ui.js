'use strict';
// Copies the shared Dokumenti look (../dokumenti-ui: tokens.css = CSS variables, components.css = dk-
// classes, icons/icons.js = the icon pack, global DokumentiIcons; toolbar.js = the primary menu's strip layout,
// global DokumentiToolbar; filemenu.js = the File button's dropdown, global DokumentiFileMenu; about/about.html + about.js = the About window; support/support.html, support.js,
// support-settings.js = the report form, the diagnostics prompt and the Settings section) into src/renderer/generated/,
// and about/about-main.js + about-preload.js plus the support, update and Mac App Store (mas/mas-files.js) modules' main-process side into src/main/generated/. Run by `npm start` and scripts/build.js. The copies are
// GENERATED: never edit them here; change dokumenti-ui and re-run this script. test/run.js checks that
// they match the source byte for byte.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SOURCE = path.join(root, '..', 'dokumenti-ui');
const TARGET = path.join(root, 'src', 'renderer', 'generated');
const FILES = ['tokens.css', 'components.css', 'icons/icons.js', 'toolbar.js', 'filemenu.js', 'about/about.html', 'about/about.js',
  'support/support.html', 'support/support.js', 'support/support-settings.js',
  'update/update.html', 'update/update.js', 'update/update-settings.js']; // copied flat: generated/<basename>
// main-process side of the shared About window -> src/main/generated/<basename>
const MAIN_TARGET = path.join(root, 'src', 'main', 'generated');
// plus the support module (report form, opt-in diagnostics; see ../dokumenti-ui/support/support-main.js)
const MAIN_FILES = ['about/about-main.js', 'about/about-preload.js',
  'support/support-main.js', 'support/support-preload.js', 'support/support-server.js', 'support/feedback-core.js',
  'support/diagnostics-core.js', 'support/file-fingerprint.js', 'support/report-core.js', 'support/support-strings.json', 'support/stub-server.js', 'support/support-smoke.js',
  // the in-app updater (see ../dokumenti-ui/update/update-main.js; needs support-server.js above)
  'update/update-main.js', 'update/update-preload.js', 'update/update-core.js', 'update/win-installer.js',
  'update/update-strings.json', 'update/update-stub-server.js', 'update/update-smoke.js',
  // file access in a Mac App Store copy (sandbox: bookmarks, held access, no single-instance lock; see main.js MAS)
  'mas/mas-files.js'];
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
