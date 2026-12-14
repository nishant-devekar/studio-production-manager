'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { MIGRATIONS, SCHEMA_VERSION } = require('./schema');

// Adds db.transaction(fn): all or nothing, and it can be nested.
function withTransactions(db) {
  let depth = 0;
  db.table = (name) => db.prepare(`SELECT * FROM ${name}`).all();
  db.transaction = (fn) => {
    const sp = depth ? `s${depth}` : null; db.exec(sp ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE'); depth++;
    try { const r = fn(); db.exec(sp ? `RELEASE ${sp}` : 'COMMIT'); return r; } catch (e) { db.exec(sp ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK'); throw e; } finally { depth--; }
  };
  return db;
}
function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > MIGRATIONS.length) throw new Error('This database was created by a newer version of the app. Please update the app.');
    if (version > 0 && version < MIGRATIONS.length) db.prepare('VACUUM INTO ?').run(`${file}.before-v${MIGRATIONS.length}-${Date.now()}`);
    for (let i = version; i < MIGRATIONS.length; i++) {
      db.exec('BEGIN IMMEDIATE');
      try { db.exec(MIGRATIONS[i]); db.exec(`PRAGMA user_version=${i + 1}`); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    return withTransactions(db);
  } catch (e) { db.close(); throw e; }
}
module.exports = { openDatabase, withTransactions, SCHEMA_VERSION };
