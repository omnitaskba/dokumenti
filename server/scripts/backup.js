// Writes a consistent copy of the database (VACUUM INTO), safe while the
// server is running. Usage: npm run backup [-- /data/backups/file.db]

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const src = process.env.DB_PATH || '/data/dokumenti.db';
const stamp = new Date().toISOString().replace(/[:]/g, '').slice(0, 15);
const dest = process.argv[2] || `${dirname(src)}/backups/dokumenti-${stamp}.db`;
if (existsSync(dest)) {
  console.error(`${dest} exists`);
  process.exit(1);
}
mkdirSync(dirname(dest), { recursive: true });
const db = new DatabaseSync(src, { readOnly: true });
db.prepare('VACUUM INTO ?').run(dest);
db.close();
console.log(dest);
