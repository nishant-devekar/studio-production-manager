import { DurableObject } from 'cloudflare:workers';
import backendModule from './backend.js';
import appModule from '../server/app.js';
import clock from '../server/clock.js';
import demo from '../server/demo.js';

const { createCloudBackend } = backendModule; const { createApp, collector, SECURITY } = appModule;
const MB = 1024 * 1024; const LIMITS = { file: 25 * MB, import: 5 * MB }; // Cloudflare gives the app 128 MB of memory
const log = (m) => console.log(m);

// One instance holds the whole studio: the app and its database side by side.
export class Studio extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); clock.setZone(env.TIME_ZONE || 'UTC');
    this.demo = env.DEMO === 'on'; this.open();
    ctx.blockConcurrencyWhile(async () => { if (this.demo && !this.backend.users.count()) await this.fill(); else if (await ctx.storage.getAlarm() === null) await ctx.storage.setAlarm(Date.now() + 6e4); });
  }

  open() { this.backend = createCloudBackend(this.ctx.storage, log); this.app = createApp({ b: this.backend, demo: this.demo, publicDemo: this.demo, setupCode: this.env.SETUP_CODE || null, log, limits: LIMITS }); }

  // Puts the demo back to its sample data, now and every 24 hours.
  async fill() { await this.ctx.storage.deleteAll(); this.open(); demo.seed(this.backend); await this.backend.users.seed(demo.ACCOUNTS); await this.ctx.storage.setAlarm(Date.now() + 24 * 36e5); }

  async fetch(request) {
    const url = new URL(request.url); const headers = Object.fromEntries(request.headers); const origin = headers.origin;
    const body = async (max) => { const c = collector(max); if (request.body) for await (const d of request.body) c.add(Buffer.from(d)); return c.done(); };
    const r = await this.app.handle({ method: request.method, url: url.pathname + url.search, headers, ip: headers['cf-connecting-ip'] || 'local', local: false, https: url.protocol === 'https:', sameOrigin: !origin || origin === url.origin, body, stream: request.body });
    return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status, headers: { ...SECURITY, ...(url.protocol === 'https:' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}), ...r.headers } });
  }

  // Cloudflare wakes the app for this even when nobody is using it.
  async alarm() {
    if (this.demo) return this.ctx.blockConcurrencyWhile(() => this.fill());
    await this.ctx.storage.setAlarm(Date.now() + 6 * 36e5);
    try { this.backend.files.autoBackup(); this.backend.files.housekeeping(); } catch (e) { log(`Automatic backup failed: ${e.stack}`); }
  }
}

// The screens are served as static files before this runs, so only data requests arrive here.
export async function forward(request, studio) {
  const url = new URL(request.url);
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) { url.protocol = 'https:'; return Response.redirect(url.href, 301); }
  try { return await studio.fetch(request); }
  catch (e) { console.error(e.stack || e); return Response.json({ ok: false, code: 'ERROR', message: 'The app is busy or has used up today\'s free Cloudflare allowance. Try again in a moment. The allowance resets at 00:00 UTC.' }, { status: 503, headers: SECURITY }); }
}
// The demo has its own database, so switching it on or off never touches the real studio.
export const studioName = (env) => (env.DEMO === 'on' ? 'demo' : 'studio');
export default { fetch: (request, env) => forward(request, env.STUDIO.get(env.STUDIO.idFromName(studioName(env)), { locationHint: 'apac' })) };
