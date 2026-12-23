#!/usr/bin/env node
'use strict';
// Symbolicates a renderer stack from an error report: maps frames in the minified esbuild bundle
// (src/renderer/build/app.js:107:25145, build/chunk-XXXX.js:1:2, app.js:3:4, …) back to the source files.
// Pure Node, no dependencies (a small source map v3 decoder below). docs/RELEASING.md "Source maps and symbolicating".
//
//   node dokumenti-ui/scripts/symbolicate.js <app> <version> <stack-file|-> [--maps <dir>]
//     app: tabele | tekst | slova | skripta | xmlviewer. Maps: --maps <dir>, else <app>/dist/sourcemaps/<version>/,
//     else the release asset *-sourcemaps.tar.gz of <tag>-v<version> (gh release download, cached under the temp dir).
//
//   node dokumenti-ui/scripts/symbolicate.js prepare-maps <rebuilt-build-dir> <released-build-dir> <out-dir>
//     For versions released before maps existed: pairs every .js of the released build (extracted from app.asar) with
//     the byte-identical file of a rebuild from the tag with maps, and copies its map to <out-dir>/<released name>.map.
//     Slova's chunk names contain a hash that changes when maps are on (esbuild hashes the map too): its files are
//     paired with those 8-character names ignored (same length, so every column stays valid). Exits 1 on any mismatch.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.join(__dirname, '..', '..');
// app (as typed) -> repo folder + release tag prefixes (newest first; Slova's releases before 1.1.0 are tekst-v…)
const APPS = {
  tabele: { dir: 'tabele', tags: ['tabele'], bundled: false },
  tekst: { dir: 'tekst', tags: ['slova', 'tekst'], bundled: true },
  slova: { dir: 'tekst', tags: ['slova', 'tekst'], bundled: true },
  skripta: { dir: 'skripta', tags: ['skripta'], bundled: true },
  xmlviewer: { dir: 'xmlviewer', tags: ['xmlviewer'], bundled: true },
};
// where the maps' `sources` are relative to (esbuild writes them relative to the outdir, src/renderer/build)
const BUILD_DIR = 'src/renderer/build';

// ---------- source map v3 decoder ----------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUE = new Map([...B64].map((c, i) => [c, i]));

// One base64 VLQ segment string ("AAgBC") -> [0, 0, 16, 1]
function decodeVlq(str) {
  const out = [];
  let value = 0, shift = 0;
  for (const c of str) {
    const digit = B64_VALUE.get(c);
    if (digit === undefined) throw new Error(`invalid base64 VLQ character ${JSON.stringify(c)}`);
    value += (digit & 31) * 2 ** shift;
    if (digit & 32) { shift += 5; continue; }
    out.push(value % 2 === 1 ? -Math.floor(value / 2) : value / 2);
    value = 0; shift = 0;
  }
  if (shift) throw new Error('truncated base64 VLQ value');
  return out;
}

// "mappings" -> one array per generated line of segments { col, source, line, column, name } (all 0-based, absolute;
// source/line/column/name undefined for a segment that maps to nothing), sorted by col.
function decodeMappings(mappings) {
  const lines = [];
  let source = 0, line = 0, column = 0, name = 0;
  for (const text of mappings.split(';')) {
    const segs = [];
    let col = 0;
    for (const s of text.split(',')) {
      if (!s) continue;
      const v = decodeVlq(s);
      col += v[0];
      if (v.length === 1) { segs.push({ col }); continue; }
      source += v[1]; line += v[2]; column += v[3];
      const seg = { col, source, line, column };
      if (v.length >= 5) { name += v[4]; seg.name = name; }
      segs.push(seg);
    }
    segs.sort((a, b) => a.col - b.col);
    lines.push(segs);
  }
  return lines;
}

