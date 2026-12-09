'use strict';
// Third-party notices for the Dokumenti apps (Tabele, Tekst, ...). Node built-ins only (plus the app's own
// @electron/asar for the packaged-app check).
//
// Each app's scripts/notices.js decides WHAT ships (its production dependency tree, its bundler metafile) and calls:
//   const n = notices.generate({ appName, version, appLicence, root, packages, review, extras, appendices, publicRelease })
//     packages: [{ name, version, dir }]            every npm package whose code ships (dedupe is done here)
//     review:   { overrides: { "name@version": { licence, template?, text?, note } },
//                 exceptions: { "name@version": { licence, reason, blocksPublicRelease } } }   (the app's licence-review.json)
//     extras:   [{ name, version, licence, text, note }]   Electron, Lucide, fonts, ...
//     appendices: [{ title, text }]                     e.g. esbuild's extracted legal comments
//   -> { text, entries, counts, warnings }   or throws NoticesError naming every offender
//     platform: 'darwin' (default) | 'win32'   only changes where the header says the legal files are
//   notices.installLegal(appPath, { root, noticesText, sourceText, electronDir })  copies LICENSE, THIRD-PARTY-NOTICES.txt,
//     SOURCE.txt, Electron's LICENSE (as LICENSE.electron.txt) and LICENSES.chromium.html into the app's resources folder
//     (<App>.app/Contents/Resources, or <dir>/resources for a Windows build: see resourcesDir). electronDir: where
//     Electron's LICENSE + LICENSES.chromium.html come from (default: the electron package in node_modules)
//   notices.verifyPackaged(appPath, entries, root)  every node_modules package inside the packaged app.asar is listed
const fs = require('fs');
const path = require('path');

const COMPANY = 'OMNITASK d.o.o. Sarajevo';

// SPDX ids that may ship (GPL/AGPL for the copyleft engines, CC-BY-4.0 only for data packages).
const ALLOWED = new Set([
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'MPL-2.0',
  'GPL-3.0', 'GPL-3.0-only', 'GPL-3.0-or-later', 'AGPL-3.0', 'AGPL-3.0-only', 'AGPL-3.0-or-later',
  'LGPL-2.1', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
  'BlueOak-1.0.0', 'Python-2.0', 'CC-BY-4.0',
  'Zlib', // permissive (pako, JSZip's deflate): added to the requested list
  'OFL-1.1', // SIL Open Font License (fonts bundled as data, e.g. Skripta's Courier Prime)
]);
// common non-SPDX spellings found in old package.json files
const ALIASES = { 'MIT/X11': 'MIT', 'X11': 'MIT', 'Apache 2.0': 'Apache-2.0', 'Apache2': 'Apache-2.0', 'Apache License 2.0': 'Apache-2.0', 'BSD-3': 'BSD-3-Clause', 'BSD-2': 'BSD-2-Clause' };

class NoticesError extends Error {}

// ---------- licence ids ----------

function declaredLicence(pkg) {
  let l = pkg.license;
  if (l && typeof l === 'object') l = l.type;
  if (!l && Array.isArray(pkg.licenses)) l = pkg.licenses.map(x => (typeof x === 'string' ? x : x && x.type)).filter(Boolean).join(' OR ');
  if (!l) return null;
  l = String(l).trim();
  return ALIASES[l] || l;
}

// true when the SPDX expression can be satisfied with allowed licences (OR: any side, AND: both, WITH: the base id)
function allowedExpression(expr, allowed = ALLOWED) {
  if (!expr || /^SEE LICEN[CS]E/i.test(expr) || /^UNLICENSED$/i.test(expr)) return false;
  const tokens = String(expr).replace(/[()]/g, m => ` ${m} `).split(/\s+/).filter(Boolean);
  let i = 0;
  const parseOr = () => { let v = parseAnd(); while (/^or$/i.test(tokens[i] || '')) { i++; v = parseAnd() || v; } return v; };
  const parseAnd = () => { let v = parseAtom(); while (/^and$/i.test(tokens[i] || '')) { i++; v = parseAtom() && v; } return v; };
  const parseAtom = () => {
    const tok = tokens[i++];
    if (tok === '(') { const v = parseOr(); if (tokens[i] === ')') i++; return v; }
    if (!tok) return false;
    if (/^with$/i.test(tokens[i] || '')) i += 2; // "Apache-2.0 WITH LLVM-exception": the exception only adds permissions
    return allowed.has(ALIASES[tok] || tok.replace(/\+$/, '-or-later'));
  };
  const ok = parseOr();
  return ok && i === tokens.length;
}

