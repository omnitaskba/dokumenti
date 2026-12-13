// A minimal stand-in for the D1 binding, backed by node:sqlite with the real
// migrations, so the counter SQL (upserts, RETURNING) runs for real.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  async all() { return this._all(); }
  async first() { return this._all().results[0] ?? null; }
  async run() { return this._all(); }
  _all() {
    const results = this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r }));
    return { success: true, results, meta: {} };
  }
}

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  return {
    raw: db,
    prepare(sql) { return new Stmt(db, sql); },
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => s._all());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    rows(sql, ...args) { return db.prepare(sql).all(...args).map((r) => ({ ...r })); },
  };
}