// A parsed map: { sources, names, lines } (lines from decodeMappings). `map` is the JSON text or the object.
function parseMap(map) {
  const m = typeof map === 'string' ? JSON.parse(map) : map;
  if (m.version !== 3) throw new Error(`unsupported source map version ${m.version}`);
  if (m.sections) throw new Error('indexed source maps (sections) are not supported');
  const root = m.sourceRoot || '';
  return { sources: (m.sources || []).map(s => (root ? path.posix.join(root, s) : s)), names: m.names || [], lines: decodeMappings(m.mappings || '') };
}

// Generated position (line and column 1-based, as in a V8 stack) -> { source, line, column (1-based), name } | null.
// The segment that covers the column: the last one starting at or before it.
function originalPosition(map, line, column) {
  const segs = map.lines[line - 1];
  if (!segs || !segs.length) return null;
  const col = column - 1;
  let lo = 0, hi = segs.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].col <= col) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const seg = found >= 0 ? segs[found] : null;
  if (!seg || seg.source === undefined) return null;
  return { source: map.sources[seg.source], line: seg.line + 1, column: seg.column + 1, name: seg.name !== undefined ? map.names[seg.name] : null };
}

// A map's source path relative to the app folder: "../src/app.js" -> "src/renderer/src/app.js",
// "../../../node_modules/x/y.js" -> "node_modules/x/y.js".
const appRelative = source => path.posix.normalize(path.posix.join(BUILD_DIR, source));

// ---------- stacks ----------

// file:line:col inside a frame; the file is the bundle's output name, with or without a leading path
const FRAME_LOCATION = /((?:[^\s()@]*[/\\])?([^\s()/\\:@]+\.js)):(\d+):(\d+)/g;

// Map file for a frame's file: its path under build/ when the frame has one, else its name.
function mapFor(file, loadMap) {
  const f = file.replace(/\\/g, '/');
  const i = f.lastIndexOf('build/');
  const candidates = [...new Set([...(i >= 0 ? [f.slice(i + 'build/'.length)] : []), path.posix.basename(f)])];
  for (const c of candidates) { const m = loadMap(c + '.map'); if (m) return m; }
  return null;
}

// Stack text -> the same text, each mapped frame followed by "      -> source:line:col (name)". Frames that cannot be
// mapped (no map for the file, a position outside the mappings, Node/Electron frames) are left as they are.
// loadMap(relativeMapName) -> parsed map or null.
function symbolicateStack(stack, loadMap) {
  let mapped = 0, frames = 0;
  const out = [];
  for (const line of String(stack).split(/\r?\n/)) {
    out.push(line);
    for (const m of line.matchAll(FRAME_LOCATION)) {
      frames++;
      const map = mapFor(m[1], loadMap);
      const pos = map && originalPosition(map, Number(m[3]), Number(m[4]));
      if (!pos) continue;
      mapped++;
      const indent = (line.match(/^\s*/) || [''])[0];
      out.push(`${indent}  -> ${appRelative(pos.source)}:${pos.line}:${pos.column}${pos.name ? ` (${pos.name})` : ''}`);
    }
  }
  return { text: out.join('\n'), mapped, frames };
}

// A loader over a folder of maps (parsed once each).
function dirLoader(dir) {
  const cache = new Map();
  return rel => {
    if (!cache.has(rel)) {
      const f = path.join(dir, rel);
      cache.set(rel, fs.existsSync(f) ? parseMap(fs.readFileSync(f, 'utf8')) : null);
    }
    return cache.get(rel);
  };
}

const hasMaps = dir => !!dir && fs.existsSync(dir) && fs.readdirSync(dir, { recursive: true }).some(f => String(f).endsWith('.map'));

