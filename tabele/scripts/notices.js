'use strict';
// THIRD-PARTY-NOTICES.txt + SOURCE.txt for Tabele, generated at build time (scripts/build.js) with the shared
// ../dokumenti-ui/scripts/notices.js. What ships: Tabele's production dependency tree (exactly what
// @electron/packager's prune keeps in app.asar; the renderer loads only Tabele's own files), plus Electron and the
// Lucide-based icon pack. Licences outside the allow-list or without a licence text fail the build; reviewed
// exceptions live in scripts/licence-review.json. `node scripts/notices.js` writes dist/legal/ and prints a summary.
const fs = require('fs');
const path = require('path');
const notices = require('../../dokumenti-ui/scripts/notices');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const review = require('./licence-review.json');

// platform: 'darwin' (default) | 'win32': only where the notices header says the legal files are
function build({ publicRelease = false, packages = null, reviewData = review, platform = 'darwin' } = {}) {
  const n = notices.generate({
    appName: pkg.productName, version: pkg.version, appLicence: 'the GNU General Public License v3 (GPL-3.0-only)', root,
    packages: packages || notices.productionTree(root),
    review: reviewData,
    extras: [notices.electronExtra(root), notices.lucideExtra()],
    publicRelease,
    platform,
  });
  n.source = notices.sourceText({ appName: pkg.productName, version: pkg.version, licenceName: 'GNU General Public License', pkg });
  return n;
}

// dist/legal/ (also read by the About window when running unpackaged with `npm start`)
function write(n) {
  const dir = path.join(root, 'dist', 'legal');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'THIRD-PARTY-NOTICES.txt'), n.text);
  fs.writeFileSync(path.join(dir, 'SOURCE.txt'), n.source);
  for (const w of n.warnings) console.warn('notices: WARNING ' + w);
  console.log(`notices: ${n.entries.length} components (${Object.entries(n.counts).map(([l, c]) => `${l} ${c}`).join(', ')}) -> ${path.relative(root, dir)}`);
  return dir;
}

module.exports = { build, write };
if (require.main === module) {
  try { write(build({ publicRelease: process.argv.includes('--public-release') })); } catch (e) { console.error(e.message); process.exit(1); }
}
