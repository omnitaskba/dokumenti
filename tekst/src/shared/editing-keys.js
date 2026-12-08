'use strict';
// Caret and deletion keys SuperDoc 1.47.2 gets wrong, and the size of a pasted image (pure part; tested by npm test). The renderer side, which applies
// these actions to the editor, is src/renderer/src/editing.js; why each one is needed is written there.
//
// keyAction(event, platform) -> null (SuperDoc's own handling is right) or one of
//   { type: 'line', key: 'Home' | 'End', shift }        ⌘← / ⌘→: SuperDoc's Home/End, which use the painted lines
//   { type: 'modify', steps: [[alter, dir, unit], …] }  a native caret move (Selection.modify), e.g. ⌘↓, ⌥↑
//   { type: 'deleteWord', dir }                          ⌥⌫ / ⌥⌦ (macOS), Ctrl+Backspace / Ctrl+Delete (Windows)
//   { type: 'deleteLine' }                               ⌘⌫ (macOS): delete to the start of the line
//   { type: 'deleteGrapheme', dir }                      ⌫ / ⌦: never half of an emoji or a letter with a mark
//   { type: 'extendBack' }                               ⇧← / ⌥⇧←: may not stop at a list item's start

function keyAction(e, platform) {
  const mac = platform === 'darwin';
  const key = e.key;
  const shift = !!e.shiftKey, alt = !!e.altKey, meta = !!e.metaKey, ctrl = !!e.ctrlKey;
  const alter = shift ? 'extend' : 'move';
  // the macOS (Cocoa) bindings: ⌥↑ = moveBackward: + moveToBeginningOfParagraph:, ⌥↓ = moveForward: + moveToEndOfParagraph:
  const paraBack = [[alter, 'backward', 'character'], [alter, 'backward', 'paragraphboundary']];
  const paraFwd = [[alter, 'forward', 'character'], [alter, 'forward', 'paragraphboundary']];
  if (mac) {
    if (meta && !alt && !ctrl) {
      if (key === 'ArrowLeft') return { type: 'line', key: 'Home', shift };
      if (key === 'ArrowRight') return { type: 'line', key: 'End', shift };
      if (key === 'ArrowUp') return { type: 'modify', steps: [[alter, 'backward', 'documentboundary']] };
      if (key === 'ArrowDown') return { type: 'modify', steps: [[alter, 'forward', 'documentboundary']] };
      if (key === 'Backspace' && !shift) return { type: 'deleteLine' };
    }
    if (alt && !meta && !ctrl) {
      if (key === 'ArrowUp') return { type: 'modify', steps: paraBack };
      if (key === 'ArrowDown') return { type: 'modify', steps: paraFwd };
      if (key === 'Backspace' && !shift) return { type: 'deleteWord', dir: 'backward' };
      if (key === 'Delete' && !shift) return { type: 'deleteWord', dir: 'forward' };
    }
    // ⌃A = moveToBeginningOfParagraph: (SuperDoc selects the whole document); ⌃E is already right
    if (ctrl && !alt && !meta && (key === 'a' || key === 'A')) return { type: 'modify', steps: [[alter, 'backward', 'paragraphboundary']] };
  } else if (ctrl && !alt && !meta) {
    // Word: Ctrl+↑ to the start of the paragraph (or of the previous one), Ctrl+↓ to the start of the next paragraph
    if (key === 'ArrowUp') return { type: 'modify', steps: paraBack };
    if (key === 'ArrowDown') return { type: 'modify', steps: [[alter, 'forward', 'paragraphboundary'], [alter, 'forward', 'character']] };
    if (key === 'Backspace' && !shift) return { type: 'deleteWord', dir: 'backward' };
    if (key === 'Delete' && !shift) return { type: 'deleteWord', dir: 'forward' };
  }
  if (!meta && !ctrl && !alt && !shift) {
    if (key === 'Backspace') return { type: 'deleteGrapheme', dir: 'backward' };
    if (key === 'Delete') return { type: 'deleteGrapheme', dir: 'forward' };
  }
  if (shift && !meta && !ctrl && key === 'ArrowLeft') return { type: 'extendBack' };
  return null;
}

// Length in UTF-16 code units of the last (dir 'backward') or first ('forward') user-perceived character of `text`:
// 2 for 😀, 4 for 🇧🇦, 2 for "c" + combining caron, 1 for č. 0 for ''.
function graphemeLength(text, dir) {
  if (!text) return 0;
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const segs = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)];
    const s = dir === 'forward' ? segs[0] : segs[segs.length - 1];
    return s ? s.segment.length : 0;
  }
  // fallback: a surrogate pair
  const i = dir === 'forward' ? 0 : text.length - 1;
  const c = text.charCodeAt(i);
  if (dir === 'forward') return c >= 0xd800 && c <= 0xdbff && text.length > 1 ? 2 : 1;
  return c >= 0xdc00 && c <= 0xdfff && text.length > 1 ? 2 : 1;
}

// Pixel size of a data: PNG, GIF or JPEG from its header, or null.
function dataImageSize(src) {
  const m = /^data:image\/(png|gif|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!m) return null;
  let bin;
  try { bin = atob(m[2].replace(/\s/g, '').slice(0, 200000)); } catch (e) { return null; }
  const b = i => bin.charCodeAt(i);
  const type = m[1].toLowerCase();
  let size = null;
  if (type === 'png' && bin.slice(1, 4) === 'PNG') size = { width: (b(16) << 24 | b(17) << 16 | b(18) << 8 | b(19)) >>> 0, height: (b(20) << 24 | b(21) << 16 | b(22) << 8 | b(23)) >>> 0 };
  else if (type === 'gif' && bin.startsWith('GIF')) size = { width: b(6) | b(7) << 8, height: b(8) | b(9) << 8 };
  else if (type.startsWith('jp')) {
    for (let i = 2; i + 9 < bin.length;) {
      if (b(i) !== 0xff) return null;
      const marker = b(i + 1), len = b(i + 2) << 8 | b(i + 3);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) { size = { width: b(i + 7) << 8 | b(i + 8), height: b(i + 5) << 8 | b(i + 6) }; break; }
      i += 2 + len;
    }
  }
  return size && size.width > 0 && size.height > 0 && size.width < 100000 && size.height < 100000 ? size : null;
}

// Edit ▸ Paste and Match Style / Paste as Plain Text: the clipboard's text as it is pasted (Windows and old Mac line
// ends become \n, which SuperDoc's plain-text paste turns into paragraphs; NUL characters dropped). '' = nothing to paste.
function plainPasteText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
}

// Left offsets for pieces of one painted run laid side by side from `base` (px), given each piece's width.
function stackLefts(base, widths) {
  const out = [];
  let x = Number(base) || 0;
  for (const w of widths) { out.push(x); x += Math.max(0, Number(w) || 0); }
  return out;
}

module.exports = { keyAction, graphemeLength, dataImageSize, plainPasteText, stackLefts };
