'use strict';
// Draws the Skripta icon (terracotta rounded square with a white clapperboard whose slate carries script
// lines) as a 1024px PNG, then builds build/icon.icns with sips + iconutil. Same approach as Tekst's.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { encodePNG, insideRR } = require('./png');

const TOP = [204, 104, 56]; // terracotta, lighter at the top
const BOTTOM = [140, 56, 20]; // the --skripta accent family
const WHITE = [255, 255, 255];
const LINE = [164, 70, 26]; // #a4461a
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// slate (body) and its striped top band
const BX0 = 236, BX1 = 788, BY0 = 452, BY1 = 806, BR = 40;
const BAND = 92; // height of the striped band at the top of the slate
// the clapper stick, hinged at the slate's top-left corner and opened by ANGLE
const ANGLE = -14 * Math.PI / 180;
const HX = BX0, HY = BY0 - 14; // hinge
const SL = BX1 - BX0, SH = 88; // stick length and height
const STRIPE = 92; // stripe period along the stick and the band
const LINES = [[300, 600, 724], [300, 676, 724], [300, 752, 600]];
const LH = 17;

function striped(u) { return Math.floor((u + 400) / (STRIPE / 2)) % 2 === 0; }

function sample(x, y) {
  if (!insideRR(x, y, 100, 100, 924, 924, 184)) return null;
  let col = mix(TOP, BOTTOM, (y - 100) / 824);
  // stick: rotate the point into the stick's frame (hinge at its bottom-left corner)
  const dx = x - HX, dy = y - HY;
  const u = dx * Math.cos(-ANGLE) - dy * Math.sin(-ANGLE);
  const v = dx * Math.sin(-ANGLE) + dy * Math.cos(-ANGLE);
  if (u >= 0 && u <= SL && v <= 0 && v >= -SH) {
    const r = 18;
    if (insideRR(u, v, 0, -SH, SL, 0, r)) col = striped(u) ? WHITE : LINE;
  }
  if (insideRR(x, y, BX0, BY0, BX1, BY1, BR)) {
    col = WHITE;
    if (y < BY0 + BAND) col = striped((x - BX0) - (y - BY0)) ? WHITE : LINE;
    if (y >= BY0 + BAND && y < BY0 + BAND + 10) col = LINE;
    for (const [x0, yc, x1] of LINES) if (insideRR(x, y, x0, yc - LH, x1, yc + LH, LH)) col = LINE;
  }
  return col;
}

const buildDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });

// `node scripts/make-icon.js --ico` (npm run icon:win): build/icon.ico for Windows, in plain Node on any OS. Every
// size is drawn from the same shapes (not scaled down from 1024 px) and stored as PNG (Windows Vista and later).
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
function ico(sizes = ICO_SIZES) {
  const images = sizes.map(size => ({ size, data: encodePNG(size, size, (x, y) => sample(x * 1024 / size, y * 1024 / size), size <= 48 ? 8 : 4) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((im, n) => {
    const e = 6 + n * 16;
    header[e] = im.size >= 256 ? 0 : im.size;
    header[e + 1] = im.size >= 256 ? 0 : im.size;
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(im.data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += im.data.length;
  });
  return Buffer.concat([header, ...images.map(im => im.data)]);
}
if (process.argv.includes('--ico')) {
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico());
  console.log('wrote', path.join(buildDir, 'icon.ico'));
  process.exit(0);
}

const master = path.join(buildDir, 'icon.png');
fs.writeFileSync(master, encodePNG(1024, 1024, sample, 3));

const iconset = path.join(buildDir, 'icon.iconset');
fs.rmSync(iconset, { recursive: true, force: true });
fs.mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const px = size * scale;
    const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
    execFileSync('sips', ['-z', String(px), String(px), master, '--out', path.join(iconset, name)], { stdio: 'ignore' });
  }
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(buildDir, 'icon.icns')]);
fs.rmSync(iconset, { recursive: true, force: true });
console.log('wrote', path.join(buildDir, 'icon.icns'));
