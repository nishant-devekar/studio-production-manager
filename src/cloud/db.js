'use strict';
const { MIGRATIONS } = require('../server/schema');
// Gives a Durable Object's SQLite the same small interface the Node version uses.
function openCloudDatabase(storage) {
  const { sql } = storage;
  // Whole tables kept in memory. A write forgets the table it touches; an undone or unrecognised change forgets everything.
  const cache = new Map();
  const touched = (text) => { if (/^\s*(SELECT|PRAGMA)/i.test(text)) return; const m = /^\s*(?:INSERT INTO|UPDATE|DELETE FROM)\s+(\w+)/i.exec(text); if (m) cache.delete(m[1]); else cache.clear(); };
  const db = {
    prepare: (text) => ({
      all: (...a) => sql.exec(text, ...a).toArray(),
      get: (...a) => sql.exec(text, ...a).toArray()[0],
      run: (...a) => { touched(text); sql.exec(text, ...a).toArray(); return /^\s*INSERT/i.test(text) ? { lastInsertRowid: sql.exec('SELECT last_insert_rowid() id').one().id } : {}; },
    }),
    exec: (text) => { cache.clear(); sql.exec(text); },
    table: (name) => { if (!cache.has(name)) cache.set(name, sql.exec(`SELECT * FROM ${name}`).toArray().map(Object.freeze)); return cache.get(name); },
    transaction: (fn) => { try { return storage.transactionSync(fn); } catch (e) { cache.clear(); throw e; } },
    close() {},
  };
  // Tables starting with _ hold storage details and are not part of a backup.
  sql.exec(`CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS _blobs (path TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, n)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS _backups (name TEXT PRIMARY KEY, kind TEXT NOT NULL, created TEXT NOT NULL, schema INTEGER NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, files TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS _state (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, key)) WITHOUT ROWID;`);
  const version = Number(db.prepare("SELECT value FROM _meta WHERE key='schema'").get()?.value || 0);
  if (version > MIGRATIONS.length) throw new Error('This database was created by a newer version of the app.');
  for (let i = version; i < MIGRATIONS.length; i++) db.transaction(() => { sql.exec(MIGRATIONS[i]); db.prepare("INSERT INTO _meta VALUES ('schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(i + 1)); });
  return db;
}
// A Map kept in the database. Cloudflare stops the app when nobody is using it, which would empty a normal Map.
function storedMap(db, kind) {
  const read = (r) => JSON.parse(r.value);
  return {
    get: (k) => { const r = db.prepare('SELECT value FROM _state WHERE kind=? AND key=?').get(kind, k); return r && read(r); },
    set: (k, v) => { db.prepare('INSERT INTO _state VALUES (?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET value=excluded.value, at=excluded.at').run(kind, k, JSON.stringify(v), Date.now()); },
    delete: (k) => { db.prepare('DELETE FROM _state WHERE kind=? AND key=?').run(kind, k); },
    get size() { return db.prepare('SELECT COUNT(*) n FROM _state WHERE kind=?').get(kind).n; },
    [Symbol.iterator]: () => db.prepare('SELECT key, value FROM _state WHERE kind=?').all(kind).map((r) => [r.key, read(r)])[Symbol.iterator](),
  };
}
module.exports = { openCloudDatabase, storedMap };
