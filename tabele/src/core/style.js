'use strict';
// Converts ExcelJS style objects into a compact, CSS-friendly description for the renderer.

// Default Office theme colours (theme index order used by Excel: lt1, dk1, lt2, dk2, accent1..6, hlink, folHlink)
const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];

// Legacy indexed palette (indices 0..63; 64 = system foreground, 65 = system background)
const INDEXED = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
  '000000', 'FFFFFF',
];

function applyTint(hex, tint) {
  if (!tint) return hex;
  const parts = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  const out = parts.map(c => {
    const v = tint < 0 ? c * (1 + tint) : c + (255 - c) * tint;
    return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  });
  return out.join('').toUpperCase();
}

function colorToCss(color) {
  if (!color) return null;
  let hex = null;
  if (typeof color.argb === 'string' && color.argb.length >= 6) {
    hex = color.argb.length === 8 ? color.argb.slice(2) : color.argb;
  } else if (typeof color.theme === 'number') {
    hex = THEME[color.theme] || '000000';
  } else if (typeof color.indexed === 'number') {
    hex = INDEXED[color.indexed] || null;
  }
  if (!hex) return null;
  hex = applyTint(hex, color.tint);
  return '#' + hex;
}

const BORDER_WIDTH = { thin: 1, hair: 1, dotted: 1, dashed: 1, dashDot: 1, dashDotDot: 1, medium: 2, mediumDashed: 2, mediumDashDot: 2, mediumDashDotDot: 2, slantDashDot: 2, thick: 3, double: 3 };
function borderToCss(b) {
  if (!b || !b.style) return null;
  const w = BORDER_WIDTH[b.style] || 1;
  const kind = b.style === 'double' ? 'double' : /dot/i.test(b.style) && !/dash/i.test(b.style) ? 'dotted' : /dash/i.test(b.style) ? 'dashed' : 'solid';
  return `${w}px ${kind} ${colorToCss(b.color) || '#000'}`;
}

/** Returns a plain object with only the properties that differ from defaults. */
function describeStyle(style) {
  const out = {};
  if (!style) return out;
  const f = style.font;
  if (f) {
    if (f.bold) out.b = 1;
    if (f.italic) out.i = 1;
    if (f.underline) out.u = 1;
    if (f.strike) out.s = 1;
    if (f.size && f.size !== 11) out.fs = f.size;
    if (f.name && f.name !== 'Calibri') out.ff = f.name;
    const c = colorToCss(f.color);
    if (c && c !== '#000000') out.fc = c;
  }
  const fill = style.fill;
  if (fill && fill.type === 'pattern' && fill.pattern && fill.pattern !== 'none') {
    const c = colorToCss(fill.fgColor) || colorToCss(fill.bgColor);
    if (c) out.bg = c;
  } else if (fill && fill.type === 'gradient' && fill.stops && fill.stops.length) {
    const c = colorToCss(fill.stops[0].color);
    if (c) out.bg = c;
  }
  const a = style.alignment;
  if (a) {
    if (a.horizontal && a.horizontal !== 'general') out.ha = a.horizontal;
    if (a.vertical) out.va = a.vertical;
    if (a.wrapText) out.wrap = 1;
    if (a.indent) out.ind = a.indent;
  }
  const bd = style.border;
  if (bd) {
    for (const [k, key] of [['top', 'bt'], ['bottom', 'bb'], ['left', 'bl'], ['right', 'br']]) {
      const css = borderToCss(bd[k]);
      if (css) out[key] = css;
    }
  }
  return out;
}

module.exports = { describeStyle, colorToCss };
