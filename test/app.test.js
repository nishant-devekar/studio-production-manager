'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const ExcelJS = require('exceljs');
const { createBackend } = require('../src/server/backend');
const M = require('../src/server/money'); const io = require('../src/server/io'); const { reportPdf } = require('../src/server/pdf');

let dir, b, a;
const shift = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-')); b = createBackend(dir); a = b.api; });
afterEach(() => { try { b.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
const code = (c) => (e) => e.code === c;
function base() {
  const p = a.saveProject({ name: 'Project Alpha' }); const v = ['A', 'B', 'C'].map((n) => a.saveVendor({ name: `Vendor ${n}` })); const s = { project_id: p, sequence: '010', shot_number: '010_020', department: 'Matchmove' };
  return { p, v, s };
}

test('money is exact and never uses floating point', () => {
  assert.equal(M.money('1,234.56'), 123456); assert.equal(M.money(0.1 + 0.2), 30); assert.throws(() => M.money('1.234')); assert.throws(() => M.money('-5'));
  assert.equal(M.multiply(M.quantity('2.5'), M.money('1999.99')), 499998); assert.equal(M.convert(45000, 'USD', M.rate('85')), 3825000); assert.equal(M.convert(3825000, 'INR', 850000), 45000);
});
test('1 projects can be added and edited; duplicate names are refused', () => {
  const id = a.saveProject({ name: 'Alpha', budget: '100000.50' }); a.saveProject({ id, name: 'Alpha 2', budget: '5' });
  assert.equal(a.projects()[0].name, 'Alpha 2'); assert.equal(a.projects()[0].budget_minor, 500); assert.throws(() => a.saveProject({ name: 'alpha 2' }), code('INVALID')); assert.throws(() => a.saveProject({ name: 'X', start_date: '2026-02-31' }));
});
test('2-3 artists have three fields and two departments', () => {
  const id = a.saveArtist({ artist_name: 'Asha', designation: 'Lead', department: 'Matchmove', email: 'ignored@x.com' });
  assert.deepEqual(b.internal.q('PRAGMA table_info(artists)').map((c) => c.name), ['id', 'artist_name', 'designation', 'department', 'created_at', 'updated_at', 'archived_at']);
  assert.throws(() => a.saveArtist({ artist_name: 'B', department: 'Compositing' })); assert.throws(() => b.ctx.db.exec("INSERT INTO artists(artist_name,department) VALUES ('Z','Roto')")); assert.throws(() => a.saveArtist({ artist_name: 'asha', department: 'Rotoanim' }));
  a.setArchived({ entity: 'artist', id, archived: true, confirm: true }); assert.equal(a.meta().artists.length, 0); a.saveArtist({ artist_name: 'Asha', department: 'Rotoanim' });
});
test('4-5 assignment, ETA history, overdue rule, archived artists', () => {
  const { s } = base(); const ar = a.saveArtist({ artist_name: 'Asha', department: 'Matchmove' });
  const t = a.saveTask({ ...s, artist_id: ar, original_eta: shift(-5) }); let d = a.taskDetail({ id: t }); assert.equal(d.status, 'Assigned'); assert.equal(d.overdue, true); assert.equal(d.days_left, -5);
  a.patchTasks({ ids: [t], patch: { status: 'Submitted' } }); assert.equal(a.taskDetail({ id: t }).overdue, true, 'late until approved');
  assert.throws(() => a.reviseEta({ task_id: t, new_eta: shift(3) }), /Reason/); a.reviseEta({ task_id: t, new_eta: shift(3), reason: 'New plate' }); a.reviseEta({ task_id: t, new_eta: shift(6), reason: 'Feedback' });
  d = a.taskDetail({ id: t }); assert.equal(d.original_eta, shift(-5)); assert.equal(d.revised_eta, shift(6)); assert.equal(d.eta_history.length, 2); assert.equal(d.overdue, false); assert.equal(d.slip_days, 11);
  assert.throws(() => b.ctx.db.exec(`UPDATE tasks SET original_eta='2020-01-01' WHERE id=${t}`), /original ETA/);
  a.patchTasks({ ids: [t], patch: { status: 'Completed' } }); assert.equal(a.taskDetail({ id: t }).completion_date, shift(0)); a.patchTasks({ ids: [t], patch: { status: 'Revision' } }); assert.equal(a.taskDetail({ id: t }).completion_date, null);
  assert.throws(() => a.setArchived({ entity: 'artist', id: ar, archived: true }), code('CONFIRM')); a.setArchived({ entity: 'artist', id: ar, archived: true, confirm: true });
  assert.equal(a.tasks()[0].artist, 'Asha'); assert.throws(() => a.saveTask({ ...s, artist_id: ar }), /archived/); a.saveArtist({ id: ar, artist_name: 'Asha R', department: 'Matchmove' }); assert.equal(a.tasks()[0].artist, 'Asha R');
});
test('6-13 bids, comparison, approval, costs and currency, using the spec example', () => {
  const { v, s } = base(); a.addRate({ rate_date: '2026-01-01', rate: '85' });
  const on = { received_date: '2026-02-01' };
  const A = a.addBid({ ...s, ...on, vendor_id: v[0], qty: '5', unit: 'Days', unit_rate: '5000' }); const B = a.addBid({ ...s, ...on, vendor_id: v[1], amount: '28000' }); const C = a.addBid({ ...s, ...on, vendor_id: v[2], amount: '300', currency: 'USD' });
  assert.equal(a.bidDetail({ id: A }).received_minor, 2500000); assert.throws(() => a.addBid({ ...s, vendor_id: v[0], qty: 2, unit_rate: 10, amount: 25 }), code('CONFIRM'));
  a.bidPrice({ bid_id: A, kind: 'revised', amount: '23000', reason: 'r1' }); a.bidPrice({ bid_id: A, kind: 'negotiated', amount: '22000', reason: 'call' }); a.approveBid({ bid_id: A });
  let d = a.bidDetail({ id: A }); assert.deepEqual([d.received_minor, d.revised_minor, d.negotiated_minor, d.approved_minor], [2500000, 2300000, 2200000, 2200000]); assert.equal(d.revisions.length, 4);
  assert.throws(() => b.ctx.db.exec(`UPDATE bids SET received_minor=1 WHERE id=${A}`), /original received/);
  const cmp = a.compare({ shot_id: d.shot_id, department: 'Matchmove' }); assert.equal(cmp.bids.find((x) => x.lowest).id, A); assert.equal(cmp.bids.find((x) => x.id === C).comparable_minor, 2550000);
  assert.throws(() => a.approveBid({ bid_id: B }), code('CONFIRM')); assert.equal(a.bidDetail({ id: B }).status, 'Received');
  assert.throws(() => a.addCost({ bid_id: B, amount: 5 }), /Approve/); const c1 = a.addCost({ bid_id: A, amount: '23500', cost_date: '2026-03-01' }); a.addCost({ ...s, amount: '1000', description: 'In-house fix', cost_date: '2026-03-02' });
  let f = a.dashboard().finance; assert.equal(f.received.INR, 5300000); assert.equal(f.received.USD, 30000); assert.equal(f.lowest.INR, 2500000); assert.equal(f.lowest.USD, 0); assert.equal(f.approved.INR, 2200000);
  assert.equal(f.actual.INR, 2450000); assert.equal(f.savings.INR, 300000); assert.equal(f.variance.INR, 150000); assert.equal(f.overrun.INR, 150000); assert.equal(f.received.combined, 7850000);
  assert.throws(() => a.setBidStatus({ bid_id: A, status: 'Rejected', reason: 'x' }), /Void/); assert.throws(() => b.ctx.db.exec(`UPDATE cost_entries SET amount_minor=1 WHERE id=${c1}`), /cannot be edited/);
  a.voidCost({ id: c1, reason: 'Wrong invoice' }); a.setBidStatus({ bid_id: A, status: 'Rejected', reason: 'Vendor withdrew' }); assert.equal(a.dashboard().finance.approved.INR, 0);
  // history does not move when a new rate is added
  a.addRate({ rate_date: '2026-01-15', rate: '90' }); assert.equal(a.bidDetail({ id: C }).received_converted, 2550000); assert.equal(a.bidDetail({ id: C }).rate_e4, 850000); assert.throws(() => a.setBidRate({ bid_id: C, rate: 90, rate_date: '2026-01-15' }), /Reason/);
});
test('12 spec example: $500 received, $450 negotiated and approved, at 85', () => {
  const { v, s } = base(); const id = a.addBid({ ...s, vendor_id: v[0], amount: 500, currency: 'USD', rate: 85 }); a.bidPrice({ bid_id: id, kind: 'negotiated', amount: 450, reason: 'n' }); a.approveBid({ bid_id: id }); assert.equal(a.bidDetail({ id }).approved_converted, 3825000);
});
test('a missing rate is reported, never guessed', () => {
  const { v, s } = base(); a.addBid({ ...s, vendor_id: v[0], amount: 25000 }); const u = a.addBid({ ...s, vendor_id: v[1], amount: 300, currency: 'USD' }); const f = a.dashboard().finance;
  assert.equal(f.received.missing, 1); assert.equal(f.received.combined, 2500000); assert.equal(f.lowest.uncomparable, 1); const c = a.compare({ shot_id: a.bidDetail({ id: u }).shot_id, department: 'Matchmove' }); assert.equal(c.complete, false); assert.ok(!c.bids.some((x) => x.lowest));
});
test('14 Excel and CSV import: preview changes nothing, errors and duplicates are reported', async () => {
  const { s } = base(); const file = path.join(dir, 'bids.xlsx'); await b.importer.template('bids', file);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(file); const ws = wb.worksheets[0]; const heads = ws.getRow(1).values.slice(1); const row = (o) => ws.addRow(heads.map((h) => o[h] ?? null));
  const ok = { Project: 'project alpha', 'Sequence Number': '010', 'Shot Number': '010_030', Department: 'matchmove', 'Vendor Name': 'Vendor A', 'Received Date': new Date('2026-02-03T00:00:00Z'), 'Bid Reference Number': 'Q1', 'Original Received Bid Amount': 1200.5, 'Original Currency': 'INR', 'Approved Bid Amount': 1100, 'Bid Status': 'Approved' };
  row(ok); row(ok); row({ ...ok, 'Vendor Name': 'Nobody' }); row({ ...ok, 'Shot Number': '', 'Bid Reference Number': 'Q2' }); row({ ...ok, 'Vendor Name': 'Vendor B' }); await wb.xlsx.writeFile(file);
  const t = await io.readTable(file); const map = b.importer.guess('bids', t.headers); assert.ok(Object.values(map).every((x) => x !== null));
  const pre = b.importer.process('bids', t, map, false); assert.deepEqual([pre.ready, pre.duplicates, pre.errors, pre.warnings], [1, 1, 2, 1]); assert.equal(a.bids().length, 0); assert.equal(b.internal.q('SELECT * FROM shots').length, 0);
  const r = b.importer.process('bids', t, map, true); assert.equal(r.ready, 1); assert.equal(a.bids().length, 1); const x = a.bids()[0]; assert.equal(x.received_date, '2026-02-03'); assert.equal(x.received_minor, 120050); assert.equal(x.approved_minor, 110000);
  const csv = path.join(dir, 'a.csv'); fs.writeFileSync(csv, 'Artist Name,Designation,Department\r\n"Rao, K",Lead,Rotoanim\r\nBad,,Paint\r\n'); const c = await io.readTable(csv); const rc = b.importer.process('artists', c, b.importer.guess('artists', c.headers), true); assert.deepEqual([rc.ready, rc.errors], [1, 1]); assert.equal(a.artists()[0].artist_name, 'Rao, K');
  a.saveTask({ ...s });
});
test('15 every report runs and exports to Excel, CSV and PDF', async () => {
  const { v, s } = base(); const ar = a.saveArtist({ artist_name: '=cmd()', department: 'Matchmove' }); const t = a.saveTask({ ...s, artist_id: ar, original_eta: shift(-3) }); a.reviseEta({ task_id: t, new_eta: shift(-1), reason: 'x' });
  const id = a.addBid({ ...s, vendor_id: v[0], amount: 100, currency: 'USD', rate: 80 }); a.approveBid({ bid_id: id }); a.addCost({ bid_id: id, amount: 90, rate: 82 });
  for (const r of b.reports.reportList()) { const rep = b.reports.report({ id: r.id }); assert.ok(rep.rows.length, r.id); const x = path.join(dir, `${r.id}.xlsx`); await io.exportXlsx(rep, x, 's'); const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(x); assert.equal(wb.worksheets[0].rowCount, rep.rows.length + 4, r.id); io.exportCsv(rep, path.join(dir, 'x.csv')); assert.equal((await reportPdf(rep, 's')).subarray(0, 4).toString(), '%PDF'); }
  io.exportCsv(b.reports.report({ id: 'artist_workload' }), path.join(dir, 'x.csv')); assert.match(fs.readFileSync(path.join(dir, 'x.csv'), 'utf8'), /'=cmd\(\)/);
  const vb = b.reports.report({ id: 'vendor_bids' }).rows[0]; assert.equal(vb.received_USD, 10000); assert.equal(vb.received_INR, 800000);
});
test('16-18 attachments, backup, restore and restart', () => {
  const { v, s } = base(); const id = a.addBid({ ...s, vendor_id: v[0], amount: 100 }); const src = path.join(dir, 'quote.pdf'); fs.writeFileSync(src, 'PDF');
  const [att] = b.files.attach({ entity: 'bid', id }, [src]); fs.rmSync(src); assert.equal(fs.readFileSync(b.files.attachmentPath(att), 'utf8'), 'PDF'); fs.writeFileSync(path.join(dir, 'x.exe'), ''); assert.throws(() => b.files.attach({ entity: 'bid', id }, [path.join(dir, 'x.exe')]));
  const bk = b.files.backup(); assert.ok(b.files.autoBackup()); assert.equal(b.files.autoBackup(), null, 'one automatic backup a day');
  a.saveProject({ name: 'Made later' }); b.files.removeAttachment(att); b.files.restore(path.join(bk.folder, bk.name)); assert.equal(a.projects().length, 1); assert.equal(fs.readFileSync(b.files.attachmentPath(att), 'utf8'), 'PDF');
  const safety = b.files.backups().find((x) => x.kind === 'safety'); b.files.restore(safety.id); assert.equal(a.projects().length, 2, 'safety backup undoes a restore');
  fs.appendFileSync(path.join(bk.folder, bk.name, 'studio_manager.db'), 'x'); assert.throws(() => b.files.restore(path.join(bk.folder, bk.name)), /damaged/); assert.equal(a.projects().length, 2); assert.equal(b.files.integrity().ok, true);
  b.close(); b = createBackend(dir); assert.equal(b.api.projects().length, 2); assert.equal(b.api.bids().length, 1);
});
test('tracker joins tasks, bids and costs on one row per shot and department', () => {
  const { v, s } = base(); a.saveTask({ ...s, original_eta: shift(-2) }); a.saveTask({ ...s, original_eta: shift(2) }); v.forEach((x) => a.addBid({ ...s, vendor_id: x, amount: 10 })); a.addBid({ ...s, department: 'Rotoanim', vendor_id: v[0], amount: 7 });
  const r = a.tracker(); assert.equal(r.length, 2); const m = r.find((x) => x.department === 'Matchmove'); assert.deepEqual([m.task_count, m.bid_count, m.received.INR, m.overdue], [2, 3, 3000, true]); assert.equal(a.tracker({ overdue: true }).length, 1); assert.equal(a.shotDetail({ shot_id: m.shot_id }).bids.length, 4); assert.equal(a.search({ text: '010_020' })[0].type, 'shot');
});
