'use strict';
// Starts Cloudflare's own runtime on this computer. No account or internet needed.
const { spawn } = require('node:child_process'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const net = require('node:net'); const { randomUUID } = require('node:crypto');
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
async function runtime(store = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-cf-'))) {
  const port = await freePort(); const bin = path.join(__dirname, '..', '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const p = spawn(process.execPath, [bin, 'dev', '-c', path.join(__dirname, 'wrangler.jsonc'), '--port', String(port), '--ip', '127.0.0.1', '--persist-to', store], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  let out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; }); const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/session`)).ok) break; } catch { /* still starting */ } if (i > 120 || p.exitCode !== null) throw new Error(`Cloudflare runtime did not start:\n${out}`); await new Promise((r) => setTimeout(r, 500)); }
  return { url, store, log: () => out, stop: () => new Promise((r) => { p.on('exit', r); p.kill('SIGTERM'); }), clean: () => fs.rmSync(store, { recursive: true, force: true }) };
}
// The same helpers the Node tests use, pointed at a fresh studio.
function client(url, studio = randomUUID()) {
  const H = { 'X-Test-Studio': studio };
  const raw = (p, body, cookie, headers = {}) => fetch(url + p, { method: 'POST', headers: { 'X-SPM': '1', ...H, ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body ?? {}) });
  const enter = async (p, body, h) => { const r = await raw(p, p === '/setup' && !h ? { code: 'test-code', ...body } : body, null, h); const j = await r.json(); return { ...j, cookie: r.headers.get('set-cookie')?.split(';')[0], full: r.headers.get('set-cookie') }; };
  const as = (cookie) => async (n, p) => (await raw(`/api/${n}`, p, cookie)).json();
  return { app: { setupCode: 'test-code' }, studio, url, raw, enter, as, get: (p, cookie) => fetch(url + p, { headers: { ...H, ...(cookie ? { Cookie: cookie } : {}) } }), inside: async (n, arg = '') => { const r = await fetch(`${url}/__test/${n}?arg=${encodeURIComponent(arg)}`, { headers: H }); if (!r.ok) throw new Error(await r.text()); return r.json(); }, stop() {} };
}
module.exports = { runtime, client };
