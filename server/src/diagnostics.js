// POST /api/diagnostics and DELETE /api/diagnostics/<installId>:
// opt-in anonymous diagnostics from the apps. Contract: ../API.md.

import { createHash } from 'node:crypto';
import { readBody, mediaType, sendJson, HttpError } from './http.js';
import { dayOf, tx } from './db.js';
import { APPS, cleanLine, cleanMultiline } from './feedback.js';

export const DIAG_MAX_BYTES = 64 * 1024;
export const MAX_EVENTS = 50;
export const MAX_USAGE_KEYS = 200;
export const MAX_ERROR_GROUPS = 20_000;
export const SIZE_BUCKETS = ['<1MB', '1-10MB', '>10MB'];

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const VERSION = /^[0-9A-Za-z.+_-]{1,40}$/;
export const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const COMMAND = /^[a-z0-9._-]{1,60}$/;
const FORMAT = /^[a-z0-9]{1,10}$/;
const ERROR_CLASS = /^[A-Za-z0-9_.-]{1,40}$/;
export const ARCHES = ['arm64', 'x64'];
export const PROCESSES = ['main', 'renderer'];
const DAY_MS = 86_400_000;

export const MAX_ERROR_EVENT_BYTES = 32_768;
export const MAX_SAMPLES_PER_GROUP = 5;
export const CONTEXT_MAX_BYTES = 8192;
export const FP_MAX_BYTES = 4096;
export const ERROR_SOURCES = ['uncaught', 'rejection', 'render-gone', 'child-gone', 'ipc', 'file', 'print', 'export', 'ai', 'caught', 'test'];
const MAX_CRUMBS = 30;
const CRUMB_ACTION = /^[a-z0-9._:+-]{1,60}$/;
const FILE_ACTIONS = ['open', 'save', 'import', 'export', 'print'];
const FILE_STAGE = /^[a-z0-9._:-]{1,60}$/;
const FILE_SIZE_BUCKETS = ['0-10KB', '10-100KB', '100KB-1MB', '1-10MB', '10-100MB', '100MB+'];

// ---------- scrubbing ----------

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const UNIX_HOME = /(\/(?:Users|home)\/)[^/\\\s:)'"`]+/g;
const WIN_HOME = /([A-Za-z]:(?:\\{1,2}|\/)(?:Users|Documents and Settings)(?:\\{1,2}|\/))[^/\\\s:)'"`]+/gi;

/** Removes user names from home-directory paths and e-mail addresses. */
export function scrub(s) {
  return s.replace(EMAIL, '<email>').replace(UNIX_HOME, '$1<user>').replace(WIN_HOME, '$1<user>');
}

export const cut = (s, n) => {
  const cps = [...s];
  return cps.length > n ? cps.slice(0, n).join('') : s;
};

// ---------- structural context (context, file.fp) ----------

const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SAFE_STRING = /^[A-Za-z0-9 ._:+\/()#,-]{0,80}$/;
const MAX_DEPTH = 4;
const MAX_KEYS = 40;
const MAX_ARRAY = 30;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One value: a scalar, a sanitised object or undefined (dropped). `depth` is the depth an object here would have. */
function safeValue(v, depth) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') return SAFE_STRING.test(v) ? scrub(v) : undefined;
  if (isPlainObject(v)) return depth <= MAX_DEPTH ? safeObject(v, depth) : undefined;
  return undefined;
}

function safeObject(obj, depth) {
  const out = {};
  let keys = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (keys >= MAX_KEYS) break;
    if (!SAFE_KEY.test(k)) continue;
    let val;
    if (Array.isArray(v)) {
      if (v.length > MAX_ARRAY) continue;
      val = [];
      for (const item of v) {
        const x = safeValue(item, depth + 1);
        if (x !== undefined) val.push(x);
      }
    } else {
      val = safeValue(v, depth + 1);
      if (val === undefined) continue;
    }
    out[k] = val;
    keys += 1;
  }
  return out;
}

