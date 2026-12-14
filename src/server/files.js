'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, SCHEMA_VERSION } = require('./db');
const { AppError } = require('./money');

const EXT = ['pdf', 'xlsx', 'csv', 'docx', 'jpg', 'jpeg', 'png'];
const FOLDER = { project: 'projects', vendor: 'vendors', bid: 'bids', task: 'documents' };
const KEEP_AUTO = 14;
const BACKUP_RE = /^SPM-\d{8}-\d{9}-(manual|auto|safety)$/;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const makeDirs = (root) => { for (const d of ['database/backups', 'attachments/projects', 'attachments/vendors', 'attachments/bids', 'attachments/documents', 'exports', 'logs']) fs.mkdirSync(path.join(root, d), { recursive: true }); };

function createFiles(ctx, services, log = () => {}) {
  const { internal: I } = services; const dbFile = path.join(ctx.root, 'database', 'studio_manager.db'); const attRoot = path.join(ctx.root, 'attachments'); const defaultBackups = path.join(ctx.root, 'database', 'backups');

  // ---------- attachments ----------
  function copyIn(entity, id, source) {
    if (!Object.hasOwn(FOLDER, entity)) throw new AppError('Files cannot be attached to this record.');
    I.get(`${entity}s`, id, 'Record');
    const ext = path.extname(source).slice(1).toLowerCase(); if (!EXT.includes(ext)) throw new AppError('Attach a PDF, XLSX, CSV, DOCX, JPG or PNG file.');
    const st = fs.statSync(source); if (!st.isFile()) throw new AppError('Choose a file.');
    const rel = path.posix.join(FOLDER[entity], `${crypto.randomUUID()}.${ext}`); fs.copyFileSync(source, path.join(attRoot, rel), fs.constants.COPYFILE_EXCL);
    return { rel, name: path.basename(source), size: st.size };
  }
  function attach({ entity, id }, sources) {
    return I.tx(() => sources.map((s) => { const f = copyIn(entity, id, s); const r = I.run('INSERT INTO attachments(entity,entity_id,file_name,stored_path,size) VALUES (?,?,?,?,?)', entity, Number(id), f.name, f.rel, f.size); I.audit(entity, Number(id), 'attached', null, null, f.name); return Number(r.lastInsertRowid); }));
  }
  function attachmentPath(id) { const a = I.get('attachments', id, 'Attachment'); const p = path.resolve(attRoot, a.stored_path); if (!p.startsWith(attRoot + path.sep)) throw new AppError('This attachment path is not valid.'); if (!fs.existsSync(p)) throw new AppError('The attached file is missing from the attachments folder.'); return p; }
  function replaceAttachment(id, source) {
    const a = I.get('attachments', id, 'Attachment'); const f = copyIn(a.entity, a.entity_id, source);
    I.tx(() => { I.run('UPDATE attachments SET file_name=?, stored_path=?, size=? WHERE id=?', f.name, f.rel, f.size, a.id); I.audit(a.entity, a.entity_id, 'attachment replaced', null, a.file_name, f.name); });
    fs.rmSync(path.join(attRoot, a.stored_path), { force: true }); return a.id;
  }
  function removeAttachment(id) {
    const a = I.get('attachments', id, 'Attachment');
    I.tx(() => { I.run('DELETE FROM attachments WHERE id=?', a.id); I.audit(a.entity, a.entity_id, 'attachment removed', null, a.file_name, null); });
    fs.rmSync(path.join(attRoot, a.stored_path), { force: true }); return a.id;
  }

  // ---------- backup ----------
  const folder = () => I.settings().backup_folder || defaultBackups;
  function setFolder(dir) { fs.accessSync(dir, fs.constants.W_OK); I.run("UPDATE settings SET value=? WHERE key='backup_folder'", dir === defaultBackups ? '' : dir); return dir; }
  function checkDb(file) {
    const d = new DatabaseSync(file, { readOnly: true });
    try {
      const r = d.prepare('PRAGMA integrity_check').all().map((x) => x.integrity_check); const fk = d.prepare('PRAGMA foreign_key_check').all(); const version = d.prepare('PRAGMA user_version').get().user_version;
      const known = d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('projects','tasks','bids','cost_entries')").get().n === 4;
      return { ok: r.length === 1 && r[0] === 'ok' && !fk.length && known, version, detail: r[0] !== 'ok' ? r.join('; ') : fk.length ? `${fk.length} broken links between records` : known ? 'No problems found' : 'Not a Studio Production Manager database' };
    } finally { d.close(); }
  }
  function backup(kind = 'manual', target = folder()) {
    const d = new Date(); const p = (n, l = 2) => String(n).padStart(l, '0');
    const name = `SPM-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}-${kind}`;
    fs.mkdirSync(target, { recursive: true }); const tmp = path.join(target, `.${name}.partial`); fs.mkdirSync(tmp);
    try {
      const file = path.join(tmp, 'studio_manager.db'); ctx.db.prepare('VACUUM INTO ?').run(file);
      const c = checkDb(file); if (!c.ok) throw new AppError(`The backup failed its check: ${c.detail}`);
      fs.cpSync(attRoot, path.join(tmp, 'attachments'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify({ app: 'Studio Production Manager', created: d.toISOString(), kind, schema: c.version, sha256: sha(file) }, null, 2));
      fs.renameSync(tmp, path.join(target, name)); log(`Backup created: ${name}`);
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
    return { name, folder: target };
  }
  function backups() {
    const dirs = [...new Set([folder(), defaultBackups])]; const out = [];
    for (const dir of dirs) { let names = []; try { names = fs.readdirSync(dir); } catch { continue; }
      for (const n of names.filter((x) => BACKUP_RE.test(x))) try { const m = JSON.parse(fs.readFileSync(path.join(dir, n, 'manifest.json'), 'utf8')); out.push({ id: path.join(dir, n), name: n, folder: dir, kind: m.kind, created: m.created, size: fs.statSync(path.join(dir, n, 'studio_manager.db')).size }); } catch { /* incomplete backup folder */ } }
    return out.sort((a, b) => b.created.localeCompare(a.created));
  }
  function autoBackup() {
    if (I.settings().auto_backup !== 'on') return null; const day = new Date().toDateString();
    if (backups().some((b) => b.kind === 'auto' && new Date(b.created).toDateString() === day)) return null;
    let r; try { r = backup('auto'); } catch (e) { if (folder() === defaultBackups) throw e; log(`Backup folder unavailable (${e.message}); used the default folder.`); r = backup('auto', defaultBackups); }
    for (const b of backups().filter((x) => x.kind === 'auto' && x.folder === r.folder).slice(KEEP_AUTO)) fs.rmSync(b.id, { recursive: true, force: true });
    return r;
  }
  function verify(dir) {
    const file = path.join(dir, 'studio_manager.db'); if (!fs.existsSync(file)) throw new AppError('This folder is not a Studio Production Manager backup.');
    let m; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { throw new AppError('This backup has no readable manifest.'); }
    if (sha(file) !== m.sha256) throw new AppError('This backup has been changed or damaged and cannot be restored.');
    const c = checkDb(file); if (!c.ok) throw new AppError(`This backup failed its check: ${c.detail}`);
    if (c.version > SCHEMA_VERSION) throw new AppError('This backup was made by a newer version of the app.'); return m;
  }
  function restore(dir) {
    verify(dir); const keepFolder = I.settings().backup_folder; const users = I.q('SELECT * FROM users'); const safety = backup('safety', defaultBackups);
    const oldDb = `${dbFile}.old`; const oldAtt = `${attRoot}.old`; for (const f of [oldDb, oldAtt]) fs.rmSync(f, { recursive: true, force: true });
    ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); ctx.db.close(); const wal = () => { for (const s of ['-wal', '-shm']) fs.rmSync(dbFile + s, { force: true }); };
    try {
      wal(); fs.renameSync(dbFile, oldDb); fs.renameSync(attRoot, oldAtt);
      fs.copyFileSync(path.join(dir, 'studio_manager.db'), dbFile); const a = path.join(dir, 'attachments'); if (fs.existsSync(a)) fs.cpSync(a, attRoot, { recursive: true });
      ctx.db = openDatabase(dbFile);
      // Accounts stay as they are now, so a restore cannot bring back an old password or a removed person.
      I.tx(() => { I.run('DELETE FROM users'); for (const u of users) I.run(`INSERT INTO users(${Object.keys(u).join(',')}) VALUES (${Object.keys(u).map(() => '?').join(',')})`, ...Object.values(u)); });
    } catch (e) {
      try { ctx.db.close(); } catch { /* already closed */ }
      log(`Restore failed, original data put back: ${e.stack}`); wal();
      if (fs.existsSync(oldDb)) { fs.rmSync(dbFile, { force: true }); fs.renameSync(oldDb, dbFile); }
      if (fs.existsSync(oldAtt)) { fs.rmSync(attRoot, { recursive: true, force: true }); fs.renameSync(oldAtt, attRoot); }
      ctx.db = openDatabase(dbFile); throw new AppError('The restore failed. Your existing data was put back unchanged.');
    }
    ctx.reporting = null; makeDirs(ctx.root); I.run("UPDATE settings SET value=? WHERE key='backup_folder'", keepFolder);
    for (const f of [oldDb, oldAtt]) fs.rmSync(f, { recursive: true, force: true }); log(`Restored ${dir}`); return { safety: safety.name };
  }
  return { attach, attachmentPath, replaceAttachment, removeAttachment, backup, backups, autoBackup, restore, verify, integrity: () => checkDb(dbFile), folder, setFolder, EXT };
}
module.exports = { createFiles, makeDirs };
