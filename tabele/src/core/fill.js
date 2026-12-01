'use strict';
/*
 * Fill-handle series logic (plain functions, no workbook). Given the source cells of one row or column
 * (in fill direction order) it produces the value for any position relative to the source start:
 * positions 0..n-1 are the source, n, n+1… continue forwards (down/right), -1, -2… backwards (up/left).
 *
 * Source items: {kind, value, numFmt?} with kind 'number' | 'date' (value = serial day number) | 'text' |
 * 'formula' (value = formula text without '=') | 'bool' | 'empty' | 'other'.
 * Result: {kind, value, from} where `from` is the source index whose style (and, for formulas, whose
 * position for reference shifting) is used.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleFill = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // day / month name lists (index 0 = Monday / January); English and Bosnian, full and short
  const LISTS = [
    ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    ['ponedjeljak', 'utorak', 'srijeda', 'četvrtak', 'petak', 'subota', 'nedjelja'],
    ['pon', 'uto', 'sri', 'čet', 'pet', 'sub', 'ned'],
    ['januar', 'februar', 'mart', 'april', 'maj', 'juni', 'juli', 'august', 'septembar', 'oktobar', 'novembar', 'decembar'],
    ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'],
  ];

  /** {list, index, caseMode} when the text is a day or month name (any case), else null. */
  function nameInfo(text, preferLang) {
    const t = String(text).trim();
    if (!t) return null;
    const low = t.toLocaleLowerCase();
    // the current language's lists first (they only differ in spelling, never in position)
    const order = preferLang === 'bs' ? [4, 5, 6, 7, 0, 1, 2, 3] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (const li of order) {
      const idx = LISTS[li].findIndex(n => n.toLocaleLowerCase() === low);
      if (idx >= 0) {
        const caseMode = t === t.toLocaleUpperCase() && t.length > 1 ? 'upper' : t[0] === t[0].toLocaleUpperCase() ? 'title' : 'lower';
        return { list: li, index: idx, caseMode };
      }
    }
    return null;
  }
  function applyCase(name, mode) {
    if (mode === 'upper') return name.toLocaleUpperCase();
    if (mode === 'title') return name[0].toLocaleUpperCase() + name.slice(1);
    return name.toLocaleLowerCase();
  }

  /** "Item 12" -> {prefix:'Item ', n:12, width:2, suffix:''} (number at the end, or at the start: "1st"). */
  function textNumber(text) {
    const s = String(text);
    let m = /^(.*?)(\d+)(\D*)$/.exec(s);
    if (!m || !m[2]) return null;
    if (m[1] === '' && m[3] === '') return null; // a plain number stored as text: copied
    return { prefix: m[1], n: parseInt(m[2], 10), width: m[2].length, suffix: m[3], key: m[1] + '\u0000' + m[3] };
  }
  const pad = (n, width) => { const s = String(Math.abs(n)); return s.length >= width ? s : '0'.repeat(width - s.length) + s; };

  function linearFit(ys) {
    const n = ys.length;
    if (n === 1) return { a: ys[0], b: 0 };
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    ys.forEach((y, x) => { sx += x; sy += y; sxx += x * x; sxy += x * y; });
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const a = (sy - b * sx) / n;
    return { a, b };
  }
  // avoid 0.30000000000000004 when the inputs were "nice"
  const tidy = v => (Number.isFinite(v) ? parseFloat(v.toPrecision(15)) : v);

  // serial <-> calendar (UTC) for month steps
  const serialToDate = s => new Date(Math.round((s - 25569) * 86400000));
  const dateToSerial = d => d.getTime() / 86400000 + 25569;
  function addMonths(serial, months) {
    const d = serialToDate(serial);
    const frac = serial - Math.floor(serial);
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + months, day = d.getUTCDate();
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Math.floor(dateToSerial(new Date(Date.UTC(y, m, Math.min(day, last))))) + frac;
  }

  /**
   * Builds the series for one line of source items. Returns at(pos) -> {kind, value, from}.
   * opts.lang: current app language (day/month name preference).
   */
  function makeSeries(items, opts = {}) {
    const n = items.length;
    const kinds = new Set(items.map(it => it.kind));
    const only = k => kinds.size === 1 && kinds.has(k);
    const mod = i => ((i % n) + n) % n;

    if (only('number') && n >= 2) {
      const { a, b } = linearFit(items.map(it => it.value));
      return pos => (pos >= 0 && pos < n ? { kind: 'number', value: items[pos].value, from: pos } : { kind: 'number', value: tidy(a + b * pos), from: mod(pos) });
    }
    if (only('date')) {
      const vals = items.map(it => it.value);
      // monthly / yearly steps when every source date is on the same day of the month
      if (n >= 2) {
        const ds = vals.map(serialToDate);
        const sameDay = ds.every(d => d.getUTCDate() === ds[0].getUTCDate());
        const months = ds.map(d => d.getUTCFullYear() * 12 + d.getUTCMonth());
        const step = months[1] - months[0];
        if (sameDay && step !== 0 && months.every((m, i) => m - months[0] === step * i)) {
          return pos => (pos >= 0 && pos < n ? { kind: 'date', value: vals[pos], from: pos } : { kind: 'date', value: addMonths(vals[0], step * pos), from: mod(pos) });
        }
      }
      const { a, b } = n >= 2 ? linearFit(vals) : { a: vals[0], b: 1 };
      return pos => (pos >= 0 && pos < n ? { kind: 'date', value: vals[pos], from: pos } : { kind: 'date', value: tidy(a + b * pos), from: mod(pos) });
    }
    if (only('text')) {
      // day / month names from the same list
      const infos = items.map(it => nameInfo(it.value, opts.lang));
      if (infos.every(x => x) && infos.every(x => x.list === infos[0].list)) {
        const list = LISTS[infos[0].list];
        const L = list.length;
        let step = 1;
        if (n >= 2) {
          step = ((infos[1].index - infos[0].index) % L + L) % L || 1;
          if (!infos.every((x, i) => ((x.index - infos[0].index - step * i) % L + L) % L === 0)) step = null;
        }
        if (step !== null) {
          return pos => {
            if (pos >= 0 && pos < n) return { kind: 'text', value: items[pos].value, from: pos };
            const idx = (((infos[0].index + step * pos) % L) + L) % L;
            return { kind: 'text', value: applyCase(list[idx], infos[mod(pos)].caseMode), from: mod(pos) };
          };
        }
      }
      // text with a trailing (or leading) number, all with the same text around it
      const tn = items.map(it => textNumber(it.value));
      if (tn.every(x => x) && tn.every(x => x.key === tn[0].key)) {
        const { a, b } = n >= 2 ? linearFit(tn.map(x => x.n)) : { a: tn[0].n, b: 1 };
        return pos => {
          if (pos >= 0 && pos < n) return { kind: 'text', value: items[pos].value, from: pos };
          const v = Math.round(a + b * pos);
          const x = tn[mod(pos)];
          return { kind: 'text', value: x.prefix + pad(v, x.width) + x.suffix, from: mod(pos) };
        };
      }
    }
    // anything else: repeat the source; formulas are shifted by the caller, incrementable items
    // (dates, "Item 1", day/month names) advance by one per repetition
    return pos => {
      const i = mod(pos);
      const cycle = Math.floor(pos / n);
      const it = items[i];
      if (cycle === 0 || it.kind === 'number' || it.kind === 'formula' || it.kind === 'empty' || it.kind === 'bool' || it.kind === 'other') {
        return { kind: it.kind, value: it.value, from: i };
      }
      if (it.kind === 'date') return { kind: 'date', value: it.value + cycle, from: i };
      if (it.kind === 'text') {
        const ni = nameInfo(it.value, opts.lang);
        if (ni) {
          const list = LISTS[ni.list];
          return { kind: 'text', value: applyCase(list[(((ni.index + cycle) % list.length) + list.length) % list.length], ni.caseMode), from: i };
        }
        const x = textNumber(it.value);
        if (x) return { kind: 'text', value: x.prefix + pad(x.n + cycle, x.width) + x.suffix, from: i };
      }
      return { kind: it.kind, value: it.value, from: i };
    };
  }

  /** Convenience for tests: the next `count` values after (or before, count < 0) the source. */
  function extend(items, count, opts) {
    const at = makeSeries(items, opts);
    const out = [];
    if (count >= 0) for (let k = 0; k < count; k++) out.push(at(items.length + k).value);
    else for (let k = 1; k <= -count; k++) out.push(at(-k).value);
    return out;
  }

  return { makeSeries, extend, nameInfo, textNumber, LISTS };
}));
