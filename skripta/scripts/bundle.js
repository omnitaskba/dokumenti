'use strict';
// Bundles the renderer (ProseMirror + the screenplay library + app code, and Courier Prime as CSS + font
// files) into src/renderer/build/ with esbuild, fully offline.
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
    format: 'iife',
    platform: 'browser',
    target: ['chrome140'],
    outdir,
    minify: true,
    sourcemap: false,
    legalComments: 'linked',
    logLevel: 'warning',
    absWorkingDir: root,
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.woff': 'file', '.woff2': 'file' },
    assetNames: 'fonts/[name]-[hash]',
    metafile: true,
    ...extra,
  };
}

// The packages that ship in the renderer: the esbuild metafile + the legal comments it extracted.
async function analyse() {
  const result = await esbuild.build(options({ write: false, logLevel: 'error' }));
  return { metafile: result.metafile, legal: legalTexts(result.outputFiles.map(f => ({ file: f.path, text: f.text }))) };
}
const legalTexts = files => files.filter(f => f.file.endsWith('.LEGAL.txt'))
  .map(f => ({ file: path.basename(f.file), text: f.text })).sort((a, b) => a.file.localeCompare(b.file));

async function bundle() {
  sync(); // shared Dokumenti CSS, icons, toolbar and About -> src/renderer/generated/, src/main/generated/
  fs.rmSync(outdir, { recursive: true, force: true });
  const result = await esbuild.build(options());
  const files = Object.keys(result.metafile.outputs);
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0);
  console.log(`bundled renderer: ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB -> ${path.relative(root, outdir)}`);
  const legal = legalTexts(files.filter(f => f.endsWith('.LEGAL.txt')).map(f => ({ file: f, text: fs.readFileSync(path.join(root, f), 'utf8') })));
  return { metafile: result.metafile, legal };
}

module.exports = { bundle, analyse, options };
if (require.main === module) bundle().catch(e => { console.error(e); process.exit(1); });
