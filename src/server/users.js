'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { AppError } = require('./money');
const scrypt = promisify(crypto.scrypt);
const ROLES = { Admin: ['view', 'edit', 'money', 'admin'], Producer: ['view', 'edit', 'money'], Coordinator: ['view', 'edit'], Viewer: ['view'] };
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
async function hash(pw, salt = crypto.randomBytes(16)) { return `${salt.toString('base64')}:${(await gated(() => scrypt(pw, salt, 32, PARAMS))).toString('base64')}`; }
async function matches(pw, stored) { const [s, h] = stored.split(':'); return crypto.timingSafeEqual(await gated(() => scrypt(pw, Buffer.from(s, 'base64'), 32, PARAMS)), Buffer.from(h, 'base64')); }
// Password checks are deliberately slow. Only a few run at once, so a flood of attempts cannot tie up the server.
let running = 0; let most = 4; const waiting = [];
const limitParallel = (n) => { most = n; };
async function gated(fn) {
  if (running >= most) { if (waiting.length >= 40) throw new AppError('The app is busy. Try again in a moment.'); await new Promise((r) => waiting.push(r)); } else running++;
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
}
const COMMON = ['password', 'qwerty', '12345', 'letmein', 'welcome', 'studio', 'abcdef', 'admin'];
const DUMMY = `${Buffer.alloc(16).toString('base64')}:${Buffer.alloc(32).toString('base64')}`;
const MAX_AGE = 12 * 36e5; const BLOCK = 5 * 6e4;
const LIMITS = { pair: 10, ip: 50, user: 200 }; // failed attempts per 5 minutes

