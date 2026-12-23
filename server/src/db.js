// SQLite storage via the built-in node:sqlite module (no native dependency).
//
// Model: "raw" tables carry an install id and a day; they are deleted by the
// retention job (after being rolled up into anonymous *_agg tables) and by
// DELETE /api/diagnostics/<installId>. Error groups and their per-day and
// per-version counters are anonymous aggregates; the one sample message/stack
// per group remembers which install it came from so it can be deleted too.
// error_reports holds the detailed reports users chose to send from the app's "Send a report?" offer (POST
// /api/report): latest 10 per fingerprint, deleted by retention (day) and, when they carry one, by their install id
// (install_id is NULL for a report sent with diagnostics off). They never change the error groups or counters.
// No table has a column for an IP address or a User-Agent.
// install_counts is filled by the update check (GET /api/updates/<app>?…&first=1&daily=1): anonymous daily
// totals only, keyed by the server's UTC day, app, version, platform and arch; no install id, no time of day.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS active (
  day TEXT NOT NULL, install_id TEXT NOT NULL, app TEXT NOT NULL,
  app_version TEXT NOT NULL, os TEXT NOT NULL, arch TEXT NOT NULL,
  PRIMARY KEY (day, install_id, app)
);
CREATE INDEX IF NOT EXISTS active_install ON active (install_id);

CREATE TABLE IF NOT EXISTS active_agg (
  day TEXT NOT NULL, app TEXT NOT NULL, app_version TEXT NOT NULL,
  os TEXT NOT NULL, arch TEXT NOT NULL, installs INTEGER NOT NULL,
  PRIMARY KEY (day, app, app_version, os, arch)
);

CREATE TABLE IF NOT EXISTS error_groups (
  fingerprint TEXT PRIMARY KEY, app TEXT NOT NULL, process TEXT NOT NULL,
  name TEXT NOT NULL, frames TEXT NOT NULL,
  sample_message TEXT, sample_stack TEXT, sample_install_id TEXT, sample_at TEXT,
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS error_groups_sample ON error_groups (sample_install_id);

CREATE TABLE IF NOT EXISTS error_versions (
  fingerprint TEXT NOT NULL, app_version TEXT NOT NULL,
  count INTEGER NOT NULL, last_seen TEXT NOT NULL,
  PRIMARY KEY (fingerprint, app_version)
);

CREATE TABLE IF NOT EXISTS error_daily (
  fingerprint TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (fingerprint, day)
);

CREATE TABLE IF NOT EXISTS error_installs (
  fingerprint TEXT NOT NULL, day TEXT NOT NULL, install_id TEXT NOT NULL,
  PRIMARY KEY (fingerprint, day, install_id)
);
CREATE INDEX IF NOT EXISTS error_installs_install ON error_installs (install_id);

-- Latest full samples per error group (at most 5 per fingerprint, trimmed on insert). Tied to an install id:
-- deleted by retention (day) and by DELETE /api/diagnostics/<installId>. crumbs/context/file: JSON text or NULL.
CREATE TABLE IF NOT EXISTS error_samples (
  id INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL, at TEXT NOT NULL, day TEXT NOT NULL, install_id TEXT NOT NULL,
  app TEXT NOT NULL, app_version TEXT NOT NULL, os TEXT NOT NULL, arch TEXT NOT NULL,
  process TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL, stack TEXT NOT NULL,
  crumbs TEXT, context TEXT, file TEXT
);
CREATE INDEX IF NOT EXISTS error_samples_fp ON error_samples (fingerprint, at);
CREATE INDEX IF NOT EXISTS error_samples_install ON error_samples (install_id);

-- Detailed reports the user chose to send (POST /api/report), at most 10 per fingerprint (trimmed on insert).
-- install_id: NULL unless diagnostics were on. Deleted by retention (day) and by DELETE /api/diagnostics/<installId>.
-- crumbs/context/file/extra: JSON text or NULL; note: the user's own words (scrubbed) or NULL.
CREATE TABLE IF NOT EXISTS error_reports (
  id INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL, at TEXT NOT NULL, day TEXT NOT NULL, install_id TEXT,
  app TEXT NOT NULL, app_version TEXT NOT NULL, build TEXT NOT NULL DEFAULT '', os TEXT NOT NULL, arch TEXT NOT NULL,
  locale TEXT NOT NULL, process TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL, message TEXT NOT NULL, stack TEXT NOT NULL,
  crumbs TEXT, context TEXT, file TEXT, extra TEXT, note TEXT
);
CREATE INDEX IF NOT EXISTS error_reports_fp ON error_reports (fingerprint, at);
CREATE INDEX IF NOT EXISTS error_reports_install ON error_reports (install_id);

CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL, install_id TEXT NOT NULL, app TEXT NOT NULL,
  command TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (day, install_id, app, command)
);
CREATE INDEX IF NOT EXISTS usage_install ON usage (install_id);

CREATE TABLE IF NOT EXISTS usage_agg (
  day TEXT NOT NULL, app TEXT NOT NULL, command TEXT NOT NULL,
  count INTEGER NOT NULL, installs INTEGER NOT NULL,
  PRIMARY KEY (day, app, command)
);

CREATE TABLE IF NOT EXISTS file_ops (
  day TEXT NOT NULL, install_id TEXT NOT NULL, app TEXT NOT NULL,
  action TEXT NOT NULL, format TEXT NOT NULL, ok INTEGER NOT NULL,
  error_class TEXT NOT NULL, size_bucket TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (day, install_id, app, action, format, ok, error_class, size_bucket)
);
CREATE INDEX IF NOT EXISTS file_ops_install ON file_ops (install_id);

CREATE TABLE IF NOT EXISTS file_ops_agg (
  day TEXT NOT NULL, app TEXT NOT NULL, action TEXT NOT NULL, format TEXT NOT NULL,
  ok INTEGER NOT NULL, error_class TEXT NOT NULL, size_bucket TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, app, action, format, ok, error_class, size_bucket)
);

CREATE TABLE IF NOT EXISTS feedback_log (
  id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, day TEXT NOT NULL,
  app TEXT NOT NULL, type TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_day ON feedback_log (day);

CREATE TABLE IF NOT EXISTS install_counts (
  day TEXT, app TEXT, version TEXT, platform TEXT, arch TEXT,
  first INTEGER NOT NULL DEFAULT 0, daily INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, app, version, platform, arch)
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  return db;
}

/** Runs fn inside a transaction; rolls back on throw. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const dayOf = (date) => date.toISOString().slice(0, 10);
