'use strict';
/*
 * Tiny translation helper shared by the main process (require) and the renderer (<script>, exposes
 * window.TabeleI18n). Strings live in src/i18n/<lang>.json as flat keys ("menu.file.open").
 *
 *   const t = createT(strings, fallbackStrings, lang);
 *   t('menu.file.open')                 -> "Open…"
 *   t('dialog.openError.message', { name: 'a.xlsx' })   -> placeholders are {name}
 *   t('ctx.deleteRows', { n: 3 })       -> if the key itself is missing and vars.n is a number, the plural
 *                                          form "<key>.<one|few|other>" is used (Intl.PluralRules(lang))
 * Missing keys fall back to the fallback (English) strings, then to the key itself.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TabeleI18n = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  function format(str, vars) {
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  }

  function pluralCategory(lang, n) {
    try { return new Intl.PluralRules(lang).select(n); } catch (e) { return n === 1 ? 'one' : 'other'; }
  }

  function lookup(strings, lang, key, vars) {
    if (!strings) return undefined;
    if (typeof strings[key] === 'string') return strings[key];
    if (vars && typeof vars.n === 'number') {
      const s = strings[key + '.' + pluralCategory(lang, vars.n)];
      if (typeof s === 'string') return s;
      if (typeof strings[key + '.other'] === 'string') return strings[key + '.other'];
    }
    return undefined;
  }

  function createT(strings, fallback, lang) {
    return function t(key, vars) {
      let s = lookup(strings, lang || 'en', key, vars);
      if (s === undefined) s = lookup(fallback, 'en', key, vars);
      if (s === undefined) s = key;
      return format(s, vars);
    };
  }

  return { createT, format, pluralCategory };
}));
