'use strict';
// Insert ▸ Page Number in the smoke run (src/main/smoke-pagenumbers.js): the fixtures it opens, made here with the docx
// package, and the checks of the files it saved (the .docx parts and the PDF's text). Used by test/smoke.js.
const fs = require('fs');
const path = require('path');
const { Document, Packer, Paragraph, TextRun, Header, Footer } = require('docx');
const { readDocx, plainText } = require('./docx-check');
const { orderSectPr } = require('../src/shared/sect-pr');

const EXISTING_HEADER = 'Existing header text';
const EXISTING_FOOTER = 'Existing footer text';

// plain.docx: three or more pages, no header or footer; existing.docx: the same with a header and a footer of its own
async function makePageNumberFixtures(dir) {
  const body = () => Array.from({ length: 160 }, (_, i) => new Paragraph({ children: [new TextRun(`Body line ${i + 1} of a page-number test document.`)] }));
  const plain = new Document({ sections: [{ children: body() }] });
  const existing = new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph({ children: [new TextRun(EXISTING_HEADER)] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ children: [new TextRun(EXISTING_FOOTER)] })] }) },
    children: body(),
  }] });
  const files = { plain: path.join(dir, 'plain.docx'), existing: path.join(dir, 'existing.docx'), outDir: dir };
  fs.writeFileSync(files.plain, await Packer.toBuffer(plain));
  fs.writeFileSync(files.existing, await Packer.toBuffer(existing));
  return files;
}

// The parts a section refers to: { header: { default: 'word/header1.xml', … }, footer: {…} }, from the last sectPr.
async function sectionParts(docx) {
  const { read } = await readDocx(docx);
  const doc = await read('word/document.xml');
  const rels = await read('word/_rels/document.xml.rels');
  const sect = [...doc.matchAll(/<w:sectPr[ >][\s\S]*?<\/w:sectPr>/g)].pop();
  const target = id => { const m = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*>`).exec(rels); return m && 'word/' + /Target="([^"]+)"/.exec(m[0])[1]; };
  const out = { header: {}, footer: {}, sectPr: sect ? sect[0] : '', doc, read };
  for (const m of (sect ? sect[0] : '').matchAll(/<w:(header|footer)Reference [^>]*>/g)) {
    out[m[1]][/w:type="(\w+)"/.exec(m[0])[1]] = target(/r:id="(\w+)"/.exec(m[0])[1]);
  }
  return out;
}

const fieldCount = (xml, name) => [...xml.matchAll(/<w:instrText[^>]*>([^<]*)<\/w:instrText>|<w:fldSimple [^>]*w:instr="([^"]*)"/g)]
  .filter(m => new RegExp(`^\\s*${name}\\b`).test(m[1] || m[2] || '')).length;

// files: what the smoke group saved — { footer: saved .docx (plain.docx + footer, centre, "1"), header: (existing.docx +
// Bosnian header, right, "Stranica n od N", not on the first page), pdf: the PDF of the latter, pdfPages }
async function pageNumberFileChecks(files) {
  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} page numbers in saved file: ${name}${detail ? ' (' + detail + ')' : ''}`); };
  try {
    const a = await sectionParts(files.footer);
    const footer = a.footer.default ? await a.read(a.footer.default) : '';
    check('footer: sectPr references a default footer part', !!a.footer.default && !!footer, JSON.stringify(a.footer));
    check('footer: a PAGE field (fldChar), no NUMPAGES', fieldCount(footer, 'PAGE') === 1 && fieldCount(footer, 'NUMPAGES') === 0 && /<w:fldChar w:fldCharType="begin"/.test(footer), footer.slice(footer.indexOf('<w:p'), footer.indexOf('<w:p') + 400));
    check('footer: centred, no first-page setting', /<w:jc w:val="center"\s*\/>/.test(footer) && !/<w:titlePg/.test(a.sectPr));
    check('footer: section properties in schema order', orderSectPr(a.doc) === a.doc, a.sectPr);

    const b = await sectionParts(files.header);
    const header = b.header.default ? await b.read(b.header.default) : '';
    const firstHeader = b.header.first ? await b.read(b.header.first) : '';
    const firstFooter = b.footer.first ? await b.read(b.footer.first) : '';
    const footer2 = b.footer.default ? await b.read(b.footer.default) : '';
    check('header: PAGE and NUMPAGES fields in the default header', fieldCount(header, 'PAGE') === 1 && fieldCount(header, 'NUMPAGES') === 1, header.slice(header.indexOf('<w:p'), header.indexOf('<w:p') + 300));
    check('header: literal Bosnian text around the fields, aligned right', /<w:t[^>]*>Stranica <\/w:t>/.test(header) && /<w:t[^>]*> od <\/w:t>/.test(header) && /<w:jc w:val="right"\s*\/>/.test(header));
    check('header: the existing header and footer text kept', plainText(header).includes(EXISTING_HEADER) && plainText(footer2).includes(EXISTING_FOOTER));
    check('header: titlePg and first-page header / footer without a number, with the existing text',
      /<w:titlePg\s*\/>/.test(b.sectPr) && !!firstHeader && fieldCount(firstHeader, 'PAGE') === 0 && plainText(firstHeader).includes(EXISTING_HEADER) && plainText(firstFooter).includes(EXISTING_FOOTER),
      JSON.stringify({ header: b.header, footer: b.footer }));
    check('header: section properties in schema order', orderSectPr(b.doc) === b.doc, b.sectPr);
  } catch (e) {
    check('saved files readable', false, e.message);
  }
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdfDoc = await getDocument({ data: new Uint8Array(fs.readFileSync(files.pdf)), verbosity: 0 }).promise;
    const texts = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) texts.push((await (await pdfDoc.getPage(i)).getTextContent()).items.map(x => x.str).join(' ').replace(/\s+/g, ' '));
    const n = texts.length;
    const want = texts.map((t, i) => i === 0 ? !/Stranica \d+ od/.test(t) : t.includes(`Stranica ${i + 1} od ${n}`));
    check('PDF: "Stranica n od N" on every page but the first, the existing header on all', n >= 3 && n === files.pdfPages && want.every(Boolean) && texts.every(t => t.includes(EXISTING_HEADER)),
      `${n} pages (app ${files.pdfPages}): ` + texts.map(t => (t.match(/Stranica \d+ od \d+/) || ['-'])[0]).join(', '));
  } catch (e) {
    check('PDF readable', false, e.message);
  }
  const bad = results.filter(ok => !ok).length;
  console.log(bad ? `\n${bad} page-number file check(s) failed` : `\nall ${results.length} page-number file checks passed`);
  return bad > 0;
}

module.exports = { makePageNumberFixtures, pageNumberFileChecks, EXISTING_HEADER, EXISTING_FOOTER };
