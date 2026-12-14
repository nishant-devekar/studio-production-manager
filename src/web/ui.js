import { html, render, useState, useEffect, useLayoutEffect, useRef, useMemo } from '/vendor/preact.js';
export { html, render, useState, useEffect, useRef, useMemo };

// ---------- shared state ----------
const listeners = new Set();
export const store = { meta: null, info: {}, version: 0, page: 'dashboard', params: {}, drawers: [], modal: null, toasts: [], session: null };
export const can = (perm) => !!store.info.me?.can[perm];
export const update = (patch) => { Object.assign(store, patch); listeners.forEach((f) => f()); };
export function useStore() { const [, set] = useState(0); useLayoutEffect(() => { const f = () => set((n) => n + 1); listeners.add(f); return () => listeners.delete(f); }, []); return store; }
export const go = (page, params = {}) => { update({ page, params, drawers: [] }); history.pushState({ page, params }, '', `#${page}`); };
export const openDrawer = (type, id) => update({ drawers: [...store.drawers, { type, id }] });
export const closeDrawer = () => update({ drawers: store.drawers.slice(0, -1) });
export const modal = (view) => update({ modal: view });
export function toast(text, bad) { const t = { text, bad }; update({ toasts: [...store.toasts, t] }); setTimeout(() => update({ toasts: store.toasts.filter((x) => x !== t) }), bad ? 6000 : 3000); }

// ---------- server calls ----------
async function request(url, options) {
  let r; try { r = await fetch(url, { method: 'POST', ...options, headers: { 'X-SPM': '1', ...options.headers } }); } catch { throw new Error('The app server is not responding. Check that it is still running.'); }
  const j = await r.json().catch(() => ({ ok: false, message: 'Unexpected response from the server.' }));
  if (j.ok) return j.data; if (j.code === 'LOGIN' || j.code === 'PASSWORD') loadSession(); throw Object.assign(new Error(j.message), { code: j.code });
}
export const call = (name, payload = {}) => request(`/api/${name}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
export const upload = (query, file) => request(`/upload?${new URLSearchParams(query)}`, { body: file, headers: { 'X-File-Name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' } });
export async function reload() { const [meta, info] = await Promise.all([call('meta'), call('info')]); update({ meta, info, version: store.version + 1 }); }
// Who is signed in, or whether the app still needs its first account.
export async function loadSession() {
  try { const s = await (await fetch('/session')).json(); const me = s.me; if (!me || me.must_change) { update({ session: s, meta: null, info: { me }, drawers: [], modal: null }); return; } if (store.info.me && store.info.me.id !== me.id) update({ page: 'dashboard', params: {} }); await reload(); update({ session: s }); }
  catch (e) { update({ fatal: 'The app server is not responding. Check that it is running, then reload this page.' }); }
}
// Picks up other people's changes while nothing is being typed.
let seen = null;
setInterval(async () => { if (document.hidden || store.modal || !store.meta || !store.session?.me || document.activeElement?.matches('input,select,textarea')) return; try { const n = await call('pulse'); if (seen !== null && n !== seen) await reload(); seen = n; } catch { /* shown by the next action */ } }, 15000);
// Saves something, asking first when the server says the action needs confirmation.
export async function save(name, payload, done) {
  let r; try { r = await call(name, payload); } catch (e) { if (e.code !== 'CONFIRM') throw e; if (!await ask(e.message)) return undefined; r = await call(name, { ...payload, confirm: true }); }
  await reload(); if (done) toast(done); return r ?? true;
}
export const act = (name, payload, done) => save(name, payload, done).catch((e) => { toast(e.message, true); update({ version: store.version + 1 }); });
export function useData(name, payload = {}) {
  const s = useStore(); const key = JSON.stringify(payload); const [st, set] = useState({ data: null, error: null });
  useEffect(() => { let on = true; call(name, payload).then((data) => on && set({ data, error: null }), (e) => on && set((p) => ({ data: p.data, error: e.message }))); return () => { on = false; }; }, [name, key, s.version]);
  return st;
}
export const ask = (text, yes = 'Continue', danger) => new Promise((ok) => {
  const prev = store.modal; const end = (v) => { update({ modal: prev }); ok(v); };
  update({ modal: html`<${Modal} title="Please confirm" size="slim" onClose=${() => end(false)} footer=${html`<button class="btn" onClick=${() => end(false)}>Cancel</button><button class=${`btn ${danger ? 'danger' : 'pri'}`} onClick=${() => end(true)}>${yes}</button>`}><p>${text}</p><//>` });
});