// ---------- licence texts ----------

const LICENCE_FILE = /^(.*[-_.])?(licen[cs]e|copying|notice|notices|third[-_]party[-_]notices?)([-_.].*)?$/i;
const NOT_TEXT = /\.(js|cjs|mjs|ts|map|json|html?)$/i;

function licenceFiles(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return []; }
  return names.filter(n => LICENCE_FILE.test(n) && !NOT_TEXT.test(n) && fs.statSync(path.join(dir, n)).isFile())
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
const rank = n => (/licen[cs]e|copying/i.test(n) && !/third/i.test(n) ? 0 : /^notice/i.test(n) ? 1 : 2);

// The README's licence section (a "License" heading up to the next heading of the same or a higher level).
function readmeLicence(dir) {
  const f = (fs.readdirSync(dir).find(n => /^readme(\.|$)/i.test(n)));
  if (!f) return '';
  const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
  const start = lines.findIndex(l => /^#{1,6}\s*licen[cs]e\b/i.test(l));
  if (start < 0) return '';
  const level = /^#+/.exec(lines[start])[0].length;
  let end = lines.findIndex((l, i) => i > start && /^#+/.test(l) && /^#+/.exec(l)[0].length <= level);
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

const authorOf = pkg => {
  const a = pkg.author;
  if (!a) return null;
  return typeof a === 'string' ? a.replace(/\s*[<(].*$/, '').trim() : a.name || null;
};

const TEMPLATES = {
  MIT: holder => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`,
  ISC: holder => `ISC License

Copyright (c) ${holder}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
`,
};

// ---------- what ships ----------

const readPkg = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));

// Node resolution of `name` from `fromDir`: <dir>/node_modules/<name>, walking up to the filesystem root.
function resolvePackageDir(name, fromDir) {
  for (let d = fromDir; ; d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', name);
    if (fs.existsSync(path.join(p, 'package.json'))) return fs.realpathSync(p);
    if (path.dirname(d) === d) return null;
  }
}

// The production dependency tree of the app at `root` (dependencies + installed optionalDependencies, transitively;
// devDependencies never). This is what @electron/packager's prune keeps in app.asar.
function productionTree(root) {
  const out = new Map();
  const missing = [];
  const visit = (dir, isRoot) => {
    const pkg = readPkg(dir);
    if (!isRoot) {
      const key = `${pkg.name}@${pkg.version}`;
      if (out.has(key)) return;
      out.set(key, { name: pkg.name, version: pkg.version, dir });
    }
    for (const [deps, optional] of [[pkg.dependencies, false], [pkg.optionalDependencies, true]]) {
      for (const name of Object.keys(deps || {})) {
        const d = resolvePackageDir(name, dir);
        if (d) visit(d, false);
        else if (!optional) missing.push(`${name} (required by ${isRoot ? 'the app' : pkg.name})`);
      }
    }
  };
  visit(root, true);
  if (missing.length) throw new NoticesError(`production dependencies not installed (run npm install): ${missing.join(', ')}`);
  return [...out.values()];
}

// Packages whose files went into a bundle: the inputs of an esbuild metafile (paths relative to `root`).
function metafilePackages(metafile, root) {
  const out = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    if (/^[a-z-]+:/i.test(input) && !input.startsWith('/')) continue; // esbuild namespaces such as (disabled):
    const m = /^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(input.split(path.sep).join('/'));
    if (!m) continue; // the app's own sources
    const dir = path.resolve(root, m[1] + m[2]);
    const pkg = readPkg(dir);
    const key = `${pkg.name}@${pkg.version}`;
    if (!out.has(key)) out.set(key, { name: pkg.name, version: pkg.version, dir, inputs: 0 });
    out.get(key).inputs++;
  }
  return [...out.values()];
}

// ---------- generate ----------

function generate({ appName, version, appLicence, root, packages, review = {}, extras = [], appendices = [], publicRelease = false, platform = 'darwin' }) {
  const overrides = review.overrides || {};
  const exceptions = review.exceptions || {};
  const byKey = new Map();
  for (const p of packages) if (!byKey.has(`${p.name}@${p.version}`)) byKey.set(`${p.name}@${p.version}`, p);
  const entries = [];
  const offenders = [];
  const warnings = [];
  for (const [key, p] of [...byKey].sort((a, b) => a[0].localeCompare(b[0]))) {
    const pkg = readPkg(p.dir);
    const ov = overrides[key];
    const exc = exceptions[key];
    const licence = (exc && exc.licence) || (ov && ov.licence) || declaredLicence(pkg);
    const files = licenceFiles(p.dir);
    let text = files.map(f => (files.length > 1 ? `--- ${f} ---\n` : '') + fs.readFileSync(path.join(p.dir, f), 'utf8').trim()).join('\n\n');
    let note = (ov && ov.note) || (exc && exc.reason) || '';
    if (!text && ov) {
      if (ov.text) text = ov.text;
      else if (ov.fromReadme) text = readmeLicence(p.dir);
      else if (ov.template && TEMPLATES[ov.template]) {
        const holder = ov.holder || authorOf(pkg);
        if (!holder) offenders.push(`${key}: override template ${ov.template} needs a copyright holder (no "author" in package.json; set "holder")`);
        text = TEMPLATES[ov.template](holder || '<unknown>');
        note = note || `The package ships no licence file; its package.json declares ${declaredLicence(pkg) || 'no licence'}. The standard ${ov.template} text is reproduced with the author named in package.json.`;
      }
    }
    if (!text) offenders.push(`${key}: no licence text found in ${path.relative(root, p.dir)} (package.json license: ${JSON.stringify(declaredLicence(pkg))}); add a reviewed override to the app's licence-review.json`);
    if (exc) {
      if (publicRelease && exc.blocksPublicRelease && process.env.DOKUMENTI_ALLOW_BLOCKED_LICENCES === '1') {
        warnings.push(`${key}: licence ${licence} BLOCKS a public release (${exc.reason}); allowed for this build only because DOKUMENTI_ALLOW_BLOCKED_LICENCES=1 — do not distribute it`);
      } else if (publicRelease && exc.blocksPublicRelease) offenders.push(`${key}: licence ${licence} is accepted only for local/test builds (${exc.reason}); it blocks a public release`);
      else warnings.push(`${key}: licence ${licence} is OUTSIDE the allow-list, accepted by an exception: ${exc.reason}`);
    } else if (!allowedExpression(licence)) {
      offenders.push(`${key}: licence ${JSON.stringify(licence)} is not on the allow-list (${path.relative(root, p.dir)})`);
    }
    if (ov && ov.assumed) warnings.push(`${key}: licence ${licence} is ASSUMED (${ov.note})`);
    entries.push({ name: p.name, version: p.version, licence: licence || 'UNKNOWN', files, text, note, homepage: pkg.homepage || repoUrl(pkg), exception: !!exc });
  }
  for (const x of extras) {
    if (!x.text) offenders.push(`${x.name}: no licence text`);
    if (!allowedExpression(x.licence)) offenders.push(`${x.name}: licence ${x.licence} is not on the allow-list`);
    entries.push({ ...x, files: [], extra: true });
  }
  if (offenders.length) {
    throw new NoticesError(`third-party licence check failed for ${appName}:\n  ${offenders.join('\n  ')}`);
  }
  const counts = {};
  for (const e of entries) counts[e.licence] = (counts[e.licence] || 0) + 1;
  return { text: render({ appName, version, appLicence, entries, counts, appendices, platform }), entries, counts, warnings };
}

function repoUrl(pkg) {
  const r = pkg.repository;
  const u = typeof r === 'string' ? r : r && r.url;
  return u ? u.replace(/^git\+/, '').replace(/\.git$/, '') : '';
}

const RULE = '='.repeat(78);
function render({ appName, version, appLicence, entries, counts, appendices, platform = 'darwin' }) {
  const win = platform === 'win32';
  const head = [
    `THIRD-PARTY SOFTWARE NOTICES — ${appName} ${version}`,
    '',
    `${appName} is Copyright © 2026 ${COMPANY} and is free software under ${appLicence} (see LICENSE in this folder).`,
    `It contains the third-party software listed below, each under its own licence. This file is generated at build`,
    `time from the packages that actually ship in the app; every licence text is reproduced as found in the package.`,
    '',
    win ? `Also in this folder (the "resources" folder next to ${appName}.exe):` : `Also in this folder (${appName}.app → Contents → Resources):`,
    '  LICENSE.electron.txt     Electron\'s licence (MIT)',
    '  LICENSES.chromium.html   licences of Chromium and every library it contains (Electron embeds Chromium and Node.js)',
    '  SOURCE.txt               where to get the source code of this app',
    '',
    `Fonts: the app bundles no font files; it uses the fonts installed on the ${win ? 'computer' : 'Mac'}.`,
    '',
    'Licences used:',
    ...Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([l, n]) => `  ${l.padEnd(42)} ${n}`),
    '',
    'Components:',
    ...entries.map(e => `  ${`${e.name} ${e.version}`.padEnd(48)} ${e.licence}${e.exception ? '   (see the note)' : ''}`),
    '',
  ];
  const body = entries.map(e => [
    RULE,
    `${e.name} ${e.version}`,
    `Licence: ${e.licence}`,
    ...(e.homepage ? [`Homepage: ${e.homepage}`] : []),
    ...(e.note ? [`Note: ${e.note}`] : []),
    RULE,
    '',
    e.text.trim(),
    '',
  ].join('\n'));
  const tail = appendices.map(a => [RULE, a.title, RULE, '', a.text.trim(), ''].join('\n'));
  return [head.join('\n'), ...body, ...tail].join('\n') + '\n';
}

// ---------- source offer ----------

// The text of SOURCE.txt, and the "Source code" line in the About window, both from package.json repository.url.
function sourceInfo(pkg) {
  const r = pkg.repository;
  const url = String((typeof r === 'string' ? r : r && r.url) || '').trim().replace(/^git\+/, '');
  return { url, line: url ? `Source code: ${url}` : `Source code: available on request from ${COMPANY}` };
}

function sourceText({ appName, version, licenceName, pkg }) {
  const { url } = sourceInfo(pkg);
  const lines = [
    `${appName} ${version} — source code`,
    '',
    `${appName} is Copyright © 2026 ${COMPANY}.`,
    `It is free software: you can redistribute it and/or modify it under the terms of the ${licenceName}`,
    'version 3 as published by the Free Software Foundation (see LICENSE). It comes with NO WARRANTY.',
    '',
  ];
  if (url) {
    lines.push(`The complete corresponding source code of this version is available at:`, `  ${url}`,
      `(tag or release "${version}").`);
  } else {
    lines.push(`Source code: available on request from ${COMPANY}.`, '',
      `Written offer: for at least three years after we last distribute this version, and for as long as we`,
      `offer spare parts or customer support for it, ${COMPANY} will give anyone who has a copy of`,
      `${appName} ${version} a complete machine-readable copy of its corresponding source code, for no more`,
      `than our reasonable cost of physically performing this distribution, on a medium customarily used`,
      `for software interchange. Ask ${COMPANY} for "${appName} ${version} source code".`);
  }
  lines.push('', 'The third-party components and their licences are listed in THIRD-PARTY-NOTICES.txt.', '');
  return lines.join('\n');
}

// ---------- packaged app ----------

function electronDist(root) {
  return path.join(path.dirname(require.resolve('electron/package.json', { paths: [root] })), 'dist');
}

function electronExtra(root) {
  const pkgFile = require.resolve('electron/package.json', { paths: [root] });
  const v = require(pkgFile).version;
  // dist/ only exists once the host Electron was downloaded (Electron 45's npm package has no postinstall: `npm test` / `npm
  // start` fetch it, a fresh `npm ci` does not). The package itself ships the same LICENSE file.
  const distLicence = path.join(electronDist(root), 'LICENSE');
  const licence = fs.existsSync(distLicence) ? distLicence : path.join(path.dirname(pkgFile), 'LICENSE');
  return {
    name: 'Electron', version: v, licence: 'MIT', homepage: 'https://www.electronjs.org',
    note: 'The app runtime. Electron embeds Chromium and Node.js; their licences, and those of every library they include, are in LICENSES.chromium.html next to this file.',
    text: fs.readFileSync(licence, 'utf8'),
  };
}

function lucideExtra() {
  const dir = path.join(__dirname, '..', 'icons');
  return {
    name: 'Lucide icons (Dokumenti icon pack)', version: '', licence: 'ISC', homepage: 'https://lucide.dev',
    note: 'The shared Dokumenti icon pack is based on Lucide; icons marked "custom" are drawn by OMNITASK in the same style.',
    text: fs.readFileSync(path.join(dir, 'LICENSE-lucide.txt'), 'utf8'),
  };
}

const LEGAL_FILES = ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'SOURCE.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html'];

// <App>.app -> <App>.app/Contents/Resources; a Windows (or Linux) packager output folder -> <dir>/resources
function resourcesDir(appPath) {
  return /\.app$/i.test(appPath) ? path.join(appPath, 'Contents', 'Resources') : path.join(appPath, 'resources');
}

function installLegal(appPath, { root, noticesText, sourceText: src, electronDir = null }) {
  const res = resourcesDir(appPath);
  if (!fs.existsSync(res)) throw new NoticesError(`no Resources folder in ${appPath}`);
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(res, 'LICENSE'));
  fs.writeFileSync(path.join(res, 'THIRD-PARTY-NOTICES.txt'), noticesText);
  fs.writeFileSync(path.join(res, 'SOURCE.txt'), src);
  // @electron/packager puts these next to the .app (outside it); ship them inside
  const dist = electronDir || electronDist(root);
  fs.copyFileSync(path.join(dist, 'LICENSE'), path.join(res, 'LICENSE.electron.txt'));
  fs.copyFileSync(path.join(dist, 'LICENSES.chromium.html'), path.join(res, 'LICENSES.chromium.html'));
  for (const f of LEGAL_FILES) if (!fs.statSync(path.join(res, f)).size) throw new NoticesError(`empty ${f} in ${res}`);
  return LEGAL_FILES.map(f => path.join(res, f));
}

