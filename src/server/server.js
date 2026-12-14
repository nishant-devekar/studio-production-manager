'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createBackend } = require('./backend');
const { createApp, collector, SECURITY, TYPES } = require('./app');

const LOOPBACK = ['127.0.0.1', 'localhost', '::1', '[::1]'];
const WEB = path.join(__dirname, '..', 'web');
const MAX_FILE = 50 * 1024 * 1024;

function createServer({ root, demo = false, host = '127.0.0.1', tls = null, appUrl = '' }) {
  // appUrl is the public https address when the app runs behind a proxy such as Caddy.
  const site = appUrl ? new URL(appUrl) : null;
  if (site && site.protocol !== 'https:') throw new Error('APP_URL must start with https://');
  if (demo && site) throw new Error('The demo has published passwords, so it only runs on this computer.');
  if (demo && !LOOPBACK.includes(host)) throw new Error('The demo has published passwords, so it only runs on this computer.');
  const log = (m) => { try { const f = path.join(root, 'logs', 'app.log'); if (fs.existsSync(f) && fs.statSync(f).size > 5e6) fs.renameSync(f, `${f}.1`); fs.appendFileSync(f, `${new Date().toISOString()} ${m}\n`); } catch { /* logging must not stop the app */ } };
  const b = createBackend(root, log);
  if (demo && !b.api.projects({ archived: true }).length) require('./demo').seed(b);
  const setupCode = crypto.randomBytes(6).toString('hex');
  const ready = demo && !b.users.count() ? b.users.seed(require('./demo').ACCOUNTS) : Promise.resolve();
  const app = createApp({ b, demo, setupCode, log, limits: { file: MAX_FILE, import: MAX_FILE } });

  const body = (req) => (max) => new Promise((ok, no) => { const c = collector(max); req.on('data', (d) => { try { c.add(d); } catch (e) { no(e); req.destroy(); } }); req.on('end', () => ok(c.done())); req.on('error', no); });
  // First-time setup is open only to a browser on this computer. Anyone else needs the code printed at startup.
  const isLocal = (req) => !site && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && LOOPBACK.includes((req.headers.host || '').replace(/:\d+$/, ''));

  // Behind the proxy, the last address in the header is the one the proxy itself saw.
  const clientIp = (req) => (site && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
  const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return site ? o === site.origin : new URL(o).host === req.headers.host; } catch { return false; } };

  async function handle(req, res) {
    const plain = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(text); };
    if (req.url === '/healthz') return plain(200, 'ok');
    if (site && req.headers.host !== site.host) return plain(421, 'Wrong address');
    if (req.method === 'GET' || req.method === 'HEAD') {
      let p = ''; try { p = decodeURIComponent(new URL(req.url, 'http://app').pathname); } catch { /* refused below */ }
      const file = p.includes('\0') ? '' : path.resolve(WEB, p === '/' ? 'index.html' : p.slice(1));
      if (file.startsWith(WEB + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) { res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).slice(1)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(file)); }
    }
    await ready;
    const r = await app.handle({ method: req.method, url: req.url, headers: req.headers, ip: clientIp(req), local: isLocal(req), https: !!(tls || site), sameOrigin: sameOrigin(req), body: body(req) });
    res.writeHead(r.status, r.headers); res.end(r.body);
  }
  const server = (tls ? https : http).createServer(tls || {}, (req, res) => {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v); if (site || tls) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    handle(req, res).catch((e) => { log(`${req.method} ${e.stack}`); if (!res.headersSent) res.writeHead(500); res.end(); });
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
