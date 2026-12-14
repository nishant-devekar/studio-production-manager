'use strict';
const { test, before, after } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const ExcelJS = require('exceljs'); const { runtime, client } = require('./runtime'); const { createBackend } = require('../../src/server/backend'); const demo = require('../../src/server/demo');
process.env.TZ = 'Asia/Kolkata'; const PW = 'quiet-river-lamp-42'; const OTHER = 'green-paper-boat-77'; let cf;
before(async () => { cf = await runtime(); }); after(async () => { await cf.stop(); cf.clean(); });
const admin = async (s) => { const c = (await s.enter('/setup', { username: 'boss', name: 'Boss', password: PW })).cookie; return { c, A: s.as(c) }; };
const add = async (s, c, q, name, body) => (await s.raw(`/upload?${q}`, body, c, { 'X-File-Name': name })).json();

test('every report, the dashboard and the tracker match the Node version exactly', async () => {
  const s = client(cf.url); await s.inside('seed'); const cloud = await s.inside('everything');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-')); const b = createBackend(root, () => {}); demo.seed(b); const node = { dashboard: b.api.dashboard(), tracker: b.api.tracker(), bids: b.api.bids(), tasks: b.api.tasks(), costs: b.api.costs() }; for (const { id } of b.reports.reportList()) node[id] = b.reports.report({ id }); b.close(); fs.rmSync(root, { recursive: true });
  const same = (x) => JSON.parse(JSON.stringify(x, (k, v) => (['created_at', 'updated_at', 'archived_at'].includes(k) ? undefined : v))); assert.ok(node.tracker.length > 20);
  for (const k of Object.keys(node)) assert.deepEqual(same(cloud[k]), same(node[k]), k);
  for (const m of await s.inside('locked')) assert.match(m, /cannot be/);
  for (const n of ['pulse', 'dashboard', 'tracker', 'bids']) console.log(`rows read by ${n}: ${await s.inside('cost', n)}`);
});
test('all 14 reports export to Excel, CSV and PDF', async () => {
  const s = client(cf.url); await s.inside('seed'); const { c, A } = await admin(s); const list = (await A('reportList')).data; assert.equal(list.length, 14);
  for (const { id } of list) {
    const x = await s.get(`/export/${id}.xlsx`, c); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer())); assert.equal(wb.worksheets[0].rowCount, (await A('report', { id })).data.rows.length + 4, id);
    assert.equal((await s.get(`/export/${id}.csv`, c)).status, 200); const pdf = Buffer.from(await (await s.get(`/export/${id}.pdf`, c)).arrayBuffer()); assert.equal(pdf.subarray(0, 4).toString(), '%PDF', id);
  }
});
test('import: preview changes nothing, then rows are saved', async () => {
  const s = client(cf.url); const { c, A } = await admin(s); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await (await s.get('/template/artists', c)).arrayBuffer())); wb.worksheets[0].addRow(['Asha', 'Lead', 'Matchmove']); wb.worksheets[0].addRow(['Bad', '', 'Paint']);
  const up = (await add(s, c, 'import=artists', 'a.xlsx', new Uint8Array(await wb.xlsx.writeBuffer()))).data; const pre = (await A('importPreview', { token: up.token, mapping: up.mapping })).data; assert.deepEqual([pre.ready, pre.errors], [1, 1]); assert.equal((await A('artists')).data.length, 0);
  assert.equal((await A('importCommit', { token: up.token, mapping: up.mapping })).data.ready, 1); assert.equal((await A('artists')).data.length, 1); assert.equal((await A('importCommit', { token: up.token, mapping: up.mapping })).ok, false); assert.ok(!(await s.inside('blobs')).length);
});
test('files, backups, download, and restoring into an empty copy of the app', async () => {
  const s = client(cf.url); const { c, A } = await admin(s); const p = (await A('saveProject', { name: 'Alpha' })).data; const big = new Uint8Array(3.5 * 1024 * 1024).map((_, i) => (i * 31) % 251);
  const [att] = (await add(s, c, `entity=project&id=${p}`, 'plan.pdf', big)).data; const file = async (x, ck, id) => new Uint8Array(await (await x.get(`/attachment/${id}`, ck)).arrayBuffer()); assert.deepEqual(await file(s, c, att), big);
  assert.match((await add(s, c, `entity=project&id=${p}`, 'x.exe', 'x')).message, /Attach a PDF/); assert.match((await add(s, c, `entity=project&id=${p}`, 'b.pdf', new Uint8Array(26 * 1024 * 1024))).message, /25 MB/);
  await A('backupNow'); const bk = (await A('backups')).data.find((b) => b.kind === 'manual'); assert.equal(bk.files, 1); await A('removeAttachment', { id: att }); await A('saveProject', { name: 'Later' });
  assert.equal((await A('restore', { id: bk.id })).ok, true); assert.deepEqual((await A('projects')).data.map((x) => x.name), ['Alpha']); assert.deepEqual(await file(s, c, att), big); const safety = (await A('backups')).data.find((b) => b.kind === 'safety');
  await A('restore', { id: safety.id }); assert.equal((await A('projects')).data.length, 2);
  const tar = new Uint8Array(await (await s.get(`/backup/${bk.id}`, c)).arrayBuffer()); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-tar-')); fs.writeFileSync(path.join(dir, 'b.tar'), tar); const names = require('node:child_process').execFileSync('tar', ['-tf', path.join(dir, 'b.tar')]).toString(); fs.rmSync(dir, { recursive: true }); assert.match(names, /manifest\.json\ndata\.json\.gz\nattachments\/projects\//);
  const fresh = client(cf.url); const f = await admin(fresh); const put = async (d, x = fresh, ck = f.c) => (await x.raw('/backup', d, ck)).json(); assert.equal((await put(tar)).data, bk.id); assert.equal((await f.A('restore', { id: bk.id })).ok, true); assert.deepEqual((await f.A('projects')).data.map((x) => x.name), ['Alpha']); assert.deepEqual(await file(fresh, f.c, att), big); assert.equal((await f.A('users')).data.length, 1);
  assert.match((await put(tar)).message, /already/); assert.equal((await put(new Uint8Array(2000).fill(7))).ok, false); assert.equal((await put(tar.slice(0, 1e6), client(cf.url))).ok, false); assert.equal((await fresh.raw('/backup', tar)).status, 401);
  await fresh.inside('damage', bk.id); assert.match((await f.A('restore', { id: bk.id })).message, /damaged/); assert.equal((await f.A('integrity')).data.ok, true);
  for (const b of (await A('backups')).data) await A('deleteBackup', { id: b.id }); assert.deepEqual(await s.inside('blobs'), [], 'files that nothing needs are removed');
  await A('addUser', { username: 'vi', name: 'V', role: 'Producer' }).then(async ({ data }) => { const l = await s.enter('/login', { username: 'vi', password: data.password }); await s.as(l.cookie)('changePassword', { current: data.password, password: OTHER }); assert.equal((await (await s.get('/backup/x', l.cookie)).json()).code, 'FORBIDDEN'); });
});
test('the app being stopped keeps people signed in, and the daily backup runs by itself', async () => {
  const s = client(cf.url); const { c, A } = await admin(s); await A('saveProject', { name: 'Kept' }); await s.inside('runAlarm'); await s.inside('runAlarm'); assert.equal((await A('backups')).data.filter((b) => b.kind === 'auto').length, 1);
  await cf.stop(); cf = await runtime(cf.store); const again = client(cf.url, s.studio); assert.equal((await again.as(c)('projects')).data[0].name, 'Kept');
});
test('screens are served with the same protection headers', async () => {
  const r = await fetch(`${cf.url}/`); assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy'), /default-src 'self'/); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.match((await fetch(`${cf.url}/session`)).headers.get('content-security-policy'), /default-src 'self'/);
});
test('public demo: role buttons work, nothing can be uploaded or locked, and it resets', async () => {
  const s = client(cf.url, `demo-${Date.now()}`); const ses = await (await s.get('/session')).json(); assert.equal(ses.setup, false); assert.deepEqual(ses.demo.map((d) => d.role), ['Admin', 'Producer', 'Coordinator', 'Viewer']);
  const c = {}; for (const d of ses.demo) { const r = await s.enter('/login', d); assert.equal(r.ok, true, d.role); c[d.role] = r.cookie; } const A = s.as(c.Admin); const before = (await A('projects')).data; assert.ok(before.length >= 3);
  for (const n of ['addUser', 'editUser', 'setUserDisabled', 'resetUserPassword', 'changePassword']) assert.match((await A(n, { id: 2, name: 'x', role: 'Viewer', username: 'x1' })).message, /switched off in the demo/, n);
  assert.match((await add(s, c.Admin, 'entity=project&id=1', 'a.pdf', 'x')).message, /does not accept files/); assert.match((await (await s.raw('/backup', 'x', c.Admin)).json()).message, /does not accept files/); assert.match((await s.enter('/setup', { username: 'me', name: 'M', password: PW })).message, /already complete/);
  await A('saveProject', { name: 'Visitor project' }); assert.equal((await A('projects')).data.length, before.length + 1); await s.inside('runAlarm');
  const again = (await s.enter('/login', ses.demo[0])).cookie; assert.equal((await s.as(again)('projects')).data.length, before.length);
});
