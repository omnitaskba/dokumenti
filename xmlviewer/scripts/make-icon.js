'use strict';
// Draws the XML Prikaz icon (ocean-blue rounded square, the --xmlviewer accent family, with a white outline tree: rows
// at three indent levels joined by connector lines) as a 1024px PNG, then builds build/icon.icns with sips + iconutil.
// Same approach as Skripta's scripts/make-icon.js (and --ico for Windows).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { encodePNG, insideRR } = require('./png');

const TOP = [14, 136, 196]; // lighter at the top
const BOTTOM = [3, 78, 128]; // #0369a1 family
const WHITE = [255, 255, 255];
const BAR = [205, 232, 250];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// rows: bullet centre x, row centre y, bar end x
const ROWS = [[290, 312, 740], [390, 448, 740], [490, 584, 740], [390, 720, 650]];
const B = 30; // half the bullet size
const H = 22; // half the bar height
const LINE = 8; // half the connector width
// connectors: [x0, y0, x1, y1] rectangles (centre lines widened by LINE)
const LINKS = [[290, 312, 290, 720], [290, 448, 390, 448], [290, 720, 390, 720], [390, 448, 390, 584], [390, 584, 490, 584]];

function sample(x, y) {
  if (!insideRR(x, y, 100, 100, 924, 924, 184)) return null;
  let col = mix(TOP, BOTTOM, (y - 100) / 824);
  for (const [x0, y0, x1, y1] of LINKS) if (x >= Math.min(x0, x1) - LINE && x <= Math.max(x0, x1) + LINE && y >= Math.min(y0, y1) - LINE && y <= Math.max(y0, y1) + LINE) col = BAR;
  for (const [bx, cy, ex] of ROWS) {
    if (insideRR(x, y, bx + B + 34, cy - H, ex, cy + H, H)) col = BAR;
    if (insideRR(x, y, bx - B, cy - B, bx + B, cy + B, 12)) col = WHITE;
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
