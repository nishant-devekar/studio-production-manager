'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createBackend } = require('./backend');
const { AppError } = require('./money');
const io = require('./io');
const { reportPdf } = require('./pdf');
const A = require('./access');

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const LOOPBACK = ['127.0.0.1', 'localhost', '::1', '[::1]'];
const WEB = path.join(__dirname, '..', 'web');
const MAX_JSON = 2e6; const MAX_FILE = 50 * 1024 * 1024;

function createServer({ root, demo = false, host = '127.0.0.1', tls = null, appUrl = '' }) {
  // appUrl is the public https address when the app runs behind a proxy such as Caddy.
  const site = appUrl ? new URL(appUrl) : null;
  if (site && site.protocol !== 'https:') throw new Error('APP_URL must start with https://');
  if (demo && site) throw new Error('The demo has published passwords, so it only runs on this computer.');
  if (demo && !LOOPBACK.includes(host)) throw new Error('The demo has published passwords, so it only runs on this computer.');
  const log = (m) => { try { const f = path.join(root, 'logs', 'app.log'); if (fs.existsSync(f) && fs.statSync(f).size > 5e6) fs.renameSync(f, `${f}.1`); fs.appendFileSync(f, `${new Date().toISOString()} ${m}\n`); } catch { /* logging must not stop the app */ } };
  const b = createBackend(root, log);
  if (demo && !b.api.projects({ archived: true }).length) require('./demo').seed(b);
  const imports = new Map(); const setupCode = crypto.randomBytes(6).toString('hex');
  const ready = demo && !b.users.count() ? b.users.seed(require('./demo').ACCOUNTS) : Promise.resolve();

  const listed = (id) => { const x = b.files.backups().find((y) => y.id === id); if (!x) throw new AppError('This backup is no longer in the list.'); return x; };
  const table = (token, me) => { const t = imports.get(token); if (!t || t.owner !== me.id) throw new AppError('Choose the file again.'); return t; };
  const moneyFree = (entity, me, mapping) => { if (me.can.money) return mapping; if (entity === 'bids') A.refuse(); return { ...mapping, ...Object.fromEntries((A.MONEY_INPUT[entity] || []).map((k) => [k, null])) }; };
  const importFields = (entity, me) => b.importer.fields(entity).filter((f) => me.can.money || !(A.MONEY_INPUT[entity] || []).includes(f.key));
  const attachmentEntity = (id) => b.internal.get('attachments', Number(id), 'Attachment').entity;
  const bidOnly = (entity, me) => { if (A.MONEY_ENTITY.includes(entity) && !me.can.money) A.refuse(); };
  // Handlers that need to know who is asking. Everything else goes straight to the services.
  const sys = {
    info: (_, me) => ({ demo, me, ...(me.can.admin ? { root: b.ctx.root, backupFolder: b.files.folder() } : {}) }),
    reportList: (_, me) => b.reports.reportList().filter((r) => A.reportAllowed(r.id, me.can)), report: (p, me) => { if (!A.reportAllowed(p.id, me.can)) A.refuse(); return A.trimReport(b.reports.report(p), me.can); },
    saveProject: (p, me) => b.api.saveProject({ ...p, keepMoney: !me.can.money }), saveTask: (p, me) => b.api.saveTask({ ...p, keepMoney: !me.can.money }),
    setArchived: (p, me) => { bidOnly(p.entity, me); return b.api.setArchived(p); }, attachments: (p, me) => { bidOnly(p.entity, me); return b.api.attachments(p); }, removeAttachment: ({ id }, me) => { bidOnly(attachmentEntity(id), me); return b.files.removeAttachment(id); },
    activity: (p, me) => b.api.activity(p).filter((a) => me.can.admin || a.entity !== 'user'), dashboard: (p, me) => { const d = b.api.dashboard(p); return { ...d, activity: d.activity.filter((a) => me.can.admin || a.entity !== 'user') }; },
    backups: b.files.backups, backupNow: () => b.files.backup(), integrity: b.files.integrity, verifyBackup: ({ id }) => { b.files.verify(listed(id).id); return true; }, restore: ({ id }) => b.files.restore(listed(id).id),
    setBackupFolder: ({ folder }) => { const f = String(folder || '').trim(); if (f && !path.isAbsolute(f)) throw new AppError('Enter a full folder path.'); try { return b.files.setFolder(f ? path.normalize(f) : path.join(b.ctx.root, 'database', 'backups')); } catch { throw new AppError('This folder does not exist or cannot be written to.'); } },
    importFields: ({ entity }, me) => { moneyFree(entity, me, {}); return importFields(entity, me); },
    importPreview: ({ token, mapping }, me) => { const t = table(token, me); return b.importer.process(t.entity, t, moneyFree(t.entity, me, mapping), false); },
    importCommit: ({ token, mapping, acceptWarnings }, me) => { const t = table(token, me); const r = b.importer.process(t.entity, t, moneyFree(t.entity, me, mapping), true, !!acceptWarnings); imports.delete(token); return r; },
    users: () => b.users.list(), addUser: (p, me) => b.users.add(p, me), editUser: (p) => b.users.edit(p), setUserDisabled: (p, me) => { if (Number(p.id) === me.id) throw new AppError('You cannot disable your own account.'); return b.users.setDisabled(p); }, resetUserPassword: (p, me) => { if (Number(p.id) === me.id) throw new AppError('Use Change password for your own account.'); return b.users.resetPassword(p, me); },
    changePassword: (p, me, token) => b.users.changePassword(p, me, token),
  };
  const methods = new Map(Object.entries({ ...b.api, ...sys })); // only names listed in access.js are reachable

  const body = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', (d) => { n += d.length; if (n > max) { no(new AppError('This file is larger than 50 MB.')); req.destroy(); } else a.push(d); }); req.on('end', () => ok(Buffer.concat(a))); req.on('error', no); });
  const send = (res, status, data, type = 'application/json', extra = {}) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }); res.end(data); };
  const json = (res, v, status = 200) => send(res, status, JSON.stringify(v));
  const download = (name, inline) => ({ 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}` });
  const withTemp = async (ext, fn) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-')); try { return await fn(path.join(d, `file.${ext}`), d); } finally { fs.rmSync(d, { recursive: true, force: true }); } };
  const CK = demo ? 'spm_demo' : 'spm'; // cookies ignore ports, so the demo and the real app need different names
  const tokenOf = (req) => new RegExp(`(?:^|;\\s*)${CK}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];
  const cookie = (req, t, age) => ({ 'Set-Cookie': `${CK}=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${tls || site ? '; Secure' : ''}` });
  // First-time setup is open only to a browser on this computer. Anyone else needs the code printed at startup.
  const isLocal = (req) => !site && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && LOOPBACK.includes((req.headers.host || '').replace(/:\d+$/, ''));

  // Behind the proxy, the last address in the header is the one the proxy itself saw.
  const clientIp = (req) => (site && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
  const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return site ? o === site.origin : new URL(o).host === req.headers.host; } catch { return false; } };

  async function handle(req, res) {
    if (req.url === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (site && req.headers.host !== site.host) return send(res, 421, 'Wrong address', 'text/plain');
    let url; let p; try { url = new URL(req.url, 'http://app'); p = decodeURIComponent(url.pathname); if (p.includes('\0')) throw new Error(); } catch { return send(res, 400, 'Bad request', 'text/plain'); }
    await ready;
    if (req.method === 'POST') {
      if (req.headers['x-spm'] !== '1' || !sameOrigin(req)) return send(res, 403, 'Forbidden', 'text/plain');
      if (p === '/login' || p === '/setup' || p === '/logout') {
        if (p === '/logout') { b.users.logout(tokenOf(req)); return send(res, 200, '{"ok":true}', 'application/json', cookie(req, '', 0)); }
        let d; try { d = JSON.parse(await body(req, 1e4)) || {}; } catch { throw new AppError('Enter your details.'); }
        if (p === '/setup' && !isLocal(req)) b.users.attempt([['pair', `setup|${clientIp(req)}`]]);
        if (p === '/setup' && !isLocal(req) && d.code !== setupCode) throw new AppError('Enter the setup code shown in the window where the app was started.');
        const t = p === '/setup' ? await b.users.setup(d) : await b.users.login(d, clientIp(req));
        return send(res, 200, '{"ok":true}', 'application/json', cookie(req, t, 43200));
      }
    } else if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'Method not allowed', 'text/plain');

    if (req.method !== 'POST') {
      const rel = p === '/' ? 'index.html' : p.slice(1); const file = path.resolve(WEB, rel);
      if (file.startsWith(WEB + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file).slice(1)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
    }
    const me = b.users.current(tokenOf(req));
    if (req.method === 'GET' && p === '/session') { const setup = !b.users.count(); return json(res, { me, setup, needsCode: setup && !isLocal(req), demo: demo ? require('./demo').ACCOUNTS : null }); }
    if (!me) return json(res, { ok: false, code: 'LOGIN', message: 'Sign in to continue.' }, 401);
    if (me.must_change && !['/api/changePassword', '/api/info', '/api/meta'].includes(p)) return json(res, { ok: false, code: 'PASSWORD', message: 'Choose your own password to continue.' }, 403);

    if (req.method === 'POST' && p.startsWith('/api/')) {
      const name = p.slice(5); const need = Object.hasOwn(A.NEEDS, name) ? A.NEEDS[name] : null; const fn = methods.get(name); if (!need || !fn) throw new AppError('Unknown request.');
      if (need !== 'view' && !me.can[need]) A.refuse();
      const raw = (await body(req, MAX_JSON)).toString(); let arg = {}; try { if (raw) arg = JSON.parse(raw); } catch { throw new AppError('Unreadable request.'); }
      const data = (await b.as(me, () => fn(arg && typeof arg === 'object' ? arg : {}, me, tokenOf(req)))) ?? null;
      return json(res, { ok: true, data: me.can.money || name === 'info' || name === 'report' || name.startsWith('import') ? data : A.redact(data) });
    }
    if (req.method === 'POST' && p === '/upload') {
      if (!me.can.edit) A.refuse();
      const file = path.basename(decodeURIComponent(req.headers['x-file-name'] || '')).replace(/[\x00-\x1f]/g, ''); const ext = path.extname(file).slice(1).toLowerCase(); const g = (k) => url.searchParams.get(k);
      if (!/^[a-z0-9]{1,5}$/.test(ext)) throw new AppError('This file type is not supported.');
      const data = await body(req, MAX_FILE);
      return json(res, { ok: true, data: await withTemp(ext, async (_, d) => {
        const tmp = path.join(d, file); fs.writeFileSync(tmp, data);
        if (g('replace')) bidOnly(attachmentEntity(g('replace')), me);
        if (g('replace')) return b.as(me, () => b.files.replaceAttachment(Number(g('replace')), tmp));
        if (g('import')) { moneyFree(g('import'), me, {}); const t = await io.readTable(tmp); const entity = g('import'); const mapping = moneyFree(entity, me, b.importer.guess(entity, t.headers)); const token = crypto.randomUUID(); imports.set(token, { ...t, entity, owner: me.id }); if (imports.size > 30) imports.delete(imports.keys().next().value); return { token, file, headers: t.headers, count: t.rows.length, mapping, fields: importFields(entity, me) }; }
        bidOnly(g('entity'), me); return b.as(me, () => b.files.attach({ entity: g('entity'), id: Number(g('id')) }, [tmp]));
      }) });
    }
    let m;
    if ((m = /^\/attachment\/(\d+)$/.exec(p))) { const a = b.internal.get('attachments', Number(m[1]), 'Attachment'); bidOnly(a.entity, me); const ext = path.extname(a.stored_path).slice(1); return send(res, 200, fs.readFileSync(b.files.attachmentPath(a.id)), TYPES[ext], download(a.file_name, ['pdf', 'png', 'jpg', 'jpeg'].includes(ext))); }
    if ((m = /^\/template\/(\w+)$/.exec(p))) return send(res, 200, await withTemp('xlsx', async (f) => { await b.importer.template(m[1], f); return fs.readFileSync(f); }), TYPES.xlsx, download(`${m[1]}-template.xlsx`));
    if ((m = /^\/export\/(\w+)\.(xlsx|csv|pdf)$/.exec(p))) {
      const filters = Object.fromEntries([...url.searchParams].filter(([k, v]) => v && ['project_id', 'artist_id', 'vendor_id', 'department', 'currency', 'from', 'to', 'shot_id'].includes(k)));
      if (!A.reportAllowed(m[1], me.can)) A.refuse(); const rep = A.trimReport(b.reports.report({ id: m[1], filters }), me.can); const now = b.api.meta(); const label = (l, id) => b.internal.one(`SELECT ${l === 'artists' ? 'artist_name' : 'name'} n FROM ${l} WHERE id=?`, Number(id))?.n;
      const sub = [`Generated ${now.today}`, filters.project_id && `Project: ${label('projects', filters.project_id)}`, filters.artist_id && `Artist: ${label('artists', filters.artist_id)}`, filters.vendor_id && `Vendor: ${label('vendors', filters.vendor_id)}`, filters.department, filters.currency, (filters.from || filters.to) && `Dates: ${filters.from || 'start'} to ${filters.to || 'today'}`].filter(Boolean).join('  |  ');
      const out = m[2] === 'pdf' ? await reportPdf(rep, sub) : await withTemp(m[2], async (f) => { if (m[2] === 'xlsx') await io.exportXlsx(rep, f, sub); else io.exportCsv(rep, f); return fs.readFileSync(f); });
      const fileName = `${rep.title.replace(/[^\w]+/g, '-')}-${now.today}.${m[2]}`; fs.writeFileSync(path.join(b.ctx.root, 'exports', fileName), out);
      return send(res, 200, out, TYPES[m[2]], download(fileName));
    }
    return send(res, 404, 'Not found', 'text/plain');
  }
  const server = (tls ? https : http).createServer(tls || {}, (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Cross-Origin-Resource-Policy', 'same-origin'); if (site || tls) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    handle(req, res).catch((e) => { const known = e instanceof AppError; if (!known) log(`${req.method} ${req.url.split('?')[0]} ${e.stack}`); if (!res.headersSent) json(res, { ok: false, code: known ? e.code : 'ERROR', message: known ? e.message : 'Something went wrong. Details are in the log.' }, known ? 200 : 500); });
  });
  const daily = () => { try { b.files.autoBackup(); } catch (e) { log(`Automatic backup failed: ${e.stack}`); } };
  daily(); const timer = setInterval(daily, 36e5); timer.unref();
  return { server, backend: b, setupCode: b.users.count() || demo ? null : setupCode, ready, close: () => { clearInterval(timer); server.close(); b.close(); } };
}

if (require.main === module) {
  const demo = process.argv.includes('--demo'); const host = process.env.HOST || '127.0.0.1'; const port = Number(process.env.PORT) || (demo ? 4311 : 4310);
  const root = path.resolve(process.env.SPM_DATA_DIR || path.join(__dirname, '..', '..', demo ? 'data-demo' : 'data'));
  let app; try { const { TLS_CERT, TLS_KEY } = process.env; const tls = TLS_CERT && TLS_KEY ? { cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) } : null; app = createServer({ root, demo, host, tls, appUrl: process.env.APP_URL || '' }); } catch (e) { console.error(e.message); process.exit(1); }
  app.server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the app already running?` : e.message); process.exit(1); });
  app.server.listen(port, host, () => console.log(`Studio Production Manager${demo ? ' (demo data)' : ''}: ${process.env.TLS_CERT ? 'https' : 'http'}://${host === '127.0.0.1' ? 'localhost' : host}:${port}\nData folder: ${root}${app.setupCode ? `\nSetup code, needed only when setting up from another computer: ${app.setupCode}` : ''}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { app.close(); process.exit(0); });
}
module.exports = { createServer };
