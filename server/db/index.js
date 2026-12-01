// Data persistence layer: SQLite (node:sqlite) with WAL, foreign keys and an atomic tx() helper.
// All money-moving operations run inside tx() so ledger postings, holds and status changes
// commit together or not at all.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from '../config.js';

let db;
let depth = 0;

export function open(file = config.dbFile) {
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(readFileSync(join(ROOT, 'server/db/schema.sql'), 'utf8'));
  // Columns added after the first release (older database files get them here).
  addColumn('bank_accounts', 'status_message', 'TEXT'); // customer-facing status note (audit H17)
  addColumn('otp_challenges', 'cooldown_key', 'TEXT');   // resend cooldown key when not the destination (NS3)
  return db;
}
export const getDb = () => db || open();

const stmtCache = new Map();
const prep = sql => {
  let s = stmtCache.get(sql);
  if (!s || s.__db !== getDb()) { s = getDb().prepare(sql); s.__db = getDb(); stmtCache.set(sql, s); }
  return s;
};
export const one = (sql, ...p) => prep(sql).get(...p) ?? null;
export const all = (sql, ...p) => prep(sql).all(...p);
export const run = (sql, ...p) => prep(sql).run(...p);

/** Insert a row from an object. Values that are objects are JSON encoded. */
export function insert(table, row) {
  const keys = Object.keys(row);
  const vals = keys.map(k => (row[k] !== null && typeof row[k] === 'object') ? JSON.stringify(row[k]) : row[k]);
  run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...vals);
  return row;
}
export function update(table, id, patch, idCol = 'id') {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  const vals = keys.map(k => (patch[k] !== null && typeof patch[k] === 'object') ? JSON.stringify(patch[k]) : patch[k]);
  run(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE ${idCol} = ?`, ...vals, id);
}

/** Atomic unit of work. Nested calls use savepoints. */
export function tx(fn) {
  const d = getDb();
  const sp = 'sp' + depth;
  d.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const r = fn();
    depth--;
    d.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return r;
  } catch (e) {
    depth--;
    d.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}
export const json = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** Adds a column to an existing database when an older file lacks it (schema.sql only creates
 *  missing tables). Idempotent. */
export function addColumn(table, column, def) {
  if (!all(`PRAGMA table_info(${table})`).some(c => c.name === column)) getDb().exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
}

/** Deletes the rows of `table` matching `where` (with `params`) and, first, every row that refers
 *  to them through a foreign key, found by reflection (recursively). Only for removing records that
 *  never held money (abandoned sign-ups, audit P6); the caller checks that and runs it in tx(). */
export function cascadeDelete(table, where, params = [], depth = 0) {
  if (depth > 5) throw new Error('cascadeDelete: references nest too deep');
  for (const { name } of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    if (name === table) continue;
    for (const fk of all(`PRAGMA foreign_key_list(${name})`)) {
      if (fk.table !== table) continue;
      cascadeDelete(name, `${fk.from} IN (SELECT ${fk.to || 'id'} FROM ${table} WHERE ${where})`, params, depth + 1);
    }
  }
  run(`DELETE FROM ${table} WHERE ${where}`, ...params);
}
