'use strict';
// Made-up demo documents for the store screenshots (`--store-shots`, src/main/store-shots.js): one in English, one in
// Bosnian, each with a title, headings, coloured runs, a list, a table, a chart, two comments and tracked changes.
// Every name, place and figure in them is invented.
// Usage: node scripts/make-demo-files.js <dir>   → <dir>/garden-plan.docx, <dir>/plan-baste.docx
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ImageRun, Footer,
  AlignmentType, LevelFormat, PageNumber, ShadingType, CommentRangeStart, CommentRangeEnd, CommentReference,
  InsertedTextRun, DeletedTextRun, BorderStyle,
} = require('docx');
const { encodePNG, insideRR } = require('./png');

// 480x220 PNG: monthly bars on a light card
function chartPNG() {
  const vals = [22, 35, 58, 80, 96, 74];
  const colours = [[72, 132, 196], [72, 132, 196], [92, 166, 120], [92, 166, 120], [232, 150, 60], [232, 150, 60]];
  return encodePNG(480, 220, (x, y) => {
    for (let i = 0; i < vals.length; i++) {
      const bx = 40 + i * 70, h = vals[i] * 1.7;
      if (x >= bx && x < bx + 44 && y >= 196 - h && y < 196) return colours[i];
    }
    if (y >= 196 && y < 198 && x > 24 && x < 456) return [110, 110, 110];
    return insideRR(x, y, 0, 0, 480, 220, 14) ? [245, 247, 250] : null;
  }, 2);
}

const TEXT = {
  en: {
    file: 'garden-plan.docx', title: 'Willow Lane Community Garden', subtitle: 'Spring planting plan 2027',
    h1: 'Overview', intro1: 'This spring the garden grows from 24 to ', intro2: '32 raised beds',
    intro3: '. Volunteers meet every Saturday at 9:00 by the tool shed; new members are always welcome.',
    del: 'about ', ins: 'more than ', intro4: '40 families now share a bed, and the school club looks after the herb spiral.',
    h2: 'Goals for the season', goals: ['Build eight new beds along the east fence', 'Install a rain barrel at every second bed', 'Start a seed library in the shed', 'Hold an open garden day in June'],
    h3: 'Planting schedule', head: ['Crop', 'Sow', 'Harvest', 'Beds'],
    rows: [['Peas', 'March', 'June', '4'], ['Lettuce', 'April', 'May–June', '6'], ['Tomatoes', 'May', 'August', '8'], ['Pumpkins', 'May', 'October', '3']],
    h4: 'Volunteer hours per month', chart: 'Volunteer hours, January to June',
    close: 'Questions about the plan go to the garden committee.',
    c1: { author: 'Nora Ellis', initials: 'NE', text: 'Can we add two beds for the school club?' },
    c2: { author: 'Tom Reyes', initials: 'TR', text: 'The barrels arrive on 14 March.' },
    footer: 'Willow Lane Community Garden · page ',
  },
  bs: {
    file: 'plan-baste.docx', title: 'Gradska bašta Lipa', subtitle: 'Plan proljetne sadnje 2027.',
    h1: 'Pregled', intro1: 'Ovog proljeća bašta raste s 24 na ', intro2: '32 povišene gredice',
    intro3: '. Volonteri se okupljaju svake subote u 9:00 kod spremišta za alat; novi članovi su uvijek dobrodošli.',
    del: 'oko ', ins: 'više od ', intro4: '40 porodica sada dijeli gredicu, a školska sekcija brine o spirali začinskog bilja.',
    h2: 'Ciljevi sezone', goals: ['Napraviti osam novih gredica uz istočnu ogradu', 'Postaviti bure za kišnicu uz svaku drugu gredicu', 'Pokrenuti biblioteku sjemena u spremištu', 'Održati dan otvorene bašte u junu'],
    h3: 'Raspored sadnje', head: ['Kultura', 'Sjetva', 'Berba', 'Gredice'],
    rows: [['Grašak', 'mart', 'juni', '4'], ['Zelena salata', 'april', 'maj–juni', '6'], ['Paradajz', 'maj', 'august', '8'], ['Bundeve', 'maj', 'oktobar', '3']],
    h4: 'Volonterski sati po mjesecima', chart: 'Volonterski sati, januar do juni',
    close: 'Pitanja o planu šaljite odboru bašte.',
    c1: { author: 'Lejla Kovač', initials: 'LK', text: 'Možemo li dodati dvije gredice za školsku sekciju?' },
    c2: { author: 'Emir Hadžić', initials: 'EH', text: 'Burad stižu 14. marta.' },
    footer: 'Gradska bašta Lipa · stranica ',
  },
};

