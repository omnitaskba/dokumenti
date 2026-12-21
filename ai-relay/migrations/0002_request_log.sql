-- dokumenti-ai: one row per POST /summary request, for spotting misuse and
-- seeing where the app is used. No scene text, heading, script sample or
-- summary, no IP address and no raw install id are ever stored here.
-- Rows older than 90 days are deleted by the Worker's daily prune step.
CREATE TABLE IF NOT EXISTS request_log (
  id            INTEGER PRIMARY KEY,
  ts            TEXT    NOT NULL,             -- UTC, ISO 8601 to the second
  day           TEXT    NOT NULL,             -- YYYY-MM-DD (UTC), for pruning and queries
  country       TEXT,                         -- request.cf.country (2 letters), or NULL
  app_version   TEXT,                         -- appVersion as sent (only [0-9A-Za-z.+-], at most 40), or NULL
  os            TEXT,                         -- mac | windows | linux | other
  locale        TEXT,                         -- en | bs, or NULL
  outcome       TEXT    NOT NULL,             -- ok | declined | rate-limited-burst | rate-limited-daily |
                                              -- budget | invalid | upstream-error
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  install       TEXT                          -- first 8 hex chars of the salted install hash, or NULL
);
CREATE INDEX IF NOT EXISTS request_log_day ON request_log (day);

-- How many log rows were written per UTC day, so a flood of rejected requests
-- can write at most LOG_DAILY rows a day. Rows older than yesterday are pruned.
CREATE TABLE IF NOT EXISTS log_daily (
  day TEXT    PRIMARY KEY,
  n   INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
