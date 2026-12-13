'use strict';
// Microsoft Store package of a Dokumenti app (Tabele, Slova, Skripta, XML Prikaz): dist/<App>-<version>-win-x64-store.appx, built
// with electron-builder's AppX target from the folder the app's `node scripts/build.js --win` packaged
// (dist/<App>-win32-x64, `prepackaged`: Tabele.exe and app.asar are not rebuilt or edited). Shared; used by each app's
// scripts/build.js as `node scripts/build.js --win --store` (npm run store:win). See docs/RELEASING.md "Microsoft Store".
//
// - Windows only (makeappx.exe; electron-builder downloads its Windows SDK tools into its cache on first use).
//   `npm run store:win -- --dry-run` works anywhere: it checks the identity values, writes the tile assets and prints
//   the electron-builder configuration, without packaging.
// - UNSIGNED: packages for the Store are uploaded unsigned and signed by Microsoft. Certificate variables
//   (CSC_LINK, WIN_CSC_LINK, …) are ignored for this run.
// - Identity (Partner Center > the app > Product management > Product identity): from the environment
//   (DOKUMENTI_STORE_IDENTITY_NAME, DOKUMENTI_STORE_PUBLISHER, DOKUMENTI_STORE_PUBLISHER_DISPLAY_NAME, optional
//   DOKUMENTI_STORE_DISPLAY_NAME) or from dokumenti-ui/store-identity.json (git-ignored; copy
//   store-identity.example.json; another path with DOKUMENTI_STORE_IDENTITY_FILE). The environment wins. Missing,
//   placeholder or malformed values stop the build before anything is packaged.
// - Version: package.json x.y.z -> x.y.z.0 (electron-builder getVersionInWeirdWindowsForm with setBuildNumber false;
//   the Store requires the fourth part 0). Pre-release versions are refused (1.0.7-beta.1 would also become 1.0.7.0).
// - File types: exactly the ones the setup.exe registers (scripts/installer-win.nsh `!insertmacro <App>Type "ext"`),
//   as uap:FileTypeAssociation entries: the app is offered under "Open with"; a packaged app never becomes the
//   default by itself.
// - Tile and logo assets: drawn from build/icon.png into dist/store/resources/appx/ on every run (storeAssets below).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { createRequire } = require('module');

const IDENTITY_FILE = path.join(__dirname, '..', 'store-identity.json');
const ENV = {
  identityName: 'DOKUMENTI_STORE_IDENTITY_NAME',
  publisher: 'DOKUMENTI_STORE_PUBLISHER',
  publisherDisplayName: 'DOKUMENTI_STORE_PUBLISHER_DISPLAY_NAME',
  displayName: 'DOKUMENTI_STORE_DISPLAY_NAME',
  file: 'DOKUMENTI_STORE_IDENTITY_FILE',
  plainAssets: 'DOKUMENTI_STORE_PLAIN_ASSETS',
};
const LANGUAGES = ['en-US', 'bs']; // the first is the default; every language listed needs a Store listing in it
const MIN_VERSION = '10.0.17763.0'; // Windows 10 1809
const MAX_VERSION_TESTED = '10.0.26100.0'; // Windows 11 24H2
const SIGNING_ENV = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'CSC_NAME'];

/**
 * The product name without spaces ("XML Prikaz" -> "XMLPrikaz"; Tabele, Slova, Skripta unchanged): the installer-win.nsh
 * macro prefix (<Name>Type), the package's Application Id (letters, digits and dots only) and the .appx file name
 * (GitHub turns spaces in release asset names into dots). The exe keeps the product name (<productName>.exe).
 */
const compactName = productName => String(productName).replace(/\s+/g, '');

// ---------------------------------------------------------------- version

/** package.json version -> the package version the Store sees (a.b.c.0). Throws for anything else. */
function storeVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  if (!m) {
    throw new Error(`package.json version "${version}" is not a plain x.y.z version. The Store package version is x.y.z.0 ` +
      'and must increase with every submission; a pre-release such as 1.0.7-beta.1 would become 1.0.7.0, the same as 1.0.7.');
  }
  const parts = m.slice(1).map(Number);
  if (parts.some(p => p > 65535)) throw new Error(`version ${version}: each part must be at most 65535 in a Windows package version`);
  return `${parts.join('.')}.0`;
}

// ---------------------------------------------------------------- identity

const PLACEHOLDER = /PASTE|XXXX|<|>/;

