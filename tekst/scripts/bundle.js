'use strict';
// Bundles the renderer (SuperDoc 1.x + app code) into src/renderer/build/ with esbuild, fully offline.
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');
const { sync } = require('./sync-ui');

const root = path.join(__dirname, '..');
const outdir = path.join(root, 'src', 'renderer', 'build');

// esbuild options for the renderer bundle (also used by scripts/notices.js / npm test to list what ships)
function options(extra = {}) {
  return {
    entryPoints: { app: path.join(root, 'src', 'renderer', 'src', 'app.js') },
    bundle: true,
    format: 'esm',
    splitting: true,
    platform: 'browser',
    target: ['chrome140'],
    outdir,
    minify: true,
    sourcemap: false,
    legalComments: 'linked',
    logLevel: 'warning',
    absWorkingDir: root,
    define: {
      'process.env.NODE_ENV': '"production"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    loader: {
      '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.otf': 'file', '.eot': 'file',
      '.png': 'file', '.jpg': 'file', '.gif': 'file', '.svg': 'file', '.wasm': 'file',
    },
    metafile: true,
    ...extra,
  };
}

// The packages that ship in the renderer: the esbuild metafile + the legal comments it extracted.
// Without writing anything (write: false).
async function analyse() {
  const result = await esbuild.build(options({ write: false, logLevel: 'error' }));
  return { metafile: result.metafile, legal: legalTexts(result.outputFiles.map(f => ({ file: f.path, text: f.text }))) };
}
const legalTexts = files => files.filter(f => f.file.endsWith('.LEGAL.txt'))
  .map(f => ({ file: path.basename(f.file), text: f.text })).sort((a, b) => a.file.localeCompare(b.file));

async function bundle() {
  sync(); // shared Dokumenti CSS -> src/renderer/generated/
  fs.rmSync(outdir, { recursive: true, force: true });
  const result = await esbuild.build(options());
  // SuperDoc 1.x exports DOCX in the page's main thread: no worker assets to copy (2.x needed the
  // proprietary @superdoc/docx-engine's workers here; see README "Built on SuperDoc 1.x").
  const files = Object.keys(result.metafile.outputs);
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0);
  console.log(`bundled renderer: ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB -> ${path.relative(root, outdir)}`);
  const legal = legalTexts(files.filter(f => f.endsWith('.LEGAL.txt')).map(f => ({ file: f, text: fs.readFileSync(path.join(root, f), 'utf8') })));
  return { metafile: result.metafile, legal };
}

module.exports = { bundle, analyse, options };
if (require.main === module) bundle().catch(e => { console.error(e); process.exit(1); });
