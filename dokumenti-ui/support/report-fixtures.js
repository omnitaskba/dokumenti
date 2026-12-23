'use strict';
// Test fixtures for the offered report (report-core.js): documents full of MARKER strings (a person's name, an e-mail
// address, numbers, sheet / table / defined names, a person-named folder and file) in every place the collectors look.
// Used by support/test.js and the apps' own tests; never shipped (not in any sync list).
//
//   const fx = require('…/dokumenti-ui/support/report-fixtures');
//   fx.markerXlsx() / fx.markerDocx() -> Buffer (a zip)        fx.MARKER_PATH: a person-named folder and file
//   fx.leaks(anything) -> [markers found in its JSON]           (empty = nothing leaked)
const zlib = require('zlib');

// every one of these must be absent from any payload; numbers are odd decimals / long runs no size or count produces
const MARKERS = ['Ivan', 'Horvat', 'Ivanović', 'ivanhorvat', 'example.com', 'Sarajevo', 'Plata', 'Plate Ivan', 'TabelaRadnika', 'Zmajevac',
  '31415.9265', '58302917', '2718.2818', 'IVANOVE_PLATE', 'Tajna', 'Povjerljivo'];
const MARKER_PATH = '/Users/ivanhorvat/Documents/Ivan Horvat/Plata Horvat 2026.xlsx';
const MARKER_PATH_WIN = 'C:\\Users\\ivanhorvat\\Documents\\Ivan Horvat\\Plata Horvat 2026.docx';

function leaks(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return MARKERS.filter(m => s.toLowerCase().includes(m.toLowerCase()));
}