/**
 * The package identity for `app` (package.json name: 'tabele' | 'tekst' (Slova) | 'skripta' | 'xmlviewer'): { identityName, publisher, publisherDisplayName,
 * displayName, source }. Environment first, then the JSON file ({ publisher, publisherDisplayName,
 * apps: { <app>: { identityName, displayName?, publisher?, publisherDisplayName? } } }). Throws with every problem
 * and where the values come from.
 */
function identity({ app, productName, env = process.env, file } = {}) {
  const idFile = file || env[ENV.file] || IDENTITY_FILE;
  let json = null;
  const problems = [];
  if (fs.existsSync(idFile)) {
    try { json = JSON.parse(fs.readFileSync(idFile, 'utf8')); } catch (e) { problems.push(`${idFile} is not valid JSON (${e.message})`); }
  }
  const own = (json && json.apps && json.apps[app]) || {};
  const pick = key => {
    if (env[ENV[key]]) return { value: String(env[ENV[key]]).trim(), from: ENV[key] };
    if (own[key] != null) return { value: String(own[key]).trim(), from: `${path.basename(idFile)} apps.${app}.${key}` };
    if (key !== 'identityName' && key !== 'displayName' && json && json[key] != null) return { value: String(json[key]).trim(), from: `${path.basename(idFile)} ${key}` };
    return { value: '', from: null };
  };
  const v = { identityName: pick('identityName'), publisher: pick('publisher'), publisherDisplayName: pick('publisherDisplayName'), displayName: pick('displayName') };
  if (!v.displayName.value) v.displayName = { value: productName || '', from: 'package.json productName' };
  const check = (key, ok, rule) => {
    const { value, from } = v[key];
    if (!value) problems.push(`${key} is missing (set ${ENV[key]}, or "${key}" in the identity file)`);
    else if (PLACEHOLDER.test(value)) problems.push(`${key} is still the placeholder "${value}" (from ${from})`);
    else if (!ok(value)) problems.push(`${key} "${value}" (from ${from}) ${rule}`);
  };
  check('identityName', s => /^[A-Za-z0-9.-]{3,50}$/.test(s), 'must be 3-50 letters, digits, dots or dashes (Package/Identity/Name)');
  check('publisher', s => /^CN=\S/.test(s) && s.length <= 8192, 'must start with "CN=" (Package/Identity/Publisher)');
  check('publisherDisplayName', s => s.length <= 256, 'is too long');
  check('displayName', s => s.length <= 256, 'is too long');
  if (problems.length) {
    throw new Error(`Microsoft Store identity for ${productName || app} is incomplete:\n  - ${problems.join('\n  - ')}\n` +
      'Copy the values from Partner Center > ' + (productName || app) + ' > Product management > Product identity, either into\n' +
      `  ${IDENTITY_FILE} (copy store-identity.example.json next to it; the file is git-ignored),\n` +
      `or into the environment: ${ENV.identityName}, ${ENV.publisher}, ${ENV.publisherDisplayName}` +
      ` (optional ${ENV.displayName}: the reserved name, if it is not "${productName}").`);
  }
  return {
    identityName: v.identityName.value, publisher: v.publisher.value, publisherDisplayName: v.publisherDisplayName.value,
    displayName: v.displayName.value,
    source: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.from])),
  };
}

// ---------------------------------------------------------------- file types

/** [{ ext, name }] from the setup.exe's "Open with" registration (installer-win.nsh `!insertmacro <App>Type "ext" "desc"`). */
function fileTypesFromNsh(nshFile, productName) {
  const nsh = fs.readFileSync(nshFile, 'utf8');
  const macro = compactName(productName);
  const re = new RegExp(`^\\s*!insertmacro ${macro}Type "([a-z0-9]+)" "([^"]+)"\\s*$`, 'gm');
  const types = [...nsh.matchAll(re)].map(m => ({ ext: m[1], name: m[2] }));
  if (!types.length) throw new Error(`no "!insertmacro ${macro}Type" lines in ${nshFile}`);
  return types;
}

// ---------------------------------------------------------------- PNG in / out (8-bit RGBA or RGB, not interlaced)

