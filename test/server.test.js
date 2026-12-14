'use strict';
const { test, before, after } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createServer } = require('../src/server/server'); const { NEEDS } = require('../src/server/access');
const PW = 'quiet-river-lamp-42';
// npm run test:cloud runs these same tests on Cloudflare's runtime.
const CLOUD = process.env.SPM_TARGET === 'cloud'; let cf; if (CLOUD) { before(async () => { cf = await require('./cloud/runtime').runtime(); }); after(async () => { await cf.stop(); cf.clean(); }); }
async function start(o) {
  if (CLOUD) return require('./cloud/runtime').client(cf.url);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-')); const app = createServer({ root, ...o }); await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${app.server.address().port}`;
  const raw = (p, body, cookie, headers = {}) => fetch(url + p, { method: 'POST', headers: { 'X-SPM': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body ?? {}) });
  const enter = async (p, body, h) => { const r = await raw(p, body, null, h); const j = await r.json(); return { ...j, cookie: r.headers.get('set-cookie')?.split(';')[0], full: r.headers.get('set-cookie') }; };
  const as = (cookie) => async (n, p) => (await raw(`/api/${n}`, p, cookie)).json();
  return { app, url, raw, enter, as, get: (p, cookie) => fetch(url + p, { headers: cookie ? { Cookie: cookie } : {} }), stop: () => { app.server.closeAllConnections(); app.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
// Signs up an admin, then one person per role who has chosen their own password.
async function team(s) {
  const c = { Admin: (await s.enter('/setup', { username: 'boss', name: 'Boss', password: PW })).cookie }; const admin = s.as(c.Admin);
  for (const role of ['Producer', 'Coordinator', 'Viewer']) { const u = (await admin('addUser', { username: role, name: `Test ${role}`, role })).data; const ck = (await s.enter('/login', u)).cookie; assert.equal((await s.as(ck)('tasks')).code, 'PASSWORD', 'temporary password must be changed first'); assert.equal((await s.as(ck)('changePassword', { current: u.password, password: PW })).ok, true); c[role] = ck; }
  return { c, call: Object.fromEntries(Object.entries(c).map(([r, k]) => [r, s.as(k)])) };
}
const run = (name, fn, o) => test(name, async () => { const s = await start(o); try { await fn(s); } finally { s.stop(); } });

run('nothing is available without signing in; other sites are refused', async (s) => {
  for (const n of Object.keys(NEEDS)) assert.equal((await s.raw(`/api/${n}`)).status, 401, n);
  for (const p of ['/export/overdue.csv', '/attachment/1', '/template/bids']) assert.equal((await s.get(p)).status, 401, p);
  assert.equal((await fetch(`${s.url}/api/meta`, { method: 'POST' })).status, 403); assert.equal((await s.raw('/login', {}, null, { Origin: 'http://evil.example' })).status, 403); assert.equal((await s.get('/%2e%2e%2fserver%2fserver.js')).status, 401);
});
run('first setup works once, and needs the code from another computer', async (s) => {
  const far = { 'X-Forwarded-For': '10.0.0.5' }; assert.match((await s.enter('/setup', { username: 'x1', name: 'X', password: PW }, far)).message, /setup code/); assert.match((await s.enter('/setup', { username: 'boss', name: 'B', password: 'short' })).message, /10 characters/);
  const ok = await s.enter('/setup', { username: 'boss', name: 'B', password: PW, code: s.app.setupCode }, far); assert.equal(ok.ok, true); assert.match(ok.full, /HttpOnly; SameSite=Strict/); assert.match((await s.enter('/setup', { username: 'two', name: 'T', password: PW })).message, /already complete/);
});
run('sign-in: wrong passwords are limited, sign-out and disabling end sessions', async (s) => {
  const { c, call } = await team(s); assert.equal((await call.Viewer('tasks')).ok, true); const id = (await call.Admin('users')).data.find((u) => u.role === 'Viewer').id;
  assert.ok(!JSON.stringify((await call.Admin('users')).data).includes('hash')); await call.Admin('setUserDisabled', { id, disabled: true }); assert.equal((await call.Viewer('tasks')).code, 'LOGIN'); assert.match((await s.enter('/login', { username: 'viewer', password: PW })).message, /Wrong/);
  assert.match((await call.Admin('setUserDisabled', { id: 1, disabled: true })).message, /own account/); assert.match((await call.Admin('editUser', { id: 1, name: 'Boss', role: 'Viewer' })).message, /at least one active admin/);
  await s.raw('/logout', {}, c.Producer); assert.equal((await call.Producer('tasks')).code, 'LOGIN');
  await Promise.all(Array.from({ length: 10 }, () => s.enter('/login', { username: 'producer', password: 'guess-guess' }))); assert.match((await s.enter('/login', { username: 'producer', password: PW })).message, /Too many/);
});
run('roles: every function is refused to roles without its permission', async (s) => {
  const { c, call } = await team(s); const has = { Producer: ['view', 'edit', 'money'], Coordinator: ['view', 'edit'], Viewer: ['view'] };
  for (const [r, perms] of Object.entries(has)) for (const [n, need] of Object.entries(NEEDS)) if (!perms.includes(need)) assert.equal((await call[r](n)).code, 'FORBIDDEN', `${r} ${n}`);
  for (const n of ['constructor', '__proto__', 'internal', 'toString']) assert.equal((await call.Admin(n)).ok, false);
  assert.equal((await (await s.raw('/upload?entity=task&id=1', 'x', c.Viewer, { 'X-File-Name': 'a.pdf' })).json()).code, 'FORBIDDEN');
});
run('coordinators and viewers never receive money values', async (s) => {
  const { c, call } = await team(s); const A = call.Producer; const p = (await A('saveProject', { name: 'Alpha', budget: '71111.11' })).data; const v = (await A('saveVendor', { name: 'V1' })).data; const shot = { project_id: p, sequence: '1', shot_number: '1_1', department: 'Matchmove' };
  await A('addRate', { rate_date: '2026-01-01', rate: '73.7373' }); const t = (await A('saveTask', { ...shot, bid_qty: 3, bid_cost: '72222.22', original_eta: '2026-01-05', status: 'In Progress' })).data; await A('saveTask', { ...(await A('taskDetail', { id: t })).data, bid_qty: 3, bid_cost: '73333.33' });
  const b = (await A('addBid', { ...shot, vendor_id: v, amount: '74444.44', reference: 'REF-777', received_date: '2026-02-01' })).data; await A('bidPrice', { bid_id: b, kind: 'negotiated', amount: '75555.55', reason: 'r' }); await A('approveBid', { bid_id: b }); await A('addCost', { bid_id: b, amount: '76666.66', cost_date: '2026-03-01' });
  const att = (await (await s.raw(`/upload?entity=bid&id=${b}`, 'x', c.Producer, { 'X-File-Name': 'quote.pdf' })).json()).data[0]; const taskFile = (await (await s.raw(`/upload?entity=task&id=${t}`, 'x', c.Coordinator, { 'X-File-Name': 'ref.pdf' })).json()).data[0];
  const secret = /7[1-6]{5,}|7(\d)\1{3,}[.,]?\d*|737373|REF-777|quote\.pdf/; const shotId = (await A('tracker')).data[0].shot_id; const reads = [['meta'], ['search', { text: 'REF' }], ['search', { text: '1_1' }], ['projects'], ['projectDetail', { id: p }], ['artists'], ['vendors'], ['vendorDetail', { id: v }], ['tasks'], ['taskDetail', { id: t }], ['tracker'], ['shotDetail', { shot_id: shotId }], ['dashboard'], ['activity'], ['reportList']];
  assert.match(JSON.stringify((await A('shotDetail', { shot_id: shotId })).data), secret, 'the pattern finds money for a producer');
  for (const r of ['Coordinator', 'Viewer']) {
    for (const [n, arg] of reads) { const x = await call[r](n, arg); assert.equal(x.ok, true, n); assert.doesNotMatch(JSON.stringify(x.data), secret, `${r} ${n}`); }
    for (const { id } of (await A('reportList')).data) { const x = await call[r]('report', { id }); if (x.ok) assert.doesNotMatch(JSON.stringify(x.data), secret, id); else assert.equal(x.code, 'FORBIDDEN'); const csv = await (await s.get(`/export/${id}.csv`, c[r])).text(); assert.doesNotMatch(csv, secret, `export ${id}`); }
    assert.equal((await (await s.get(`/attachment/${att}`, c[r])).json()).code, 'FORBIDDEN'); assert.equal((await s.get(`/attachment/${taskFile}`, c[r])).status, 200); assert.equal((await call[r]('attachments', { entity: 'bid', id: b })).code, 'FORBIDDEN');
  }
  // A coordinator can edit the same records without wiping or changing the hidden money fields.
  const C = call.Coordinator; await C('saveTask', { ...(await C('taskDetail', { id: t })).data, notes: 'ok', bid_cost: '1' }); await C('saveProject', { ...(await C('projects')).data[0], client: 'New', budget: '1' });
  assert.equal((await A('taskDetail', { id: t })).data.bid_cost_minor, 7333333); assert.equal((await A('projects')).data[0].budget_minor, 7111111); assert.equal((await A('projects')).data[0].client, 'New');
  assert.equal((await C('setArchived', { entity: 'bid', id: b, archived: true })).code, 'FORBIDDEN'); assert.equal((await C('removeAttachment', { id: att })).code, 'FORBIDDEN'); assert.equal((await (await s.raw('/upload?import=bids', 'a', c.Coordinator, { 'X-File-Name': 'a.csv' })).json()).code, 'FORBIDDEN');
});
run('history names the person, and a stale edit is refused', async (s) => {
  const { call } = await team(s); const C = call.Coordinator; const p = (await C('saveProject', { name: 'Alpha' })).data; const t = (await C('saveTask', { project_id: p, shot_number: '1', department: 'Matchmove', original_eta: '2026-01-05' })).data;
  const open = (await call.Producer('taskDetail', { id: t })).data; await C('reviseEta', { task_id: t, new_eta: '2026-01-09', reason: 'late' }); const x = await call.Producer('saveTask', { ...open, notes: 'mine' }); assert.equal(x.code, 'STALE'); assert.match(x.message, /Test Coordinator changed/);
  const now = (await call.Producer('taskDetail', { id: t })).data; assert.equal(now.eta_history[0].user_name, 'Test Coordinator'); assert.equal((await call.Producer('saveTask', { ...now, notes: 'mine' })).ok, true);
  assert.equal((await call.Admin('activity')).data.find((a) => a.entity === 'user' && a.action === 'created' && /Viewer/.test(a.new_value)).user_name, 'Boss'); assert.ok(!(await C('activity')).data.some((a) => a.entity === 'user'));
});
run('restoring an older backup keeps current accounts', async (s) => {
  const { call } = await team(s); const A = call.Admin; await A('backupNow'); const bk = (await A('backups')).data.find((x) => x.kind === 'manual').id; const late = (await A('addUser', { username: 'late', name: 'Late', role: 'Viewer' })).data; const id = (await A('users')).data.find((u) => u.role === 'Producer').id; await A('setUserDisabled', { id, disabled: true });
  assert.equal((await A('restore', { id: bk })).ok, true); const list = (await A('users')).data; assert.ok(list.some((u) => u.id === late.id)); assert.equal(list.find((u) => u.id === id).disabled, true);
});
test('the demo with published logins will not open to other computers', { skip: CLOUD }, () => { assert.throws(() => createServer({ root: os.tmpdir(), demo: true, host: '0.0.0.0' }), /only runs on this computer/); });

test('public mode: fixed address, https only, real visitor address, setup code always needed', { skip: CLOUD }, async () => {
  assert.throws(() => createServer({ root: os.tmpdir(), appUrl: 'http://x.example' }), /https/); assert.throws(() => createServer({ root: os.tmpdir(), demo: true, appUrl: 'https://x.example' }), /only runs on this computer/);
  const http = require('node:http'); const s = await start({ appUrl: 'https://studio.example' }); const port = new URL(s.url).port;
  const ask = (method, p, { body, ...headers } = {}) => new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: 'studio.example', 'X-SPM': '1', 'X-Forwarded-For': '203.0.113.9', ...headers } }, (x) => { let t = ''; x.on('data', (d) => { t += d; }); x.on('end', () => ok({ status: x.statusCode, headers: x.headers, text: t })); }); r.on('error', no); r.end(body); });
  try {
    assert.equal((await ask('GET', '/')).status, 200); assert.match((await ask('GET', '/')).headers['strict-transport-security'], /max-age/); assert.equal((await ask('GET', '/', { Host: 'other.example' })).status, 421); assert.equal((await ask('GET', '/healthz', { Host: 'x' })).status, 200);
    for (const bad of ['/%', '/%00', '//']) assert.ok((await ask('GET', bad)).status < 500, bad);
    const me = JSON.stringify({ username: 'boss', name: 'B', password: PW }); assert.equal(JSON.parse((await ask('GET', '/session')).text).needsCode, true); assert.match((await ask('POST', '/setup', { body: me })).text, /setup code/);
    for (const o of ['null', 'http://studio.example', 'https://evil.example']) assert.equal((await ask('POST', '/login', { Origin: o, body: me })).status, 403, o);
    const ok = await ask('POST', '/setup', { Origin: 'https://studio.example', body: JSON.stringify({ ...JSON.parse(me), code: s.app.setupCode }) }); assert.match(ok.headers['set-cookie'][0], /; Secure/);
    // A forged first address does not help a guesser get past the limit, and other visitors are not blocked.
    const guess = (i, from = '203.0.113.9') => ask('POST', '/login', { 'X-Forwarded-For': `10.0.0.${i}, ${from}`, body: JSON.stringify({ username: 'boss', password: 'wrong-guess' }) }); for (let i = 0; i < 10; i++) await guess(i); assert.match((await guess(99)).text, /Too many/);
    assert.match((await ask('POST', '/login', { 'X-Forwarded-For': '198.51.100.4', body: me })).text, /"ok":true/);
  } finally { s.stop(); }
});
run('easy passwords are refused', async (s) => { for (const password of ['password123', 'aaaaaaaaaaaa', 'boss-boss-1!', 'Welcome2026!']) assert.match((await s.enter('/setup', { username: 'boss', name: 'B', password })).message, /easy to guess/, password); });
