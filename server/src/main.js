// Entry point: opens the database, starts the HTTP server and the daily
// retention job.

import { createServer } from 'node:http';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { runRetention } from './diagnostics.js';

const config = loadConfig();
const db = openDb(config.dbPath);

if (!config.githubToken) console.log('warning: GITHUB_TOKEN is not set; /api/feedback will answer 502');
if (!config.adminPasswordHash) console.log('warning: ADMIN_PASSWORD_HASH is not set; /admin login is disabled');
if (!config.sessionSecret) console.log('warning: SESSION_SECRET is not set; admin sessions end on restart');

const server = createServer(createApp({ db, config }));
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;

function retention() {
  try {
    const r = runRetention(db, new Date(), config.retentionDays);
    console.log(`retention: cutoff ${r.cutoff}, deleted ${JSON.stringify(r.deleted)}`);
  } catch (e) {
    console.log(`retention failed: ${e?.message}`);
  }
}
retention();
const timer = setInterval(retention, 24 * 3600_000);
timer.unref();

server.listen(config.port, config.host, () => {
  console.log(`dokumenti-server listening on ${config.host}:${config.port}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
