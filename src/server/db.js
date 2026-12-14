'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const TASK_STATUSES = ['Unassigned', 'Assigned', 'In Progress', 'Submitted', 'Under Review', 'Client Feedback', 'Revision', 'Approved', 'Completed', 'On Hold', 'Cancelled'];
const BID_STATUSES = ['Received', 'Under Review', 'Negotiation', 'Revised', 'Approved', 'Rejected', 'On Hold'];
const PROJECT_STATUSES = ['Upcoming', 'Active', 'On Hold', 'Completed', 'Archived'];
const DEPARTMENTS = ['Matchmove', 'Rotoanim'];
const PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'];
const UNITS = ['Days', 'Hours', 'Frames', 'Shots'];
const inList = (l) => `(${l.map((x) => `'${x}'`).join(',')})`;
const TS = `created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), archived_at TEXT`;

// Append new migrations to this list. Never edit one that has shipped.
const MIGRATIONS = [`
CREATE TABLE projects (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name))>0), client TEXT, manager TEXT,
  start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ${inList(PROJECT_STATUSES)}),
  budget_minor INTEGER CHECK (budget_minor>=0), budget_currency TEXT NOT NULL DEFAULT 'INR' CHECK (budget_currency IN ('INR','USD')),
  description TEXT, notes TEXT, ${TS});
CREATE UNIQUE INDEX ux_project_name ON projects(name);
CREATE TABLE artists (
  id INTEGER PRIMARY KEY, artist_name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(artist_name))>0), designation TEXT,
  department TEXT NOT NULL CHECK (department IN ${inList(DEPARTMENTS)}), ${TS});
CREATE UNIQUE INDEX ux_artist_active ON artists(artist_name) WHERE archived_at IS NULL;
CREATE TABLE vendors (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name))>0), company TEXT, contact_person TEXT,
  email TEXT, phone TEXT, location TEXT, specialization TEXT,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Inactive')), notes TEXT, ${TS});
CREATE UNIQUE INDEX ux_vendor_active ON vendors(name) WHERE archived_at IS NULL;
CREATE TABLE shots (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  sequence TEXT NOT NULL COLLATE NOCASE, shot_number TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(shot_number))>0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (project_id, sequence, shot_number));
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, shot_id INTEGER NOT NULL REFERENCES shots(id) ON DELETE RESTRICT,
  department TEXT NOT NULL CHECK (department IN ${inList(DEPARTMENTS)}), description TEXT,
  artist_id INTEGER REFERENCES artists(id) ON DELETE RESTRICT, vendor_id INTEGER REFERENCES vendors(id) ON DELETE RESTRICT,
  assignment_date TEXT, start_date TEXT, original_eta TEXT, revised_eta TEXT, submitted_date TEXT, approved_date TEXT, completion_date TEXT,
  priority TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ${inList(PRIORITIES)}),
  status TEXT NOT NULL DEFAULT 'Unassigned' CHECK (status IN ${inList(TASK_STATUSES)}),
  bid_qty_milli INTEGER, bid_unit TEXT, bid_cost_minor INTEGER CHECK (bid_cost_minor>=0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR','USD')), notes TEXT, ${TS});
CREATE INDEX ix_task_shot ON tasks(shot_id); CREATE INDEX ix_task_artist ON tasks(artist_id);
CREATE TRIGGER tr_original_eta BEFORE UPDATE OF original_eta ON tasks
  WHEN OLD.original_eta IS NOT NULL AND NEW.original_eta IS NOT OLD.original_eta
  BEGIN SELECT RAISE(ABORT,'The original ETA cannot be changed.'); END;
CREATE TABLE eta_revisions (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  old_eta TEXT, new_eta TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE bids (
  id INTEGER PRIMARY KEY, shot_id INTEGER NOT NULL REFERENCES shots(id) ON DELETE RESTRICT,
  department TEXT NOT NULL CHECK (department IN ${inList(DEPARTMENTS)}), task_description TEXT,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  received_date TEXT NOT NULL, submission_date TEXT, reference TEXT, qty_milli INTEGER, unit TEXT, unit_rate_minor INTEGER,
  received_minor INTEGER NOT NULL CHECK (received_minor>=0), currency TEXT NOT NULL CHECK (currency IN ('INR','USD')),
  revised_minor INTEGER, negotiated_minor INTEGER, approved_minor INTEGER,
  status TEXT NOT NULL DEFAULT 'Received' CHECK (status IN ${inList(BID_STATUSES)}), approved_date TEXT, notes TEXT,
  rate_e4 INTEGER CHECK (rate_e4>0), rate_date TEXT, rate_notes TEXT, received_converted INTEGER, approved_converted INTEGER, ${TS},
  CHECK ((status='Approved') = (approved_minor IS NOT NULL)));
CREATE INDEX ix_bid_shot ON bids(shot_id); CREATE INDEX ix_bid_vendor ON bids(vendor_id);
CREATE TRIGGER tr_received_bid BEFORE UPDATE OF received_minor, currency ON bids
  WHEN NEW.received_minor IS NOT OLD.received_minor OR NEW.currency IS NOT OLD.currency
  BEGIN SELECT RAISE(ABORT,'The original received bid cannot be changed.'); END;
CREATE TABLE bid_revisions (
  id INTEGER PRIMARY KEY, bid_id INTEGER NOT NULL REFERENCES bids(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('received','revised','negotiated','approved','withdrawn')),
  amount_minor INTEGER NOT NULL, currency TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cost_entries (
  id INTEGER PRIMARY KEY, shot_id INTEGER NOT NULL REFERENCES shots(id) ON DELETE RESTRICT,
  department TEXT NOT NULL CHECK (department IN ${inList(DEPARTMENTS)}), bid_id INTEGER REFERENCES bids(id) ON DELETE RESTRICT,
  description TEXT, cost_date TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK (amount_minor>0),
  currency TEXT NOT NULL CHECK (currency IN ('INR','USD')), rate_e4 INTEGER, rate_date TEXT, rate_notes TEXT, converted_minor INTEGER,
  voided_at TEXT, void_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TRIGGER tr_cost_fixed BEFORE UPDATE OF amount_minor, currency, rate_e4, converted_minor ON cost_entries
  BEGIN SELECT RAISE(ABORT,'Recorded costs cannot be edited. Void the entry and add a new one.'); END;
CREATE TABLE exchange_rates (
  id INTEGER PRIMARY KEY, rate_date TEXT NOT NULL, rate_e4 INTEGER NOT NULL CHECK (rate_e4>0), notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL CHECK (entity IN ('project','vendor','bid','task')), entity_id INTEGER NOT NULL,
  file_name TEXT NOT NULL, stored_path TEXT NOT NULL UNIQUE, size INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL, action TEXT NOT NULL, field TEXT, old_value TEXT, new_value TEXT,
  note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX ix_audit ON audit_log(entity, entity_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings VALUES ('reporting_currency','INR'),('backup_folder',''),('auto_backup','on');
`, `
CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('Admin','Producer','Coordinator','Viewer')), password_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0, last_login TEXT, disabled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
ALTER TABLE audit_log ADD COLUMN user_name TEXT;
ALTER TABLE eta_revisions ADD COLUMN user_name TEXT;
ALTER TABLE bid_revisions ADD COLUMN user_name TEXT;
ALTER TABLE cost_entries ADD COLUMN user_name TEXT;
`];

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
    return db;
  } catch (e) { db.close(); throw e; }
}
module.exports = { openDatabase, SCHEMA_VERSION: MIGRATIONS.length, TASK_STATUSES, BID_STATUSES, PROJECT_STATUSES, DEPARTMENTS, PRIORITIES, UNITS };
