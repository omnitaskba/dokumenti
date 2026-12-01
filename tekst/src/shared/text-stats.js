'use strict';
// Word and character counts for the status bar (pure; tested by npm test).
// A word is a run of letters/digits (any script, so č ć ž š đ count as letters), which may contain
// an apostrophe, hyphen, dot or comma between two such characters ("don't", "e-mail", "275,524").
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’\-‐.,][\p{L}\p{N}\p{M}]+)*/gu;

function countWords(text) {
  if (!text) return 0;
  const m = String(text).match(WORD);
  return m ? m.length : 0;
}

// Characters as people count them: grapheme-ish (code points, combining marks folded in),
// with and without whitespace. Line breaks between paragraphs are not characters.
function countChars(text) {
  const s = String(text || '').replace(/[\r\n]+/g, '').normalize('NFC');
  const all = [...s].length;
  const noSpaces = [...s.replace(/\s+/g, '')].length;
  return { all, noSpaces };
}

module.exports = { countWords, countChars };
