'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { AppError } = require('../server/money');
const { SCHEMA_VERSION } = require('../server/schema');
const { day, stamp } = require('../server/clock');
const { FOLDER, KEEP_AUTO, BACKUP_RE, EXT, checkFile } = require('../server/file-rules');
const tar = require('./tar');

const CHUNK = 1024 * 1024; const LIMIT = 1024 ** 3; // the free plan allows 1 GB per database
// Parents before children, so rows can be put back in this order and removed in reverse. Accounts are never in a backup.
const TABLES = ['settings', 'projects', 'artists', 'vendors', 'exchange_rates', 'shots', 'tasks', 'eta_revisions', 'bids', 'bid_revisions', 'cost_entries', 'attachments', 'audit_log'];
const FILE_RE = new RegExp(`^(${Object.values(FOLDER).join('|')})/[0-9a-f-]{36}\\.(${EXT.join('|')})$`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Attachments and backups stored inside the Durable Object's own database.
function createCloudFiles(ctx, services, log = () => {}) {
  const { internal: I } = services; const { db } = ctx; const tx = (fn) => db.transaction(fn);
  const has = (p) => !!I.one('SELECT 1 x FROM _blobs WHERE path=? LIMIT 1', p);
  const putPart = (p, n, data) => I.run('INSERT INTO _blobs(path,n,data) VALUES (?,?,?)', p, n, data);
  const put = (p, data) => { for (let n = 0, i = 0; i === 0 || i < data.length; n++, i += CHUNK) putPart(p, n, data.subarray(i, i + CHUNK)); };
  function* parts(p) { for (let n = 0; ; n++) { const r = I.one('SELECT data FROM _blobs WHERE path=? AND n=?', p, n); if (!r) return; yield Buffer.from(r.data); } }
  const read = (p) => Buffer.concat([...parts(p)]);
  const drop = (p) => I.run('DELETE FROM _blobs WHERE path=?', p);
  // Frees files that no record and no backup needs any more.
  function tidy() {
    const keep = new Set(I.q('SELECT stored_path p FROM attachments').map((r) => r.p));
    for (const b of I.q('SELECT name, files FROM _backups')) { keep.add(`backup/${b.name}`); for (const [f] of JSON.parse(b.files)) keep.add(f); }
    for (const { path: p } of I.q('SELECT path FROM _blobs WHERE n=0')) if (!keep.has(p) && !p.startsWith('import/')) drop(p);
  }
  const room = (n) => { if (ctx.size() + n > LIMIT * 0.95) throw new AppError('Storage is full. Delete old backups or attachments first.'); };

  // ---------- attachments ----------
  function copyIn(entity, id, { name, data }) { const ext = checkFile(I, entity, id, name); room(data.length); const rel = `${FOLDER[entity]}/${crypto.randomUUID()}.${ext}`; put(rel, data); return { rel, name, size: data.length }; }
  const attach = ({ entity, id }, files) => tx(() => files.map((s) => { const f = copyIn(entity, id, s); const n = Number(I.run('INSERT INTO attachments(entity,entity_id,file_name,stored_path,size) VALUES (?,?,?,?,?)', entity, Number(id), f.name, f.rel, f.size).lastInsertRowid); I.audit(entity, Number(id), 'attached', null, null, f.name); return n; }));
  function replaceAttachment(id, item) {
    const a = I.get('attachments', id, 'Attachment');
    return tx(() => { const f = copyIn(a.entity, a.entity_id, item); I.run('UPDATE attachments SET file_name=?, stored_path=?, size=? WHERE id=?', f.name, f.rel, f.size, a.id); I.audit(a.entity, a.entity_id, 'attachment replaced', null, a.file_name, f.name); tidy(); return a.id; });
  }
  function removeAttachment(id) { const a = I.get('attachments', id, 'Attachment'); return tx(() => { I.run('DELETE FROM attachments WHERE id=?', a.id); I.audit(a.entity, a.entity_id, 'attachment removed', null, a.file_name, null); tidy(); return a.id; }); }
  function readAttachment(id) { const a = I.get('attachments', id, 'Attachment'); if (!has(a.stored_path)) throw new AppError('The attached file is missing.'); return read(a.stored_path); }

  // ---------- backups ----------
  // A backup is every record as compressed JSON. Attached files never change, so a backup lists them instead of copying them.
  const record = (id) => { const r = I.one('SELECT * FROM _backups WHERE name=?', id); if (!r) throw new AppError('This backup is no longer in the list.'); return { ...r, files: JSON.parse(r.files) }; };
  function backup(kind = 'manual') {
    const now = new Date(); const name = `SPM-${stamp(now)}-${kind}`;
    const data = zlib.gzipSync(JSON.stringify(Object.fromEntries(TABLES.map((t) => [t, I.q(`SELECT * FROM ${t}`)])))); if (kind !== 'safety') room(data.length);
    tx(() => { put(`backup/${name}`, data); I.run('INSERT INTO _backups VALUES (?,?,?,?,?,?,?)', name, kind, now.toISOString(), SCHEMA_VERSION, sha(data), data.length, JSON.stringify(I.q('SELECT stored_path p, size s FROM attachments').map((r) => [r.p, r.s]))); });
    verify(name); log(`Backup created: ${name}`); return { name, folder: 'This app' };
  }
  const backups = () => I.q('SELECT * FROM _backups ORDER BY created DESC').map((b) => { const f = JSON.parse(b.files); return { id: b.name, name: b.name, kind: b.kind, created: b.created, size: b.size, files: f.length, filesSize: f.reduce((n, [, s]) => n + s, 0) }; });
  function removeBackup(id) { record(id); tx(() => { I.run('DELETE FROM _backups WHERE name=?', id); tidy(); }); log(`Backup deleted: ${id}`); return true; }
  function autoBackup() {
    if (I.settings().auto_backup !== 'on') return null; const autos = () => backups().filter((b) => b.kind === 'auto'); const today = day();
    if (autos().some((b) => day(new Date(b.created)) === today)) return null;
    const r = backup('auto'); for (const b of autos().slice(KEEP_AUTO)) removeBackup(b.id); return r;
  }
  function open(data, m) {
    if (sha(data) !== m.sha256) throw new AppError('This backup has been changed or damaged and cannot be restored.');
    if (!(m.schema <= SCHEMA_VERSION)) throw new AppError('This backup was made by a newer version of the app.');
    let t; try { t = JSON.parse(zlib.gunzipSync(data)); } catch { throw new AppError('This backup could not be read.'); }
    if (!TABLES.every((k) => Array.isArray(t[k]))) throw new AppError('This is not a Studio Production Manager backup.'); return t;
  }
  function verify(id) { const b = record(id); const t = open(read(`backup/${id}`), b); for (const [f] of b.files) if (!has(f)) throw new AppError('A file attached in this backup is missing.'); return t; }
  function restore(id) {
    const t = verify(id); const safety = backup('safety');
    try {
      tx(() => {
        for (const k of [...TABLES].reverse()) I.run(`DELETE FROM ${k}`);
        for (const k of TABLES) { const cols = I.q(`PRAGMA table_info(${k})`).map((c) => c.name); for (const r of t[k]) { const use = cols.filter((c) => c in r); I.run(`INSERT INTO ${k}(${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`, ...use.map((c) => r[c])); } }
      });
    } catch (e) { log(`Restore failed, nothing was changed: ${e.stack}`); throw new AppError('The restore failed. Your existing data is unchanged.'); }
    ctx.reporting = null; log(`Restored ${id}`); return { safety: safety.name };
  }
  // One .tar file with the records and every attached file, sent piece by piece.
  function download(id) {
    const b = record(id); verify(id); const manifest = Buffer.from(JSON.stringify({ app: 'Studio Production Manager', name: b.name, created: b.created, kind: b.kind, schema: b.schema, sha256: b.sha256 }, null, 2));
    return tar.pack((function* () { yield ['manifest.json', manifest.length, [manifest]]; yield ['data.json.gz', b.size, parts(`backup/${id}`)]; for (const [f, size] of b.files) yield [`attachments/${f}`, size, parts(f)]; }()));
  }
  async function upload(stream) {
    let m; let data; const files = [];
    try {
      for await (const e of tar.unpack(stream)) {
        if (e.name === 'manifest.json') { if (e.size > 1e4) throw new AppError('This is not a Studio Production Manager backup.'); m = JSON.parse(await e.all()); }
        else if (e.name === 'data.json.gz') { if (e.size > 25 * CHUNK) throw new AppError('This backup is too large.'); data = await e.all(); }
        else {
          const f = e.name.replace(/^attachments\//, ''); if (f === e.name || !FILE_RE.test(f) || !data) throw new AppError('This is not a Studio Production Manager backup.');
          files.push([f, e.size]); if (has(f)) { await e.skip(); continue; } room(e.size); let n = 0; for await (const p of e.parts(CHUNK)) putPart(f, n++, p); if (!n) putPart(f, 0, Buffer.alloc(0));
        }
      }
      if (!m || !data || m.app !== 'Studio Production Manager' || !BACKUP_RE.test(m.name) || Number.isNaN(Date.parse(m.created))) throw new AppError('This is not a Studio Production Manager backup.');
      if (I.one('SELECT 1 x FROM _backups WHERE name=?', m.name)) throw new AppError('This backup is already in the list.');
      const t = open(data, m); const got = new Set(files.map(([f]) => f)); if (t.attachments.some((a) => !got.has(a.stored_path))) throw new AppError('This backup file is incomplete.');
      tx(() => { put(`backup/${m.name}`, data); I.run('INSERT INTO _backups VALUES (?,?,?,?,?,?,?)', m.name, BACKUP_RE.exec(m.name)[1], new Date(m.created).toISOString(), m.schema, m.sha256, data.length, JSON.stringify(files)); });
      log(`Backup uploaded: ${m.name}`); return m.name;
    } catch (e) { tidy(); if (e instanceof AppError) throw e; log(`Backup upload failed: ${e.stack}`); throw new AppError('This backup file could not be read.'); }
  }
  function integrity() {
    const r = I.q('PRAGMA quick_check').map((x) => x.quick_check); const fk = I.q('PRAGMA foreign_key_check'); const lost = I.q('SELECT stored_path p FROM attachments').filter((a) => !has(a.p)).length;
    return { ok: r[0] === 'ok' && !fk.length && !lost, detail: r[0] !== 'ok' ? r.join('; ') : fk.length ? `${fk.length} broken links between records` : lost ? `${lost} attached files are missing` : 'No problems found' };
  }

  // Files chosen for import wait here between the preview and the import itself.
  const stash = {
    set: (k, v) => tx(() => { put(`import/${k}`, zlib.gzipSync(JSON.stringify({ at: Date.now(), v }))); }),
    get: (k) => { const p = `import/${k}`; if (!has(p)) return undefined; const x = JSON.parse(zlib.gunzipSync(read(p))); if (x.at < Date.now() - 864e5) { drop(p); return undefined; } return x.v; },
    delete: (k) => drop(`import/${k}`), keys: () => I.q("SELECT path FROM _blobs WHERE n=0 AND substr(path,1,7)='import/'").map((r) => r.path.slice(7))[Symbol.iterator](),
    get size() { return [...this.keys()].length; },
  };
  const housekeeping = () => { for (const k of [...stash.keys()]) stash.get(k); I.run("DELETE FROM _state WHERE at < ?", Date.now() - 864e5); tidy(); };
  return { stash, attach, readAttachment, replaceAttachment, removeAttachment, backup, backups, removeBackup, autoBackup, restore, verify, integrity, download, upload, housekeeping, folder: () => 'This app', usage: () => ({ used: ctx.size(), limit: LIMIT }), EXT, TABLES };
}
module.exports = { createCloudFiles };