// Every package inside the packaged app.asar must be in the notices (catches a dependency the tree walk missed).
function verifyPackaged(appPath, entries, root) {
  const asar = require(require.resolve('@electron/asar', { paths: [root, require.resolve('@electron/packager', { paths: [root] })] }));
  const res = resourcesDir(appPath);
  const archives = fs.readdirSync(res).filter(f => /^app(-[a-z0-9]+)?\.asar$/.test(f));
  if (!archives.length) throw new NoticesError(`no app.asar in ${res}`);
  const listed = new Set(entries.map(e => `${e.name}@${e.version}`));
  const shipped = new Set();
  const missing = [];
  for (const a of archives) {
    const file = path.join(res, a);
    for (const f of asar.listPackage(file, { isPack: false })) {
      const m = /^\/(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(f.split(path.sep).join('/'));
      if (!m) continue;
      const pkg = JSON.parse(asar.extractFile(file, f.slice(1)).toString('utf8'));
      if (!pkg.name || !pkg.version) continue;
      const key = `${pkg.name}@${pkg.version}`;
      shipped.add(key);
      if (!listed.has(key)) missing.push(`${key} (${a}${f})`);
    }
  }
  if (missing.length) throw new NoticesError(`packages inside the app that are missing from THIRD-PARTY-NOTICES.txt:\n  ${missing.join('\n  ')}`);
  return { shipped: shipped.size, archives };
}

module.exports = {
  ALLOWED, COMPANY, NoticesError, declaredLicence, allowedExpression, licenceFiles, productionTree, metafilePackages,
  generate, sourceInfo, sourceText, electronExtra, lucideExtra, installLegal, verifyPackaged, resourcesDir, LEGAL_FILES, TEMPLATES,
};

// ---------- self-test: node notices.js --self-test ----------

if (require.main === module && process.argv[2] === '--self-test') {
  const assert = require('assert/strict');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dokumenti-notices-selftest-'));
  const mkPkg = (name, json, files = {}) => {
    const dir = path.join(tmp, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...json }));
    for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
    return { name, version: '1.0.0', dir };
  };
  const ok = mkPkg('ok-mit', { license: 'MIT' }, { LICENSE: 'MIT License\nCopyright (c) someone' });
  const dual = mkPkg('dual', { license: '(MIT OR GPL-3.0-or-later)' }, { 'LICENSE.md': 'text' });
  const nc = mkPkg('fake-noncommercial', { license: 'CC-BY-NC-4.0' }, { LICENSE: 'Attribution-NonCommercial 4.0' });
  const prop = mkPkg('fake-proprietary', { license: 'SEE LICENSE IN EULA.md' }, { 'EULA-LICENSE.md': 'All rights reserved.' });
  const bare = mkPkg('no-text', { license: 'MIT', author: 'A. Author <a@example.com>' });
  const gen = (packages, extra = {}) => generate({ appName: 'Fake', version: '1.0.0', appLicence: 'GPL-3.0-only', root: tmp, packages, ...extra });
  // allowed packages pass; texts and counts are in the output
  const n = gen([ok, dual, ok]);
  assert.equal(n.entries.length, 2);
  assert.deepEqual(n.counts, { MIT: 1, '(MIT OR GPL-3.0-or-later)': 1 });
  assert.match(n.text, /ok-mit 1\.0\.0\nLicence: MIT/);
  // a fake disallowed licence fails, naming the offender
  assert.throws(() => gen([ok, nc]), e => e instanceof NoticesError && /fake-noncommercial@1\.0\.0: licence "CC-BY-NC-4\.0" is not on the allow-list/.test(e.message));
  assert.throws(() => gen([prop]), /fake-proprietary@1\.0\.0: licence "SEE LICENSE IN EULA\.md" is not on the allow-list/);
  // no licence text fails, unless a reviewed override supplies it
  assert.throws(() => gen([bare]), /no-text@1\.0\.0: no licence text found/);
  const o = gen([bare], { review: { overrides: { 'no-text@1.0.0': { licence: 'MIT', template: 'MIT' } } } });
  assert.match(o.text, /Copyright \(c\) A\. Author\n/);
  // an exception is a warning for builds, an error for a public release
  const review = { exceptions: { 'fake-proprietary@1.0.0': { licence: 'LicenseRef-Fake', reason: 'test', blocksPublicRelease: true } } };
  assert.match(gen([prop], { review }).warnings[0], /OUTSIDE the allow-list/);
  assert.throws(() => gen([prop], { review, publicRelease: true }), /blocks a public release/);
  // SPDX expressions
  for (const [e, v] of [['MIT', true], ['(MIT OR CC-BY-NC-4.0)', true], ['MIT AND CC-BY-NC-4.0', false], ['Apache-2.0 WITH LLVM-exception', true],
    ['MIT/X11', true], ['GPL-2.0-only', false], ['UNLICENSED', false], [null, false], ['(MIT AND Zlib)', true]]) assert.equal(allowedExpression(e), v, String(e));
  // source offer vs URL
  assert.match(sourceText({ appName: 'Fake', version: '1.0.0', licenceName: 'GNU General Public License', pkg: { repository: { url: '' } } }), /available on request from OMNITASK d\.o\.o\. Sarajevo[\s\S]*Written offer/);
  assert.match(sourceText({ appName: 'Fake', version: '1.0.0', licenceName: 'GNU General Public License', pkg: { repository: { url: 'git+https://example.com/x.git' } } }), /\n {2}https:\/\/example\.com\/x\.git\n/);
  // where the legal files go, and what the header says, per platform
  assert.equal(resourcesDir('/x/Fake.app'), path.join('/x/Fake.app', 'Contents', 'Resources'));
  assert.equal(resourcesDir('/x/Fake-win32-x64'), path.join('/x/Fake-win32-x64', 'resources'));
  assert.match(gen([ok]).text, /Fake\.app → Contents → Resources[\s\S]*installed on the Mac\./);
  assert.match(gen([ok], { platform: 'win32' }).text, /"resources" folder next to Fake\.exe[\s\S]*installed on the computer\./);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok   notices: allow-list, fake disallowed licences rejected by name, missing texts, overrides, exceptions, source offer, platforms');
}