// The GitHub release asset *-sourcemaps.tar.gz of <tag>-v<version>, downloaded and extracted into a cache folder.
// -> { dir } | { tried: [...] }
function downloadMaps(app, version, { log = console.error } = {}) {
  const tried = [];
  for (const prefix of APPS[app].tags) {
    const tag = `${prefix}-v${version}`;
    const cache = path.join(os.tmpdir(), 'dokumenti-sourcemaps', tag);
    const mapsDir = path.join(cache, 'maps');
    if (hasMaps(mapsDir)) return { dir: mapsDir, tag, cached: true };
    fs.rmSync(cache, { recursive: true, force: true });
    const dl = path.join(cache, 'download');
    fs.mkdirSync(dl, { recursive: true });
    const r = spawnSync('gh', ['release', 'download', tag, '--pattern', '*-sourcemaps.tar.gz', '--dir', dl], { cwd: repoRoot, encoding: 'utf8' });
    const tgz = r.status === 0 ? fs.readdirSync(dl).find(f => f.endsWith('-sourcemaps.tar.gz')) : null;
    if (!tgz) {
      tried.push(`${tag}: ${r.error ? r.error.message : (r.stderr || r.stdout || 'no *-sourcemaps.tar.gz asset').trim().split('\n')[0]}`);
      fs.rmSync(cache, { recursive: true, force: true });
      continue;
    }
    fs.mkdirSync(mapsDir, { recursive: true });
    const x = spawnSync('tar', ['-xzf', path.join(dl, tgz), '-C', mapsDir], { encoding: 'utf8' });
    if (x.status !== 0 || !hasMaps(mapsDir)) {
      tried.push(`${tag}: could not extract ${tgz} (${(x.stderr || '').trim() || 'no .map inside'})`);
      fs.rmSync(cache, { recursive: true, force: true });
      continue;
    }
    log(`symbolicate: downloaded ${tgz} from release ${tag} -> ${mapsDir}`);
    return { dir: mapsDir, tag };
  }
  return { tried };
}

function rebuildHelp(app, version) {
  const a = APPS[app];
  const tags = a.tags.map(t => `${t}-v${version}`).join(' or ');
  return [
    `no source maps for ${app} ${version}. Rebuild them from the release tag (${tags}); see dokumenti-ui/docs/RELEASING.md`,
    `"Source maps and symbolicating error reports" → "Versions released before maps existed". In short:`,
    `  git worktree add /tmp/maps-${a.dir} <tag> && cd /tmp/maps-${a.dir}/${a.dir} && npm ci`,
    `  node -e "require('./scripts/sync-ui').sync(); require('esbuild').build(require('./scripts/bundle').options({ sourcemap: 'external', sourcesContent: false }))"`,
    `  npx @electron/asar extract <released app.asar> /tmp/released-${a.dir}`,
    `  node ${__filename} prepare-maps src/renderer/build /tmp/released-${a.dir}/src/renderer/build /tmp/maps-${a.dir}-out`,
    `then: node ${__filename} ${app} ${version} <stack-file> --maps /tmp/maps-${a.dir}-out`,
  ].join('\n');
}

// ---------- prepare-maps (versions released before maps existed) ----------

// Slova's chunk names end in an 8-character content hash that differs between builds with and without maps
const HASHED_NAME = /-[A-Z0-9]{8}\.js\b/g;
const normaliseNames = text => text.replace(HASHED_NAME, '-########.js');

function listJs(dir) {
  return fs.readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.js') && fs.statSync(path.join(dir, f)).isFile()).sort();
}

// -> { pairs: [{ released, rebuilt, exact }], problems: [...] }; copies each rebuilt map to out/<released>.map
function prepareMaps(rebuiltDir, releasedDir, outDir) {
  const rebuilt = listJs(rebuiltDir).map(f => {
    const text = fs.readFileSync(path.join(rebuiltDir, f), 'utf8');
    return { f, text, norm: normaliseNames(text), stem: f.replace(HASHED_NAME, '') };
  });
  const pairs = [], problems = [];
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of listJs(releasedDir)) {
    const text = fs.readFileSync(path.join(releasedDir, f), 'utf8');
    let hit = rebuilt.find(r => r.f === f && r.text === text);
    const exact = !!hit;
    if (!hit) {
      const norm = normaliseNames(text), stem = f.replace(HASHED_NAME, '');
      hit = rebuilt.find(r => r.stem === stem && r.norm === norm);
    }
    if (!hit) { problems.push(`${f}: no identical file in the rebuild (other esbuild or dependency versions, or other source?)`); continue; }
    const mapFile = path.join(rebuiltDir, hit.f + '.map');
    if (!fs.existsSync(mapFile)) { problems.push(`${f}: the rebuild has no ${hit.f}.map (built without sourcemap: 'external'?)`); continue; }
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    map.file = path.posix.basename(f);
    const to = path.join(outDir, f + '.map');
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, JSON.stringify(map));
    pairs.push({ released: f, rebuilt: hit.f, exact });
  }
  if (!pairs.length && !problems.length) problems.push(`no .js files in ${releasedDir}`);
  return { pairs, problems };
}

