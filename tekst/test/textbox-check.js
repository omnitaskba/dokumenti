'use strict';
// Insert ▸ Text Box in the smoke run (src/main/smoke-textbox.js): the Word-style fixture it opens (written by hand here
// in the shape Word 365 writes a text box: mc:AlternateContent with a DrawingML wps:wsp text box inside wp:anchor, and
// a VML v:shape fallback), and the checks of the files it saved. Used by test/smoke.js and test/run.js.
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { readDocx } = require('./docx-check');

const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  v: 'urn:schemas-microsoft-com:vml',
  o: 'urn:schemas-microsoft-com:office:office',
  w10: 'urn:schemas-microsoft-com:office:word',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  wp14: 'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing',
};

// The fixture's box: 2 inches from the page's left edge, 5 inches from its top, 2.5 × 1 inches (EMU multiples of
// 9525, one CSS pixel, so SuperDoc's whole-pixel model keeps them exactly).
const WORD_BOX = { x: 1828800, y: 4572000, cx: 2286000, cy: 914400, text: 'Word text box line one', text2: 'Second line in the box' };

// One text box as Word writes it (AlternateContent: wps Choice + VML Fallback) in a run of its own.
function wordTextBoxRun(b, id) {
  const pt = emu => (emu / 12700).toFixed(2).replace(/\.?0+$/, '') + 'pt';
  const paras = `<w:p><w:r><w:t>${b.text}</w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${b.text2}</w:t></w:r></w:p>`;
  return `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="45720" distB="45720" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${b.x}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${b.y}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${b.cx}" cy="${b.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="Text Box ${id}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${NS.a}"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="${NS.a}"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp>` +
    `<wps:cNvSpPr txBox="1"><a:spLocks noChangeArrowheads="1"/></wps:cNvSpPr>` +
    `<wps:spPr bwMode="auto"><a:xfrm><a:off x="0" y="0"/><a:ext cx="${b.cx}" cy="${b.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>` +
    `<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:miter lim="800000"/><a:headEnd/><a:tailEnd/></a:ln></wps:spPr>` +
    `<wps:txbx><w:txbxContent>${paras}</w:txbxContent></wps:txbx>` +
    `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr>` +
    `</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>` +
    `<v:shape id="Text Box ${id}" o:spid="_x0000_s10${id}" type="#_x0000_t202" style="position:absolute;margin-left:${pt(b.x)};margin-top:${pt(b.y)};width:${pt(b.cx)};height:${pt(b.cy)};z-index:251659264;mso-position-horizontal-relative:page;mso-position-vertical-relative:page">` +
    `<v:textbox><w:txbxContent>${paras}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;

// word.docx: a few body paragraphs; the text box is anchored in the middle of the second one, Word style (A4 page).
// plain.docx (withBox false): the same body without a box, for Insert ▸ Text Box.
async function makeWordTextBoxDocx(file, withBox = true) {
  const body = [
    '<w:p><w:r><w:t>Text box fixture: first body paragraph.</w:t></w:r></w:p>',
    `<w:p><w:r><w:t xml:space="preserve">Anchor paragraph text. </w:t></w:r>${withBox ? wordTextBoxRun(WORD_BOX, 1) : ''}<w:r><w:t>After the box.</w:t></w:r></w:p>`,
    ...Array.from({ length: 12 }, (_, i) => `<w:p><w:r><w:t>Body line ${i + 1} under the text box fixture.</w:t></w:r></w:p>`),
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>',
  ].join('');
  const decl = Object.entries(NS).map(([k, v]) => `xmlns:${k}="${v}"`).join(' ');
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${decl} mc:Ignorable="w14 wp14"><w:body>${body}</w:body></w:document>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', STYLES);
  zip.file('word/document.xml', doc);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return file;
}

async function makeTextboxFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return { word: await makeWordTextBoxDocx(path.join(dir, 'textbox-word.docx')), plain: await makeWordTextBoxDocx(path.join(dir, 'textbox-plain.docx'), false), outDir: dir };
}

// The saved files (smoke-textbox.js names them in its TEXTBOX line): files.created (a box inserted in textbox-plain.docx,
// moved, resized, border off, text "box text one bold"; files.createdBox: its x/y/w/h in px), files.word (the Word
// fixture with its box text edited), files.pdf (its PDF). Prints one line per check; true if any failed.
async function textboxFileChecks(files) {
  const { execFileSync } = require('child_process');
  const { plainText } = require('./docx-check');
  const tb = require('../src/shared/textbox');
  const results = [];
  const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? 'ok  ' : 'FAIL'} text box in saved file: ${name}${!ok && detail ? ' (' + detail + ')' : ''}`); };
  const wellFormed = (xml) => { try { execFileSync('/usr/bin/xmllint', ['--noout', '-'], { input: xml, stdio: ['pipe', 'ignore', 'pipe'] }); return true; } catch (e) { return false; } };
  const rootDeclares = (xml, prefixes) => { const root = (xml.match(/<w:document\b[^>]*>/) || [''])[0]; const ign = ((root.match(/mc:Ignorable="([^"]*)"/) || [])[1] || '').split(/\s+/).filter(Boolean);
    return prefixes.concat(ign).filter(p => !root.includes(`xmlns:${p}=`)); };
  const paras = xml => tb.allParagraphs(xml).map(p => xml.slice(p.start, p.end));
  const num = (xml, re) => Number((xml.match(re) || [])[1]);
  try {
    if (!files.created || !files.word) { check('the group saved its files', false, JSON.stringify(files)); return true; }
    const { read } = await readDocx(files.created);
    const xml = await read('word/document.xml');
    const box = files.createdBox;
    check('document.xml is well-formed XML (xmllint)', wellFormed(xml));
    const missing = rootDeclares(xml, ['w', 'wp', 'wps', 'mc', 'r', 'w14']);
    check('namespaces declared on the root (w, wp, wps, mc, r, w14 and every mc:Ignorable prefix)', !missing.length, 'missing ' + missing.join(','));
    const anchors = xml.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/g) || [];
    const a = anchors[0] || '';
    check('one wp:anchor in mc:AlternateContent / mc:Choice Requires="wps", in front of text (wrapNone)', anchors.length === 1 && /<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor/.test(xml) && /<wp:wrapNone\s*\/>/.test(a) && /behindDoc="0"/.test(a), a.slice(0, 200));
    check(`positionH relativeFrom="page" posOffset ${box.x} px = ${tb.pxToEmu(box.x)} EMU`, /<wp:positionH relativeFrom="page">/.test(a) && num(a, /<wp:positionH[^>]*><wp:posOffset>(-?\d+)</) === tb.pxToEmu(box.x), (a.match(/<wp:positionH[\s\S]*?<\/wp:positionH>/) || [])[0]);
    check(`positionV relativeFrom="page" posOffset ${box.y} px = ${tb.pxToEmu(box.y)} EMU`, /<wp:positionV relativeFrom="page">/.test(a) && num(a, /<wp:positionV[^>]*><wp:posOffset>(-?\d+)</) === tb.pxToEmu(box.y), (a.match(/<wp:positionV[\s\S]*?<\/wp:positionV>/) || [])[0]);
    check(`extent and shape size ${box.w}×${box.h} px`, num(a, /<wp:extent cx="(\d+)"/) === tb.pxToEmu(box.w) && num(a, /<wp:extent cx="\d+" cy="(\d+)"/) === tb.pxToEmu(box.h) && num(a, /<a:ext cx="(\d+)"/) === tb.pxToEmu(box.w), (a.match(/<wp:extent[^>]*>/) || [])[0]);
    const content = (a.match(/<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/) || [])[1] || '';
    check('wps:wsp txBox="1" with wps:txbx / w:txbxContent holding the text, "bold" bold', /<wps:cNvSpPr txBox="1"/.test(a) && plainText(content).includes('box text one bold') && /<w:b\s*\/>(?:(?!<\/w:r>)[\s\S])*bold/.test(content), content.slice(0, 300));
    check('run properties in the box in the schema\'s order (w:b before w:szCs)', !/<w:szCs[^>]*\/>\s*<w:b\s*\/>/.test(content), content.slice(0, 300));
    check('no fill, no border (a:ln with a:noFill)', /<a:prstGeom prst="rect">/.test(a) && /<\/a:prstGeom><a:noFill\s*\/>/.test(a) && /<a:ln><a:noFill\s*\/><\/a:ln>/.test(a), (a.match(/<wps:spPr>[\s\S]*?<\/wps:spPr>/) || [])[0]);
    const host = paras(xml).filter(p => p.includes('<wp:anchor'));
    check('the box is in the paragraph it was anchored to ("Body line 3"), not in a paragraph of its own', host.length === 1 && plainText(host[0].replace(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g, '')).includes('Body line 3 under'), host.map(h => plainText(h)).join(' | '));
    check('the body has its 14 paragraphs (no extra one for the box)', paras(xml).length === 14, String(paras(xml).length));
    check('no temporary marks left in the file', !xml.includes(tb.OWN));

    const w = await (await readDocx(files.word)).read('word/document.xml');
    const wa = (w.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/g) || [])[0] || '';
    check('Word file: well-formed, one box, still at 1828800 / 4572000 EMU, 2286000 × 914400 EMU, page-relative', wellFormed(w) && num(wa, /<wp:positionH relativeFrom="page"><wp:posOffset>(\d+)/) === WORD_BOX.x && num(wa, /<wp:positionV relativeFrom="page"><wp:posOffset>(\d+)/) === WORD_BOX.y && num(wa, /<wp:extent cx="(\d+)"/) === WORD_BOX.cx && num(wa, /<wp:extent cx="\d+" cy="(\d+)"/) === WORD_BOX.cy, wa.slice(0, 400));
    const wc = (wa.match(/<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/) || [])[1] || '';
    check('Word file: the edited text and the bold second line in the box, its black line and white fill kept', plainText(wc).includes('Word text box line one edited') && /<w:b\s*\/>(?:(?!<\/w:r>)[\s\S])*Second line in the box/.test(wc) && /<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/.test(wa) && /<a:solidFill><a:srgbClr val="FFFFFF"/.test(wa), wc.slice(0, 300));
    const wh = paras(w).filter(p => p.includes('<wp:anchor'));
    check('Word file: the box stays in its paragraph, which stays whole ("Anchor paragraph text. After the box.")', wh.length === 1 && plainText(wh[0].replace(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g, '')).replace(/\s+/g, ' ').includes('Anchor paragraph text. After the box.') && paras(w).length === 14, wh.map(h => plainText(h)).join(' | '));
    check('Word file: no temporary marks left', !w.includes(tb.OWN));

    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await getDocument({ data: new Uint8Array(fs.readFileSync(files.pdf)), verbosity: 0 }).promise;
    const page = await pdf.getPage(1);
    const items = (await page.getTextContent()).items;
    const it = items.find(x => x.str.includes('Word text box line one'));
    const vp = page.getViewport({ scale: 1 });
    // the text's left edge in pt from the page's left: the box's 2" (144 pt) plus the 0.1" inset (7.2 pt)
    const left = it ? it.transform[4] : null, top = it ? vp.height - it.transform[5] : null;
    check('PDF: the box text is on page 1, in the box (about 151 pt from the left, 5" + inset from the top)', !!it && Math.abs(left - 151.2) < 6 && top > 360 && top < 400, JSON.stringify({ str: it && it.str, left, top }));
  } catch (e) {
    check('exception', false, e && e.stack || String(e));
  }
  return results.some(r => !r);
}

module.exports = { textboxFileChecks, makeTextboxFixtures, makeWordTextBoxDocx, wordTextBoxRun, WORD_BOX, NS, readDocx };
