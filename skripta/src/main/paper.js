'use strict';
// Default paper size from the system region (pure; tested by npm test): Letter in the United States,
// Canada and the other Letter countries, A4 everywhere else.
const LETTER_REGIONS = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'PR', 'CR', 'PA', 'DO', 'SV', 'NI']);
function defaultPaper(locales) {
  const first = String((Array.isArray(locales) ? locales : [locales]).filter(Boolean)[0] || '');
  const m = /[-_]([A-Za-z]{2})\b/.exec(first);
  return m && LETTER_REGIONS.has(m[1].toUpperCase()) ? 'letter' : 'a4';
}

module.exports = { defaultPaper, LETTER_REGIONS };
