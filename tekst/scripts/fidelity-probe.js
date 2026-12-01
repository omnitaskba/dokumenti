'use strict';
// Dev check: what survives an unchanged open → save round trip through the packaged app?
// Builds a .docx with comments, tracked changes, footnotes, fields, hyperlinks, bookmarks, a TOC,
// page break and a second section, runs `Tekst --smoke-test probe.docx --smoke-plain`, and
// compares feature markers in the XML before and after.
// Usage: node scripts/fidelity-probe.js [path/to/Tekst.app]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, InsertedTextRun, DeletedTextRun, CommentRangeStart,
  CommentRangeEnd, CommentReference, FootnoteReferenceRun, ExternalHyperlink, Bookmark, TableOfContents,
  PageBreak, SimpleField,
} = require('docx');
const { readDocx } = require('../test/docx-check');

const app = process.argv[2] || path.join(__dirname, '..', 'dist', 'Tekst-darwin-arm64', 'Tekst.app');
const bin = path.join(app, 'Contents', 'MacOS', 'Tekst');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tekst-probe-'));
const input = path.join(dir, 'probe.docx');
const output = path.join(dir, 'probe-saved.docx');

const doc = new Document({
  features: { trackRevisions: true },
  comments: { children: [{ id: 0, author: 'Ana', date: new Date('2026-01-01'), children: [new Paragraph('A reviewer comment')] }] },
  footnotes: { 1: { children: [new Paragraph('Footnote body text')] } },
  sections: [
    { children: [
      new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Probe')] }),
      new TableOfContents('Contents', { hyperlink: true, headingStyleRange: '1-3' }),
      new Paragraph({ children: [new CommentRangeStart(0), new TextRun('Commented text'), new CommentRangeEnd(0), new TextRun({ children: [new CommentReference(0)] })] }),
      new Paragraph({ children: [
        new TextRun('Tracked: '),
        new InsertedTextRun({ text: 'inserted words', id: 1, author: 'Ana', date: '2026-01-01T00:00:00Z' }),
        new DeletedTextRun({ text: 'deleted words', id: 2, author: 'Ana', date: '2026-01-01T00:00:00Z' }),
      ] }),
      new Paragraph({ children: [new TextRun('Has a footnote'), new FootnoteReferenceRun(1)] }),
      new Paragraph({ children: [new ExternalHyperlink({ link: 'https://example.com', children: [new TextRun({ text: 'a hyperlink', style: 'Hyperlink' })] })] }),
      new Paragraph({ children: [new Bookmark({ id: 'probe_bm', children: [new TextRun('Bookmarked text')] })] }),
      new Paragraph({ children: [new TextRun('Author field: '), new SimpleField('AUTHOR')] }),
      new Paragraph({ children: [new PageBreak()] }),
      new Paragraph('After the page break.'),
    ] },
    { properties: { page: { size: { orientation: 'landscape' } } }, children: [new Paragraph('Landscape section.')] },
  ],
});

const FEATURES = {
  'comments part': (x) => x.names.includes('word/comments.xml'),
  'comment anchors (w:commentRangeStart)': (x) => /<w:commentRangeStart/.test(x.doc),
  'tracked insertion (w:ins)': (x) => /<w:ins[\s>]/.test(x.doc),
  'tracked deletion (w:del)': (x) => /<w:del[\s>]/.test(x.doc),
  'trackRevisions setting': (x) => /<w:trackRevisions/.test(x.settings || ''),
  'footnote reference': (x) => /<w:footnoteReference/.test(x.doc),
  'footnote body text': (x) => (x.footnotes || '').includes('Footnote body text'),
  'external hyperlink': (x) => /<w:hyperlink[^>]*r:id=/.test(x.doc),
  'bookmark': (x) => /<w:bookmarkStart[^>]*probe_bm/.test(x.doc),
  'AUTHOR field': (x) => /AUTHOR/.test(x.doc),
  'TOC field/sdt': (x) => /TOC \\/.test(x.doc) || /<w:docPartGallery w:val="Table of Contents"/.test(x.doc),
  'page break': (x) => /<w:br w:type="page"/.test(x.doc),
  'two sections (2 sectPr)': (x) => (x.doc.match(/<w:sectPr/g) || []).length >= 2,
  'landscape orientation': (x) => /w:orient="landscape"/.test(x.doc),
};

async function features(file) {
  const z = await readDocx(file);
  const x = { names: z.names, doc: await z.read('word/document.xml'), settings: await z.read('word/settings.xml'), footnotes: await z.read('word/footnotes.xml') };
  const out = {};
  for (const [k, fn] of Object.entries(FEATURES)) out[k] = !!fn(x);
  return out;
}

(async () => {
  fs.writeFileSync(input, await Packer.toBuffer(doc));
  let log = '';
  try {
    log = execFileSync(bin, ['--smoke-test', input, '--smoke-plain', '--smoke-out', output], { encoding: 'utf8', timeout: 120000 });
  } catch (e) {
    log = (e.stdout || '') + (e.stderr || '');
  }
  console.log((log.split('\n').find(l => l.startsWith('SMOKE')) || log).trim());
  const before = await features(input);
  const after = fs.existsSync(output) ? await features(output) : {};
  for (const k of Object.keys(FEATURES)) {
    const status = !before[k] ? 'n/a (not in input)' : after[k] ? 'kept' : 'LOST';
    console.log(`${status.padEnd(20)} ${k}`);
  }
  console.log('files in', dir);
})();
