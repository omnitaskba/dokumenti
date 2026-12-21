'use strict';
// AI "Suggest summary", main process side (plain Node, no Electron: tested by npm test against a local mock server).
// The only code that talks to the Dokumenti AI service; the renderer asks over IPC ('ai:summary', main.js) and
// everything it sends is checked here first. One request per scene: POST /summary, 40 s timeout, no retries (the
// renderer's batch pauses and asks again on a 429 rate_limited answer, honouring its Retry-After header). The answer
// is mapped and sanitised by src/shared/ai-summary.js before it goes back to the page.
const crypto = require('crypto');
const { MIN_TEXT, MAX_TEXT, MAX_HEADING, MAX_SAMPLE, mapResponse } = require('../shared/ai-summary');

// The service's base URL (one constant). DOKUMENTI_AI_URL (e.g. http://127.0.0.1:8124) points tests at a local mock.
const AI_BASE = 'https://dokumenti-ai.dokumenti-ai.workers.dev';
const TIMEOUT_MS = 40000;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function aiBase(env = process.env) {
  const v = String(env.DOKUMENTI_AI_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+$/.test(v) ? v : AI_BASE;
}

// Test and smoke runs never reach the real service: only a DOKUMENTI_AI_URL mock.
function networkAllowed({ testMode = false, env = process.env } = {}) {
  return !testMode || !!String(env.DOKUMENTI_AI_URL || '').trim();
}

// A new random install id for the AI service (never the diagnostics installId)
const newInstallId = () => crypto.randomUUID();
const isInstallId = v => typeof v === 'string' && UUID_V4.test(v);

// settings.json `ai: { enabled, installId }`: off by default; on only with a valid install id.
function sanitizeState(s) {
  const installId = s && isInstallId(s.installId) ? s.installId : null;
  return { enabled: !!(s && s.enabled === true && installId), installId };
}

// The page's request (IPC input): { id, heading, text, scriptSample? }. -> { id, heading, text, scriptSample? } or null
// when anything is off. scriptSample (optional; ai-summary.js scriptSample): a string of at most MAX_SAMPLE code
// points; control characters (but line breaks) and bidi controls are removed, and an empty one is left out.
const SAMPLE_STRIP = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uFFF9-\uFFFB]/g;
function checkRequest(req) {
  if (!req || typeof req !== 'object') return null;
  const { id, heading, text, scriptSample } = req;
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return null;
  if (typeof heading !== 'string' || heading.length > MAX_HEADING) return null;
  if (typeof text !== 'string') return null;
  const n = text.trim().length;
  if (n < MIN_TEXT || n > MAX_TEXT) return null;
  if (scriptSample === undefined) return { id, heading, text };
  if (typeof scriptSample !== 'string' || Array.from(scriptSample).length > MAX_SAMPLE) return null;
  const sample = scriptSample.replace(/\r\n?/g, '\n').replace(SAMPLE_STRIP, '').trim();
  return sample ? { id, heading, text, scriptSample: sample } : { id, heading, text };
}

// The request body (the fixed contract); scriptSample only when there is one. platform: Node's process.platform
// (darwin, win32, …), which the service records as the operating system (named in the privacy policy).
function body({ appVersion, installId, locale, heading, text, scriptSample }) {
  const b = { app: 'skripta', appVersion: String(appVersion || ''), installId, locale: locale === 'bs' ? 'bs' : 'en', platform: process.platform, scene: { heading, text } };
  if (typeof scriptSample === 'string' && scriptSample) b.scriptSample = scriptSample;
  return b;
}

// POST /summary. signal: an AbortSignal (window closed, Cancel). Never throws.
// -> the mapped answer (ai-summary.js mapResponse): { kind, paragraphs?, remaining, limit, resetAt? }
async function requestSummary(input, { env = process.env, signal, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try {
    const res = await fetchImpl(aiBase(env) + '/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body(input)),
      signal: ctrl.signal,
      redirect: 'error',
    });
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    const retryAfter = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    return mapResponse({ status: res.status, json, retryAfter });
  } catch (e) {
    if (ctrl.signal.aborted && !timedOut) return mapResponse({ cancelled: true });
    return mapResponse({ status: 0, networkError: timedOut ? 'timeout' : String(e && (e.cause && e.cause.code || e.name) || 'error') });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { AI_BASE, TIMEOUT_MS, aiBase, networkAllowed, newInstallId, isInstallId, sanitizeState, checkRequest, body, requestSummary };