function decodePNG(buf) {
  if (!buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('not a PNG');
  let pos = 8, width, height, depth, type, interlace;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const kind = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || (type !== 6 && type !== 2) || interlace !== 0) throw new Error(`unsupported PNG (bit depth ${depth}, colour type ${type}, interlace ${interlace}); need 8-bit RGB(A)`);
  const bpp = type === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v & 255;
    }
  }
  const rgba = new Float64Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = px[i * bpp]; rgba[i * 4 + 1] = px[i * bpp + 1]; rgba[i * 4 + 2] = px[i * bpp + 2];
    rgba[i * 4 + 3] = bpp === 4 ? px[i * bpp + 3] : 255;
  }
  return { width, height, rgba };
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(b) { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(kind, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG({ width, height, rgba }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 4; x++) raw[y * (width * 4 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(rgba[y * width * 4 + x])));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- image helpers

/** Bounding box of the pixels with alpha > 8 (the icon's shape without the macOS grid margin). */
function opaqueBox(img) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.rgba[(y * img.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) throw new Error('the icon is fully transparent');
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Area-averaging downscale (premultiplied alpha) of the region `box` of `img` to w x h. */
function resample(img, box, w, h) {
  const weights = (n, from, len) => {
    const out = [];
    const s = len / n;
    for (let i = 0; i < n; i++) {
      const a = from + i * s, b = a + s, list = [];
      for (let j = Math.floor(a); j < Math.ceil(b); j++) { const wt = Math.min(b, j + 1) - Math.max(a, j); if (wt > 0) list.push([j, wt / s]); }
      out.push(list);
    }
    return out;
  };
  const wx = weights(w, box.x, box.w), wy = weights(h, box.y, box.h);
  const rgba = new Float64Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (const [sy, fy] of wy[y]) for (const [sx, fx] of wx[x]) {
      const i = (sy * img.width + sx) * 4, f = fx * fy, al = img.rgba[i + 3] * f;
      r += img.rgba[i] * al; g += img.rgba[i + 1] * al; b += img.rgba[i + 2] * al; a += al;
    }
    const o = (y * w + x) * 4;
    if (a > 0) { rgba[o] = r / a; rgba[o + 1] = g / a; rgba[o + 2] = b / a; rgba[o + 3] = a; }
  }
  return { width: w, height: h, rgba };
}

/** A transparent w x h canvas with the icon's shape centred, its longer side `fill` of the canvas's shorter side. */
function compose(img, box, w, h, fill) {
  const side = Math.max(1, Math.round(Math.min(w, h) * fill));
  const iw = box.w >= box.h ? side : Math.max(1, Math.round(side * box.w / box.h));
  const ih = box.h >= box.w ? side : Math.max(1, Math.round(side * box.h / box.w));
  const small = resample(img, box, iw, ih);
  const out = { width: w, height: h, rgba: new Float64Array(w * h * 4) };
  const ox = Math.floor((w - iw) / 2), oy = Math.floor((h - ih) / 2);
  for (let y = 0; y < ih; y++) out.rgba.set(small.rgba.subarray(y * iw * 4, (y + 1) * iw * 4), ((oy + y) * w + ox) * 4);
  return out;
}

// ---------------------------------------------------------------- tile and logo assets

// The images the AppX manifest names (electron-builder's template: Logo = StoreLogo, Square150x150Logo,
// Square44x44Logo, Wide310x150Logo; SmallTile and LargeTile are optional tiles it adds when present), at logical size
// w x h, the icon filling `fill` of the shorter side, on a transparent background (BackgroundColor "transparent").
const ASSETS = [
  { name: 'StoreLogo', w: 50, h: 50, fill: 1 },
  { name: 'Square44x44Logo', w: 44, h: 44, fill: 1, targetsizes: [16, 24, 32, 48, 256] },
  { name: 'SmallTile', w: 71, h: 71, fill: 0.62 },
  { name: 'Square150x150Logo', w: 150, h: 150, fill: 0.6 },
  { name: 'Wide310x150Logo', w: 310, h: 150, fill: 0.6 },
  { name: 'LargeTile', w: 310, h: 310, fill: 0.5 },
];
const SCALES = [100, 200, 400];

/** The asset files for one run: [{ file, w, h, fill }]. plain: only the 100% images under the manifest's own names. */
function assetList({ plain = false } = {}) {
  const out = [];
  for (const a of ASSETS) {
    if (plain) { out.push({ file: `${a.name}.png`, w: a.w, h: a.h, fill: a.fill }); continue; }
    for (const s of SCALES) out.push({ file: `${a.name}.scale-${s}.png`, w: Math.round(a.w * s / 100), h: Math.round(a.h * s / 100), fill: a.fill });
    for (const t of a.targetsizes || []) {
      out.push({ file: `${a.name}.targetsize-${t}.png`, w: t, h: t, fill: a.fill });
      out.push({ file: `${a.name}.targetsize-${t}_altform-unplated.png`, w: t, h: t, fill: a.fill });
    }
  }
  return out;
}

/** Writes the assets drawn from `iconPng` (the app's build/icon.png) into `dir` (emptied first). Returns the list. */
function storeAssets(iconPng, dir, { plain = false } = {}) {
  const img = decodePNG(fs.readFileSync(iconPng));
  const box = opaqueBox(img);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const list = assetList({ plain });
  for (const a of list) fs.writeFileSync(path.join(dir, a.file), encodePNG(compose(img, box, a.w, a.h, a.fill)));
  return list;
}

// ---------------------------------------------------------------- electron-builder configuration

function config({ root, pkg, outDir, buildResources, id, fileTypes }) {
  return {
    appId: pkg.bundleId,
    productName: pkg.productName,
    copyright: pkg.copyright,
    directories: { output: outDir, buildResources },
    win: {
      target: [{ target: 'appx', arch: ['x64'] }],
      icon: path.join(root, 'build', 'icon.ico'),
      signAndEditExecutable: false, // <App>.exe already has its icon + version resource (@electron/packager)
    },
    appx: {
      identityName: id.identityName,
      publisher: id.publisher,
      publisherDisplayName: id.publisherDisplayName,
      displayName: id.displayName,
      applicationId: compactName(pkg.productName), // Application Id inside the package (fixed; not derived from identityName)
      languages: LANGUAGES,
      backgroundColor: 'transparent',
      showNameOnTiles: false,
      capabilities: ['runFullTrust'], // an Electron (desktop bridge) app; electron-builder adds it anyway
      addAutoLaunchExtension: false,
      setBuildNumber: false, // Version = x.y.z.0
      minVersion: MIN_VERSION,
      maxVersionTested: MAX_VERSION_TESTED,
      artifactName: `${compactName(pkg.productName)}-${pkg.version}-win-x64-store.\${ext}`,
    },
    // "Open with" candidates exactly as the setup.exe registers them (uap:FileTypeAssociation; never the default)
    fileAssociations: fileTypes.map(t => ({ ext: t.ext, name: t.name })),
    publish: null,
  };
}

// ---------------------------------------------------------------- the app's entry points

/** Everything that can be checked before packaging: version, identity, file types. Throws with a clear message. */
function preflight({ root, pkg, env = process.env }) {
  const version = storeVersion(pkg.version);
  const id = identity({ app: pkg.name, productName: pkg.productName, env });
  const fileTypes = fileTypesFromNsh(path.join(root, 'scripts', 'installer-win.nsh'), pkg.productName);
  if (!fs.existsSync(path.join(root, 'build', 'icon.png'))) throw new Error(`no ${path.join(root, 'build', 'icon.png')} to draw the Store tiles from`);
  return { version, id, fileTypes, plainAssets: env[ENV.plainAssets] === '1' };
}

function describe({ pkg, pre }) {
  const src = pre.id.source;
  return [
    `Microsoft Store package for ${pkg.productName} ${pkg.version}:`,
    `  Identity Name           ${pre.id.identityName}   (${src.identityName})`,
    `  Publisher               ${pre.id.publisher}   (${src.publisher})`,
    `  Publisher display name  ${pre.id.publisherDisplayName}   (${src.publisherDisplayName})`,
    `  Display name            ${pre.id.displayName}   (${src.displayName})`,
    `  Version                 ${pre.version}`,
    `  Application Id          ${compactName(pkg.productName)}; x64; languages ${LANGUAGES.join(', ')}; capability runFullTrust`,
    `  File types ("Open with") ${pre.fileTypes.map(t => '.' + t.ext).join(' ')}`,
  ].join('\n');
}

/** Tile assets + the electron-builder configuration, without packaging (any OS). */
function dryRun({ root, pkg, pre }) {
  const work = path.join(root, 'dist', 'store');
  const buildResources = path.join(work, 'resources');
  const list = storeAssets(path.join(root, 'build', 'icon.png'), path.join(buildResources, 'appx'), { plain: pre.plainAssets });
  const cfg = config({ root, pkg, outDir: path.join(work, 'out'), buildResources, id: pre.id, fileTypes: pre.fileTypes });
  console.log(describe({ pkg, pre }));
  console.log(`  Assets (${list.length}, from build/icon.png) in ${path.join(buildResources, 'appx')}`);
  console.log('electron-builder configuration:\n' + JSON.stringify(cfg, null, 2));
  return cfg;
}

/** The .appx from the packaged folder `appDir` (dist/<App>-win32-x64). Windows only. Returns the file's path. */
async function build({ root, pkg, appDir, pre }) {
  if (process.platform !== 'win32') throw new Error('the Store package (AppX) can only be built on Windows 10 or 11; here use --dry-run');
  const exe = path.join(appDir, `${pkg.productName}.exe`);
  if (!fs.existsSync(exe)) throw new Error(`no packaged Windows app in ${appDir} (node scripts/build.js --win)`);
  const work = path.join(root, 'dist', 'store');
  fs.rmSync(work, { recursive: true, force: true });
  const buildResources = path.join(work, 'resources');
  const list = storeAssets(path.join(root, 'build', 'icon.png'), path.join(buildResources, 'appx'), { plain: pre.plainAssets });
  console.log(describe({ pkg, pre }));
  console.log(`  Assets: ${list.length} images drawn from build/icon.png${pre.plainAssets ? ' (plain, 100% only)' : ''}`);
  // never signed here: the Store signs the package. Without a certificate electron-builder leaves the .appx unsigned.
  for (const k of SIGNING_ENV) delete process.env[k];
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  const builder = createRequire(path.join(root, 'package.json'))('electron-builder');
  const outDir = path.join(work, 'out');
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget('appx', builder.Arch.x64),
    projectDir: root,
    prepackaged: appDir,
    config: config({ root, pkg, outDir, buildResources, id: pre.id, fileTypes: pre.fileTypes }),
    publish: 'never',
  });
  const name = `${compactName(pkg.productName)}-${pkg.version}-win-x64-store.appx`;
  const file = path.join(root, 'dist', name);
  fs.rmSync(file, { force: true });
  fs.renameSync(path.join(outDir, name), file); // dist/store/out keeps electron-builder's logs
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  console.log(`Store package ${file} (${(fs.statSync(file).size / 1048576).toFixed(1)} MB, UNSIGNED: upload it to Partner Center as it is)\n  sha256 ${sha}`);
  return file;
}

