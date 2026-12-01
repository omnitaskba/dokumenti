'use strict';
// Draws the Tekst icon (blue rounded square with a white page of text lines) as a 1024px PNG,
// then builds build/icon.icns with sips + iconutil.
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

const buildDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });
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
