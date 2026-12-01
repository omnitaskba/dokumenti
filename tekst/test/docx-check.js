'use strict';
// Structural checks on a .docx produced by Tekst (plain Node, jszip).
const fs = require('fs');
const JSZip = require('jszip');

async function readDocx(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const read = async name => (zip.file(name) ? zip.file(name).async('string') : null);
  return { zip, read, names: Object.keys(zip.files) };
}

// Concatenated text of all w:t runs in a part (runs may be split anywhere).
function plainText(xml) {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function relsMap(relsXml) {
  const out = {};
  for (const m of relsXml.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0]);
    const target = /Target="([^"]+)"/.exec(m[0]);
    const type = /Type="([^"]+)"/.exec(m[0]);
    if (id && target) out[id[1]] = { target: target[1], type: type ? type[1] : '' };
  }
  return out;
}

// Returns a list of { name, ok, detail } checks.
async function checkDocx(file, { mustContain = [] } = {}) {
  const { read, names } = await readDocx(file);
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
  const doc = await read('word/document.xml');
  check('document.xml present', doc);
  if (!doc) return checks;
  const text = plainText(doc);
  for (const s of mustContain) check(`text "${s}"`, text.includes(s));
  check('table (w:tbl)', /<w:tbl[\s>]/.test(doc), `${(doc.match(/<w:tbl[\s>]/g) || []).length} table(s)`);
  check('table cell text "Sarajevo"', /<w:tc[\s>][\s\S]*Sarajevo[\s\S]*<\/w:tc>/.test(doc));
  // image: a drawing whose blip points to a media part that exists
  const rels = relsMap((await read('word/_rels/document.xml.rels')) || '');
  const blips = [...doc.matchAll(/r:embed="([^"]+)"/g)].map(m => m[1]);
  const media = blips.map(id => rels[id] && rels[id].target).filter(Boolean);
  const mediaOk = media.length > 0 && media.every(t => names.includes('word/' + t.replace(/^\/?word\//, '').replace(/^\.\//, '')));
  check('image referenced and media part present', mediaOk, media.join(', '));
  // lists
  const numbering = await read('word/numbering.xml');
  const numIds = new Set([...doc.matchAll(/<w:numId w:val="(\d+)"/g)].map(m => m[1]).filter(v => v !== '0'));
  check('list numbering (w:numPr + numbering.xml)', numbering && /<w:numPr>/.test(doc) && numIds.size >= 2, `numIds ${[...numIds].join(',')}`);
  check('numbering has bullet and decimal formats', numbering && /w:numFmt w:val="bullet"/.test(numbering) && /w:numFmt w:val="decimal"/.test(numbering));
  // headings
  const styles = await read('word/styles.xml');
  const usedStyles = new Set([...doc.matchAll(/<w:pStyle w:val="([^"]+)"/g)].map(m => m[1]));
  const headingUsed = [...usedStyles].filter(s => /^(Heading\d|Title)$/i.test(s));
  check('heading styles used', headingUsed.length >= 2, headingUsed.join(','));
  check('heading styles defined in styles.xml', styles && headingUsed.every(s => styles.includes(`w:styleId="${s}"`)));
  // header / footer parts referenced from sectPr
  const hdrRefs = [...doc.matchAll(/<w:headerReference [^>]*r:id="([^"]+)"/g)].map(m => rels[m[1]] && rels[m[1]].target);
  const ftrRefs = [...doc.matchAll(/<w:footerReference [^>]*r:id="([^"]+)"/g)].map(m => rels[m[1]] && rels[m[1]].target);
  const hdrXml = hdrRefs[0] ? await read('word/' + hdrRefs[0]) : null;
  const ftrXml = ftrRefs[0] ? await read('word/' + ftrRefs[0]) : null;
  check('header part referenced with text', hdrXml && plainText(hdrXml).includes('header text'), hdrRefs.join(','));
  check('footer part referenced with text', ftrXml && plainText(ftrXml).includes('Footer text'), ftrRefs.join(','));
  check('footer page-number field kept', ftrXml && /PAGE/.test(ftrXml));
  // run formatting
  check('bold run', /<w:b\s*\/>|<w:b w:val="(1|true)"\s*\/>/.test(doc));
  check('italic run', /<w:i\s*\/>|<w:i w:val="(1|true)"\s*\/>/.test(doc));
  check('red colour run', /<w:color w:val="C00000"/i.test(doc));
  return checks;
}

module.exports = { checkDocx, readDocx, plainText };
