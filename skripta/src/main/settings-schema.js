'use strict';
// Validation of settings.json (pure; tested by npm test). Unknown keys (e.g. the old showSummaries and sceneNumbers) are dropped. d: the defaults (settings.js, from the system).
const i18n = require('../i18n');
// the shared support module's opt-in: { asked, enabled, installId } (default off)
const { sanitizeState: sanitizeDiagnostics } = require('./generated/diagnostics-core');
// the shared updater's state: { auto, skipped, prompted } (default: automatic checks on)
const { sanitizeState: sanitizeUpdates } = require('./generated/update-core');
// AI suggestions (ai.js): { enabled, installId } (default off; its own random install id, never the diagnostics one)
const { sanitizeState: sanitizeAi } = require('./ai');

// defaults that do not depend on the system (language and paper do: settings.js)
const BASE = { spelling: true, navigator: true, showTitlePage: true, recent: [] };

function sanitize(s, d) {
  return {
    language: s && typeof s.language === 'string' ? i18n.normalizeLanguage(s.language) : d.language,
    spelling: s && typeof s.spelling === 'boolean' ? s.spelling : d.spelling,
    paper: s && (s.paper === 'letter' || s.paper === 'a4') ? s.paper : d.paper,
    navigator: s && typeof s.navigator === 'boolean' ? s.navigator : d.navigator,
    showTitlePage: s && typeof s.showTitlePage === 'boolean' ? s.showTitlePage : d.showTitlePage,
    diagnostics: sanitizeDiagnostics(s && s.diagnostics),
    updates: sanitizeUpdates(s && s.updates),
    ai: sanitizeAi(s && s.ai),
    recent: s && Array.isArray(s.recent) ? s.recent.filter(f => typeof f === 'string').slice(0, 10) : d.recent,
  };
}

module.exports = { sanitize, BASE };