function makeZip(entries) {
  const locals = [], central = [];
  let off = 0;
  for (const [name, text, deflate = true] of entries) {
    const data = Buffer.from(text);
    const comp = deflate ? zlib.deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const crc = typeof zlib.crc32 === 'function' ? zlib.crc32(data) : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, comp);
    central.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = t => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${t}`;
const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

function markerXlsx() {
  return makeZip([
    ['[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="xml" ContentType="application/xml"/><Default Extension="IvanHorvat" ContentType="text/Ivan-Horvat"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/media/Ivan_Horvat_Plata.png" ContentType="image/png"/>
      <Override PartName="/Zmajevac/Tajna.xml" ContentType="application/xml"/></Types>`],
    ['_rels/.rels', `<Relationships xmlns="${PKG_RELS}"><Relationship Id="rId1" Type="${REL('officeDocument')}" Target="xl/workbook.xml"/>
      <Relationship Id="IvanHorvat" Type="urn:horvat:Plata" Target="Zmajevac/Tajna.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><workbookPr date1904="1"/><sheets>
      <sheet name="Plate Ivan Horvat" sheetId="1" r:id="rId1"/><sheet name="Tajna Sarajevo" sheetId="2" state="veryHidden" r:id="rId2"/></sheets>
      <definedNames><definedName name="IVANOVE_PLATE" comment="Povjerljivo Ivan">'Plate Ivan Horvat'!$A$1:$B$9</definedName></definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PKG_RELS}"><Relationship Id="rId1" Type="${REL('worksheet')}" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${REL('worksheet')}" Target="/xl/worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${REL('externalLink')}" Target="file:///Users/ivanhorvat/Documents/Ivan%20Horvat/Plata.xlsx" TargetMode="External"/>
      <Relationship Id="rId4" Type="${REL('hyperlink')}" Target="mailto:ivan.horvat@example.com" TargetMode="External"/>
      <Relationship Id="rId5" Type="${REL('hyperlink')}" Target="https://horvat.example.com/Plata?ime=Ivan" TargetMode="External"/>
      <Relationship Id="rId6" Type="${REL('styles')}" Target="../../Zmajevac/Ivan.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}" xmlns:h="urn:horvat"><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Ivan Horvat, Sarajevo</t></is></c><c r="C1"><v>31415.9265</v></c></row>
      <row r="2"><c r="A2" h:Plata="Ivan"><f>SUM('Plate Ivan Horvat'!A1:A9)*58302917&amp;"Horvat"</f><v>2718.2818</v></c><c r="B2" t="str"><f>"Ivanović"&amp;IVANOVE_PLATE</f><v>Ivanović</v></c></row>
      </sheetData><hyperlinks><hyperlink ref="A1" r:id="rId4" display="ivan.horvat@example.com" tooltip="Ivan Horvat"/></hyperlinks>
      <extLst><ext uri="{IvanHorvat}"><h:Zmajevac h:tajna="Povjerljivo">Ivan Horvat</h:Zmajevac></ext></extLst></worksheet>`],
    ['xl/worksheets/sheet2.xml', `<worksheet xmlns="${NS_MAIN}"><sheetData><row r="1"><c r="A1" t="s"><v>1</v></c></row></sheetData></worksheet>`],
    ['xl/sharedStrings.xml', `<sst xmlns="${NS_MAIN}" count="2" uniqueCount="2"><si><t>Ivan Horvat</t></si><si><t xml:space="preserve">ivan.horvat@example.com Zmajevac 7, Sarajevo</t></si></sst>`],
    ['xl/tables/table1.xml', `<table xmlns="${NS_MAIN}" id="1" name="TabelaRadnika" displayName="TabelaRadnika" ref="A1:B9"><tableColumns count="2"><tableColumn id="1" name="Ivan"/><tableColumn id="2" name="Plata"/></tableColumns></table>`],
    ['xl/styles.xml', `<styleSheet xmlns="${NS_MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;Ivan&quot; 0.00"/></numFmts><cellStyles><cellStyle name="Horvat stil" xfId="0"/></cellStyles></styleSheet>`],
    ['xl/media/Ivan_Horvat_Plata.png', 'not really a png'],
    ['xl/comments1.xml', `<comments xmlns="${NS_MAIN}"><authors><author>Ivan Horvat</author></authors><commentList><comment ref="A1" authorId="0"><text><t>Tajna Plata</t></text></comment></commentList></comments>`],
    ['customXml/item1.xml', '<IvanHorvat xmlns="urn:horvat"><Plata valuta="KM">58302917</Plata><Sarajevo/></IvanHorvat>'],
    ['Zmajevac/Tajna.xml', '<Tajna>Ivan</Tajna>'],
    ['docProps/core.xml', '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Ivan Horvat</dc:creator><dc:title>Plate 2026</dc:title></cp:coreProperties>'],
    ['docProps/app.xml', '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application><Company>Horvat d.o.o.</Company><TitlesOfParts><vt:vector xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><vt:lpstr>Plate Ivan Horvat</vt:lpstr></vt:vector></TitlesOfParts></Properties>'],
  ]);
}

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function markerDocx() {
  return makeZip([
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<Relationships xmlns="${PKG_RELS}"><Relationship Id="rId1" Type="${REL('officeDocument')}" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:h="urn:horvat"><w:body>
      <w:p><w:pPr><w:pStyle w:val="IvanHorvatStil"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Ugovor: Ivan Horvat, Zmajevac 7, Sarajevo</w:t></w:r></w:p>
      <w:p><w:hyperlink r:id="rId7" w:tooltip="ivan.horvat@example.com"><w:r><w:t>ivan.horvat@example.com</w:t></w:r></w:hyperlink><w:bookmarkStart w:id="0" w:name="Plata_Ivan"/></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>58302917</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>31415.9265</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:sdt><w:sdtPr><w:alias w:val="Povjerljivo Ivan"/><w:tag w:val="Tajna"/></w:sdtPr><w:sdtContent><h:Horvat>Ivan</h:Horvat></w:sdtContent></w:sdt>
      <w:p><w:r><w:fldSimple w:instr="HYPERLINK &quot;file:///Users/ivanhorvat/Plata.docx&quot;"/></w:r></w:p></w:body></w:document>`],
    ['word/_rels/document.xml.rels', `<Relationships xmlns="${PKG_RELS}"><Relationship Id="rId7" Type="${REL('hyperlink')}" Target="mailto:ivan.horvat@example.com" TargetMode="External"/>
      <Relationship Id="rId8" Type="${REL('image')}" Target="media/Ivan%20Horvat.jpeg"/><Relationship Id="rId9" Type="${REL('attachedTemplate')}" Target="file:///C:/Users/ivanhorvat/Templates/Horvat.dotx" TargetMode="External"/></Relationships>`],
    ['word/styles.xml', `<w:styles xmlns:w="${NS_W}"><w:style w:type="paragraph" w:styleId="IvanHorvatStil"><w:name w:val="Ivan Horvat stil"/></w:style></w:styles>`],
    ['word/media/Ivan Horvat.jpeg', 'jpeg'],
    ['word/header1.xml', `<w:hdr xmlns:w="${NS_W}"><w:p><w:r><w:t>Povjerljivo: Ivan Horvat</w:t></w:r></w:p></w:hdr>`],
    ['word/comments.xml', `<w:comments xmlns:w="${NS_W}"><w:comment w:id="0" w:author="Ivan Horvat" w:initials="IH"><w:p><w:r><w:t>Tajna</w:t></w:r></w:p></w:comment></w:comments>`],
    ['docProps/core.xml', '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Ivan Horvat</dc:creator></cp:coreProperties>'],
  ]);
}

// an XML file for XML Prikaz: element and attribute names are the user's data there
function markerXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Imenik grad="Sarajevo"><IvanHorvat email="ivan.horvat@example.com" plata="58302917"><Adresa>Zmajevac 7</Adresa><!-- Tajna --><Napomena><![CDATA[Povjerljivo Ivan]]></Napomena></IvanHorvat><Plate broj="31415.9265">Ivanović</Plate></Imenik>`;
}

module.exports = { MARKERS, MARKER_PATH, MARKER_PATH_WIN, leaks, makeZip, markerXlsx, markerDocx, markerXml };
