'use strict';
const C = require('./schema');
const { day } = require('./clock');
const M = require('./money');
const { AppError } = M;

const DONE = ['Approved', 'Completed'];
const NOT_LATE = [...DONE, 'On Hold', 'Cancelled'];
const ACTIVE = ['In Progress', 'Submitted', 'Under Review', 'Client Feedback', 'Revision'];
const PENDING = ['Unassigned', 'Assigned', 'On Hold'];
const today = () => day();
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

const clean = (v) => { const s = v === null || v === undefined ? '' : String(v).trim(); return s === '' ? null : s; };
function required(v, label) { const s = clean(v); if (!s) throw new AppError(`${label} is required.`); return s; }
function oneOf(v, list, label) {
  const hit = list.find((x) => x.toLowerCase() === String(v ?? '').trim().toLowerCase());
  if (!hit) throw new AppError(`${label} must be one of: ${list.join(', ')}.`);
  return hit;
}
function date(v, label, req) {
  const s = clean(v);
  if (!s) { if (req) throw new AppError(`${label} is required.`); return null; }
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== s) throw new AppError(`${label} must be a valid date (YYYY-MM-DD).`);
  return s;
}
const confirmFirst = (p, msg) => { if (!p.confirm) throw new AppError(msg, 'CONFIRM'); };
const emptyMoney = () => ({ INR: 0, USD: 0, combined: 0, missing: 0 });