/**
 * The generic rule for `context` and `file.fp` (see API.md): depth at most 4, at most 40 keys per object,
 * safe keys, safe scalar values, arrays of at most 30 values; a key/value that breaks a rule is dropped.
 * Returns the sanitised object, or null when the input is not an object or its JSON is over `maxBytes`.
 */
export function sanitiseStructure(v, maxBytes) {
  if (!isPlainObject(v)) return null;
  const out = safeObject(v, 1);
  return Buffer.byteLength(JSON.stringify(out)) > maxBytes ? null : out;
}

export function validCrumbs(c, max = MAX_CRUMBS) {
  if (!Array.isArray(c) || c.length > max) return null;
  const out = [];
  for (const x of c) {
    if (!isPlainObject(x) || typeof x.a !== 'string' || !CRUMB_ACTION.test(x.a)) continue;
    if (!Number.isInteger(x.ms) || x.ms < 0 || x.ms > DAY_MS) continue;
    if (x.n !== undefined && (!Number.isInteger(x.n) || x.n < 2 || x.n > 100_000)) continue;
    out.push(x.n === undefined ? { a: x.a, ms: x.ms } : { a: x.a, ms: x.ms, n: x.n });
  }
  return out.length ? out : null;
}

export function validFile(f) {
  if (!isPlainObject(f) || !FILE_ACTIONS.includes(f.action)) return null;
  if (typeof f.format !== 'string' || !FORMAT.test(f.format)) return null;
  const out = { action: f.action, format: f.format };
  if (typeof f.stage === 'string' && FILE_STAGE.test(f.stage)) out.stage = f.stage;
  if (FILE_SIZE_BUCKETS.includes(f.sizeBucket)) out.sizeBucket = f.sizeBucket;
  const fp = sanitiseStructure(f.fp, FP_MAX_BYTES);
  if (fp) out.fp = fp;
  return out;
}

// ---------- grouping ----------

/** One V8 stack frame without line/column numbers, directories or bundle hashes. */
export function normaliseFrame(line) {
  return line
    .trim()
    .replace(/^at\s+/, '')
    .replace(/:\d+(?::\d+)?(?=\)?$)/, '')
    .replace(/(?:file:\/\/)?(?:[A-Za-z]:)?[^\s()]*[/\\]([^/\\\s()]+)/g, '$1')
    .replace(/[.-][0-9a-f]{8,}(?=\.)/gi, '')
    .slice(0, 200);
}

export function topFrames(stack, n = 3) {
  return stack
    .split('\n')
    .filter((l) => /^\s*at\s+/.test(l))
    .slice(0, n)
    .map(normaliseFrame);
}

