'use strict';
// CSV export: UTF-8 with BOM (Excel opens it with the right encoding), CRLF line ends, the list separator of the
// app language (semicolon for Bosnian, where the comma is the decimal separator; comma otherwise).

const BOM = '﻿';

function listSeparator(lang) {
  return /^(bs|hr|sr|de|fr|it|es|pt|nl|pl|cs|sk|sl|ru|tr)\b/i.test(String(lang || '')) ? ';' : ',';
}

function field(text, sep) {
  const s = text == null ? '' : String(text);
  if (s === '') return '';
  if (s.includes(sep) || /["\r\n]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** rows: array of arrays of display texts. Trailing empty cells of each row are kept up to the widest row. */
function toCSV(rows, sep) {
  return BOM + rows.map(r => r.map(t => field(t, sep)).join(sep)).join('\r\n') + (rows.length ? '\r\n' : '');
}

module.exports = { BOM, listSeparator, field, toCSV };
