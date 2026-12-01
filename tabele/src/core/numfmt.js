'use strict';
/*
 * Number formats for the Home / Početna group: presets written as real Excel number-format codes,
 * recognising a code's preset (for the dropdown), and the decimals / thousands-separator buttons.
 * Shared by the main process (require) and the renderer (<script>, exposes window.TabeleNumFmt).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleNumFmt = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const PRESETS = ['general', 'number', 'currency', 'percent', 'shortDate', 'longDate', 'time', 'text'];
  const CURRENCIES = ['BAM', 'EUR', 'USD'];
  // number part + currency symbol; Excel shows these exactly as written
  const CURRENCY_CODE = { BAM: '#,##0.00 "KM"', EUR: '#,##0.00 "€"', USD: '"$"#,##0.00' };
  // Bosnian (Latin, BiH) LCID 0x141A: Excel shows Bosnian month names; Tabele substitutes them itself
  const BS_LCID = '[$-141A]';

  /** Currency for the setting value ('auto' follows the app language: KM for Bosnian, otherwise €). */
  function resolveCurrency(setting, lang) {
    if (CURRENCIES.includes(setting)) return setting;
    return lang === 'bs' ? 'BAM' : 'EUR';
  }

  /** Excel number-format code for a preset. */
  function presetCode(preset, { currency = 'EUR', lang = 'en' } = {}) {
    switch (preset) {
      case 'general': return 'General';
      case 'number': return '0.00';
      case 'currency': return CURRENCY_CODE[currency] || CURRENCY_CODE.EUR;
      case 'percent': return '0.00%';
      // dots quoted, not escaped: ExcelJS drops backslash escapes when it reads a file
      case 'shortDate': return lang === 'bs' ? 'dd"."mm"."yyyy"."' : 'dd/mm/yyyy';
      case 'longDate': return lang === 'bs' ? BS_LCID + 'd". "mmmm yyyy"."' : 'd mmmm yyyy';
      case 'time': return 'hh:mm';
      case 'text': return '@';
      default: throw new Error('Unknown number format ' + preset);
    }
  }

  /** Splits a code into sections at ';' outside quotes / brackets / escapes. */
  function sections(code) {
    const out = [];
    let cur = '', q = false, br = false;
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === '\\' && !q && !br && i + 1 < code.length) { cur += ch + code[++i]; continue; }
      if (ch === '"' && !br) q = !q;
      else if (ch === '[' && !q) br = true;
      else if (ch === ']' && !q) br = false;
      if (ch === ';' && !q && !br) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  }

  /** The code with quoted text, escapes and [..] parts blanked out (same length): for detection. */
  function bare(code) {
    let out = '', q = false, br = false;
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === '\\' && !q && !br && i + 1 < code.length) { out += '  '; i++; continue; }
      if (ch === '"' && !br) { q = !q; out += ' '; continue; }
      if (q) { out += ' '; continue; }
      if (ch === '[') { br = true; out += ' '; continue; }
      if (ch === ']' && br) { br = false; out += ' '; continue; }
      out += br ? ' ' : ch;
    }
    return out;
  }

  const isDateCode = code => /[dmyhs]/i.test(bare(code).replace(/General/gi, '').replace(/[eE][+-]/g, '')) && !/[0#?]/.test(bare(code).replace(/\.0+/g, '').replace(/s0/g, ''));

  /** Which preset a code corresponds to ('custom' when it is none of them). */
  function detect(code) {
    if (!code || /^general$/i.test(code)) return 'general';
    if (code === '@') return 'text';
    const first = sections(code)[0];
    const b = bare(first);
    if (isDateCode(first)) {
      const hasDate = /[dy]/i.test(b) || (/m/i.test(b) && !/[hs]/i.test(b));
      const hasTime = /[hs]/i.test(b);
      if (hasDate && hasTime) return 'custom';
      if (hasTime) return 'time';
      return /mmmm|dddd|mmm/i.test(b) ? 'longDate' : 'shortDate';
    }
    if (b.includes('%')) return 'percent';
    if (/KM|€|\$|£|¥/.test(first) || /\[\$[^\]-]/.test(first)) return 'currency';
    if (/[0#]/.test(b)) return 'number';
    return 'custom';
  }

  function decimalsOfValue(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
    const s = String(v);
    if (/e/i.test(s)) return 0;
    const i = s.indexOf('.');
    return i < 0 ? 0 : Math.min(10, s.length - i - 1);
  }

  // Applies fn(sectionText, bareText) to every numeric section; leaves text / date sections alone.
  function mapNumeric(code, fn) {
    return sections(code).map(sec => {
      const b = bare(sec);
      if (isDateCode(sec) || !/[0#?]/.test(b)) return sec;
      return fn(sec, b);
    }).join(';');
  }

  /** Last digit placeholder of the number part (outside quotes) -> index, or -1. */
  function lastDigit(b) {
    for (let i = b.length - 1; i >= 0; i--) if ('0#?'.includes(b[i])) return i;
    return -1;
  }

  /**
   * One more (delta 1) or one fewer (delta -1) decimal place. `value` is used for General
   * (as Excel does: General 1.5 -> 0.00).
   */
  function adjustDecimals(code, delta, value) {
    if (!code || /^general$/i.test(code)) {
      const d = Math.max(0, decimalsOfValue(value) + delta);
      return d ? '0.' + '0'.repeat(d) : '0';
    }
    if (code === '@' || detect(code) === 'shortDate' || detect(code) === 'longDate' || detect(code) === 'time') return code;
    return mapNumeric(code, (sec, b) => {
      const dot = b.indexOf('.');
      const last = lastDigit(b);
      if (delta > 0) {
        if (dot >= 0 && dot < last + 1 && /[0#?]/.test(b.slice(dot + 1, last + 1))) return sec.slice(0, last + 1) + sec[last] + sec.slice(last + 1);
        if (dot >= 0 && dot === last + 1) return sec.slice(0, dot + 1) + '0' + sec.slice(dot + 1);
        return sec.slice(0, last + 1) + '.0' + sec.slice(last + 1);
      }
      if (dot < 0 || dot > last) return sec;
      // remove the last decimal digit; drop the point when none is left
      const digitsAfter = b.slice(dot + 1, last + 1).replace(/[^0#?]/g, '').length;
      if (digitsAfter <= 1) return sec.slice(0, dot) + sec.slice(last + 1);
      return sec.slice(0, last) + sec.slice(last + 1);
    });
  }

  /** Thousands separator on/off (General -> #,##0). */
  function toggleThousands(code, value) {
    if (!code || /^general$/i.test(code)) {
      const d = decimalsOfValue(value);
      return '#,##0' + (d ? '.' + '0'.repeat(Math.min(d, 2)) : '');
    }
    const has = hasThousands(code);
    return mapNumeric(code, (sec, b) => {
      // integer part: the run of placeholders/commas before the decimal point (or the end)
      const m = /[#0?,]*[0#?]/.exec(b);
      if (!m) return sec;
      const start = m.index;
      let end = start + m[0].length;
      const dot = b.indexOf('.', start);
      if (dot >= 0 && dot < end) end = dot;
      const intPart = sec.slice(start, end);
      let next;
      if (has) next = intPart.replace(/,/g, '').replace(/^#+(?=[0#?])/, '') || '0';
      else next = '#,##' + (intPart.replace(/#/g, '').replace(/,/g, '') || '0');
      return sec.slice(0, start) + next + sec.slice(end);
    });
  }

  function hasThousands(code) {
    if (!code || /^general$/i.test(code)) return false;
    const b = bare(sections(code)[0]);
    return /[#0?],[#0?]/.test(b);
  }

  const BS_MONTHS = ['januar', 'februar', 'mart', 'april', 'maj', 'juni', 'juli', 'august', 'septembar', 'oktobar', 'novembar', 'decembar'];
  const BS_DAYS = ['nedjelja', 'ponedjeljak', 'utorak', 'srijeda', 'četvrtak', 'petak', 'subota'];
  const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /** For codes carrying the Bosnian LCID: replace the English month / day names SSF produced. */
  function localizeDateText(text, code) {
    if (!code || !/\[\$-(141A|781A|201A)\]/i.test(code)) return text;
    let out = text;
    for (let i = 0; i < 12; i++) out = out.replace(new RegExp('\\b' + EN_MONTHS[i] + '\\b', 'g'), BS_MONTHS[i]).replace(new RegExp('\\b' + EN_MONTHS[i].slice(0, 3) + '\\b', 'g'), BS_MONTHS[i].slice(0, 3));
    for (let i = 0; i < 7; i++) out = out.replace(new RegExp('\\b' + EN_DAYS[i] + '\\b', 'g'), BS_DAYS[i]).replace(new RegExp('\\b' + EN_DAYS[i].slice(0, 3) + '\\b', 'g'), BS_DAYS[i].slice(0, 3));
    return out;
  }

  return { PRESETS, CURRENCIES, CURRENCY_CODE, resolveCurrency, presetCode, detect, adjustDecimals, toggleThousands, hasThousands, sections, localizeDateText, isDateCode };
}));
