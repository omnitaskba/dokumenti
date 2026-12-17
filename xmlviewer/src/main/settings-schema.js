'use strict';
// Validation of settings.json (pure; tested by npm test). Unknown keys are dropped. d: the defaults (settings.js, from
// the system).
const i18n = require('../i18n');
// the shared support module's opt-in: { asked, enabled, installId } (default off)
const { sanitizeState: sanitizeDiagnostics } = require('./generated/diagnostics-core');
// the shared updater's state: { auto, skipped, prompted } (default: automatic checks on)
const { sanitizeState: sanitizeUpdates } = require('./generated/update-core');
// Mac App Store copies only: { path: security-scoped bookmark } for the Open Recent entries (bookmarks.js)
const bookmarks = require('./bookmarks');

// defaults that do not depend on the system (language does: settings.js).
// nameColumn: the Element column's width in px, for documents without attributes (two columns).
// attrColumns: for documents with attributes (Element | Value | Attributes): the Element and Attributes columns' shares
// of the window's width (Value takes the rest). Settings written before it existed get the default and keep nameColumn.
const ATTR_COLUMNS = { name: 0.4, attrs: 0.35 };
const BASE = { recent: [], nameColumn: 420, attrColumns: ATTR_COLUMNS, bookmarks: {} };

function sanitizeAttrColumns(c) {
  const ok = v => Number.isFinite(v) && v >= 0.08 && v <= 0.8;
  if (!c || typeof c !== 'object' || !ok(c.name) || !ok(c.attrs) || c.name + c.attrs > 0.92) return { ...ATTR_COLUMNS };
  const r = v => Math.round(v * 10000) / 10000;
  return { name: r(c.name), attrs: r(c.attrs) };
}

function sanitize(s, d) {
  const col = s && Number.isFinite(s.nameColumn) ? Math.round(s.nameColumn) : d.nameColumn;
  const recent = s && Array.isArray(s.recent) ? s.recent.filter(f => typeof f === 'string').slice(0, 10) : d.recent;
  return {
    language: s && typeof s.language === 'string' ? i18n.normalizeLanguage(s.language) : d.language,
    nameColumn: Math.min(2000, Math.max(120, col)),
    attrColumns: sanitizeAttrColumns(s && s.attrColumns),
    diagnostics: sanitizeDiagnostics(s && s.diagnostics),
    updates: sanitizeUpdates(s && s.updates),
    recent,
    bookmarks: bookmarks.sanitize(s && s.bookmarks, recent),
  };
}

module.exports = { sanitize, sanitizeAttrColumns, BASE, ATTR_COLUMNS };