function createUsers({ internal: I }, as, log = () => {}, { sessions, fails } = { sessions: new Map(), fails: new Map() }) {
  const view = (u) => ({ id: u.id, username: u.username, name: u.display_name, role: u.role, must_change: !!u.must_change, disabled: !!u.disabled_at, last_login: u.last_login, can: Object.fromEntries(['edit', 'money', 'admin'].map((p) => [p, ROLES[u.role].includes(p)])) });
  const row = (id) => I.get('users', id, 'User');
  const count = () => I.one('SELECT COUNT(*) n FROM users').n;
  const checkPw = (pw, username) => { if (typeof pw !== 'string' || pw.length < 10) throw new AppError('Use a password of at least 10 characters.'); if (pw.length > 200) throw new AppError('This password is too long.'); const p = pw.toLowerCase(); if ((username && p.includes(username.toLowerCase())) || new Set(p).size < 5 || COMMON.some((c) => p.replace(c, '').replace(/[\d\W_]/g, '').length < 4 && p.includes(c))) throw new AppError('This password is easy to guess. Choose a less obvious one.'); return pw; };
  const role = (r) => { if (!Object.hasOwn(ROLES, r)) throw new AppError('Choose a role.'); return r; };
  const names = (p) => { const username = String(p.username || '').trim().toLowerCase(); const name = String(p.name || '').trim(); if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw new AppError('Username must be 2 to 40 letters, numbers, dots, dashes or underscores.'); if (!name) throw new AppError('Name is required.'); return { username, name }; };
  const dropSessions = (id, keep) => { for (const [t, s] of sessions) if (s.id === id && t !== keep) sessions.delete(t); };
  const key = (t) => crypto.createHash('sha256').update(String(t)).digest('hex'); // only a digest is kept in memory
  function open(id) { const t = crypto.randomBytes(32).toString('base64url'); sessions.set(key(t), { id, until: Date.now() + MAX_AGE }); return t; }
  function insert(u, h, r, must) {
    try { const id = Number(I.run('INSERT INTO users(username,display_name,role,password_hash,must_change) VALUES (?,?,?,?,?)', u.username, u.name, r, h, must ? 1 : 0).lastInsertRowid); I.audit('user', id, 'created', null, null, `${u.name} (${r})`); return id; }
    catch (e) { if (/UNIQUE/.test(e.message)) throw new AppError('This username is already in use.'); throw e; }
  }
  const keepAnAdmin = (u) => { if (u.role === 'Admin' && !u.disabled_at && I.one("SELECT COUNT(*) n FROM users WHERE role='Admin' AND disabled_at IS NULL").n < 2) throw new AppError('The app needs at least one active admin.'); };
  const temporary = () => crypto.randomBytes(9).toString('base64url');
  // Counts an attempt before it is checked, so parallel guesses count too.
  function attempt(keys) {
    const now = Date.now(); const list = keys.map(([kind, v]) => { const k = `${kind}|${v}`; let f = fails.get(k); if (!f || now - f.at > BLOCK) f = { n: 0, at: now }; return { k, f, max: LIMITS[kind] }; });
    if (list.some((x) => x.f.n >= x.max)) throw new AppError('Too many attempts. Try again in 5 minutes.');
    for (const x of list) { x.f.n++; fails.set(x.k, x.f); }
    if (fails.size > 20000) for (const [k, f] of fails) if (now - f.at > BLOCK) fails.delete(k);
    return () => list.forEach((x) => { const f = fails.get(x.k); if (f) fails.set(x.k, { n: f.n - 1, at: f.at }); });
  }
  return {
    count, ROLES, attempt,
    current(token) { const k = key(token || ''); const s = sessions.get(k); if (!s) return null; if (s.until < Date.now()) { sessions.delete(k); return null; } const u = I.one('SELECT * FROM users WHERE id=? AND disabled_at IS NULL', s.id); return u ? view(u) : null; },
    async setup(p) { const u = names(p); const h = await hash(checkPw(p.password, u.username)); if (count()) throw new AppError('Setup is already complete. Sign in instead.'); return open(as(u, () => insert(u, h, 'Admin', false))); },
    async login({ username, password }, ip) {
      const name = String(username || '').trim().toLowerCase().slice(0, 40); const undo = attempt([['pair', `${name}|${ip}`], ['ip', ip], ['user', name]]);
      const u = I.one('SELECT * FROM users WHERE username=?', name); const ok = await matches(String(password || '').slice(0, 200), u?.password_hash || DUMMY);
      if (!ok || !u || u.disabled_at) { log(`Sign-in failed: ${JSON.stringify(name)} from ${ip}`); throw new AppError('Wrong username or password.'); }
      undo(); log(`Signed in: ${JSON.stringify(name)} from ${ip}`); I.run("UPDATE users SET last_login=datetime('now') WHERE id=?", u.id); return open(u.id);
    },
    logout: (token) => sessions.delete(key(token || '')),
    list: () => I.q('SELECT * FROM users ORDER BY disabled_at IS NOT NULL, display_name').map(view),
    async add(p, me) { const u = names(p); const r = role(p.role); const pw = temporary(); const h = await hash(pw); return { id: as(me, () => insert(u, h, r, true)), username: u.username, password: pw }; },
    edit(p) {
      const u = row(p.id); const n = names({ username: u.username, name: p.name }); const r = role(p.role); if (r !== 'Admin') keepAnAdmin(u);
      I.run('UPDATE users SET display_name=?, role=? WHERE id=?', n.name, r, u.id); if (r !== u.role) I.audit('user', u.id, 'updated', 'role', u.role, r); return u.id;
    },
    setDisabled({ id, disabled }) { const u = row(id); if (disabled) { keepAnAdmin(u); dropSessions(u.id); } I.run(`UPDATE users SET disabled_at=${disabled ? "datetime('now')" : 'NULL'} WHERE id=?`, u.id); I.audit('user', u.id, disabled ? 'disabled' : 'enabled', null, null, u.display_name); return u.id; },
    async resetPassword({ id }, me) { const u = row(id); const pw = temporary(); I.run('UPDATE users SET password_hash=?, must_change=1 WHERE id=?', await hash(pw), u.id); dropSessions(u.id); as(me, () => I.audit('user', u.id, 'password reset', null, null, u.display_name)); return { username: u.username, password: pw }; },
    async changePassword({ current, password }, me, token) { const u = row(me.id); if (!await matches(String(current || '').slice(0, 200), u.password_hash)) throw new AppError('Your current password is not correct.'); if (current === password) throw new AppError('Choose a different password.'); const h = await hash(checkPw(password, u.username)); I.run('UPDATE users SET password_hash=?, must_change=0 WHERE id=?', h, u.id); dropSessions(u.id, key(token)); as(me, () => I.audit('user', u.id, 'password changed', null, null, u.display_name)); return true; },
    async seed(list) { for (const u of list) insert(u, await hash(u.password), u.role, false); },
  };
}
module.exports = { createUsers, ROLES, limitParallel };