function createServices(ctx) {
  const q = (sql, ...a) => ctx.db.prepare(sql).all(...a);
  const one = (sql, ...a) => ctx.db.prepare(sql).get(...a);
  const run = (sql, ...a) => ctx.db.prepare(sql).run(...a);
  const tx = (fn) => ctx.db.transaction(fn);
  const str = (v) => (v === null || v === undefined ? null : String(v));
  const audit = (entity, id, action, field, o, n, note) =>
    run('INSERT INTO audit_log(entity,entity_id,action,field,old_value,new_value,note,user_name) VALUES (?,?,?,?,?,?,?,?)', entity, id, action, field ?? null, str(o), str(n), note ?? null, ctx.user ?? null);
  function get(table, id, label) { const r = one(`SELECT * FROM ${table} WHERE id=?`, Number(id)); if (!r) throw new AppError(`${label} was not found.`); return r; }
  // Inserts or updates a row and records every changed field.
  function write(table, entity, id, cols, note) {
    const keys = Object.keys(cols);
    if (!id) {
      const r = run(`INSERT INTO ${table}(${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...Object.values(cols));
      audit(entity, Number(r.lastInsertRowid), 'created', null, null, null, note);
      return Number(r.lastInsertRowid);
    }
    const old = get(table, id, entity);
    const changed = keys.filter((k) => old[k] !== cols[k]);
    if (changed.length) {
      run(`UPDATE ${table} SET ${changed.map((k) => `${k}=?`).join(',')}, updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?`, ...changed.map((k) => cols[k]), id);
      for (const k of changed) audit(entity, id, 'updated', k, old[k], cols[k], note);
    }
    return id;
  }
  // Refuses a save made from a form that was opened before someone else changed the record.
  function fresh(table, entity, id, p) {
    if (!id || !p.updated_at) return; const r = get(table, id, 'Record'); if (r.updated_at === p.updated_at) return;
    const who = one('SELECT user_name u FROM audit_log WHERE entity=? AND entity_id=? ORDER BY id DESC LIMIT 1', entity, Number(id))?.u;
    throw new AppError(`${who || 'Someone'} changed this ${entity} after you opened it. Close this form and open it again to see the latest version.`, 'STALE');
  }
  function unique(fn, msg) { try { return fn(); } catch (e) { if (/UNIQUE constraint/.test(e.message)) throw new AppError(msg); throw e; } }
  const settings = () => Object.fromEntries(q('SELECT * FROM settings').map((r) => [r.key, r.value]));

  // ---------- money aggregation: INR and USD are never added together ----------
  function add(acc, minor, currency, rateE4) {
    if (minor === null || minor === undefined) return acc;
    acc[currency] += minor;
    const rep = ctx.reporting || (ctx.reporting = settings().reporting_currency);
    if (currency === rep) acc.combined += minor;
    else if (rateE4) acc.combined += Math.sign(minor) * M.convert(Math.abs(minor), currency, rateE4);
    else acc.missing++;
    return acc;
  }

  // ---------- base rows ----------
  // Joined in memory from whole tables. On Cloudflare db.table() is cached until that table changes,
  // because the free plan limits how many rows can be read each day.
  const table = (name) => ctx.db.table(name);
  const byId = (name) => new Map(table(name).map((r) => [r.id, r]));
  const fold = (v) => String(v).replace(/[A-Z]/g, (c) => c.toLowerCase()); // the same order as COLLATE NOCASE
  const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  function places() { const P = byId('projects'); return new Map(table('shots').map((s) => [s.id, { sequence: s.sequence, shot_number: s.shot_number, project_id: s.project_id, project: P.get(s.project_id).name }])); }
  function taskRows() {
    const S = places(); const A = byId('artists'); const V = byId('vendors');
    return table('tasks').filter((t) => !t.archived_at).map((t) => { const a = A.get(t.artist_id); return { ...t, ...S.get(t.shot_id), artist: a?.artist_name ?? null, designation: a?.designation ?? null, vendor: V.get(t.vendor_id)?.name ?? null, eta: t.revised_eta ?? t.original_eta }; })
      .map((t) => [fold(t.project), fold(t.sequence), fold(t.shot_number), t]).sort((x, y) => order(x[0], y[0]) || order(x[1], y[1]) || order(x[2], y[2]) || x[3].id - y[3].id).map((x) => x[3]);
  }
  function bidRows() {
    const S = places(); const V = byId('vendors'); const spent = new Map(); for (const c of table('cost_entries')) if (c.bid_id && !c.voided_at) spent.set(c.bid_id, (spent.get(c.bid_id) || 0) + c.amount_minor);
    return table('bids').filter((b) => !b.archived_at).map((b) => ({ ...b, ...S.get(b.shot_id), vendor: V.get(b.vendor_id).name, actual_minor: spent.get(b.id) ?? null })).sort((x, y) => order(y.received_date, x.received_date) || y.id - x.id);
  }
  function costRows() {
    const S = places(); const V = byId('vendors'); const B = byId('bids');
    return table('cost_entries').filter((c) => !c.voided_at).map((c) => { const b = B.get(c.bid_id); return { ...c, ...S.get(c.shot_id), vendor_id: b?.vendor_id ?? null, vendor: V.get(b?.vendor_id)?.name ?? null, reference: b?.reference ?? null }; }).sort((x, y) => order(y.cost_date, x.cost_date) || y.id - x.id);
  }
  const inRange = (d, f) => (!f.from && !f.to) || (!!d && (!f.from || d >= f.from) && (!f.to || d <= f.to));
  const match = (r, f, keys) => keys.every((k) => f[k] === undefined || f[k] === null || f[k] === '' || String(r[k]) === String(f[k]));
  const has = (v, s) => !s || String(v ?? '').toLowerCase().includes(String(s).toLowerCase());
  function tasks(f = {}) {
    const now = today();
    return taskRows().map((t) => {
      t.overdue = !!t.eta && t.eta < now && !NOT_LATE.includes(t.status);
      t.days_left = t.eta && !NOT_LATE.includes(t.status) ? daysBetween(now, t.eta) : null;
      t.slip_days = t.revised_eta && t.original_eta ? daysBetween(t.original_eta, t.revised_eta) : 0;
      return t;
    }).filter((t) => match(t, f, ['project_id', 'artist_id', 'vendor_id', 'department', 'status', 'priority', 'shot_id', 'currency'])
      && (!f.overdue || t.overdue) && (!f.state || { active: ACTIVE, pending: PENDING, done: DONE }[f.state].includes(t.status))
      && (!f.unassigned || (!t.artist_id && !t.vendor_id)) && has(t.sequence, f.sequence) && has(t.shot_number, f.shot)
      && inRange(t.eta || t.assignment_date, f)
      && has([t.project, t.sequence, t.shot_number, t.artist, t.vendor, t.description].join(' '), f.search));
  }
  function bids(f = {}) {
    return bidRows().filter((b) => match(b, f, ['project_id', 'vendor_id', 'department', 'status', 'currency', 'shot_id'])
      && (!f.undecided || !['Approved', 'Rejected'].includes(b.status)) && has(b.shot_number, f.shot) && inRange(b.received_date, f)
      && has([b.project, b.sequence, b.shot_number, b.vendor, b.reference, b.task_description].join(' '), f.search));
  }
  const costs = (f = {}) => costRows().filter((c) => match(c, f, ['project_id', 'vendor_id', 'department', 'currency', 'shot_id', 'bid_id'])
    && inRange(c.cost_date, f) && has([c.project, c.sequence, c.shot_number, c.vendor, c.description].join(' '), f.search));

  // Lowest received quote for each shot + department. Quotes in different currencies are compared
  // only through their own saved rate; a group that cannot be compared is counted, not guessed.
  function lowestQuotes(list) {
    const groups = Map.groupBy(list, (b) => `${b.shot_id}|${b.department}`);
    const out = { ...emptyMoney(), groups: 0, uncomparable: 0 };
    for (const g of groups.values()) {
      const mixed = new Set(g.map((b) => b.currency)).size > 1;
      const inr = (b) => (b.currency === 'INR' ? b.received_minor : M.convert(b.received_minor, 'USD', b.rate_e4));
      if (mixed && g.some((b) => inr(b) === null)) { out.uncomparable++; continue; }
      const best = g.reduce((x, y) => ((mixed ? inr(y) < inr(x) : y.received_minor < x.received_minor) ? y : x));
      add(out, best.received_minor, best.currency, best.rate_e4); out.groups++;
    }
    return out;
  }
  const finalAmount = (b) => b.negotiated_minor ?? b.approved_minor;
  function finance(bidList, costList) {
    const t = Object.fromEntries(['received', 'revised', 'negotiated', 'approved', 'actual', 'savings', 'overrun', 'variance'].map((k) => [k, emptyMoney()]));
    for (const b of bidList) {
      add(t.received, b.received_minor, b.currency, b.rate_e4);
      add(t.revised, b.revised_minor, b.currency, b.rate_e4);
      add(t.negotiated, b.negotiated_minor, b.currency, b.rate_e4);
      if (b.status !== 'Approved') continue;
      add(t.approved, b.approved_minor, b.currency, b.rate_e4);
      add(t.savings, b.received_minor - finalAmount(b), b.currency, b.rate_e4);
      if (b.actual_minor !== null) {
        const v = b.actual_minor - b.approved_minor;
        add(t.variance, v, b.currency, b.rate_e4);
        if (v > 0) add(t.overrun, v, b.currency, b.rate_e4);
      }
    }
    for (const c of costList) add(t.actual, c.amount_minor, c.currency, c.rate_e4);
    t.lowest = lowestQuotes(bidList);
    return t;
  }
  const taskCounts = (list) => ({
    total: list.length, active: list.filter((t) => ACTIVE.includes(t.status)).length, completed: list.filter((t) => DONE.includes(t.status)).length,
    pending: list.filter((t) => PENDING.includes(t.status)).length, overdue: list.filter((t) => t.overdue).length,
    progress: (() => { const n = list.filter((t) => t.status !== 'Cancelled').length; return n ? Math.round(list.filter((t) => DONE.includes(t.status)).length * 100 / n) : 0; })(),
  });

  // ---------- shots ----------
  function shotId(p) {
    if (p.shot_id) return get('shots', p.shot_id, 'Shot').id;
    const proj = get('projects', required(p.project_id, 'Project'), 'Project');
    if (proj.archived_at) throw new AppError('This project is archived.');
    const seq = clean(p.sequence) || ''; const num = required(p.shot_number, 'Shot number');
    const hit = one('SELECT id FROM shots WHERE project_id=? AND sequence=? AND shot_number=?', proj.id, seq, num);
    if (hit) return hit.id;
    const id = Number(run('INSERT INTO shots(project_id,sequence,shot_number) VALUES (?,?,?)', proj.id, seq, num).lastInsertRowid);
    audit('shot', id, 'created'); return id;
  }

  // ---------- master data ----------
  function saveProject(p) {
    fresh('projects', 'project', p.id, p);
    const cols = { name: required(p.name, 'Project name'), client: clean(p.client), manager: clean(p.manager), start_date: date(p.start_date, 'Start date'), end_date: date(p.end_date, 'End date'),
      status: oneOf(p.status || 'Active', C.PROJECT_STATUSES, 'Project status'), budget_minor: M.money(p.budget, 'Project budget'), budget_currency: oneOf(p.budget_currency || 'INR', ['INR', 'USD'], 'Currency'),
      description: clean(p.description), notes: clean(p.notes) };
    if (cols.start_date && cols.end_date && cols.end_date < cols.start_date) throw new AppError('End date cannot be before the start date.');
    if (p.keepMoney) { delete cols.budget_minor; delete cols.budget_currency; }
    cols.archived_at = cols.status === 'Archived' ? (p.id && get('projects', p.id, 'Project').archived_at) || new Date().toISOString() : null;
    return tx(() => unique(() => write('projects', 'project', p.id, cols), 'A project with this name already exists.'));
  }
  function saveArtist(p) {
    fresh('artists', 'artist', p.id, p);
    const cols = { artist_name: required(p.artist_name, 'Artist name'), designation: clean(p.designation), department: oneOf(p.department, C.DEPARTMENTS, 'Department') };
    return tx(() => unique(() => write('artists', 'artist', p.id, cols), 'An active artist with this name already exists.'));
  }
  function saveVendor(p) {
    fresh('vendors', 'vendor', p.id, p);
    const cols = { name: required(p.name, 'Vendor name') };
    for (const k of ['company', 'contact_person', 'email', 'phone', 'location', 'specialization', 'notes']) cols[k] = clean(p[k]);
    cols.status = oneOf(p.status || 'Active', ['Active', 'Inactive'], 'Vendor status');
    if (cols.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cols.email)) throw new AppError('Enter a valid email address.');
    return tx(() => unique(() => write('vendors', 'vendor', p.id, cols), 'An active vendor with this name already exists.'));
  }
  function setArchived({ entity, id, archived, confirm }) {
    const table = { project: 'projects', artist: 'artists', vendor: 'vendors', task: 'tasks', bid: 'bids' }[entity];
    if (!table) throw new AppError('This record cannot be archived.');
    const row = get(table, id, 'Record');
    if (archived) {
      const open = entity === 'artist' ? tasks({ artist_id: id }) : entity === 'vendor' ? tasks({ vendor_id: id }) : [];
      const n = open.filter((t) => ![...DONE, 'Cancelled'].includes(t.status)).length;
      if (entity === 'bid' && row.status === 'Approved') throw new AppError('Withdraw the approval before archiving this bid.');
      confirmFirst({ confirm }, n ? `This ${entity} still has ${n} open task${n > 1 ? 's' : ''}. Archive anyway? History is kept.` : `Archive this ${entity}? Its history is kept.`);
    }
    const cols = { archived_at: archived ? new Date().toISOString() : null };
    if (entity === 'project') cols.status = archived ? 'Archived' : 'Active';
    return tx(() => unique(() => write(table, entity, id, cols), 'An active record with this name already exists.'));
  }
  function projects(f = {}) {
    const ts = Map.groupBy(tasks(), (t) => t.project_id); const shots = Map.groupBy(table('shots'), (x) => x.project_id);
    return q('SELECT * FROM projects ORDER BY name').filter((p) => (f.archived ? true : !p.archived_at) && (!f.status || p.status === f.status) && has([p.name, p.client, p.manager].join(' '), f.search))
      .map((p) => ({ ...p, code: `PRJ-${String(p.id).padStart(4, '0')}`, ...taskCounts(ts.get(p.id) || []), shots: (shots.get(p.id) || []).length }));
  }
  function projectDetail({ id }) {
    const p = projects({ archived: true }).find((x) => x.id === Number(id)); if (!p) throw new AppError('Project was not found.');
    const t = tasks({ project_id: id }); const b = bids({ project_id: id });
    return { ...p, artists: new Set(t.map((x) => x.artist_id).filter(Boolean)).size, received_bids: b.length, approved_bids: b.filter((x) => x.status === 'Approved').length, finance: finance(b, costs({ project_id: id })), tasks: t };
  }
  function artists(f = {}) {
    const ts = Map.groupBy(tasks(), (t) => t.artist_id);
    return q('SELECT * FROM artists ORDER BY artist_name').filter((a) => (f.archived || !a.archived_at) && match(a, f, ['department', 'designation']) && has(a.artist_name, f.search))
      .map((a) => ({ ...a, ...taskCounts(ts.get(a.id) || []) }));
  }
  function artistDetail({ id }) {
    const a = artists({ archived: true }).find((x) => x.id === Number(id)); if (!a) throw new AppError('Artist was not found.');
    const t = tasks({ artist_id: id });
    return { ...a, shots: new Set(t.map((x) => x.shot_id)).size, projects: [...new Set(t.map((x) => x.project))], tasks: t };
  }
  function vendors(f = {}) {
    const bs = Map.groupBy(bids(), (b) => b.vendor_id); const ts = Map.groupBy(tasks(), (t) => t.vendor_id);
    return q('SELECT * FROM vendors ORDER BY name').filter((v) => (f.archived || !v.archived_at) && match(v, f, ['status']) && has([v.name, v.company, v.contact_person, v.specialization].join(' '), f.search)).map((v) => {
      const b = bs.get(v.id) || [];
      return { ...v, code: `VEN-${String(v.id).padStart(4, '0')}`, bids: b.length, approved_bids: b.filter((x) => x.status === 'Approved').length, rejected_bids: b.filter((x) => x.status === 'Rejected').length, task_count: (ts.get(v.id) || []).length, finance: finance(b, costs({ vendor_id: v.id })) };
    });
  }
  function vendorDetail({ id }) {
    const v = vendors({ archived: true }).find((x) => x.id === Number(id)); if (!v) throw new AppError('Vendor was not found.');
    return { ...v, bid_list: bids({ vendor_id: id }), tasks: tasks({ vendor_id: id }) };
  }

  // ---------- tasks ----------
  function assignee(table, id, oldId, label) {
    if (!id) return null;
    const r = get(table, id, label);
    if (r.archived_at && r.id !== oldId) throw new AppError(`${label} is archived and cannot be assigned.`);
    return r.id;
  }
  function statusDates(cols, old, status) {
    cols.status = status;
    if (status === 'Submitted' && old?.status !== 'Submitted') cols.submitted_date = today();
    if (status === 'Approved') cols.approved_date = old?.approved_date || today();
    if (status === 'Completed') cols.completion_date = cols.completion_date || old?.completion_date || today();
    if (!DONE.includes(status)) { cols.approved_date = null; cols.completion_date = null; } // reopened; earlier dates stay in history
  }
  function saveTask(p) {
    return tx(() => {
      const old = p.id ? get('tasks', p.id, 'Task') : null; fresh('tasks', 'task', p.id, p);
      const cols = { department: oneOf(p.department, C.DEPARTMENTS, 'Department'), description: clean(p.description),
        artist_id: assignee('artists', p.artist_id, old?.artist_id, 'This artist'), vendor_id: assignee('vendors', p.vendor_id, old?.vendor_id, 'This vendor'),
        assignment_date: date(p.assignment_date, 'Assignment date'), start_date: date(p.start_date, 'Start date'),
        priority: oneOf(p.priority || 'Normal', C.PRIORITIES, 'Priority'), bid_qty_milli: M.quantity(p.bid_qty, 'Bid quantity'), bid_unit: clean(p.bid_unit),
        bid_cost_minor: M.money(p.bid_cost, 'Bid cost'), currency: oneOf(p.currency || 'INR', ['INR', 'USD'], 'Currency'), notes: clean(p.notes) };
      if (p.keepMoney) for (const k of ['bid_qty_milli', 'bid_unit', 'bid_cost_minor', 'currency']) delete cols[k];
      if (!old) cols.shot_id = shotId(p);
      if (!old || !old.original_eta) cols.original_eta = date(p.original_eta, 'Original ETA');
      else if (p.original_eta && p.original_eta !== old.original_eta) throw new AppError('The original ETA cannot be changed. Revise the ETA instead.');
      const who = cols.artist_id || cols.vendor_id;
      let status = oneOf(p.status || old?.status || 'Unassigned', C.TASK_STATUSES, 'Task status');
      if (who && status === 'Unassigned') status = 'Assigned';
      if (!who && status === 'Assigned') status = 'Unassigned';
      if (who && !cols.assignment_date) cols.assignment_date = today();
      if (p.completion_date) cols.completion_date = date(p.completion_date, 'Completion date');
      statusDates(cols, old, status);
      const eta = cols.original_eta ?? old?.original_eta;
      if (cols.start_date && eta && !old && eta < cols.start_date) throw new AppError('Original ETA cannot be before the start date.');
      const id = write('tasks', 'task', p.id, cols);
      if (!old) audit('task', id, 'updated', 'status', null, status);
      if (!old && p.revised_eta && p.revised_eta !== cols.original_eta) reviseEta({ task_id: id, new_eta: p.revised_eta, reason: p.eta_reason || 'Imported revised ETA' });
      return id;
    });
  }
  function reviseEta({ task_id, new_eta, reason }) {
    return tx(() => {
      const t = get('tasks', task_id, 'Task'); const d = date(new_eta, 'New ETA', true); const why = required(reason, 'Reason');
      if (!t.original_eta) throw new AppError('Set the original ETA first.');
      const cur = t.revised_eta || t.original_eta;
      if (d === cur) throw new AppError('The new ETA is the same as the current one.');
      run('INSERT INTO eta_revisions(task_id,old_eta,new_eta,reason,user_name) VALUES (?,?,?,?,?)', t.id, cur, d, why, ctx.user ?? null);
      write('tasks', 'task', t.id, { revised_eta: d }, why); return t.id;
    });
  }
  // Inline and bulk edits: status, priority, artist or vendor only.
  function patchTasks({ ids, patch }) {
    if (!Array.isArray(ids) || !ids.length) throw new AppError('Select at least one task.');
    return tx(() => { for (const id of ids) {
      const old = get('tasks', id, 'Task'); const cols = {};
      if ('priority' in patch) cols.priority = oneOf(patch.priority, C.PRIORITIES, 'Priority');
      if ('artist_id' in patch) cols.artist_id = assignee('artists', patch.artist_id, old.artist_id, 'This artist');
      if ('vendor_id' in patch) cols.vendor_id = assignee('vendors', patch.vendor_id, old.vendor_id, 'This vendor');
      const who = ('artist_id' in cols ? cols.artist_id : old.artist_id) || ('vendor_id' in cols ? cols.vendor_id : old.vendor_id);
      let status = 'status' in patch ? oneOf(patch.status, C.TASK_STATUSES, 'Task status') : old.status;
      if ('status' in patch && status === 'Assigned' && !who) throw new AppError('Assign an artist or vendor first.');
      if (who && status === 'Unassigned') { if ('status' in patch) throw new AppError('Remove the artist or vendor to make this task unassigned.'); status = 'Assigned'; }
      if (!who && status === 'Assigned') status = 'Unassigned';
      if (who && !old.assignment_date) cols.assignment_date = today();
      if (status !== old.status) statusDates(cols, old, status);
      write('tasks', 'task', old.id, cols);
    } return ids.length; });
  }
  const history = (entity, id) => q('SELECT * FROM audit_log WHERE entity=? AND entity_id=? ORDER BY id DESC', entity, Number(id));
  function taskDetail({ id }) {
    const t = tasks().find((x) => x.id === Number(id)); if (!t) throw new AppError('Task was not found.');
    return { ...t, eta_history: q('SELECT * FROM eta_revisions WHERE task_id=? ORDER BY id DESC', t.id), history: history('task', id) };
  }

  // ---------- exchange rates ----------
  const rates = () => q('SELECT * FROM exchange_rates ORDER BY rate_date DESC, id DESC');
  function addRate(p) {
    const d = date(p.rate_date, 'Rate date', true); const r = M.rate(required(p.rate, 'Exchange rate'));
    return tx(() => { const id = Number(run('INSERT INTO exchange_rates(rate_date,rate_e4,notes) VALUES (?,?,?)', d, r, clean(p.notes)).lastInsertRowid); audit('exchange_rate', id, 'created', 'rate', null, r / 10000); return id; });
  }
  const rateFor = (d) => one('SELECT * FROM exchange_rates WHERE rate_date<=? ORDER BY rate_date DESC, id DESC LIMIT 1', d) || null;
  // A manual rate wins; otherwise the latest saved rate on or before the date; otherwise none.
  function pickRate(p, onDate) {
    const manual = M.rate(p.rate);
    if (manual) return { rate_e4: manual, rate_date: date(p.rate_date, 'Rate date') || onDate, rate_notes: clean(p.rate_notes) || 'Entered manually' };
    const r = rateFor(date(p.rate_date, 'Rate date') || onDate);
    return r ? { rate_e4: r.rate_e4, rate_date: r.rate_date, rate_notes: clean(p.rate_notes) || 'From saved rates' } : { rate_e4: null, rate_date: null, rate_notes: null };
  }

  // ---------- bids ----------
  const revision = (b, kind, amount, reason) => run('INSERT INTO bid_revisions(bid_id,kind,amount_minor,currency,reason,user_name) VALUES (?,?,?,?,?,?)', b.id, kind, amount, b.currency, reason ?? null, ctx.user ?? null);
  function addBid(p) {
    return tx(() => {
      const vendor_id = assignee('vendors', required(p.vendor_id, 'Vendor'), null, 'This vendor');
      const received_date = date(p.received_date || today(), 'Received date'); const currency = oneOf(p.currency || 'INR', ['INR', 'USD'], 'Currency');
      const qty_milli = M.quantity(p.qty, 'Bid quantity'); const unit_rate_minor = M.money(p.unit_rate, 'Unit rate');
      const calc = qty_milli !== null && unit_rate_minor !== null ? M.multiply(qty_milli, unit_rate_minor) : null;
      const given = M.money(p.amount, 'Received amount'); const received_minor = given ?? calc;
      if (received_minor === null) throw new AppError('Enter the received amount, or a quantity and unit rate.');
      if (given !== null && calc !== null && given !== calc) confirmFirst(p, `The quoted total (${given / 100}) does not equal quantity × unit rate (${calc / 100}). Save the quoted total as given?`);
      const status = oneOf(p.status || 'Received', C.BID_STATUSES, 'Bid status');
      const fx = pickRate(p, received_date);
      const cols = { shot_id: shotId(p), department: oneOf(p.department, C.DEPARTMENTS, 'Department'), task_description: clean(p.task_description), vendor_id, received_date,
        submission_date: date(p.submission_date, 'Submission date'), reference: clean(p.reference), qty_milli, unit: clean(p.unit), unit_rate_minor, received_minor, currency,
        status: status === 'Approved' ? 'Received' : status, notes: clean(p.notes), ...fx, received_converted: M.convert(received_minor, currency, fx.rate_e4) };
      const id = write('bids', 'bid', null, cols); revision({ id, currency }, 'received', received_minor, 'Original bid');
      if (p.revised) bidPrice({ bid_id: id, kind: 'revised', amount: p.revised, reason: 'Imported' });
      if (p.negotiated) bidPrice({ bid_id: id, kind: 'negotiated', amount: p.negotiated, reason: 'Imported' });
      if (status === 'Approved') approveBid({ bid_id: id, amount: p.approved, confirm: p.confirm });
      else if (p.revised || p.negotiated) { if (p.status) write('bids', 'bid', id, { status }); }
      return id;
    });
  }
  function editBid(p) {
    const b = get('bids', p.id, 'Bid'); fresh('bids', 'bid', p.id, p);
    return tx(() => write('bids', 'bid', b.id, { task_description: clean(p.task_description), submission_date: date(p.submission_date, 'Submission date'), reference: clean(p.reference), notes: clean(p.notes) }));
  }
  function bidPrice({ bid_id, kind, amount, reason, updated_at }) {
    fresh('bids', 'bid', bid_id, { updated_at });
    if (!['revised', 'negotiated'].includes(kind)) throw new AppError('Choose revised or negotiated.');
    return tx(() => {
      const b = get('bids', bid_id, 'Bid'); if (b.status === 'Approved') throw new AppError('This bid is approved. Change the approved amount, or withdraw the approval first.');
      const m = M.money(required(amount, 'Amount'), 'Amount'); const why = required(reason, 'Reason');
      revision(b, kind, m, why);
      return write('bids', 'bid', b.id, { [`${kind}_minor`]: m, status: kind === 'revised' ? 'Revised' : 'Negotiation' }, why);
    });
  }
  function approveBid(p) {
    fresh('bids', 'bid', p.bid_id, p);
    return tx(() => {
      const b = get('bids', p.bid_id, 'Bid'); if (b.archived_at) throw new AppError('This bid is archived.');
      const m = M.money(p.amount, 'Approved amount') ?? b.negotiated_minor ?? b.revised_minor ?? b.received_minor;
      const why = b.status === 'Approved' ? required(p.reason, 'Reason for changing the approved amount') : clean(p.reason);
      if (b.status !== 'Approved') {
        const others = bids({ shot_id: b.shot_id, department: b.department, status: 'Approved' });
        if (others.length) confirmFirst(p, `${others.map((o) => o.vendor).join(' and ')} already has an approved ${b.department} bid for this shot. Approve this one too? Both amounts will count as approved spend.`);
      }
      revision(b, 'approved', m, why || 'Approved');
      return write('bids', 'bid', b.id, { status: 'Approved', approved_minor: m, approved_converted: M.convert(m, b.currency, b.rate_e4), approved_date: b.approved_date || today() }, why);
    });
  }
  function setBidStatus({ bid_id, status, reason, updated_at }) {
    fresh('bids', 'bid', bid_id, { updated_at });
    const s = oneOf(status, C.BID_STATUSES, 'Bid status'); if (s === 'Approved') return approveBid({ bid_id });
    return tx(() => {
      const b = get('bids', bid_id, 'Bid'); const cols = { status: s };
      if (b.status === 'Approved') {
        const why = required(reason, 'Reason for withdrawing the approval');
        if (one('SELECT 1 x FROM cost_entries WHERE bid_id=? AND voided_at IS NULL', b.id)) throw new AppError('Actual costs are recorded against this bid. Void them before withdrawing the approval.');
        revision(b, 'withdrawn', b.approved_minor, why); Object.assign(cols, { approved_minor: null, approved_converted: null, approved_date: null });
      }
      return write('bids', 'bid', b.id, cols, clean(reason));
    });
  }
  function setBidRate({ bid_id, rate, rate_date, note, updated_at }) {
    fresh('bids', 'bid', bid_id, { updated_at });
    return tx(() => {
      const b = get('bids', bid_id, 'Bid'); const r = M.rate(required(rate, 'Exchange rate'));
      const why = b.rate_e4 ? required(note, 'Reason for changing the saved rate') : clean(note);
      return write('bids', 'bid', b.id, { rate_e4: r, rate_date: date(rate_date, 'Rate date', true), rate_notes: why || 'Entered manually', received_converted: M.convert(b.received_minor, b.currency, r), approved_converted: M.convert(b.approved_minor, b.currency, r) }, why);
    });
  }
  function bidDetail({ id }) {
    const b = bids().find((x) => x.id === Number(id)); if (!b) throw new AppError('Bid was not found.');
    return { ...b, revisions: q('SELECT * FROM bid_revisions WHERE bid_id=? ORDER BY id DESC', b.id), costs: costs({ bid_id: id }), history: history('bid', id) };
  }

  // ---------- actual costs ----------
  function addCost(p) {
    return tx(() => {
      const d = date(p.cost_date || today(), 'Cost date'); const amount = M.money(required(p.amount, 'Amount'), 'Amount');
      if (!amount) throw new AppError('Amount must be greater than zero.');
      let base;
      if (p.bid_id) {
        const b = get('bids', p.bid_id, 'Bid'); if (b.status !== 'Approved') throw new AppError('Approve the bid before recording its actual cost.');
        if (p.currency && p.currency !== b.currency) throw new AppError(`This bid is in ${b.currency}. Record its cost in the same currency.`);
        base = { bid_id: b.id, shot_id: b.shot_id, department: b.department, currency: b.currency };
      } else base = { bid_id: null, shot_id: shotId(p), department: oneOf(p.department, C.DEPARTMENTS, 'Department'), currency: oneOf(p.currency || 'INR', ['INR', 'USD'], 'Currency') };
      const fx = pickRate(p, d);
      return write('cost_entries', 'cost', null, { ...base, description: clean(p.description), cost_date: d, amount_minor: amount, ...fx, converted_minor: M.convert(amount, base.currency, fx.rate_e4), user_name: ctx.user ?? null });
    });
  }
  function voidCost({ id, reason }) {
    const why = required(reason, 'Reason'); const c = get('cost_entries', id, 'Cost entry'); if (c.voided_at) throw new AppError('This cost is already void.');
    return tx(() => { run("UPDATE cost_entries SET voided_at=datetime('now'), void_reason=? WHERE id=?", why, c.id); audit('cost', c.id, 'voided', 'amount_minor', c.amount_minor, null, why); return c.id; });
  }

  // ---------- master tracker: one row per shot + department ----------
  function tracker(f = {}) {
    const key = (x) => `${x.shot_id}|${x.department}`; const rows = new Map();
    const at = (x) => { if (!rows.has(key(x))) rows.set(key(x), { id: key(x), shot_id: x.shot_id, department: x.department, project_id: x.project_id, project: x.project, sequence: x.sequence, shot_number: x.shot_number, tasks: [], bids: [], costs: [] }); return rows.get(key(x)); };
    for (const t of tasks()) at(t).tasks.push(t); for (const b of bids()) at(b).bids.push(b); for (const c of costs()) at(c).costs.push(c);
    return [...rows.values()].map((r) => {
      const open = r.tasks.filter((t) => ![...DONE, 'Cancelled'].includes(t.status)); const pool = open.length ? open : r.tasks;
      const lead = [...pool].sort((a, b) => (a.eta || '9999').localeCompare(b.eta || '9999'))[0]; // earliest due task represents the row
      const vs = [...new Set([...r.tasks.map((t) => t.vendor), ...r.bids.map((b) => b.vendor)].filter(Boolean))];
      const fin = finance(r.bids, r.costs);
      return { ...r, task_count: r.tasks.length, task_id: r.tasks.length === 1 ? lead.id : null, artist_ids: r.tasks.map((t) => t.artist_id), vendor_ids: [...r.tasks, ...r.bids].map((t) => t.vendor_id), artist_id: lead?.artist_id ?? null,
        artist: [...new Set(r.tasks.map((t) => t.artist).filter(Boolean))].join(', '), designation: [...new Set(r.tasks.map((t) => t.designation).filter(Boolean))].join(', '),
        original_eta: lead?.original_eta ?? null, revised_eta: lead?.revised_eta ?? null, eta: lead?.eta ?? null, status: lead?.status ?? 'No task', statuses: r.tasks.map((t) => t.status), overdue: r.tasks.some((t) => t.overdue), days_left: lead?.days_left ?? null,
        vendor: vs.join(', '), bid_count: r.bids.length, undecided: r.bids.length > 0 && !r.bids.some((b) => b.status === 'Approved') && r.bids.some((b) => b.status !== 'Rejected'),
        received: fin.received, approved: fin.approved, actual: fin.actual, currency: [...new Set([...r.bids, ...r.costs].map((x) => x.currency))].join(' + '), tasks: undefined, bids: undefined, costs: undefined };
    }).filter((r) => match(r, f, ['project_id', 'department']) && (!f.artist_id || r.artist_ids.map(String).includes(String(f.artist_id))) && (!f.vendor_id || r.vendor_ids.map(String).includes(String(f.vendor_id)))
      && (!f.status || r.statuses.includes(f.status)) && (!f.overdue || r.overdue) && (!f.undecided || r.undecided) && has([r.project, r.sequence, r.shot_number, r.artist, r.vendor].join(' '), f.search));
  }
  function shotDetail({ shot_id }) {
    const s = one('SELECT s.*, p.name project FROM shots s JOIN projects p ON p.id=s.project_id WHERE s.id=?', Number(shot_id)); if (!s) throw new AppError('Shot was not found.');
    const t = tasks({ shot_id }); const b = bids({ shot_id }); const c = costs({ shot_id });
    return { ...s, tasks: t.map((x) => taskDetail({ id: x.id })), bids: b.map((x) => bidDetail({ id: x.id })), costs: c, finance: finance(b, c),
      attachments: [...t.map((x) => ['task', x.id]), ...b.map((x) => ['bid', x.id])].flatMap(([e, id]) => attachments({ entity: e, id })) };
  }
  // One column per quote, with everything converted to the reporting currency at the bid's own rate.
  function compare({ shot_id, department }) {
    const rep = settings().reporting_currency; const list = bids({ shot_id, department });
    const rows = list.map((b) => { const current = b.approved_minor ?? b.negotiated_minor ?? b.revised_minor ?? b.received_minor;
      return { ...b, current_minor: current, comparable_minor: b.currency === rep ? current : M.convert(current, b.currency, b.rate_e4), attachments: attachments({ entity: 'bid', id: b.id }), revisions: q('SELECT * FROM bid_revisions WHERE bid_id=? ORDER BY id', b.id) }; });
    const live = rows.filter((r) => r.status !== 'Rejected'); const ok = live.length > 1 && live.every((r) => r.comparable_minor !== null);
    const min = ok ? Math.min(...live.map((r) => r.comparable_minor)) : null;
    return { currency: rep, complete: live.every((r) => r.comparable_minor !== null), bids: rows.map((r) => ({ ...r, lowest: r.status !== 'Rejected' && min !== null && r.comparable_minor === min })) };
  }

  // ---------- dashboard and cost summary ----------
  const groupBy = (list, k) => [...Map.groupBy(list, (x) => x[k] || 'None')];
  const monthOf = (d) => (d ? d.slice(0, 7) : null);
  function dashboard(f = {}) {
    const t = tasks(f); const b = bids(f); const c = costs(f); const now = today(); const open = t.filter((x) => !NOT_LATE.includes(x.status));
    const counts = (list, k) => groupBy(list, k).map(([label, v]) => ({ label, value: v.length })).sort((x, y) => y.value - x.value);
    const months = new Map(); for (const x of tasks({ project_id: f.project_id })) { const d = x.completion_date || x.approved_date; if (DONE.includes(x.status) && d && inRange(d, f)) months.set(monthOf(d), (months.get(monthOf(d)) || 0) + 1); }
    const per = (bl, cl, tl) => { const names = [...new Set([...bl, ...cl, ...tl].map((x) => x.project))]; return names.map((n) => { const fin = finance(bl.filter((x) => x.project === n), cl.filter((x) => x.project === n)); const est = emptyMoney(); for (const x of tl) if (x.project === n) add(est, x.bid_cost_minor, x.currency); return { label: n, received: fin.received, approved: fin.approved, actual: fin.actual, estimated: est }; }); };
    return {
      projects: f.project_id ? 1 : projects().length, artists: artists().length, tasks: taskCounts(t), finance: finance(b, c),
      charts: { byProject: counts(t, 'project'), byArtist: counts(t.filter((x) => x.artist && ![...DONE, 'Cancelled'].includes(x.status)), 'artist'), byDepartment: C.DEPARTMENTS.map((d) => ({ label: d, value: t.filter((x) => x.department === d).length })),
        byStatus: C.TASK_STATUSES.map((s) => ({ label: s, value: t.filter((x) => x.status === s).length })).filter((x) => x.value), monthly: [...months].sort().map(([label, value]) => ({ label, value })),
        vendors: groupBy(b, 'vendor').map(([label, v]) => ({ label, received: finance(v, []).received, approved: finance(v, []).approved })), money: per(b, c, t) },
      overdue: t.filter((x) => x.overdue).sort((x, y) => x.eta.localeCompare(y.eta)).slice(0, 6), upcoming: open.filter((x) => x.eta && x.eta >= now).sort((x, y) => x.eta.localeCompare(y.eta)).slice(0, 6),
      recentTasks: [...t].filter((x) => x.assignment_date).sort((x, y) => y.assignment_date.localeCompare(x.assignment_date) || y.id - x.id).slice(0, 6), recentBids: b.slice(0, 6), undecided: b.filter((x) => !['Approved', 'Rejected'].includes(x.status)).length, activity: activity({ limit: 8 }),
    };
  }
  function activity({ limit = 50 } = {}) {
    const label = (e, id) => { const r = e === 'task' ? one(`SELECT s.sequence||' / '||s.shot_number n FROM tasks t JOIN shots s ON s.id=t.shot_id WHERE t.id=?`, id) : e === 'bid' ? one(`SELECT v.name||', '||s.shot_number n FROM bids b JOIN shots s ON s.id=b.shot_id JOIN vendors v ON v.id=b.vendor_id WHERE b.id=?`, id)
      : e === 'shot' ? one('SELECT shot_number n FROM shots WHERE id=?', id) : e === 'cost' ? one('SELECT s.shot_number n FROM cost_entries c JOIN shots s ON s.id=c.shot_id WHERE c.id=?', id) : e === 'user' ? one('SELECT display_name n FROM users WHERE id=?', id) : { project: 1, vendor: 1 }[e] ? one(`SELECT name n FROM ${e}s WHERE id=?`, id) : e === 'artist' ? one('SELECT artist_name n FROM artists WHERE id=?', id) : null; return r?.n || ''; };
    return q('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', Math.min(Number(limit) || 50, 500)).map((a) => ({ ...a, label: label(a.entity, a.entity_id) }));
  }
  function costSummary(f = {}) {
    const b = bids(f); const c = costs(f); const g = f.group || 'project';
    const key = { project: (x) => x.project, vendor: (x) => x.vendor || 'In-house / no vendor', department: (x) => x.department, shot: (x) => `${x.project} / ${x.sequence ? `${x.sequence} / ` : ''}${x.shot_number}`, month: (x) => monthOf(x.received_date || x.cost_date) }[g];
    if (!key) throw new AppError('Unknown grouping.');
    const names = [...new Set([...b, ...c].map(key))].sort();
    return { totals: finance(b, c), rows: names.map((n) => ({ id: n, label: n, ...finance(b.filter((x) => key(x) === n), c.filter((x) => key(x) === n)) })) };
  }

  // ---------- attachments (file copying lives in files.js) ----------
  const attachments = ({ entity, id }) => q('SELECT id,entity,entity_id,file_name,size,created_at FROM attachments WHERE entity=? AND entity_id=? ORDER BY id DESC', entity, Number(id));

  function saveSettings(p) {
    return tx(() => { if (p.reporting_currency) run("UPDATE settings SET value=? WHERE key='reporting_currency'", oneOf(p.reporting_currency, ['INR', 'USD'], 'Currency')); if (p.auto_backup) run("UPDATE settings SET value=? WHERE key='auto_backup'", oneOf(p.auto_backup, ['on', 'off'], 'Automatic backup')); ctx.reporting = null; return settings(); });
  }
  function search({ text }) {
    if (!clean(text)) return []; const s = clean(text);
    return [...[...places()].map(([id, x]) => ({ id, ...x })).filter((x) => has(`${x.project} ${x.sequence} ${x.shot_number}`, s)).slice(0, 8).map((x) => ({ type: 'shot', id: x.id, label: x.shot_number, hint: `${x.project}${x.sequence ? ` / ${x.sequence}` : ''}` })),
      ...projects({ search: s }).slice(0, 4).map((x) => ({ type: 'project', id: x.id, label: x.name, hint: x.client || '' })), ...artists({ search: s }).slice(0, 4).map((x) => ({ type: 'artist', id: x.id, label: x.artist_name, hint: x.department })),
      ...vendors({ search: s }).slice(0, 4).map((x) => ({ type: 'vendor', id: x.id, label: x.name, hint: x.location || '' })), ...bids().filter((b) => has(b.reference, s)).slice(0, 4).map((b) => ({ type: 'bid', id: b.id, label: b.reference, hint: `${b.vendor}, ${b.shot_number}` }))];
  }
  const meta = () => ({ taskStatuses: C.TASK_STATUSES, bidStatuses: C.BID_STATUSES, projectStatuses: C.PROJECT_STATUSES, departments: C.DEPARTMENTS, priorities: C.PRIORITIES, units: C.UNITS, today: today(), settings: settings(),
    projects: q('SELECT id,name FROM projects WHERE archived_at IS NULL ORDER BY name'), artists: q('SELECT id,artist_name name,department,designation FROM artists WHERE archived_at IS NULL ORDER BY artist_name'), vendors: q("SELECT id,name FROM vendors WHERE archived_at IS NULL AND status='Active' ORDER BY name") });

  const api = { meta, search, projects, projectDetail, saveProject, artists, artistDetail, saveArtist, vendors, vendorDetail, saveVendor, setArchived, tasks, taskDetail, saveTask, patchTasks, reviseEta, bids, bidDetail, addBid, editBid, bidPrice, approveBid, setBidStatus, setBidRate, compare,
    pulse: () => one('SELECT COALESCE(MAX(id),0) n FROM audit_log').n, costs, addCost, voidCost, costSummary, rates, addRate, rateFor: ({ date: d }) => rateFor(date(d, 'Date', true)), tracker, shotDetail, dashboard, activity, attachments, saveSettings };
  return { api, internal: { db: () => ctx.db, q, one, run, tx, get, audit, add, emptyMoney, finance, taskCounts, settings, today, daysBetween, monthOf, lowestQuotes, DONE, NOT_LATE } };
}
module.exports = { createServices, today, date };
