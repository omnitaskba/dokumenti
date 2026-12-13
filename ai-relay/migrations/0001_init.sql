-- dokumenti-ai: counters only. No scene text, no summaries, no raw IPs or
-- install ids are ever stored.

-- One row per UTC day, for the whole service.
-- `summaries` is also the global cap counter: it is raised when a request
-- reserves a slot and lowered again when the slot is refunded (declined or
-- upstream failure), so it counts delivered summaries plus calls in flight.
CREATE TABLE IF NOT EXISTS usage_daily (
  day             TEXT    PRIMARY KEY,          -- YYYY-MM-DD (UTC)
  requests        INTEGER NOT NULL DEFAULT 0,   -- valid POST /summary requests
  summaries       INTEGER NOT NULL DEFAULT 0,
  declined        INTEGER NOT NULL DEFAULT 0,
  upstream_errors INTEGER NOT NULL DEFAULT 0,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0
);

-- Per-install and per-IP daily quota counters.
-- kind: 'i' = install, 'p' = IP. key: hex SHA-256 of salt + value.
-- Rows older than yesterday are deleted by the Worker on the first request of
-- each UTC day.
CREATE TABLE IF NOT EXISTS quota (
  day   TEXT    NOT NULL,
  kind  TEXT    NOT NULL,
  key   TEXT    NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, key)
) WITHOUT ROWID;
