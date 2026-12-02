'use strict';
// Draws the Tekst icon (blue rounded square with a white page of text lines) as a 1024px PNG,
// then builds build/icon.icns with sips + iconutil (macOS).
// `node scripts/make-icon.js --ico` (npm run icon:win) writes build/icon.ico instead, in plain Node on any OS: each size
// (16…256 px) is drawn from the same shapes (not scaled down from the PNG), with less margin than the macOS icon grid,
// as Windows icons fill their square; 16–128 px as 32-bit BMP entries, 256 px as PNG.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { encodePNG, insideRR } = require('./png');

const TOP = [66, 133, 230];
const BOTTOM = [28, 84, 178];
const WHITE = [255, 255, 255];
const LINE = [58, 112, 205];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// page card and text lines (last line shorter, like the end of a paragraph)
const PX0 = 272, PY0 = 214, PX1 = 752, PY1 = 810, PR = 30;
const LINES = [
  [340, 330, 684], [340, 420, 684], [340, 510, 684], [340, 600, 684], [340, 690, 560],
];
const LH = 22; // half line thickness

function sample(x, y) {
  if (!insideRR(x, y, 100, 100, 924, 924, 184)) return null;
  let col = mix(TOP, BOTTOM, (y - 100) / 824);
  if (insideRR(x, y, PX0, PY0, PX1, PY1, PR)) {
    col = WHITE;
    for (const [x0, yc, x1] of LINES) {
      if (insideRR(x, y, x0, yc - LH, x1, yc + LH, LH)) col = LINE;
    }
  }
  return col;
}

// ---- Windows .ico ----
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICO_VIEW = { x0: 72, span: 880 }; // the 824 px rounded square (100…924) fills ~94 % of the icon
const SS = 4; // supersampling per axis

// size x size, the design square [x0, x0 + span] scaled to fill it
const scaled = size => (x, y) => sample(ICO_VIEW.x0 + x * ICO_VIEW.span / size, ICO_VIEW.x0 + y * ICO_VIEW.span / size);

// raw RGBA rows (top-down) of the scaled drawing, sampled like encodePNG
function rgba(size) {
  const draw = scaled(size);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = draw(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
        }
      }
      const o = (y * size + x) * 4;
      if (a) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); px[o + 3] = Math.round((a / (SS * SS)) * 255); }
    }
  }
  return px;
}

// 32-bit BGRA DIB (BITMAPINFOHEADER, bottom-up rows, height doubled for the AND mask, mask all zero: alpha is used)
function dib(size) {
  const raw = rgba(size);
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  head.writeUInt32LE(size * size * 4, 20);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, o = ((size - 1 - y) * size + x) * 4;
      px[o] = raw[i + 2]; px[o + 1] = raw[i + 1]; px[o + 2] = raw[i]; px[o + 3] = raw[i + 3];
    }
  }
  return Buffer.concat([head, px, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

function ico(sizes = ICO_SIZES) {
  const images = sizes.map(size => ({ size, data: size >= 256 ? encodePNG(size, size, scaled(size), SS) : dib(size) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((im, n) => {
    const e = 6 + n * 16;
    header[e] = im.size >= 256 ? 0 : im.size;
    header[e + 1] = im.size >= 256 ? 0 : im.size;
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(im.data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += im.data.length;
  });
  return Buffer.concat([header, ...images.map(im => im.data)]);
}

const buildDir = path.join(__dirname, '..', 'build');
if (require.main !== module) {
  module.exports = { ico, ICO_SIZES };
  return;
}
fs.mkdirSync(buildDir, { recursive: true });
if (process.argv.includes('--ico')) {
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico());
  console.log('wrote', path.join(buildDir, 'icon.ico'));
  return;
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
