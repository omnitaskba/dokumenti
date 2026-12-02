'use strict';
// Line endings and byte-order mark of a script file, so a file keeps its own style when it is saved:
// a Windows file (CRLF, often with a UTF-8 BOM) is read as plain LF text for the parsers and written back with
// CRLF and its BOM; a new file is LF without a BOM. Pure JS, no dependencies.
//
//   decode(text) -> { text (LF, no BOM), eol: '\n' | '\r\n', bom: boolean }
//   encode(text, { eol, bom }) -> the text to write (text is LF)
// A file whose line breaks are mostly CRLF is CRLF; a lone CR (old Mac) is read as a line break and written as eol.

function decode(raw) {
  let text = String(raw == null ? '' : raw);
  const bom = text.charCodeAt(0) === 0xfeff;
  if (bom) text = text.slice(1);
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length - crlf;
  const eol = crlf > 0 && crlf >= lf ? '\r\n' : '\n';
  return { text: text.replace(/\r\n?/g, '\n'), eol, bom };
}

function encode(text, { eol = '\n', bom = false } = {}) {
  const t = String(text).replace(/\r\n?/g, '\n');
  return (bom ? '﻿' : '') + (eol === '\r\n' ? t.replace(/\n/g, '\r\n') : t);
}

module.exports = { decode, encode };
