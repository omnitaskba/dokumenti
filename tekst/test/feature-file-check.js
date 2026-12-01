'use strict';
// Saved-file and PDF checks for the feature part of the smoke run (used by test/smoke.js; can be run
// alone: node test/feature-file-check.js saved.docx saved.pdf <pages shown in the app>).
const fs = require('fs');
const { readDocx, plainText } = require('./docx-check');

// What the feature part of the smoke run did must be in the saved .docx, and the PDF must hold the pages.
async function featureFileChecks(docx, pdf, appPages) {
  const { read } = await readDocx(docx);
  const doc = await read('word/document.xml');
  const comments = (await read('word/comments.xml')) || '';
  const results = [];
  const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} feature in saved file: ${name}${detail ? ' (' + detail + ')' : ''}`); };
  const runWith = text => [...doc.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map(m => m[0]).filter(r => plainText(r).includes(text));
  check('strikethrough on "Sarajevo" (w:strike)', runWith('Sarajevo').some(r => /<w:strike\s*\/>|<w:strike w:val="(1|true)"\s*\/>/.test(r)));
  check('superscript on "Tuzla" (w:vertAlign superscript)', runWith('Tuzla').some(r => /<w:vertAlign w:val="superscript"\s*\/>/.test(r)));
  check('page break (w:br w:type="page")', /<w:br w:type="page"\s*\/>/.test(doc));
  const tables = (doc.match(/<w:tbl>/g) || []).length;
  check('inserted table (2 tables)', tables >= 2, `${tables} tables`);
  const pgSz = [...doc.matchAll(/<w:pgSz [^>]*>/g)].map(m => m[0]);
  check('landscape section (w:orient="landscape", width > height)', pgSz.length > 0 && pgSz.every(p => /w:orient="landscape"/.test(p) && +/w:w="(\d+)"/.exec(p)[1] > +/w:h="(\d+)"/.exec(p)[1]), pgSz.join(' '));
  check('comment: anchored in document.xml, text in comments.xml', /<w:commentRangeStart /.test(doc) && /<w:commentReference /.test(doc) && plainText(comments).includes('Smoke comment čćž'));
  const ins = [...doc.matchAll(/<w:ins [^>]*>[\s\S]*?<\/w:ins>/g)].map(m => m[0]).find(x => plainText(x).includes('predlog'));
  check('tracked insertion (w:ins with author) of "predlog"', !!ins && /w:author="[^"]+"/.test(ins), ins && /w:author="([^"]+)"/.exec(ins)[1]);
  const text = plainText(doc);
  check('replace all: "text" -> "tekst"', text.includes('bold tekst') && text.includes('italic tekst') && text.includes('large blue tekst') && !/\btext\b/.test(text));
  check('spelling suggestion applied ("world"), typed "dodatak"', text.includes(' world') && !text.includes('wrold') && text.includes('dodatak'));
  // PDF: page count and extractable text (pdf.js: pdfjs-dist, a devDependency used by this check only)
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdfDoc = await getDocument({ data: new Uint8Array(fs.readFileSync(pdf)), verbosity: 0 }).promise;
    const pages = [];
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const p = await pdfDoc.getPage(i);
      const v = p.getViewport({ scale: 1 });
      pages.push({ w: Math.round(v.width), h: Math.round(v.height), text: (await p.getTextContent()).items.map(x => x.str).join(' ').replace(/\s+/g, ' ') });
    }
    const all = pages.map(p => p.text).join(' ');
    check('PDF: as many pages as the app shows, all landscape A4', pages.length >= 2 && pages.length === appPages && pages.every(p => p.w === 842 && p.h === 595), `${pages.length} pages (app ${appPages}) ` + JSON.stringify(pages.map(p => [p.w, p.h])));
    check('PDF: text extractable (title, Bosnian, table, header, footer)', ['Tekst Sample Document', 'čćžšđ', 'Sarajevo', 'header text', 'Footer text'].every(t => all.includes(t)) && pages[1].text.includes('This document exercises'),
      all.slice(0, 120));
  } catch (e) {
    check('PDF readable', false, e.message);
  }
  const bad = results.filter(ok => !ok).length;
  console.log(bad ? `\n${bad} feature file check(s) failed` : `\nall ${results.length} feature file checks passed (${docx}, ${pdf})`);
  return bad > 0;
}


module.exports = { featureFileChecks };
if (require.main === module) {
  featureFileChecks(process.argv[2], process.argv[3], Number(process.argv[4])).then(bad => process.exit(bad ? 1 : 0));
}
