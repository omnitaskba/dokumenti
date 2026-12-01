'use strict';
// Draws the Tabele icon (green rounded square with a white grid card) as a 1024px PNG
// using only zlib, then builds build/icon.icns with sips + iconutil.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const S = 1024;
const SS = 4; // supersampling per axis

function insideRR(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const TOP = [38, 166, 115];
const BOTTOM = [14, 110, 84];
const WHITE = [255, 255, 255];
const HEADER = [205, 236, 221];
const LINE = [24, 128, 94];

// card geometry
const CX0 = 238, CY0 = 262, CX1 = 786, CY1 = 770, CR = 36;
const HEADER_H = 108;
const COLS = [CX0 + 180, CX0 + 364];
const ROWS = [CY0 + HEADER_H, CY0 + HEADER_H + 133, CY0 + HEADER_H + 266];
const LW = 7; // half line width

function sample(x, y) {
  if (!insideRR(x, y, 100, 100, 924, 924, 184)) return null;
  let col = mix(TOP, BOTTOM, (y - 100) / 824);
  if (insideRR(x, y, CX0, CY0, CX1, CY1, CR)) {
    col = y < CY0 + HEADER_H ? HEADER : WHITE;
    const onV = COLS.some(c => Math.abs(x - c) <= LW);
    const onH = ROWS.some(r => Math.abs(y - r) <= LW);
    if (onV || onH) col = LINE;
  }
  return col;
}

function draw() {
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let py = 0; py < S; py++) {
    raw[py * (S * 4 + 1)] = 0;
    for (let px = 0; px < S; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
        }
      }
      const o = py * (S * 4 + 1) + 1 + px * 4;
      if (a) {
        raw[o] = Math.round(r / a);
        raw[o + 1] = Math.round(g / a);
        raw[o + 2] = Math.round(b / a);
        raw[o + 3] = Math.round((a / (SS * SS)) * 255);
      }
    }
  }
  return raw;
}

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0);
  ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const buildDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });
const master = path.join(buildDir, 'icon.png');
fs.writeFileSync(master, png(draw()));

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
