// SuperDoc proofing provider backed by Electron's built-in spellchecker (window.tekst.spell, which
// uses webFrame.isWordMisspelled / getWordSuggestions; on macOS that is the system checker with the
// languages chosen in System Settings). SuperDoc extracts the text segments, schedules checks and
// draws the underlines; this only finds the misspelt ranges.
const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

// Words Word itself skips by default: ALL CAPS, words with digits (handled by the regex), one letter.
const skip = w => w.length < 2 || (w === w.toUpperCase() && w !== w.toLowerCase());

export function createSpellingProvider(spell) {
  return {
    id: 'tekst-electron-spellchecker',
    getCapabilities: () => ({ issueKinds: ['spelling'], supportsSuggestions: true, supportsMultipleLanguages: true, supportsBatching: true, requiresNetwork: false }),
    async check({ segments }) {
      const issues = [];
      for (const seg of segments || []) {
        const text = seg.text || '';
        const found = [];
        for (const m of text.matchAll(WORD)) {
          // a word glued to digits ("A4", "2x") is not checked
          const before = text[m.index - 1], after = text[m.index + m[0].length];
          if (/\d/.test(before || '') || /\d/.test(after || '') || skip(m[0])) continue;
          found.push({ word: m[0], start: m.index, end: m.index + m[0].length });
        }
        if (!found.length) continue;
        const bad = spell.misspelled(found.map(f => f.word));
        found.forEach((f, i) => { if (bad[i]) issues.push({ segmentId: seg.id, start: f.start, end: f.end, kind: 'spelling', message: f.word }); });
      }
      return { issues };
    },
    async suggest({ text, issue, segment }) {
      const word = text || (segment && issue ? segment.text.slice(issue.start, issue.end) : '');
      return { replacements: word ? spell.suggestions(word).slice(0, 6) : [] };
    },
  };
}
