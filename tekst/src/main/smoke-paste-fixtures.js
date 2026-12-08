'use strict';
// Clipboard payloads in the shape real applications put on the macOS / Windows clipboard (written for the tests, not
// copied from anyone's clipboard): text/html plus text/plain. Used by the smoke test's editing group (smoke-editing.js).
// Each: { name, html, text, expect }: paras (texts the pasted paragraphs contain, in order; list items prefixed "• "),
// bold / notBold / italic (text that must or must not carry the mark), link [text, href], image (one image inserted),
// table (cell texts), caretAfter (the text just before the caret after the paste).

const GDOCS_SPAN = 'font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;';
// 1×1 transparent PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

module.exports = [
  {
    name: 'Google Docs (two paragraphs, <b style="font-weight:normal"> wrapper)',
    html: '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-6a1c2e3f-7fff-1234-abcd-0123456789ab">' +
      `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="${GDOCS_SPAN}font-weight:400;font-style:normal;">Gdocs first </span><span style="${GDOCS_SPAN}font-weight:700;font-style:normal;">gbold</span></p>` +
      '<br>' +
      `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="${GDOCS_SPAN}font-weight:400;font-style:italic;">Gdocs second</span></p></b><br class="Apple-interchange-newline">`,
    text: 'Gdocs first gbold\n\nGdocs second',
    expect: { paras: ['Gdocs first gbold', '', 'Gdocs second'], bold: ['gbold'], notBold: ['Gdocs first', 'Gdocs second'], italic: ['Gdocs second'], caretAfter: 'Gdocs second' },
  },
  {
    name: 'Microsoft Word (MsoNormal, mso- styles, conditional comments, bulleted list)',
    html: '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Word.Document><meta name=Generator content="Microsoft Word 16">' +
      '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->' +
      '<style><!-- /* Style Definitions */ p.MsoNormal, li.MsoNormal, div.MsoNormal {margin:0cm; font-size:12.0pt; font-family:"Calibri",sans-serif; mso-fareast-font-family:Calibri;} ' +
      'p.MsoListParagraphCxSpFirst {mso-style-type:export-only; margin-left:36.0pt; mso-add-space:auto;} @list l0:level1 {mso-level-number-format:bullet; mso-level-text:;} --></style></head>' +
      '<body lang=EN-US style="tab-interval:36.0pt;word-wrap:break-word"><!--StartFragment-->' +
      '<p class=MsoNormal>Word first <b>wbold</b><o:p></o:p></p>' +
      '<p class=MsoListParagraphCxSpFirst style="text-indent:-18.0pt;mso-list:l0 level1 lfo1"><![if !supportLists]><span style="font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:Symbol"><span style="mso-list:Ignore">·<span style="font:7.0pt &quot;Times New Roman&quot;">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word item A<o:p></o:p></p>' +
      '<p class=MsoListParagraphCxSpLast style="text-indent:-18.0pt;mso-list:l0 level1 lfo1"><![if !supportLists]><span style="font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:Symbol"><span style="mso-list:Ignore">·<span style="font:7.0pt &quot;Times New Roman&quot;">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Word item B<o:p></o:p></p>' +
      '<!--EndFragment--></body></html>',
    text: 'Word first wbold\n· Word item A\n· Word item B',
    expect: { paras: ['Word first wbold', '• Word item A', '• Word item B'], bold: ['wbold'], notBold: ['Word first', 'Word item A'], caretAfter: 'Word item B' },
  },
  {
    name: 'Chrome (web page: heading, link, <br>, list)',
    html: '<meta charset=\'utf-8\'><h2 style="color: rgb(32, 33, 36); font-family: Roboto, Arial, sans-serif; font-size: 22px; font-weight: 400; margin: 0px;">Web heading</h2>' +
      '<p style="color: rgb(32, 33, 36); font-family: Roboto, Arial, sans-serif; font-size: 14px;">See <a href="https://example.com/page" style="color: rgb(26, 13, 171);">the link</a> here<br>and a new line.</p>' +
      '<ul style="color: rgb(32, 33, 36); font-family: Roboto, Arial, sans-serif;"><li>Web one</li><li><strong>Web two</strong></li></ul>',
    text: 'Web heading\nSee the link here\nand a new line.\n\nWeb one\nWeb two',
    expect: { paras: ['Web heading', 'and a new line.', '• Web one', '• Web two'], lineBreakIn: 'and a new line.', bold: ['Web two'], notBold: ['Web one', 'See '], link: ['the link', 'https://example.com/page'], caretAfter: 'Web two' },
  },
  {
    name: 'Safari / Pages (Apple style block, -webkit- styles, Apple-converted-space)',
    html: '<meta charset="UTF-8"><style type="text/css">p.p1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 13.0px \'Helvetica Neue\'; -webkit-text-stroke: #000000}\n' +
      'span.s1 {font-kerning: none}\nspan.s2 {font: 13.0px \'Helvetica Neue\'; font-weight: bold; font-kerning: none}</style>' +
      '<p class="p1" style="caret-color: rgb(0, 0, 0); -webkit-text-stroke-width: 0px; text-decoration: none;"><span class="s1">Pages first<span class="Apple-converted-space">&nbsp; </span></span><span class="s2">pbold</span></p>' +
      '<p class="p1"><span class="s1">Pages second</span></p>',
    text: 'Pages first  pbold\nPages second',
    expect: { paras: ['pbold', 'Pages second'], bold: ['pbold'], notBold: ['Pages first', 'Pages second'], caretAfter: 'Pages second' },
  },
  {
    name: 'Table (web page)',
    html: '<meta charset="utf-8"><table border="1" style="border-collapse: collapse;"><tbody><tr><th>Grad</th><th>Broj</th></tr><tr><td>Mostar</td><td>105</td></tr></tbody></table>',
    text: 'Grad\tBroj\nMostar\t105',
    expect: { table: ['Grad', 'Broj', 'Mostar', '105'] },
  },
  {
    name: 'Image with text (data: URL)',
    html: `<meta charset="utf-8"><p>Before image</p><p><img src="${PNG}" width="20" height="20" alt="dot"></p><p>After image</p>`,
    text: 'Before image\n\nAfter image',
    expect: { paras: ['Before image', 'After image'], image: true, caretAfter: 'After image' },
  },
];