const DATE = new Date('2027-02-10T10:00:00Z');

function build(x) {
  const cell = (text, head) => new TableCell({
    width: { size: 2250, type: WidthType.DXA },
    shading: head ? { type: ShadingType.CLEAR, fill: '2E6B4F', color: 'auto' } : undefined,
    children: [new Paragraph({ children: [new TextRun({ text, bold: head, color: head ? 'FFFFFF' : undefined })] })],
  });
  const table = new Table({
    width: { size: 9000, type: WidthType.DXA },
    rows: [new TableRow({ tableHeader: true, children: x.head.map(h => cell(h, true)) }), ...x.rows.map(r => new TableRow({ children: r.map(c => cell(c, false)) }))],
  });
  return new Document({
    creator: 'Willow Lane',
    title: x.title,
    styles: { default: { document: { run: { font: 'Calibri', size: 24 } } } },
    comments: { children: [
      { id: 0, author: x.c1.author, initials: x.c1.initials, date: DATE, children: [new Paragraph(x.c1.text)] },
      { id: 1, author: x.c2.author, initials: x.c2.initials, date: DATE, children: [new Paragraph(x.c2.text)] },
    ] },
    numbering: { config: [{ reference: 'goals', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
    sections: [{
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: x.footer, color: '777777', size: 18 }), new TextRun({ children: [PageNumber.CURRENT], color: '777777', size: 18 })] })] }) },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: x.title, color: '2E6B4F' })] }),
        new Paragraph({ spacing: { after: 240 }, border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'A9C9B6', space: 4 } },
          children: [new TextRun({ text: x.subtitle, italics: true, size: 30, color: '5A6B62' })] }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(x.h1)] }),
        new Paragraph({ spacing: { after: 160 }, children: [
          new TextRun(x.intro1), new CommentRangeStart(0), new TextRun({ text: x.intro2, bold: true }), new CommentRangeEnd(0),
          new TextRun({ children: [new CommentReference(0)] }), new TextRun(x.intro3 + ' '),
          new DeletedTextRun({ id: 10, author: x.c2.author, date: DATE, text: x.del }),
          new InsertedTextRun({ id: 11, author: x.c2.author, date: DATE, text: x.ins }),
          new TextRun(x.intro4),
        ] }),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(x.h2)] }),
        ...x.goals.map((g, i) => new Paragraph({ numbering: { reference: 'goals', level: 0 }, children: i === 1
          ? [new CommentRangeStart(1), new TextRun(g), new CommentRangeEnd(1), new TextRun({ children: [new CommentReference(1)] })]
          : [new TextRun(g)] })),
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(x.h3)] }),
        table,
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(x.h4)] }),
        new Paragraph({ children: [new ImageRun({ type: 'png', data: chartPNG(), transformation: { width: 480, height: 220 },
          altText: { title: x.chart, description: x.chart, name: 'chart' } })] }),
        new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: x.close, color: '5A6B62' })] }),
      ],
    }],
  });
}

async function makeDemoFiles(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [lang, x] of Object.entries(TEXT)) {
    out[lang] = path.join(dir, x.file);
    fs.writeFileSync(out[lang], await Packer.toBuffer(build(x)));
  }
  return out;
}

module.exports = { makeDemoFiles, TEXT };

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: node scripts/make-demo-files.js <dir>'); process.exit(2); }
  makeDemoFiles(path.resolve(dir)).then(o => console.log('wrote', Object.values(o).join(', '))).catch(e => { console.error(e); process.exit(1); });
}
