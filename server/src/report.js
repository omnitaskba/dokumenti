// POST /api/report: a detailed error report the user chose to send from the app's "Send a report?" offer
// (with background diagnostics on or off). Contract: ../API.md §6.
//
// The report is linked to its error group by the server's own fingerprint of the error (the same value a matching
// slim diagnostics error gets); the client sends no identifier for that. installId is present only while the user's
// diagnostics are on (so "Delete my diagnostics data" removes the report too); without it the row has none.
// Reports never touch error_groups or the counters: the slim diagnostics error counts the occurrence.

import { readBody, mediaType, sendJson, HttpError } from './http.js';
import { dayOf, tx } from './db.js';
import { APPS, cleanLine, cleanMultiline } from './feedback.js';
import {
  UUID_V4, VERSION, LOCALE, ARCHES, PROCESSES, ERROR_SOURCES, CONTEXT_MAX_BYTES,
  scrub, cut, sanitiseStructure, validCrumbs, validFile, eventTime, topFrames, fingerprint,
} from './diagnostics.js';

export const REPORT_MAX_BYTES = 131_072;
export const EXTRA_MAX_BYTES = 112 * 1024;
export const MAX_REPORT_CRUMBS = 150;
export const MAX_REPORTS_PER_GROUP = 10;
export const NOTE_MAX = 1000;

const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const DEEP = { depth: 10, keys: 200, array: 300, string: 300 };
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One value of `extra`: a scalar, a sanitised object/array, or undefined (dropped). */
function deepValue(v, depth) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') return cut(scrub(cleanLine(v)), DEEP.string);
  if (depth > DEEP.depth) return undefined;
  if (Array.isArray(v)) {
    const out = [];
    for (const x of v.slice(0, DEEP.array)) {
      const y = deepValue(x, depth + 1);
      if (y !== undefined) out.push(y);
    }
    return out;
  }
  if (isPlainObject(v)) {
    const out = {};
    let keys = 0;
    for (const [k, x] of Object.entries(v)) {
      if (keys >= DEEP.keys) break;
      if (!SAFE_KEY.test(k)) continue;
      const y = deepValue(x, depth + 1);
      if (y === undefined) continue;
      out[k] = y;
      keys += 1;
    }
    return out;
  }
  return undefined;
}

/**
 * The generic rule for a report's `extra`: depth at most 10 (the top object is depth 1), at most 200 keys per
 * object, arrays of at most 300 items (objects and arrays allowed inside), safe keys, values null / boolean /
 * finite number / string (cleaned, scrubbed, cut to 300 code points). Null for a non-object or over maxBytes.
 */
export function sanitiseDeep(v, maxBytes = EXTRA_MAX_BYTES) {
  if (!isPlainObject(v)) return null;
  const out = deepValue(v, 1);
  return Buffer.byteLength(JSON.stringify(out)) > maxBytes ? null : out;
}

/** -> { field } or { report } */
export function validateReport(data, now) {
  if (!isPlainObject(data)) return { field: 'body' };
  const { schema, installId, app, appVersion, build, os, arch, locale, error, note, extra } = data;
  if (schema !== 1) return { field: 'schema' };
  if (installId !== undefined && (typeof installId !== 'string' || !UUID_V4.test(installId))) return { field: 'installId' };
  if (typeof app !== 'string' || !Object.hasOwn(APPS, app)) return { field: 'app' };
  if (typeof appVersion !== 'string' || !VERSION.test(appVersion)) return { field: 'appVersion' };
  if (build !== undefined && (typeof build !== 'string' || (build !== '' && !VERSION.test(build)))) return { field: 'build' };
  if (typeof os !== 'string') return { field: 'os' };
  const osClean = scrub(cleanLine(os));
  if (osClean.length < 1 || osClean.length > 80) return { field: 'os' };
  if (typeof arch !== 'string' || !ARCHES.includes(arch)) return { field: 'arch' };
  if (typeof locale !== 'string' || !LOCALE.test(locale)) return { field: 'locale' };
  if (!isPlainObject(error) || !PROCESSES.includes(error.process) || typeof error.name !== 'string' || typeof error.message !== 'string') return { field: 'error' };
  if (error.stack !== undefined && typeof error.stack !== 'string') return { field: 'error' };
  if (note !== undefined && note !== null && typeof note !== 'string') return { field: 'note' };

  const at = eventTime(error.t, now) || now;
  const name = cut(scrub(cleanLine(error.name)), 100) || 'Error';
  const message = cut(scrub(cleanMultiline(error.message)), 500);
  const stack = cut(scrub(cleanMultiline(error.stack || '')), 4000);
  const noteClean = typeof note === 'string' ? cut(scrub(cleanMultiline(note)), NOTE_MAX) : '';
  return {
    report: {
      installId: installId || null, app, appVersion, build: build || '', os: osClean, arch, locale,
      errorAt: at, process: error.process, name, message, stack,
      source: ERROR_SOURCES.includes(error.source) ? error.source : '',
      crumbs: validCrumbs(error.crumbs, MAX_REPORT_CRUMBS),
      context: sanitiseStructure(error.context, CONTEXT_MAX_BYTES),
      file: validFile(error.file),
      note: noteClean || null,
      extra: sanitiseDeep(extra),
    },
  };
}

export function reportFingerprint(r) {
  return fingerprint(r.app, r.name, topFrames(r.stack), r.message);
}

const cache = new WeakMap();
function statements(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    insert: db.prepare(`INSERT INTO error_reports (fingerprint, at, day, install_id, app, app_version, build, os, arch, locale,
      process, source, name, message, stack, crumbs, context, file, extra, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    trim: db.prepare(`DELETE FROM error_reports WHERE fingerprint = ? AND id NOT IN
      (SELECT id FROM error_reports WHERE fingerprint = ? ORDER BY at DESC, id DESC LIMIT ?)`),
  };
  cache.set(db, s);
  return s;
}

/** Stores one validated report (at = the server's receive time); keeps the latest MAX_REPORTS_PER_GROUP per fingerprint. */
export function storeReport(db, r, now) {
  const fp = reportFingerprint(r);
  const s = statements(db);
  const json = (v) => (v ? JSON.stringify(v) : null);
  tx(db, () => {
    s.insert.run(fp, now.toISOString(), dayOf(now), r.installId, r.app, r.appVersion, r.build, r.os, r.arch, r.locale,
      r.process, r.source, r.name, r.message, r.stack, json(r.crumbs), json(r.context), json(r.file), json(r.extra), r.note);
    s.trim.run(fp, fp, MAX_REPORTS_PER_GROUP);
  });
  return fp;
}

export async function handleReport(ctx, req, res, ipKey) {
  if (!ctx.limits.reports.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });
  let raw;
  try {
    raw = await readBody(req, REPORT_MAX_BYTES);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, e.body);
    throw e;
  }
  if (mediaType(req) !== 'application/json') return sendJson(res, 400, { ok: false, error: 'invalid', field: 'body' });
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'invalid', field: 'body' });
  }
  const now = ctx.now();
  const v = validateReport(data, now);
  if (v.field) return sendJson(res, 400, { ok: false, error: 'invalid', field: v.field });
  storeReport(ctx.db, v.report, now);
  return sendJson(res, 200, { ok: true });
}
