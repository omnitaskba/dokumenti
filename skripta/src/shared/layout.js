'use strict';
// Screenplay page geometry shared by pagination and rendering.
// Units: inches for paper, characters (columns) for horizontal text positions,
// lines for vertical positions. Courier 12pt: 10 chars/inch, 6 lines/inch.

const CHARS_PER_INCH = 10;
const LINES_PER_INCH = 6;

const PAPER = {
  letter: { name: 'letter', width: 8.5, height: 11, top: 1, bottom: 1, left: 1.5, right: 1 },
  a4: { name: 'a4', width: 8.27, height: 11.69, top: 1, bottom: 1, left: 1.5, right: 1 }
};

// Lines per page: the text area (height - top - bottom) holds floor(area * 6) line
// pitches; counting baselines inclusively (fencepost) gives 55 on Letter as the
// industry convention (9in * 6 + 1), and 59 on A4. The last line's box therefore
// ends 1/6in into the nominal bottom margin.
function linesPerPage(paper) {
  const p = typeof paper === 'string' ? (PAPER[paper] || PAPER.letter) : (paper || PAPER.letter);
  return Math.floor((p.height - p.top - p.bottom) * LINES_PER_INCH + 1e-9) + 1;
}

// Text area: columns 15..75 on Letter (1.5in .. 7.5in), 60 columns wide.
const TEXT_LEFT = 15;
const TEXT_WIDTH = 60;
const TEXT_RIGHT = TEXT_LEFT + TEXT_WIDTH; // 75 = right margin (7.5in)

// indent: inches from the page's left edge; col = indent * 10; width in characters.
// align: 'left' | 'right' (transition: right-aligned, ending at TEXT_RIGHT) | 'center'.
// spaceBefore: blank lines before the element (none at the top of a page).
const ELEMENTS = {
  scene: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 2, uppercase: true, printing: true },
  action: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 1, printing: true },
  centered: { indent: 1.5, col: 15, width: 60, align: 'center', spaceBefore: 1, printing: true },
  shot: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 1, uppercase: true, printing: true },
  character: { indent: 3.7, col: 37, width: 38, align: 'left', spaceBefore: 1, uppercase: true, printing: true },
  parenthetical: { indent: 3.1, col: 31, width: 25, align: 'left', spaceBefore: 0, printing: true },
  dialogue: { indent: 2.5, col: 25, width: 35, align: 'left', spaceBefore: 0, printing: true },
  // Lyrics use dialogue geometry; 0 blank lines inside a dialogue group, 1 when standalone.
  lyrics: { indent: 2.5, col: 25, width: 35, align: 'left', spaceBefore: 0, spaceBeforeStandalone: 1, italic: true, printing: true },
  transition: { indent: 1.5, col: 15, width: 60, align: 'right', spaceBefore: 1, uppercase: true, printing: true },
  section: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 1, printing: false },
  synopsis: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 1, printing: false },
  note: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 1, printing: false },
  page_break: { indent: 1.5, col: 15, width: 60, align: 'left', spaceBefore: 0, printing: false }
};

// Dual dialogue: the 60-column text area is split into two 30-column halves
// (left 15..45, right 45..75). Character, parenthetical and dialogue positions per half.
const DUAL = {
  left: {
    character: { col: 24, width: 20 },
    parenthetical: { col: 19, width: 24 },
    dialogue: { col: 15, width: 28 },
    lyrics: { col: 15, width: 28 }
  },
  right: {
    character: { col: 54, width: 20 },
    parenthetical: { col: 49, width: 24 },
    dialogue: { col: 46, width: 29 },
    lyrics: { col: 46, width: 29 }
  }
};

// Column position of a generated (MORE) / (CONT'D) line.
const MORE_COL = ELEMENTS.character.col;

// Column of a wrapped line of `len` characters for an element spec.
function lineCol(spec, len) {
  if (spec.align === 'right') return Math.max(spec.col, spec.col + spec.width - len);
  if (spec.align === 'center') return spec.col + Math.max(0, Math.floor((spec.width - len) / 2));
  return spec.col;
}

module.exports = { PAPER, ELEMENTS, DUAL, CHARS_PER_INCH, LINES_PER_INCH, TEXT_LEFT, TEXT_WIDTH, TEXT_RIGHT, MORE_COL, linesPerPage, lineCol };
