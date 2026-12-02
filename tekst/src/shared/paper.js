'use strict';
// Paper size of a NEW blank document (pure; tested by npm test). Opened documents keep their own size.
//
// The default comes from the system region (Electron's app.getLocaleCountryCode(): macOS Settings ▸ General ▸
// Language & Region ▸ Region; Windows Settings ▸ Time & language ▸ Language & region ▸ Regional format),
// not from the UI language. Letter in the United States, Canada and the other countries that conventionally
// use it (the Americas where Letter is the norm, and the Philippines; same list as the sibling app Skripta);
// A4 everywhere else, and when the region is unknown.
const LETTER_COUNTRIES = new Set([
  'US', // United States
  'CA', // Canada
  'MX', // Mexico
  'PH', // Philippines
  'CL', // Chile
  'CO', // Colombia
  'VE', // Venezuela
  'CR', // Costa Rica
  'GT', // Guatemala
  'PA', // Panama
  'DO', // Dominican Republic
  'PR', // Puerto Rico
  'SV', // El Salvador
  'NI', // Nicaragua
]);

// Page sizes in twips (1/1440 in), portrait, as Word writes them.
const PAPER_TWIPS = {
  a4: { w: 11906, h: 16838 },
  letter: { w: 12240, h: 15840 },
};

/** 'letter' for a Letter country (ISO 3166 two-letter code, any case), else 'a4'. */
function defaultPaper(countryCode) {
  const cc = String(countryCode || '').trim().toUpperCase();
  return LETTER_COUNTRIES.has(cc) ? 'letter' : 'a4';
}

/** The country part of a locale such as "bs-BA", "en_US" or "zh-Hans-CN" ('' when there is none). */
function countryOfLocale(locale) {
  const m = /[-_]([A-Za-z]{2})(?:[-_.@]|$)/.exec(String(locale || ''));
  return m ? m[1].toUpperCase() : '';
}

/**
 * Sets the page size of every section in a word/document.xml string to `paper` (portrait), leaving margins and
 * everything else unchanged. Used only on the blank template of a new document.
 */
function setPageSize(documentXml, paper) {
  const size = PAPER_TWIPS[paper];
  if (!size) throw new Error('unknown paper ' + paper);
  const pgSz = `<w:pgSz w:w="${size.w}" w:h="${size.h}"/>`;
  let n = 0;
  const xml = String(documentXml).replace(/<w:sectPr\b([^>]*?)(\/>|>([\s\S]*?)<\/w:sectPr>)/g, (all, attrs, end, inner) => {
    n++;
    if (end === '/>') return `<w:sectPr${attrs}>${pgSz}</w:sectPr>`;
    let body;
    if (/<w:pgSz\b[^>]*\/>/.test(inner)) body = inner.replace(/<w:pgSz\b[^>]*\/>/, pgSz);
    else if (inner.includes('<w:pgMar')) body = inner.replace('<w:pgMar', pgSz + '<w:pgMar'); // schema order: pgSz before pgMar
    else body = pgSz + inner;
    return `<w:sectPr${attrs}>${body}</w:sectPr>`;
  });
  if (!n) return xml.replace(/<\/w:body>/, `<w:sectPr>${pgSz}</w:sectPr></w:body>`);
  return xml;
}

module.exports = { LETTER_COUNTRIES, PAPER_TWIPS, defaultPaper, countryOfLocale, setPageSize };