// ---------- formatting ----------
export const money = (m, c) => (m === null || m === undefined ? '–' : `${m < 0 ? '−' : ''}${c === 'USD' ? '$' : '₹'}${(Math.abs(m) / 100).toLocaleString(c === 'USD' ? 'en-US' : 'en-IN', { minimumFractionDigits: m % 100 ? 2 : 0, maximumFractionDigits: 2 })}`);
export const date = (d) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');
export const when = (d) => new Date(d.includes('T') ? d : `${d.replace(' ', 'T')}Z`).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
export const rateText = (r) => (r ? String(r / 10000) : 'No rate');
export const dec = (m, s = 100) => (m === null || m === undefined ? '' : String(m / s));
// INR and USD always on their own lines, never added.
export const Two = ({ m }) => (!m || (!m.INR && !m.USD) ? html`<span class="dim">–</span>` : html`<span>${m.INR ? html`<div>${money(m.INR, 'INR')}</div>` : ''}${m.USD ? html`<div>${money(m.USD, 'USD')}</div>` : ''}</span>`);
const TONE = { Assigned: 'blue', 'In Progress': 'blue', Submitted: 'amber', 'Under Review': 'amber', 'Client Feedback': 'amber', Revision: 'amber', Approved: 'green', Completed: 'green', Active: 'green', Cancelled: 'red', Rejected: 'red', Negotiation: 'amber', Revised: 'amber', Received: 'blue', Upcoming: 'blue' };
export const Status = ({ s }) => html`<span class=${`st ${TONE[s] || ''}`}><i></i>${s}</span>`;
export const StatusSelect = ({ id, value }) => !can('edit') ? html`<${Status} s=${value}/>` : html`<span class=${`st ${TONE[value] || ''}`}><i></i><${Select} cls="cellsel" label="Status" value=${value} options=${store.meta.taskStatuses} onChange=${(status) => act('patchTasks', { ids: [id], patch: { status } }, 'Status updated')}/></span>`;
export const Eta = ({ t }) => html`<span class="nowrap">${date(t.eta)}${t.overdue ? html`<div class="bad small">${t.days_left < 0 ? `${-t.days_left} day${t.days_left === -1 ? '' : 's'} late` : 'Task overdue'}</div>` : t.days_left !== null && t.days_left !== undefined ? html`<div class="dim small">${t.days_left === 0 ? 'Due today' : `${t.days_left} day${t.days_left === 1 ? '' : 's'} left`}</div>` : ''}</span>`;