module.exports = {
  IDENTITY_FILE, ENV, LANGUAGES, MIN_VERSION, MAX_VERSION_TESTED, ASSETS, SCALES,
  compactName, storeVersion, identity, fileTypesFromNsh, decodePNG, encodePNG, opaqueBox, resample, compose, assetList, storeAssets,
  config, preflight, describe, dryRun, build,
};

// ---------- self-test: node store-win.js --self-test ----------
if (require.main === module && process.argv[2] === '--self-test') {
  const assert = require('assert');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dk-store-test-'));
  let n = 0;
  const t = (name, fn) => { fn(); n++; console.log('ok   ' + name); };
  try {
    t('version: x.y.z -> x.y.z.0; pre-releases and oversize parts refused', () => {
      assert.strictEqual(storeVersion('1.0.6'), '1.0.6.0');
      assert.strictEqual(storeVersion('2.13.0'), '2.13.0.0');
      for (const bad of ['1.0.7-beta.1', '1.0', '1.0.6.1', 'v1.0.6', '1.0.70000', '']) assert.throws(() => storeVersion(bad), bad);
    });
    const GOOD = { publisher: 'CN=6E1E7C64-0B87-4E0A-A2C4-0A8B2A0F3E21', publisherDisplayName: 'OMNITASK d.o.o. Sarajevo',
      apps: { tabele: { identityName: 'OMNITASKdoo.Tabele' }, tekst: { identityName: 'OMNITASKdoo.Slova', displayName: 'Slova Word' } } };
    const write = (name, obj) => { const f = path.join(tmp, name); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f; };
    t('identity: from the file, per app; the environment wins; displayName defaults to productName', () => {
      const file = write('id.json', GOOD);
      let id = identity({ app: 'tabele', productName: 'Tabele', env: {}, file });
      assert.deepStrictEqual([id.identityName, id.publisher, id.publisherDisplayName, id.displayName], ['OMNITASKdoo.Tabele', GOOD.publisher, 'OMNITASK d.o.o. Sarajevo', 'Tabele']);
      // Slova keeps the package name "tekst" as its identity key
      const slova = identity({ app: 'tekst', productName: 'Slova', env: {}, file });
      assert.deepStrictEqual([slova.identityName, slova.publisher, slova.displayName], ['OMNITASKdoo.Slova', GOOD.publisher, 'Slova Word']);
      assert.strictEqual(identity({ app: 'tekst', productName: 'Slova', env: {}, file: write('id-slova.json', { ...GOOD, apps: { tekst: { identityName: 'OMNITASKdoo.Slova' } } }) }).displayName, 'Slova');
      id = identity({ app: 'tabele', productName: 'Tabele', file, env: { DOKUMENTI_STORE_IDENTITY_NAME: 'Other.Name', DOKUMENTI_STORE_PUBLISHER: 'CN=ABC' } });
      assert.deepStrictEqual([id.identityName, id.publisher, id.source.identityName], ['Other.Name', 'CN=ABC', 'DOKUMENTI_STORE_IDENTITY_NAME']);
      // environment only, no file
      id = identity({ app: 'skripta', productName: 'Skripta', file: path.join(tmp, 'none.json'),
        env: { DOKUMENTI_STORE_IDENTITY_NAME: 'X1.Skripta', DOKUMENTI_STORE_PUBLISHER: 'CN=1', DOKUMENTI_STORE_PUBLISHER_DISPLAY_NAME: 'OMNITASK' } });
      assert.strictEqual(id.displayName, 'Skripta');
    });
    t('identity: missing, placeholder, malformed or unreadable values stop the build with a clear message', () => {
      const none = path.join(tmp, 'none.json');
      assert.throws(() => identity({ app: 'tabele', productName: 'Tabele', env: {}, file: none }),
        e => /identityName is missing/.test(e.message) && /publisher is missing/.test(e.message) && /publisherDisplayName is missing/.test(e.message) &&
          /Product management > Product identity/.test(e.message) && /DOKUMENTI_STORE_IDENTITY_NAME/.test(e.message) && /store-identity\.json/.test(e.message));
      const example = path.join(__dirname, '..', 'store-identity.example.json');
      for (const app of ['tabele', 'tekst', 'skripta', 'xmlviewer']) {
        assert.throws(() => identity({ app, productName: app, env: {}, file: example }), e => /placeholder/.test(e.message), 'the example file is never accepted');
      }
      assert.throws(() => identity({ app: 'skripta', productName: 'Skripta', env: {}, file: write('id2.json', GOOD) }), /identityName is missing/);
      assert.throws(() => identity({ app: 'tabele', productName: 'Tabele', env: {}, file: write('id3.json', { ...GOOD, publisher: 'OMNITASK' }) }), /must start with "CN="/);
      assert.throws(() => identity({ app: 'tabele', productName: 'Tabele', env: { DOKUMENTI_STORE_IDENTITY_NAME: 'a b' }, file: write('id4.json', GOOD) }), /3-50 letters/);
      assert.throws(() => identity({ app: 'tabele', productName: 'Tabele', env: {}, file: write('id5.json', '{ nope') }), /not valid JSON/);
    });
    t('file types: read from every app\'s installer-win.nsh (the setup.exe\'s "Open with" list), macro named after productName', () => {
      const want = { tabele: ['xlsx', 'xlsm', 'xls', 'csv', 'tsv'], tekst: ['docx'], skripta: ['fountain', 'fdx'], xmlviewer: ['xml'] };
      for (const [dir, exts] of Object.entries(want)) {
        const root = path.join(__dirname, '..', '..', dir);
        const nsh = path.join(root, 'scripts', 'installer-win.nsh');
        if (!fs.existsSync(nsh)) continue; // dokumenti-ui on its own
        const productName = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).productName;
        assert.deepStrictEqual(fileTypesFromNsh(nsh, productName).map(x => x.ext), exts, productName);
        if (dir === 'tekst') {
          // the app renamed to Slova: the macro is SlovaType (the ProgID inside it keeps the old name Tekst.docx)
          assert.deepStrictEqual(fileTypesFromNsh(nsh, 'Slova').map(x => x.ext), ['docx']);
          assert.throws(() => fileTypesFromNsh(nsh, 'Tekst'), /no "!insertmacro TekstType"/);
        }
      }
      assert.throws(() => fileTypesFromNsh(write('x.nsh', '; nothing'), 'Tabele'), /no "!insertmacro TabeleType"/);
    });
    t('assets: names and pixel sizes; drawn from the icon (PNG round trip), centred, transparent around it', () => {
      // a 64x64 test icon: transparent margin of 8, an opaque red square inside
      const icon = { width: 64, height: 64, rgba: new Float64Array(64 * 64 * 4) };
      for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) icon.rgba.set([200, 20, 20, 255], (y * 64 + x) * 4);
      const iconFile = path.join(tmp, 'icon.png');
      fs.writeFileSync(iconFile, encodePNG(icon));
      assert.deepStrictEqual(opaqueBox(decodePNG(fs.readFileSync(iconFile))), { x: 8, y: 8, w: 48, h: 48 });
      const dir = path.join(tmp, 'appx');
      const list = storeAssets(iconFile, dir);
      const names = fs.readdirSync(dir).sort();
      assert.deepStrictEqual(names, list.map(a => a.file).sort());
      for (const base of ['StoreLogo', 'Square44x44Logo', 'Square150x150Logo', 'Wide310x150Logo']) assert.ok(names.some(f => f.startsWith(base + '.scale-')), base);
      const size = f => { const i = decodePNG(fs.readFileSync(path.join(dir, f))); return [i.width, i.height]; };
      assert.deepStrictEqual(size('StoreLogo.scale-100.png'), [50, 50]);
      assert.deepStrictEqual(size('Square44x44Logo.scale-200.png'), [88, 88]);
      assert.deepStrictEqual(size('Square44x44Logo.targetsize-16_altform-unplated.png'), [16, 16]);
      assert.deepStrictEqual(size('Square150x150Logo.scale-400.png'), [600, 600]);
      assert.deepStrictEqual(size('Wide310x150Logo.scale-100.png'), [310, 150]);
      assert.deepStrictEqual(size('LargeTile.scale-100.png'), [310, 310]);
      assert.deepStrictEqual(size('SmallTile.scale-100.png'), [71, 71]);
      const wide = decodePNG(fs.readFileSync(path.join(dir, 'Wide310x150Logo.scale-100.png')));
      const at = (x, y) => [...wide.rgba.subarray((y * wide.width + x) * 4, (y * wide.width + x) * 4 + 4)];
      assert.deepStrictEqual(at(155, 75), [200, 20, 20, 255], 'icon in the centre');
      assert.strictEqual(at(5, 5)[3], 0, 'transparent corner');
      assert.strictEqual(at(100, 75)[3], 0, 'the icon is 90 px wide, centred');
      assert.deepStrictEqual(opaqueBox(wide), { x: 110, y: 30, w: 90, h: 90 });
      const store = decodePNG(fs.readFileSync(path.join(dir, 'StoreLogo.scale-100.png')));
      assert.deepStrictEqual(opaqueBox(store), { x: 0, y: 0, w: 50, h: 50 }, 'the Store logo is the icon\'s shape, edge to edge');
      const plain = storeAssets(iconFile, path.join(tmp, 'plain'), { plain: true }).map(a => a.file).sort();
      assert.deepStrictEqual(plain, ['LargeTile.png', 'SmallTile.png', 'Square150x150Logo.png', 'Square44x44Logo.png', 'StoreLogo.png', 'Wide310x150Logo.png']);
    });
    t('a product name with a space (XML Prikaz): Application Id, file name and nsh macro without it; display name from the identity', () => {
      assert.deepStrictEqual(['Tabele', 'Slova', 'Skripta', 'XML Prikaz'].map(compactName), ['Tabele', 'Slova', 'Skripta', 'XMLPrikaz']);
      const pkg = { name: 'xmlviewer', productName: 'XML Prikaz', version: '1.0.0', bundleId: 'app.omnitask.XMLPrikaz', copyright: 'c' };
      const file = write('id-xv.json', { ...GOOD, apps: { xmlviewer: { identityName: 'OMNITASKdoo.XMLPrikaz', displayName: 'XML Prikaz – tree and search' } } });
      const id = identity({ app: 'xmlviewer', productName: 'XML Prikaz', env: {}, file });
      assert.strictEqual(id.displayName, 'XML Prikaz – tree and search', 'the reserved name, when it differs from productName');
      assert.strictEqual(identity({ app: 'xmlviewer', productName: 'XML Prikaz', env: { DOKUMENTI_STORE_DISPLAY_NAME: 'XML Reader' }, file }).displayName, 'XML Reader');
      assert.strictEqual(identity({ app: 'xmlviewer', productName: 'XML Prikaz', env: {}, file: write('id-xv2.json', { ...GOOD, apps: { xmlviewer: { identityName: 'OMNITASKdoo.XMLPrikaz' } } }) }).displayName, 'XML Prikaz');
      const c = config({ root: '/r', pkg, outDir: '/o', buildResources: '/b', id, fileTypes: [{ ext: 'xml', name: 'XML Document' }] });
      assert.deepStrictEqual([c.appx.applicationId, c.appx.displayName, c.appx.artifactName, c.productName], ['XMLPrikaz', 'XML Prikaz – tree and search', 'XMLPrikaz-1.0.0-win-x64-store.${ext}', 'XML Prikaz']);
      assert.ok(/^[A-Za-z][A-Za-z0-9.]*$/.test(c.appx.applicationId), 'a valid AppX Application Id');
      assert.deepStrictEqual(fileTypesFromNsh(write('xv.nsh', '!insertmacro XMLPrikazType "xml" "XML Document"\n'), 'XML Prikaz'), [{ ext: 'xml', name: 'XML Document' }]);
      assert.ok(/Application Id {10}XMLPrikaz;/.test(describe({ pkg, pre: { id, version: '1.0.0.0', fileTypes: [{ ext: 'xml' }] } })));
    });
    t('config: appx x64, identity, languages en + bs, runFullTrust, x.y.z.0, file types, never signed or published', () => {
      const pkg = { name: 'tabele', productName: 'Tabele', version: '1.0.6', bundleId: 'app.omnitask.Tabele', copyright: 'c' };
      const id = identity({ app: 'tabele', productName: 'Tabele', env: {}, file: write('id6.json', GOOD) });
      const c = config({ root: '/r', pkg, outDir: '/o', buildResources: '/b', id, fileTypes: [{ ext: 'xlsx', name: 'Excel Workbook' }] });
      assert.deepStrictEqual(c.win.target, [{ target: 'appx', arch: ['x64'] }]);
      assert.strictEqual(c.win.signAndEditExecutable, false);
      assert.ok(!('certificateFile' in c.win) && !('certificateSubjectName' in c.win) && !('azureSignOptions' in c.win));
      assert.deepStrictEqual([c.appx.identityName, c.appx.publisher, c.appx.publisherDisplayName, c.appx.displayName, c.appx.applicationId],
        ['OMNITASKdoo.Tabele', GOOD.publisher, 'OMNITASK d.o.o. Sarajevo', 'Tabele', 'Tabele']);
      assert.deepStrictEqual(c.appx.languages, ['en-US', 'bs']);
      assert.deepStrictEqual(c.appx.capabilities, ['runFullTrust']);
      assert.strictEqual(c.appx.setBuildNumber, false);
      assert.strictEqual(c.appx.artifactName, 'Tabele-1.0.6-win-x64-store.${ext}');
      assert.deepStrictEqual(c.fileAssociations, [{ ext: 'xlsx', name: 'Excel Workbook' }]);
      assert.strictEqual(c.publish, null);
      assert.strictEqual(c.directories.buildResources, '/b');
    });
    t('electron-builder (when installed next to an app): the AppX behaviour this relies on', () => {
      for (const app of ['tabele', 'tekst', 'skripta', 'xmlviewer']) {
        const lib = path.join(__dirname, '..', '..', app, 'node_modules', 'app-builder-lib');
        if (!fs.existsSync(lib)) continue;
        const src = fs.readFileSync(path.join(lib, 'out', 'targets', 'AppxTarget.js'), 'utf8');
        assert.ok(src.includes('appInfo.getVersionInWeirdWindowsForm(options.setBuildNumber === true)'), app + ': version mapping');
        assert.ok(src.includes('const APPX_ASSETS_DIR_NAME = "appx"') && src.includes('getResource(undefined, APPX_ASSETS_DIR_NAME)'), app + ': assets from <buildResources>/appx');
        assert.ok(src.includes('it.includes(".scale-") || it.includes(".targetsize-")'), app + ': scaled assets -> resources.pri');
        assert.ok(src.includes('uap:FileTypeAssociation'), app + ': file type associations');
        assert.ok(src.includes('capSet.add("runFullTrust")'), app + ': runFullTrust');
        const appInfo = fs.readFileSync(path.join(lib, 'out', 'appInfo.js'), 'utf8');
        assert.ok(/buildNumber = "0";\s*\}\s*return `\$\{major\}\.\$\{minor\}\.\$\{patch\}\.\$\{buildNumber\}`;/.test(appInfo), app + ': fourth part 0 without a build number');
        const sign = fs.readFileSync(path.join(lib, 'out', 'codeSign', 'windowsSignToolManager.js'), 'utf8');
        assert.ok(sign.includes('"AppX is not signed"') && sign.includes('return publisherName || "CN=ms";'), app + ': unsigned AppX keeps the given publisher');
        const tpl = fs.readFileSync(path.join(lib, 'templates', 'appx', 'appxmanifest.xml'), 'utf8');
        for (const m of ['${identityName}', '${publisher}', '${publisherDisplayName}', '${version}', '${applicationId}', '${resourceLanguages}', '${extensions}', 'EntryPoint="Windows.FullTrustApplication"']) assert.ok(tpl.includes(m), app + ': template ' + m);
      }
    });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(`store self-test: ${n} passed`);
}