/** Message reduced to its shape, used for grouping only when there are no frames. */
export function messageShape(m) {
  return m.replace(/(["'`]).*?\1/g, '?').replace(/\d+/g, '0').slice(0, 200);
}

export function fingerprint(app, name, frames, message) {
  const key = [app, name, ...(frames.length ? frames : ['msg:' + messageShape(message)])].join('\n');
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

// ---------- validation ----------

/**
 * Validates the envelope; returns { field } on an envelope error, otherwise
 * { batch, events, dropped } where invalid or unknown events are dropped.
 */
export function validateBatch(data, now) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { field: 'body' };
  const { schema, installId, app, appVersion, build, os, arch, locale, events } = data;
  if (schema !== 1) return { field: 'schema' };
  if (typeof installId !== 'string' || !UUID_V4.test(installId)) return { field: 'installId' };
  if (typeof app !== 'string' || !Object.hasOwn(APPS, app)) return { field: 'app' };
  if (typeof appVersion !== 'string' || !VERSION.test(appVersion)) return { field: 'appVersion' };
  if (build !== undefined && (typeof build !== 'string' || (build !== '' && !VERSION.test(build)))) return { field: 'build' };
  if (typeof os !== 'string') return { field: 'os' };
  const osClean = scrub(cleanLine(os));
  if (osClean.length < 1 || osClean.length > 80) return { field: 'os' };
  if (typeof arch !== 'string' || !ARCHES.includes(arch)) return { field: 'arch' };
  if (typeof locale !== 'string' || !LOCALE.test(locale)) return { field: 'locale' };
  if (!Array.isArray(events) || events.length > MAX_EVENTS) return { field: 'events' };

  const out = [];
  for (const e of events) {
    const ev = validateEvent(e, now);
    if (ev) out.push(ev);
  }
  return {
    batch: { installId, app, appVersion, os: osClean, arch },
    events: out,
    dropped: events.length - out.length,
  };
}

/** Event time: the client's `t`, unless it is implausible (then: now). */
export function eventTime(t, now) {
  if (typeof t !== 'string' || t.length > 40) return null;
  const ms = Date.parse(t);
  if (!Number.isFinite(ms)) return null;
  const n = now.getTime();
  return ms > n + DAY_MS || ms < n - 30 * DAY_MS ? now : new Date(ms);
}

function validateEvent(e, now) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const at = eventTime(e.t, now);
  if (!at) return null;
  switch (e.kind) {
    case 'start':
      return { kind: 'start', at };
    case 'error': {
      if (!PROCESSES.includes(e.process)) return null;
      if (typeof e.name !== 'string' || typeof e.message !== 'string') return null;
      if (Buffer.byteLength(JSON.stringify(e)) > MAX_ERROR_EVENT_BYTES) return null;
      const stack = typeof e.stack === 'string' ? e.stack : '';
      const name = cut(scrub(cleanLine(e.name)), 100) || 'Error';
      const message = cut(scrub(cleanMultiline(e.message)), 500);
      const st = cut(scrub(cleanMultiline(stack)), 4000);
      // Optional fields: a bad one is ignored, the error itself still counts.
      const source = ERROR_SOURCES.includes(e.source) ? e.source : '';
      const crumbs = validCrumbs(e.crumbs);
      const context = sanitiseStructure(e.context, CONTEXT_MAX_BYTES);
      const file = validFile(e.file);
      return { kind: 'error', at, process: e.process, name, message, stack: st, source, crumbs, context, file };
    }
    case 'usage': {
      const c = e.counts;
      if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
      const counts = [];
      for (const [k, n] of Object.entries(c)) {
        if (counts.length >= MAX_USAGE_KEYS) break;
        if (!COMMAND.test(k) || !Number.isInteger(n) || n < 1 || n > 1_000_000) continue;
        counts.push([k, n]);
      }
      return counts.length ? { kind: 'usage', at, counts } : null;
    }
    case 'file': {
      if (e.action !== 'open' && e.action !== 'save') return null;
      if (typeof e.format !== 'string' || typeof e.ok !== 'boolean') return null;
      const format = e.format.toLowerCase();
      if (!FORMAT.test(format)) return null;
      let errorClass = '';
      if (!e.ok && typeof e.errorClass === 'string' && ERROR_CLASS.test(e.errorClass)) errorClass = e.errorClass;
      const sizeBucket = SIZE_BUCKETS.includes(e.sizeBucket) ? e.sizeBucket : '';
      return { kind: 'file', at, action: e.action, format, ok: e.ok ? 1 : 0, errorClass, sizeBucket };
    }
    default:
      return null; // unknown kind
  }
}

// ---------- storage ----------

export function ingest(db, { batch, events }) {
  const { installId, app, appVersion, os, arch } = batch;
  const s = statements(db);
  let accepted = 0;
  tx(db, () => {
    for (const ev of events) {
      const day = dayOf(ev.at);
      const iso = ev.at.toISOString();
      if (ev.kind === 'start') {
        s.active.run(day, installId, app, appVersion, os, arch);
      } else if (ev.kind === 'error') {
        const frames = topFrames(ev.stack);
        const fp = fingerprint(app, ev.name, frames, ev.message);
        const exists = s.groupExists.get(fp);
        if (!exists) {
          if (s.groupCount.get().n >= MAX_ERROR_GROUPS) continue; // table full: drop new groups
          s.groupInsert.run(fp, app, ev.process, ev.name, frames.join('\n'), ev.message, ev.stack, installId, iso, iso, iso);
        } else {
          s.groupUpdate.run(iso, iso, ev.message, ev.stack, installId, iso, fp);
        }
        s.errVersion.run(fp, appVersion, iso);
        s.errDaily.run(fp, day);
        s.errInstall.run(fp, day, installId);
        const json = (v) => (v ? JSON.stringify(v) : null);
        s.sampleInsert.run(fp, iso, day, installId, app, appVersion, os, arch, ev.process, ev.source,
          ev.message, ev.stack, json(ev.crumbs), json(ev.context), json(ev.file));
        s.sampleTrim.run(fp, fp, MAX_SAMPLES_PER_GROUP);
      } else if (ev.kind === 'usage') {
        for (const [cmd, n] of ev.counts) s.usage.run(day, installId, app, cmd, n);
      } else if (ev.kind === 'file') {
        s.file.run(day, installId, app, ev.action, ev.format, ev.ok, ev.errorClass, ev.sizeBucket);
      }
      accepted += 1;
    }
  });
  return accepted;
}

const cache = new WeakMap();
function statements(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    active: db.prepare(`INSERT INTO active (day, install_id, app, app_version, os, arch) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (day, install_id, app) DO UPDATE SET app_version = excluded.app_version, os = excluded.os, arch = excluded.arch`),
    groupExists: db.prepare('SELECT 1 AS x FROM error_groups WHERE fingerprint = ?'),
    groupCount: db.prepare('SELECT count(*) AS n FROM error_groups'),
    groupInsert: db.prepare(`INSERT INTO error_groups (fingerprint, app, process, name, frames,
      sample_message, sample_stack, sample_install_id, sample_at, first_seen, last_seen, count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`),
    // The sample is kept until it is deleted (retention or by its install);
    // then the next occurrence becomes the new sample.
    groupUpdate: db.prepare(`UPDATE error_groups SET
      count = count + 1,
      first_seen = min(first_seen, ?1),
      last_seen = max(last_seen, ?2),
      sample_message = CASE WHEN sample_at IS NULL THEN ?3 ELSE sample_message END,
      sample_stack = CASE WHEN sample_at IS NULL THEN ?4 ELSE sample_stack END,
      sample_install_id = CASE WHEN sample_at IS NULL THEN ?5 ELSE sample_install_id END,
      sample_at = CASE WHEN sample_at IS NULL THEN ?6 ELSE sample_at END
      WHERE fingerprint = ?7`),
    errVersion: db.prepare(`INSERT INTO error_versions (fingerprint, app_version, count, last_seen) VALUES (?, ?, 1, ?)
      ON CONFLICT (fingerprint, app_version) DO UPDATE SET count = count + 1, last_seen = max(last_seen, excluded.last_seen)`),
    errDaily: db.prepare(`INSERT INTO error_daily (fingerprint, day, count) VALUES (?, ?, 1)
      ON CONFLICT (fingerprint, day) DO UPDATE SET count = count + 1`),
    errInstall: db.prepare('INSERT OR IGNORE INTO error_installs (fingerprint, day, install_id) VALUES (?, ?, ?)'),
    sampleInsert: db.prepare(`INSERT INTO error_samples (fingerprint, at, day, install_id, app, app_version, os, arch,
      process, source, message, stack, crumbs, context, file) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    sampleTrim: db.prepare(`DELETE FROM error_samples WHERE fingerprint = ? AND id NOT IN
      (SELECT id FROM error_samples WHERE fingerprint = ? ORDER BY at DESC, id DESC LIMIT ?)`),
    usage: db.prepare(`INSERT INTO usage (day, install_id, app, command, count) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (day, install_id, app, command) DO UPDATE SET count = count + excluded.count`),
    file: db.prepare(`INSERT INTO file_ops (day, install_id, app, action, format, ok, error_class, size_bucket, count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT (day, install_id, app, action, format, ok, error_class, size_bucket) DO UPDATE SET count = count + 1`),
  };
  cache.set(db, s);
  return s;
}

/** Deletes everything stored for one install id. Returns the number of rows touched. */
export function deleteInstall(db, installId) {
  return tx(db, () => {
    let n = 0;
    for (const t of ['active', 'usage', 'file_ops', 'error_installs', 'error_samples', 'error_reports']) {
      n += Number(db.prepare(`DELETE FROM ${t} WHERE install_id = ?`).run(installId).changes);
    }
    n += Number(
      db
        .prepare(`UPDATE error_groups SET sample_message = NULL, sample_stack = NULL,
          sample_install_id = NULL, sample_at = NULL WHERE sample_install_id = ?`)
        .run(installId).changes,
    );
    return n;
  });
}

/**
 * Retention: rows tied to an install id that are older than `days` are rolled
 * up into anonymous daily aggregates and deleted; error samples older than
 * that are cleared (error_groups) or deleted (error_samples). Aggregates stay.
 */
export function runRetention(db, now, days) {
  const cutoff = dayOf(new Date(now.getTime() - days * DAY_MS));
  return tx(db, () => {
    db.prepare(`INSERT INTO active_agg (day, app, app_version, os, arch, installs)
      SELECT day, app, app_version, os, arch, count(*) FROM active WHERE day < ? GROUP BY day, app, app_version, os, arch
      ON CONFLICT (day, app, app_version, os, arch) DO UPDATE SET installs = installs + excluded.installs`).run(cutoff);
    db.prepare(`INSERT INTO usage_agg (day, app, command, count, installs)
      SELECT day, app, command, sum(count), count(DISTINCT install_id) FROM usage WHERE day < ? GROUP BY day, app, command
      ON CONFLICT (day, app, command) DO UPDATE SET count = count + excluded.count, installs = installs + excluded.installs`).run(cutoff);
    db.prepare(`INSERT INTO file_ops_agg (day, app, action, format, ok, error_class, size_bucket, count)
      SELECT day, app, action, format, ok, error_class, size_bucket, sum(count) FROM file_ops WHERE day < ?
      GROUP BY day, app, action, format, ok, error_class, size_bucket
      ON CONFLICT (day, app, action, format, ok, error_class, size_bucket) DO UPDATE SET count = count + excluded.count`).run(cutoff);
    const deleted = {};
    for (const t of ['active', 'usage', 'file_ops', 'error_installs', 'error_samples', 'error_reports']) {
      deleted[t] = Number(db.prepare(`DELETE FROM ${t} WHERE day < ?`).run(cutoff).changes);
    }
    deleted.samples = Number(
      db
        .prepare(`UPDATE error_groups SET sample_message = NULL, sample_stack = NULL,
          sample_install_id = NULL, sample_at = NULL WHERE sample_at < ?`)
        .run(cutoff).changes,
    );
    return { cutoff, deleted };
  });
}

// ---------- handlers ----------

export async function handleDiagnostics(ctx, req, res, ipKey) {
  if (!ctx.limits.diagnostics.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });
  let raw;
  try {
    raw = await readBody(req, DIAG_MAX_BYTES);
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
  const v = validateBatch(data, ctx.now());
  if (v.field) return sendJson(res, 400, { ok: false, error: 'invalid', field: v.field });
  const accepted = ingest(ctx.db, v);
  return sendJson(res, 200, { ok: true, accepted, dropped: v.dropped + (v.events.length - accepted) });
}

export function handleDeleteInstall(ctx, req, res, ipKey, installId) {
  if (!ctx.limits.diagnostics.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });
  if (!UUID_V4.test(installId)) return sendJson(res, 400, { ok: false, error: 'invalid', field: 'installId' });
  deleteInstall(ctx.db, installId);
  // Same answer whether or not anything was stored.
  return sendJson(res, 200, { ok: true });
}