// ---------- CLI ----------

function usage() {
  return 'usage: node dokumenti-ui/scripts/symbolicate.js <tabele|tekst|slova|skripta|xmlviewer> <version> <stack-file|-> [--maps <dir>]\n' +
    '       node dokumenti-ui/scripts/symbolicate.js prepare-maps <rebuilt-build-dir> <released-build-dir> <out-dir>';
}

function main(argv) {
  if (argv[0] === 'prepare-maps') {
    if (argv.length !== 4) { console.error(usage()); return 2; }
    const { pairs, problems } = prepareMaps(argv[1], argv[2], argv[3]);
    for (const p of pairs) console.log(`${p.exact ? 'identical      ' : 'identical (*) '} ${p.released}${p.exact ? '' : `  <- ${p.rebuilt}`}`);
    if (pairs.some(p => !p.exact)) console.log('(*) identical except chunk names (8-character hashes, same length: columns unchanged)');
    for (const p of problems) console.error(`MISMATCH ${p}`);
    console.log(problems.length ? `prepare-maps: ${problems.length} file(s) do not match; do not trust maps for them` : `prepare-maps: ${pairs.length} maps -> ${argv[3]}`);
    return problems.length ? 1 : 0;
  }
  const mi = argv.indexOf('--maps');
  const mapsArg = mi >= 0 ? argv[mi + 1] : null;
  const pos = argv.filter((a, i) => !(mi >= 0 && (i === mi || i === mi + 1)));
  const [appArg, version, stackFile] = pos;
  const app = String(appArg || '').toLowerCase();
  if (!APPS[app] || !version || !stackFile || (mi >= 0 && !mapsArg)) { console.error(usage()); return 2; }
  const stack = fs.readFileSync(stackFile === '-' ? 0 : stackFile, 'utf8');
  if (!APPS[app].bundled) {
    console.error(`symbolicate: ${app}'s renderer is not bundled; the stack already names the source files (unchanged below).`);
    process.stdout.write(stack.endsWith('\n') ? stack : stack + '\n');
    return 0;
  }
  let dir = null;
  if (mapsArg) {
    if (!hasMaps(mapsArg)) { console.error(`symbolicate: no .map files in ${mapsArg}`); return 2; }
    dir = mapsArg;
  } else {
    const local = path.join(repoRoot, APPS[app].dir, 'dist', 'sourcemaps', version);
    if (hasMaps(local)) dir = local;
    else {
      const d = downloadMaps(app, version);
      if (d.dir) dir = d.dir;
      else {
        console.error(`symbolicate: not in ${path.relative(process.cwd(), local) || local}; release asset not found:\n  ${d.tried.join('\n  ')}`);
        console.error(rebuildHelp(app, version));
        return 2;
      }
    }
  }
  console.error(`symbolicate: maps from ${dir}`);
  const r = symbolicateStack(stack, dirLoader(dir));
  process.stdout.write(r.text.endsWith('\n') ? r.text : r.text + '\n');
  console.error(`symbolicate: ${r.mapped} of ${r.frames} frame locations mapped`);
  return 0;
}

module.exports = { decodeVlq, decodeMappings, parseMap, originalPosition, appRelative, symbolicateStack, dirLoader, prepareMaps, normaliseNames, APPS };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
