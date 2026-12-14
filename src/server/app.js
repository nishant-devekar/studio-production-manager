'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { AppError } = require('./money');
const io = require('./io');
const { reportPdf } = require('./pdf');
const A = require('./access');

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const MAX_JSON = 2e6;
const DEMO_OFF = ['addUser', 'editUser', 'setUserDisabled', 'resetUserPassword', 'changePassword'];
const SECURITY = { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Cross-Origin-Resource-Policy': 'same-origin' };
// Collects a body piece by piece and stops at the limit.
const collector = (max) => { const a = []; let n = 0; return { add: (d) => { n += d.length; if (n > max) throw new AppError(`This file is larger than ${Math.round(max / 1048576) || 1} MB.`); a.push(d); }, done: () => Buffer.concat(a) }; };

// Request handling shared by the Node server and Cloudflare.
// handle() takes { method, url, headers, ip, local, https, sameOrigin, body(max), stream } and returns { status, headers, body }.
// publicDemo: sample data that anyone with the link can open, so nothing in it may be uploaded or lock others out.
function createApp({ b, demo = false, publicDemo = false, setupCode = null, log, limits }) {
  const listed = (id) => { const x = b.files.backups().find((y) => y.id === id); if (!x) throw new AppError('This backup is no longer in the list.'); return x; };
  const table = (token, me) => { const t = b.files.stash.get(String(token)); if (!t || t.owner !== me.id) throw new AppError('Choose the file again.'); return t; };
  const moneyFree = (entity, me, mapping) => { if (me.can.money) return mapping; if (entity === 'bids') A.refuse(); return { ...mapping, ...Object.fromEntries((A.MONEY_INPUT[entity] || []).map((k) => [k, null])) }; };
  const importFields = (entity, me) => b.importer.fields(entity).filter((f) => me.can.money || !(A.MONEY_INPUT[entity] || []).includes(f.key));
  const attachmentEntity = (id) => b.internal.get('attachments', Number(id), 'Attachment').entity;
  const bidOnly = (entity, me) => { if (A.MONEY_ENTITY.includes(entity) && !me.can.money) A.refuse(); };
  // Handlers that need to know who is asking. Everything else goes straight to the services.
  const sys = {
    info: (_, me) => ({ demo, publicDemo, me, ...(me.can.admin ? { root: b.ctx.root, backupFolder: b.files.folder(), cloud: b.files.usage ? b.files.usage() : null } : {}) }),
    reportList: (_, me) => b.reports.reportList().filter((r) => A.reportAllowed(r.id, me.can)), report: (p, me) => { if (!A.reportAllowed(p.id, me.can)) A.refuse(); return A.trimReport(b.reports.report(p), me.can); },
    saveProject: (p, me) => b.api.saveProject({ ...p, keepMoney: !me.can.money }), saveTask: (p, me) => b.api.saveTask({ ...p, keepMoney: !me.can.money }),
    setArchived: (p, me) => { bidOnly(p.entity, me); return b.api.setArchived(p); }, attachments: (p, me) => { bidOnly(p.entity, me); return b.api.attachments(p); }, removeAttachment: ({ id }, me) => { bidOnly(attachmentEntity(id), me); return b.files.removeAttachment(id); },
    activity: (p, me) => b.api.activity(p).filter((a) => me.can.admin || a.entity !== 'user'), dashboard: (p, me) => { const d = b.api.dashboard(p); return { ...d, activity: d.activity.filter((a) => me.can.admin || a.entity !== 'user') }; },
    backups: b.files.backups, backupNow: () => b.files.backup(), integrity: b.files.integrity, verifyBackup: ({ id }) => { b.files.verify(listed(id).id); return true; }, deleteBackup: ({ id }) => b.files.removeBackup(listed(id).id), restore: ({ id }) => b.files.restore(listed(id).id),
    setBackupFolder: ({ folder }) => { if (!b.files.setFolder) throw new AppError('Backups are kept inside the app here.'); const f = String(folder || '').trim(); if (f && !path.isAbsolute(f)) throw new AppError('Enter a full folder path.'); try { return b.files.setFolder(f ? path.normalize(f) : path.join(b.ctx.root, 'database', 'backups')); } catch { throw new AppError('This folder does not exist or cannot be written to.'); } },
    importFields: ({ entity }, me) => { moneyFree(entity, me, {}); return importFields(entity, me); },
    importPreview: ({ token, mapping }, me) => { const t = table(token, me); return b.importer.process(t.entity, t, moneyFree(t.entity, me, mapping), false); },
    importCommit: ({ token, mapping, acceptWarnings }, me) => { const t = table(token, me); const r = b.importer.process(t.entity, t, moneyFree(t.entity, me, mapping), true, !!acceptWarnings); b.files.stash.delete(String(token)); return r; },
    users: () => b.users.list(), addUser: (p, me) => b.users.add(p, me), editUser: (p) => b.users.edit(p), setUserDisabled: (p, me) => { if (Number(p.id) === me.id) throw new AppError('You cannot disable your own account.'); return b.users.setDisabled(p); }, resetUserPassword: (p, me) => { if (Number(p.id) === me.id) throw new AppError('Use Change password for your own account.'); return b.users.resetPassword(p, me); },
    changePassword: (p, me, token) => b.users.changePassword(p, me, token),
  };
  const methods = new Map(Object.entries({ ...b.api, ...sys })); // only names listed in access.js are reachable

  const reply = (status, body, type = 'application/json', extra = {}) => ({ status, headers: { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }, body });
  const json = (v, status = 200) => reply(status, JSON.stringify(v));
  const download = (name, inline) => ({ 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}` });
  const CK = demo ? 'spm_demo' : 'spm'; // cookies ignore ports, so the demo and the real app need different names

  async function route(req, url, p) {
    const token = new RegExp(`(?:^|;\\s*)${CK}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];
    const cookie = (t, age) => ({ 'Set-Cookie': `${CK}=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${req.https ? '; Secure' : ''}` });
    if (req.method === 'POST') {
      if (req.headers['x-spm'] !== '1' || !req.sameOrigin) return reply(403, 'Forbidden', 'text/plain');
      if (p === '/login' || p === '/setup' || p === '/logout') {
        if (p === '/logout') { b.users.logout(token); return reply(200, '{"ok":true}', 'application/json', cookie('', 0)); }
        let d; try { d = JSON.parse(await req.body(1e4)) || {}; } catch { throw new AppError('Enter your details.'); }
        if (p === '/setup' && !req.local) b.users.attempt([['pair', `setup|${req.ip}`]]);
        if (p === '/setup' && !req.local && (!setupCode || d.code !== setupCode)) throw new AppError('Enter the setup code you were given when the app was started or published.');
        const t = p === '/setup' ? await b.users.setup(d) : await b.users.login(d, req.ip);
        return reply(200, '{"ok":true}', 'application/json', cookie(t, 43200));
      }
    } else if (!['GET', 'HEAD'].includes(req.method)) return reply(405, 'Method not allowed', 'text/plain');

    const me = b.users.current(token);
    if (req.method === 'GET' && p === '/session') { const setup = !b.users.count(); return json({ me, setup, needsCode: setup && !req.local, demo: demo ? require('./demo').ACCOUNTS : null }); }
    if (!me) return json({ ok: false, code: 'LOGIN', message: 'Sign in to continue.' }, 401);
    if (me.must_change && !['/api/changePassword', '/api/info', '/api/meta'].includes(p)) return json({ ok: false, code: 'PASSWORD', message: 'Choose your own password to continue.' }, 403);

    if (req.method === 'POST' && p.startsWith('/api/')) {
      const name = p.slice(5); const need = Object.hasOwn(A.NEEDS, name) ? A.NEEDS[name] : null; const fn = methods.get(name); if (!need || !fn) throw new AppError('Unknown request.');
      if (need !== 'view' && !me.can[need]) A.refuse();
      if (publicDemo && DEMO_OFF.includes(name)) throw new AppError('This is switched off in the demo.');
      const raw = (await req.body(MAX_JSON)).toString(); let arg = {}; try { if (raw) arg = JSON.parse(raw); } catch { throw new AppError('Unreadable request.'); }
      const data = (await b.as(me, () => fn(arg && typeof arg === 'object' ? arg : {}, me, token))) ?? null;
      return json({ ok: true, data: me.can.money || name === 'info' || name === 'report' || name.startsWith('import') ? data : A.redact(data) });
    }
    if (req.method === 'POST' && p === '/upload') {
      if (!me.can.edit) A.refuse();
      const file = path.basename(decodeURIComponent(req.headers['x-file-name'] || '')).replace(/[\x00-\x1f]/g, ''); const ext = path.extname(file).slice(1).toLowerCase(); const g = (k) => url.searchParams.get(k);
      if (!/^[a-z0-9]{1,5}$/.test(ext)) throw new AppError('This file type is not supported.');
      if (g('import')) {
        const entity = g('import'); moneyFree(entity, me, {}); const t = await io.readTable(file, await req.body(limits.import)); const mapping = moneyFree(entity, me, b.importer.guess(entity, t.headers)); const token = crypto.randomUUID(); const stash = b.files.stash;
        stash.set(token, { ...t, entity, owner: me.id }); if (stash.size > 30) stash.delete(stash.keys().next().value);
        return json({ ok: true, data: { token, file, headers: t.headers, count: t.rows.length, mapping, fields: importFields(entity, me) } });
      }
      if (publicDemo) throw new AppError('The demo does not accept files.');
      if (g('replace')) bidOnly(attachmentEntity(g('replace')), me); else bidOnly(g('entity'), me);
      const item = { name: file, data: await req.body(limits.file) };
      return json({ ok: true, data: b.as(me, () => (g('replace') ? b.files.replaceAttachment(Number(g('replace')), item) : b.files.attach({ entity: g('entity'), id: Number(g('id')) }, [item]))) });
    }
    if (b.files.download && p.startsWith('/backup')) {
      if (!me.can.admin) A.refuse(); if (publicDemo && req.method === 'POST') throw new AppError('The demo does not accept files.');
      if (req.method === 'POST' && p === '/backup') return json({ ok: true, data: await b.files.upload(req.stream) });
      if (req.method === 'GET') { const x = listed(p.slice(8)); return reply(200, b.files.download(x.id), 'application/x-tar', download(`${x.name}.tar`)); }
    }
    let m;
    if ((m = /^\/attachment\/(\d+)$/.exec(p))) { const a = b.internal.get('attachments', Number(m[1]), 'Attachment'); bidOnly(a.entity, me); const ext = path.extname(a.stored_path).slice(1); return reply(200, b.files.readAttachment(a.id), TYPES[ext], download(a.file_name, ['pdf', 'png', 'jpg', 'jpeg'].includes(ext))); }
    if ((m = /^\/template\/(\w+)$/.exec(p))) return reply(200, await b.importer.template(m[1]), TYPES.xlsx, download(`${m[1]}-template.xlsx`));
    if ((m = /^\/export\/(\w+)\.(xlsx|csv|pdf)$/.exec(p))) {
      const filters = Object.fromEntries([...url.searchParams].filter(([k, v]) => v && ['project_id', 'artist_id', 'vendor_id', 'department', 'currency', 'from', 'to', 'shot_id'].includes(k)));
      if (!A.reportAllowed(m[1], me.can)) A.refuse(); const rep = A.trimReport(b.reports.report({ id: m[1], filters }), me.can); const now = b.api.meta(); const label = (l, id) => b.internal.one(`SELECT ${l === 'artists' ? 'artist_name' : 'name'} n FROM ${l} WHERE id=?`, Number(id))?.n;
      const sub = [`Generated ${now.today}`, filters.project_id && `Project: ${label('projects', filters.project_id)}`, filters.artist_id && `Artist: ${label('artists', filters.artist_id)}`, filters.vendor_id && `Vendor: ${label('vendors', filters.vendor_id)}`, filters.department, filters.currency, (filters.from || filters.to) && `Dates: ${filters.from || 'start'} to ${filters.to || 'today'}`].filter(Boolean).join('  |  ');
      const out = m[2] === 'pdf' ? await reportPdf(rep, sub) : m[2] === 'xlsx' ? await io.exportXlsx(rep, sub) : io.exportCsv(rep);
      const fileName = `${rep.title.replace(/[^\w]+/g, '-')}-${now.today}.${m[2]}`; b.files.saveExport?.(fileName, out);
      return reply(200, out, TYPES[m[2]], download(fileName));
    }
    return reply(404, 'Not found', 'text/plain');
  }
  async function handle(req) {
    let url; let p; try { url = new URL(req.url, 'http://app'); p = decodeURIComponent(url.pathname); if (p.includes('\0')) throw new Error(); } catch { return reply(400, 'Bad request', 'text/plain'); }
    try { return await route(req, url, p); }
    catch (e) { const known = e instanceof AppError; if (!known) log(`${req.method} ${p} ${e.stack}`); return json({ ok: false, code: known ? e.code : 'ERROR', message: known ? e.message : 'Something went wrong. Details are in the log.' }, known ? 200 : 500); }
  }
  return { handle };
}
module.exports = { createApp, collector, SECURITY, TYPES };
