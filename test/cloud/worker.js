// Test entry: the real app, plus a way to open a fresh studio per test and look inside it. Never published.
import { Studio as Real, forward } from '../../src/cloud/worker.js';
import demo from '../../src/server/demo.js';
export class Studio extends Real {
  constructor(ctx, env) { super(ctx, (ctx.id.name || '').startsWith('demo-') ? { ...env, DEMO: 'on' } : env); }
  seed() { demo.seed(this.backend); }
  everything() { const { api, reports } = this.backend; const out = { dashboard: api.dashboard(), tracker: api.tracker(), bids: api.bids(), tasks: api.tasks(), costs: api.costs() }; for (const { id } of reports.reportList()) out[id] = reports.report({ id }); return JSON.parse(JSON.stringify(out)); }
  // Rows read by one call, first with nothing in memory and then again.
  cost(name) { const { sql } = this.ctx.storage; const real = sql.exec; let rows = 0; const proto = Object.getPrototypeOf(sql); proto.exec = function exec(...a) { const c = real.apply(this, a); const r = c.toArray(); rows += c.rowsRead; return { toArray: () => r, one: () => r[0] }; }; try { this.backend.ctx.db.exec('SELECT 1'); return [0, 1].map(() => { rows = 0; this.backend.api[name]({}); return rows; }); } finally { proto.exec = real; } }
  runAlarm() { return this.alarm(); }
  grow(n) { const { api } = this.backend; const p = api.projects()[0].id; const v = api.vendors().map((x) => x.id); const a = api.artists().filter((x) => x.department === 'Matchmove').map((x) => x.id); for (let i = 0; i < Number(n); i++) { const shot = { project_id: p, sequence: `S${i % 20}`, shot_number: `G${i}`, department: 'Matchmove' }; api.saveTask({ ...shot, artist_id: a[i % a.length], original_eta: '2027-01-01', status: 'In Progress' }); for (const x of v.slice(0, 2)) api.addBid({ ...shot, vendor_id: x, amount: 100 + i, received_date: '2026-12-01' }); } }
  blobs() { return this.ctx.storage.sql.exec('SELECT path FROM _blobs WHERE n=0').toArray().map((r) => r.path); }
  damage(id) { this.ctx.storage.sql.exec("UPDATE _blobs SET data=x'00' WHERE path=?", `backup/${id}`); }
  locked() { return ["UPDATE tasks SET original_eta='2020-01-01'", 'UPDATE bids SET received_minor=1', 'UPDATE cost_entries SET amount_minor=1'].map((t) => { try { this.ctx.storage.sql.exec(t); return 'changed'; } catch (e) { return e.message; } }); }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url); const studio = env.STUDIO.getByName(request.headers.get('x-test-studio') || 'studio'); const m = /^\/__test\/(\w+)$/.exec(url.pathname);
    if (m) return Response.json((await studio[m[1]](url.searchParams.get('arg') || undefined)) ?? null); return forward(request, studio);
  },
};
