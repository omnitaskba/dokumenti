'use strict';
// Generates a realistic sample .docx: headings, coloured/bold/italic runs, bulleted and numbered
// lists, a table, an embedded PNG, header and footer, and Bosnian diacritics.
// Usage: node scripts/make-sample.js [out.docx]   (default: sample.docx)
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType,
  ImageRun, Header, Footer, AlignmentType, LevelFormat, PageNumber, ShadingType,
} = require('docx');
const { encodePNG, insideRR } = require('./png');

// 240x120 PNG: a little bar chart on a light card
function chartPNG() {
  const bars = [[30, 70, [66, 133, 230]], [80, 40, [230, 120, 50]], [130, 90, [60, 170, 110]], [180, 55, [200, 60, 90]]];
  return encodePNG(240, 120, (x, y) => {
    for (const [bx, h, c] of bars) if (x >= bx && x < bx + 34 && y >= 110 - h && y < 110) return c;
    if (y >= 110 && y < 112 && x > 20 && x < 225) return [80, 80, 80];
    return insideRR(x, y, 0, 0, 240, 120, 10) ? [244, 246, 250] : null;
  }, 2);
}

const MARKER_TEXT = {
  title: 'Tekst Sample Document',
  intro: 'This document exercises the features Tekst must preserve.',
  bosnian: 'Bosanski: čćžšđ ČĆŽŠĐ — Čađava šuma, žuti ćilim, đački dnevnik.',
};

function build() {
  const cell = (text, opts = {}) => new TableCell({
    width: { size: 3000, type: WidthType.DXA },
    shading: opts.head ? { type: ShadingType.CLEAR, fill: 'D9E2F3', color: 'auto' } : undefined,
    children: [new Paragraph({ children: [new TextRun({ text, bold: !!opts.head })] })],
  });
  const table = new Table({
    width: { size: 9000, type: WidthType.DXA },
    rows: [
      new TableRow({ tableHeader: true, children: [cell('City', { head: true }), cell('Population', { head: true }), cell('Note', { head: true })] }),
      new TableRow({ children: [cell('Sarajevo'), cell('275,524'), cell('Capital')] }),
      new TableRow({ children: [cell('Banja Luka'), cell('185,042'), cell('Vrbas river')] }),
      new TableRow({ children: [cell('Tuzla'), cell('110,979'), cell('Salt lakes')] }),
    ],
  });

  return new Document({
    creator: 'Tekst test suite',
    title: MARKER_TEXT.title,
    styles: {
      default: { document: { run: { font: 'Calibri', size: 22 } } },
    },
    numbering: {
      config: [
        {
          reference: 'bullets',
          levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 720, hanging: 360 } } } }],
        },
        {
          reference: 'numbers',
          levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 720, hanging: 360 } } } }],
        },
      ],
    },
    sections: [{
      headers: {
        default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
          children: [new TextRun({ text: 'Tekst sample — header text', italics: true, color: '666666' })] })] }),
      },
      footers: {
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: 'Footer text · page ' }), new TextRun({ children: [PageNumber.CURRENT] })] })] }),
      },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(MARKER_TEXT.title)] }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Introduction')] }),
        new Paragraph({ children: [
          new TextRun(MARKER_TEXT.intro + ' It mixes '),
          new TextRun({ text: 'bold text', bold: true }),
          new TextRun(', '),
          new TextRun({ text: 'italic text', italics: true }),
          new TextRun(', '),
          new TextRun({ text: 'red coloured text', color: 'C00000' }),
          new TextRun(' and '),
          new TextRun({ text: 'large blue text', color: '1F4E79', size: 32 }),
          new TextRun('.'),
        ] }),
        new Paragraph({ children: [new TextRun(MARKER_TEXT.bosnian)] }),
        new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('Lists')] }),
        new Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: [new TextRun('First bullet point')] }),
        new Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: [new TextRun('Second bullet point')] }),
        new Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: [new TextRun('Third bullet point')] }),
        new Paragraph({ numbering: { reference: 'numbers', level: 0 }, children: [new TextRun('Step one')] }),
        new Paragraph({ numbering: { reference: 'numbers', level: 0 }, children: [new TextRun('Step two')] }),
        new Paragraph({ numbering: { reference: 'numbers', level: 0 }, children: [new TextRun('Step three')] }),
        new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('A table')] }),
        table,
        new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('An image')] }),
        new Paragraph({ children: [new ImageRun({ type: 'png', data: chartPNG(), transformation: { width: 240, height: 120 },
          altText: { title: 'Bar chart', description: 'Sample bar chart', name: 'chart' } })] }),
        new Paragraph({ children: [new TextRun('The end of the sample document.')] }),
      ],
    }],
  });
}

async function makeSample(out) {
  const buf = await Packer.toBuffer(build());
  fs.writeFileSync(out, buf);
  return out;
}

module.exports = { makeSample, MARKER_TEXT };

if (require.main === module) {
  const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'sample.docx'));
  makeSample(out).then(p => console.log('wrote', p)).catch(e => { console.error(e); process.exit(1); });
}
