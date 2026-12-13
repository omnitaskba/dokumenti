'use strict';
// npm run smoke: runs the packaged app's hidden --smoke-test mode (src/main/smoke.js: real key and mouse events sent to
// the app's own window only, never OS-level input; the clipboard saved and restored) on
//   - a freshly generated ~5 MB goAML-like report (scripts/make-big-sample.js), in a temporary folder,
//   - a sample without attributes: XMLVIEWER_SAMPLE if set (read only, a copy is used) and a word in it
//     (XMLVIEWER_SMOKE_SAMPLE_TERM, default item991); unset: a generated orders.xml (scripts/make-demo-files.js),
//     searched for "delivered",
//   - a malformed file (mismatched tag on line 4),
//   - a schema with attributes: XMLVIEWER_XSD if set (read only, a copy is used), else test/fixtures/catalog-schema.xsd:
//     the Attributes column,
//   - a generated variant of the 5 MB file with attributes on most elements (timings),
// and prints the timings. Temporary output goes to XMLVIEWER_TMP (default: the system temp folder); screenshots to
// XMLVIEWER_SMOKE_SHOTS (default: <temp run folder>/shots). XMLVIEWER_APP overrides the packaged app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeSample } = require('../scripts/make-big-sample');

const root = path.join(__dirname, '..');
const TMP = process.env.XMLVIEWER_TMP || os.tmpdir();
const appPath = process.env.XMLVIEWER_APP || (process.platform === 'win32' ? path.join(root, 'dist', 'XML Prikaz-win32-x64', 'XML Prikaz.exe') : path.join(root, 'dist', 'XML Prikaz-darwin-arm64', 'XML Prikaz.app'));
const bin = process.platform === 'win32' ? appPath : path.join(appPath, 'Contents', 'MacOS', 'XML Prikaz');
if (!fs.existsSync(bin)) { console.error(`No packaged app at ${appPath}: run npm run build first.`); process.exit(1); }
const dir = fs.mkdtempSync(path.join(TMP, 'xmlviewer-smoke-'));
let SAMPLE = process.env.XMLVIEWER_SAMPLE || null;
let TERM = process.env.XMLVIEWER_SMOKE_SAMPLE_TERM || 'item991';
if (!SAMPLE) {
  SAMPLE = path.join(dir, 'neutral', 'orders.xml');
  fs.mkdirSync(path.dirname(SAMPLE), { recursive: true });
  fs.writeFileSync(SAMPLE, require('../scripts/make-demo-files').makeOrders({ orders: 30 }));
  if (!process.env.XMLVIEWER_SMOKE_SAMPLE_TERM) TERM = 'delivered';
  console.log('(XMLVIEWER_SAMPLE not set: a generated orders.xml)');
}
if (!fs.existsSync(SAMPLE)) { console.error('No sample at ' + SAMPLE + ' (XMLVIEWER_SAMPLE)'); process.exit(1); }
const big = path.join(dir, 'big-report.xml');
fs.writeFileSync(big, makeSample());
const sample = path.join(dir, path.basename(SAMPLE));
fs.copyFileSync(SAMPLE, sample);
const sampleBefore = fs.readFileSync(SAMPLE);
const XSD = process.env.XMLVIEWER_XSD || path.join(root, 'test', 'fixtures', 'catalog-schema.xsd');
if (!process.env.XMLVIEWER_XSD) console.log('(XMLVIEWER_XSD not set: test/fixtures/catalog-schema.xsd)');
if (!fs.existsSync(XSD)) { console.error('No schema at ' + XSD + ' (XMLVIEWER_XSD)'); process.exit(1); }
const xsd = path.join(dir, path.basename(XSD));
fs.copyFileSync(XSD, xsd);
const xsdBefore = fs.readFileSync(XSD);
const bigAttrs = path.join(dir, 'big-report-attributes.xml');
fs.writeFileSync(bigAttrs, makeSample(1900, { attributes: true }));
const bad = path.join(dir, 'bad.xml');
fs.writeFileSync(bad, '<?xml version="1.0"?>\n<report>\n  <transaction>\n  </transactions>\n</report>\n');
const shots = process.env.XMLVIEWER_SMOKE_SHOTS || path.join(dir, 'shots');

const env = { ...process.env, XMLVIEWER_SMOKE_SHOTS: shots, XMLVIEWER_TMP: TMP, XMLVIEWER_SMOKE_SAMPLE_TERM: TERM };
const r = spawnSync(bin, ['--smoke-test', big, sample, bad, xsd, bigAttrs], { encoding: 'utf8', timeout: 300000, env });
const out = r.stdout || '';
const lines = out.split('\n');
for (const l of lines) if (/^(ok  |FAIL) /.test(l)) console.log(l);
const line = lines.find(l => l.startsWith('SMOKE OK') || l.startsWith('SMOKE FAIL'));
let data = {};
try { data = JSON.parse((lines.find(l => l.startsWith('SMOKE DATA ')) || 'SMOKE DATA {}').slice(11)); } catch (e) { /* none */ }
console.log(line || '(no SMOKE line)\n' + out.slice(-3000) + (r.stderr || '').slice(-3000));
if (data.timings) console.log('timings (ms): ' + JSON.stringify(data.timings));
if (data.file) console.log(`file: ${(data.file.bytes / 1048576).toFixed(2)} MB, ${data.file.nodes} nodes`);
if (data.shots) console.log('screenshots: ' + JSON.stringify(data.shots));
for (const k of ['wheelBig', 'wheelSchema']) {
  const w = data[k];
  if (w) console.log(`wheel (${w.label}): ${w.notches} notches + ${w.burst}-event burst, scrolled to ${Math.round(w.scrolledTo)} px, uncovered ${w.uncovered.length}, ` +
    `renders ${w.renders} (skipped ${w.skippedRenders}), rows rebuilt ${w.rebuiltTotal}, window ${w.windowRows} row elements; first notches (entered/rebuilt): ` +
    w.perNotch.map(p => `${p.entered}/${p.rebuilt}`).join(' '));
}
const sampleOk = sampleBefore.equals(fs.readFileSync(SAMPLE)) && xsdBefore.equals(fs.readFileSync(XSD));
if (data.clipboardSaved) console.log(`clipboard: saved ${JSON.stringify(data.clipboardSaved)}, restored ${data.clipboardRestored}`);
console.log(`${sampleOk ? 'ok  ' : 'FAIL'} the sample and the schema are unchanged`);
if (r.error) console.log('driver: ' + r.error.message);
const ok = !r.error && r.status === 0 && data.clipboardRestored !== false && line && line.startsWith('SMOKE OK') && sampleOk;
// the generated 5 MB file is not kept
fs.rmSync(big, { force: true });
fs.rmSync(bigAttrs, { force: true });
console.log(ok ? `\nsmoke passed (${dir})` : `\nsmoke FAILED, exit ${r.status} (${dir})`);
process.exit(ok ? 0 : 1);
