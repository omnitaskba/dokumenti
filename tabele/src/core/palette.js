'use strict';
/*
 * Colour palette for the Design / Dizajn option group (text and background colour). Shared by the
 * main process (require: native Format menu) and the renderer (<script>, exposes window.TabelePalette).
 * Colours are ExcelJS ARGB strings ("FFRRGGBB"), which is what Book.setColor writes into the file.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabelePalette = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // 8 columns x 5 rows: greys, then (red, orange, yellow, green, teal, blue, purple, pink) as very light
  // tint, light tint, base colour and dark shade
  const ROWS = [
    ['000000', '3A3A3A', '5F5F5F', '808080', 'A6A6A6', 'C8C8C8', 'E6E6E6', 'FFFFFF'],
    ['FBDAD7', 'FDE5D2', 'FDF3C7', 'D5EEDC', 'CFEDEA', 'D6E3F8', 'E5DBF4', 'F7D7EA'],
    ['F19A93', 'F8B57E', 'FADB6E', '8BCF9D', '7CCFC6', '8DB0EE', 'B79DE2', 'EC94C9'],
    ['D93025', 'F07C1E', 'F5C211', '2E9E4F', '13938A', '2F6FD6', '7E4CC2', 'D6409F'],
    ['8E1F17', 'A04F0F', '9C7A06', '1D6533', '0B5E58', '1C4790', '4F2E80', '8A2766'],
  ];
  const GRID = ROWS.map(row => row.map(hex => 'FF' + hex));

  // Named colours for the native Format menu (text: base colours, background: very light tints)
  const NAMED = {
    font: [
      { labelKey: 'color.black', argb: 'FF000000' },
      { labelKey: 'color.grey', argb: 'FF5F5F5F' },
      { labelKey: 'color.red', argb: GRID[3][0] },
      { labelKey: 'color.orange', argb: GRID[3][1] },
      { labelKey: 'color.green', argb: GRID[3][3] },
      { labelKey: 'color.blue', argb: GRID[3][5] },
      { labelKey: 'color.purple', argb: GRID[3][6] },
    ],
    fill: [
      { labelKey: 'color.grey', argb: 'FFE6E6E6' },
      { labelKey: 'color.red', argb: GRID[1][0] },
      { labelKey: 'color.orange', argb: GRID[1][1] },
      { labelKey: 'color.yellow', argb: GRID[1][2] },
      { labelKey: 'color.green', argb: GRID[1][3] },
      { labelKey: 'color.blue', argb: GRID[1][5] },
      { labelKey: 'color.purple', argb: GRID[1][6] },
    ],
  };
  // what the main part of each button applies before the user has picked anything
  const DEFAULTS = { font: GRID[3][0], fill: GRID[1][2] };

  const isArgb = s => typeof s === 'string' && /^[0-9A-F]{8}$/.test(s);
  const argbToCss = argb => '#' + argb.slice(2);
  const cssToArgb = css => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(css || '').trim());
    return m ? 'FF' + m[1].toUpperCase() : null;
  };

  return { GRID, NAMED, DEFAULTS, isArgb, argbToCss, cssToArgb };
}));