const I = { grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 12h16', check: 'M9 11l3 3 8-8M20 12v7H4V5h11', folder: 'M3 6h6l2 2h10v11H3z', user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c1-4 4-6 8-6s7 2 8 6', scale: 'M12 4v16M6 20h12M5 8h14M5 8l-3 6h6zM19 8l-3 6h6z', building: 'M5 20V4h9v16M14 9h5v11M3 20h18M8 8h3M8 12h3M8 16h3', coins: 'M9 13a5 5 0 100-10 5 5 0 000 10zM14 9a6 6 0 11-5 8', chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6', swap: 'M7 4v14M7 4L3 8M7 4l4 4M17 20V6M17 20l-4-4M17 20l4-4', shield: 'M12 3l8 3v6c0 5-3 8-8 9-5-1-8-4-8-9V6z', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 100-4 2 2 0 000 4zM8 19a2 2 0 100-4 2 2 0 000 4z', menu: 'M4 6h16M4 12h16M4 18h16', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', clip: 'M8 12l6-6a3 3 0 014 4l-8 8a5 5 0 01-7-7l7-7' };
export const Icon = ({ n }) => html`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d=${I[n]}/></svg>`;

// ---------- building blocks ----------
function useEscape(fn) { useEffect(() => { const f = (e) => { if (e.key === 'Escape') { e.stopPropagation(); fn(); } }; document.addEventListener('keydown', f, true); return () => document.removeEventListener('keydown', f, true); }); }
export function Modal({ title, size = '', onClose, footer, children }) {
  const close = onClose || (() => modal(null)); const ref = useRef(); useEscape(close);
  useEffect(() => { (ref.current.querySelector('.body input,.body select,.body textarea') || ref.current.querySelector('footer .btn:last-child') || ref.current.querySelector('button'))?.focus(); }, []);
  return html`<div class="veil mid"><div ref=${ref} class=${`modal ${size}`} role="dialog" aria-modal="true" aria-label=${title}><header><h2>${title}</h2><button class="btn ghost sm" aria-label="Close" onClick=${close}><${Icon} n="x"/></button></header><div class="body">${children}</div>${footer ? html`<footer>${footer}</footer>` : ''}</div></div>`;
}
export function Drawer({ title, actions, children }) {
  useEscape(() => { if (!store.modal) closeDrawer(); });
  return html`<div class="veil" onMouseDown=${(e) => e.target === e.currentTarget && closeDrawer()}><section class="drawer" role="dialog" aria-label=${typeof title === 'string' ? title : 'Details'}><header>${store.drawers.length > 1 ? html`<button class="btn sm" onClick=${closeDrawer}>Back</button>` : ''}<h1>${title}</h1>${actions}<button class="btn ghost sm" aria-label="Close panel" onClick=${() => update({ drawers: [] })}><${Icon} n="x"/></button></header><div class="body stack">${children}</div></section></div>`;
}
export function Combo({ value, options, onChange, placeholder = 'Select', label, disabled }) {
  const [open, setOpen] = useState(false); const [text, setText] = useState(''); const [at, setAt] = useState(0); const cur = options.find((o) => String(o.id) === String(value ?? ''));
  const shown = options.filter((o) => `${o.name} ${o.hint || ''}`.toLowerCase().includes(text.toLowerCase())).slice(0, 80); const pick = (o) => { onChange(o ? o.id : null); setOpen(false); setText(''); };
  const key = (e) => { if (e.key === 'ArrowDown') { setOpen(true); setAt(Math.min(at + 1, shown.length - 1)); e.preventDefault(); } else if (e.key === 'ArrowUp') { setAt(Math.max(at - 1, 0)); e.preventDefault(); } else if (e.key === 'Enter' && open) { e.preventDefault(); if (shown[at]) pick(shown[at]); } };
  return html`<div class="combo" onFocusOut=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setText(''); } }}><input role="combobox" aria-expanded=${open} aria-label=${label || placeholder} disabled=${disabled} placeholder=${cur ? cur.name : placeholder} value=${open ? text : cur?.name || ''} onFocus=${() => { setOpen(true); setAt(0); }} onInput=${(e) => { setText(e.target.value); setOpen(true); setAt(0); }} onKeyDown=${key}/>
    ${open ? html`<div class="list">${cur ? html`<button type="button" class="dim" onClick=${() => pick(null)}>Clear</button>` : ''}${shown.map((o, i) => html`<button type="button" class=${i === at ? 'on' : ''} onClick=${() => pick(o)}><span>${o.name}</span><span class="dim small">${o.hint || ''}</span></button>`)}${shown.length ? '' : html`<button type="button" disabled class="dim">No matches</button>`}</div>` : ''}</div>`;
}
export const Select = ({ value, options, onChange, all, label, cls }) => html`<select class=${cls || ''} aria-label=${label || all} value=${value ?? ''} onClick=${(e) => e.stopPropagation()} onChange=${(e) => onChange(e.target.value)}>${all ? html`<option value="" selected=${!value}>${all}</option>` : ''}${options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return html`<option value=${v} selected=${String(v) === String(value ?? '')}>${l}</option>`; })}</select>`;

// fields: {key,label,type,options,required,hint,full,show(v),disabled,placeholder}
export function FormModal({ title, fields, initial = {}, submit, onSave, size, extra }) {
  const [v, set] = useState(() => ({ ...initial })); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go_ = async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { const r = await onSave(v); if (r !== undefined && r !== false) modal(null); } catch (x) { setErr(x.message); } setBusy(false); };
  return html`<form onSubmit=${go_}><${Modal} title=${title} size=${size} footer=${html`<button type="button" class="btn" onClick=${() => modal(null)}>Cancel</button><button class="btn pri" disabled=${busy}>${submit || 'Save'}</button>`}>
    ${err ? html`<div class="err" role="alert">${err}</div>` : ''}<div class="form">${fields.filter((f) => !f.show || f.show(v)).map((f) => { const put = (x) => set((o) => ({ ...o, [f.key]: x, ...(f.also ? f.also(x, o) : {}) })); const opts = typeof f.options === 'function' ? f.options(v) : f.options; const id = `f-${f.key}`;
      const ctl = f.type === 'combo' ? html`<${Combo} label=${f.label} value=${v[f.key]} options=${opts} onChange=${put} placeholder=${f.placeholder || 'Search'} disabled=${f.disabled}/>` : f.type === 'select' ? html`<${Select} label=${f.label} value=${v[f.key]} options=${opts} onChange=${put} all=${f.all}/>`
        : f.type === 'area' ? html`<textarea id=${id} value=${v[f.key] ?? ''} onInput=${(e) => put(e.target.value)}></textarea>` : html`<input id=${id} type=${['date', 'password'].includes(f.type) ? f.type : 'text'} inputmode=${f.type === 'number' ? 'decimal' : undefined} list=${f.list ? `${id}-l` : undefined} value=${v[f.key] ?? ''} disabled=${f.disabled} placeholder=${f.placeholder || ''} onInput=${(e) => put(e.target.value)}/>`;
      return html`<label class=${f.full ? 'full' : ''}><span>${f.label}${f.required ? ' *' : ''}</span>${ctl}${f.list ? html`<datalist id=${`${id}-l`}>${f.list.map((x) => html`<option value=${x}/>`)}</datalist>` : ''}${f.hint ? html`<div class="hint">${f.hint}</div>` : ''}</label>`; })}${extra ? extra(v) : ''}</div><//></form>`;
}
// columns: {key,label,num,get(row) for sorting,render(row)}
export function Table({ columns: allColumns, rows, onRow, select, empty, size = 25, sort: first }) {
  const columns = allColumns.filter((c) => !c.need || can(c.need)); const [sort, setSort] = useState(first || null); const [page, setPage] = useState(0);
  const sorted = useMemo(() => { if (!sort) return rows || []; const c = columns.find((x) => x.key === sort.key); const g = c?.get || ((r) => r[sort.key]); return [...rows || []].sort((a, b) => { const x = g(a); const y = g(b); if (x === y) return 0; if (x === null || x === undefined || x === '') return 1; if (y === null || y === undefined || y === '') return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir; }); }, [rows, sort]);
  if (!rows) return html`<div class="empty">Loading…</div>`; if (!rows.length) return html`<div class="tw"><div class="empty">${empty || 'Nothing here yet.'}</div></div>`;
  const pages = Math.ceil(sorted.length / size); const p = Math.min(page, pages - 1); const view = sorted.slice(p * size, (p + 1) * size); const ids = select ? view.map((r) => r.id) : []; const all = ids.length && ids.every((i) => select.ids.includes(i));
  return html`<div><div class="tw"><table><thead><tr>${select ? html`<th><input type="checkbox" aria-label="Select all on this page" checked=${all} onChange=${() => select.set(all ? select.ids.filter((i) => !ids.includes(i)) : [...new Set([...select.ids, ...ids])])}/></th>` : ''}${columns.map((c) => html`<th class=${c.num ? 'num' : ''} aria-sort=${sort?.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>${c.label ? html`<button onClick=${() => setSort({ key: c.key, dir: sort?.key === c.key ? -sort.dir : 1 })}>${c.label}${sort?.key === c.key ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button>` : ''}</th>`)}</tr></thead>
    <tbody>${view.map((r) => html`<tr key=${r.id} class=${`${onRow ? 'click' : ''} ${select?.ids.includes(r.id) ? 'sel' : ''}`} tabindex=${onRow ? 0 : undefined} onClick=${onRow ? (e) => { if (!e.target.closest('input,select,button,a')) onRow(r); } : undefined} onKeyDown=${onRow ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onRow(r); } : undefined}>${select ? html`<td><input type="checkbox" aria-label="Select row" checked=${select.ids.includes(r.id)} onChange=${() => select.set(select.ids.includes(r.id) ? select.ids.filter((i) => i !== r.id) : [...select.ids, r.id])}/></td>` : ''}${columns.map((c) => html`<td class=${c.num ? 'num' : ''}>${c.render ? c.render(r) : r[c.key] ?? html`<span class="dim">–</span>`}</td>`)}</tr>`)}</tbody></table></div>
    ${sorted.length > size ? html`<div class="pager"><span class="dim small">${p * size + 1}–${Math.min((p + 1) * size, sorted.length)} of ${sorted.length}</span><button class="btn sm" disabled=${!p} onClick=${() => setPage(p - 1)}>Previous</button><button class="btn sm" disabled=${p >= pages - 1} onClick=${() => setPage(p + 1)}>Next</button></div>` : ''}</div>`;
}
export const KV = ({ items }) => html`<dl class="kv">${items.filter((x) => !x[2] || can(x[2])).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v === null || v === undefined || v === '' ? '–' : v}</dd></div>`)}</dl>`;
export const Panel = ({ title, actions, children }) => html`<section class="panel"><div class="row" style="margin-bottom:10px"><h2 class="grow">${title}</h2>${actions}</div>${children}</section>`;

// ---------- charts: horizontal bars (one or two series) and monthly columns ----------
export function Bars({ rows, series, fmt = String, empty = 'No data for these filters.' }) {
  const s = series || [{ key: 'value' }]; const data = rows.filter((r) => s.some((x) => r[x.key])).slice(0, 10); if (!data.length) return html`<div class="dim small">${empty}</div>`;
  const max = Math.max(...data.flatMap((r) => s.map((x) => r[x.key] || 0)));
  return html`<div>${s.length > 1 ? html`<div class="legend">${s.map((x, i) => html`<span class=${i ? 'b2' : ''}><i></i>${x.label}</span>`)}</div>` : ''}<div class="bars">${data.map((r) => html`<div class="l" title=${r.label}>${r.label}</div><div class="b">${s.map((x, i) => html`<div class=${`bar ${i ? 'b2' : ''}`} title=${`${r.label}${x.label ? `, ${x.label}` : ''}: ${fmt(r[x.key] || 0)}`}><i style=${`width:${(r[x.key] || 0) / max * 78}%`}></i><span>${fmt(r[x.key] || 0)}</span></div>`)}</div>`)}</div>${rows.length > 10 ? html`<p class="dim small" style="margin-top:8px">Top 10 of ${rows.length}. See Reports for the full list.</p>` : ''}</div>`;
}
export function Columns({ rows }) {
  if (!rows.length) return html`<div class="dim small">No completed tasks for these filters.</div>`; const view = rows.slice(-12); const max = Math.max(...view.map((r) => r.value));
  const name = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
  return html`<div><div class="cols">${view.map((r) => html`<div title=${`${name(r.label)}: ${r.value} completed`}><span>${r.value}</span><i style=${`height:${r.value / max * 84}%`}></i></div>`)}</div><div class="colx">${view.map((r) => html`<span>${name(r.label)}</span>`)}</div></div>`;
}
