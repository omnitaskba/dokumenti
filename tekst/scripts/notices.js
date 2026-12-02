'use strict';
// THIRD-PARTY-NOTICES.txt + SOURCE.txt for Tekst, generated at build time (scripts/build.js) with the shared
// ../dokumenti-ui/scripts/notices.js. What ships: the packages whose files esbuild put into the renderer bundle
// (its metafile inputs) and the production dependency tree (empty today: SuperDoc 1.x & co. are devDependencies
// that ship only inside the bundle),
// plus Electron and the Lucide-based icon pack. esbuild's extracted legal comments are appended.
// Licences outside the allow-list or without a licence text fail the build; reviewed exceptions live in
// scripts/licence-review.json. `node scripts/notices.js` writes dist/legal/ and prints a summary.
const fs = require('fs');
const path = require('path');
const notices = require('../../dokumenti-ui/scripts/notices');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const review = require('./licence-review.json');

function shippedPackages(metafile) {
  return [...notices.productionTree(root), ...notices.metafilePackages(metafile, root)];
}

// bundle = { metafile, legal } from scripts/bundle.js (bundle() or analyse())
// platform: 'darwin' (default) | 'win32': only where the notices header says the legal files are
function build({ bundle, publicRelease = false, packages = null, reviewData = review, platform = 'darwin' }) {
  const n = notices.generate({
    appName: pkg.productName, version: pkg.version, appLicence: 'the GNU Affero General Public License v3 (AGPL-3.0-only)', root,
    packages: packages || shippedPackages(bundle.metafile),
    review: reviewData,
    extras: [notices.electronExtra(root), notices.lucideExtra()],
    appendices: bundle.legal.length ? [{
      title: 'Licence comments found in the bundled code (extracted by esbuild from the packages above)',
      text: bundle.legal.map(l => `--- ${l.file} ---\n${l.text.trim()}`).join('\n\n'),
    }] : [],
    publicRelease,
    platform,
  });
  n.source = notices.sourceText({ appName: pkg.productName, version: pkg.version, licenceName: 'GNU Affero General Public License', pkg });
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

module.exports = { build, write, shippedPackages };
if (require.main === module) {
  require('./bundle').analyse()
    .then(b => write(build({ bundle: b, publicRelease: process.argv.includes('--public-release') })))
    .catch(e => { console.error(e.message); process.exit(1); });
}
