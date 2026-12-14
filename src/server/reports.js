'use strict';
const { AppError } = require('./money');

// Column types: text, date, number, INR, USD (integer minor units), rate (ten-thousandths).
const col = (key, label, type = 'text') => ({ key, label, type });
const pair = (key, label) => [col(`${key}_INR`, `${label} INR`, 'INR'), col(`${key}_USD`, `${label} USD`, 'USD')];
const spread = (key, m) => ({ [`${key}_INR`]: m.INR, [`${key}_USD`]: m.USD });
const SHOT = [col('project', 'Project'), col('sequence', 'Sequence'), col('shot_number', 'Shot')];
const COUNTS = [col('total', 'Tasks', 'number'), col('active', 'Active', 'number'), col('completed', 'Completed', 'number'), col('pending', 'Pending', 'number'), col('overdue', 'Overdue', 'number'), col('progress', 'Progress %', 'number')];
const TASK = [...SHOT, col('department', 'Department'), col('artist', 'Artist'), col('vendor', 'Vendor'), col('status', 'Status'), col('original_eta', 'Original ETA', 'date'), col('revised_eta', 'Revised ETA', 'date')];
const BID = [...SHOT, col('department', 'Department'), col('vendor', 'Vendor'), col('reference', 'Reference'), col('status', 'Status')];
const CONV = [col('currency', 'Currency'), col('rate_e4', 'Rate INR/USD', 'rate'), col('rate_date', 'Rate date', 'date')];

const LIST = [
  ['artist_workload', 'Artist workload'], ['artist_history', 'Artist assignment history'], ['project_progress', 'Project production'], ['shot_status', 'Shot-wise master tracker'],
  ['department', 'Department production'], ['vendor_bids', 'Vendor bids'], ['vendor_comparison', 'Bid comparison'], ['received_approved', 'Received vs approved'],
  ['actual_approved', 'Actual vs approved cost'], ['eta_delay', 'ETA delay'], ['overdue', 'Overdue tasks'], ['actual_costs', 'Actual cost entries'], ['monthly', 'Monthly production'], ['currency', 'Currency summary'],
].map(([id, title]) => ({ id, title }));

function createReports({ api, internal: I }) {
  const groups = (list, k) => [...Map.groupBy(list, (x) => x[k] || 'None')].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const inCur = (key, minor, cur) => ({ [`${key}_INR`]: cur === 'INR' ? minor : null, [`${key}_USD`]: cur === 'USD' ? minor : null });
  // Original amount plus the other currency at the saved rate, side by side.
  const both = (key, minor, cur, conv) => ({ [`${key}_INR`]: cur === 'INR' ? minor : conv, [`${key}_USD`]: cur === 'USD' ? minor : conv });
  const make = {
    artist_workload: (f) => [[col('artist', 'Artist'), col('designation', 'Designation'), col('department', 'Department'), ...COUNTS], groups(api.tasks(f).filter((t) => t.artist_id), 'artist_id').map(([, v]) => ({ artist: v[0].artist, designation: v[0].designation, department: api.artists({ archived: true }).find((a) => a.id === v[0].artist_id)?.department, ...I.taskCounts(v) }))],
    artist_history: (f) => [[col('artist', 'Artist'), col('assignment_date', 'Assigned', 'date'), ...SHOT, col('department', 'Department'), col('status', 'Status'), col('original_eta', 'Original ETA', 'date'), col('revised_eta', 'Revised ETA', 'date'), col('completion_date', 'Completed', 'date')], api.tasks(f).filter((t) => t.artist_id).sort((a, b) => a.artist.localeCompare(b.artist) || (b.assignment_date || '').localeCompare(a.assignment_date || ''))],
    project_progress: (f) => [[col('project', 'Project'), ...COUNTS, ...pair('approved', 'Approved'), ...pair('actual', 'Actual')], groups([...api.tasks(f), ...api.bids(f), ...api.costs(f)], 'project_id').map(([id, v]) => { const g = { ...f, project_id: id }; const x = I.finance(api.bids(g), api.costs(g)); return { project: v[0].project, ...I.taskCounts(api.tasks(g)), ...spread('approved', x.approved), ...spread('actual', x.actual) }; })],
    shot_status: (f) => [[...SHOT, col('department', 'Department'), col('artist', 'Artist'), col('designation', 'Designation'), col('original_eta', 'Original ETA', 'date'), col('revised_eta', 'Revised ETA', 'date'), col('status', 'Status'), col('vendor', 'Vendor'), col('bid_count', 'Bids', 'number'), ...pair('received', 'Received'), ...pair('approved', 'Approved'), ...pair('actual', 'Actual')],
      api.tracker(f).filter((r) => (!f.from || (r.eta && r.eta >= f.from)) && (!f.to || (r.eta && r.eta <= f.to))).map((r) => ({ ...r, ...spread('received', r.received), ...spread('approved', r.approved), ...spread('actual', r.actual) }))],
    department: (f) => [[col('department', 'Department'), ...COUNTS, ...pair('approved', 'Approved'), ...pair('actual', 'Actual')], ['Matchmove', 'Rotoanim'].filter((d) => !f.department || f.department === d).map((d) => { const g = { ...f, department: d }; const x = I.finance(api.bids(g), api.costs(g)); return { department: d, ...I.taskCounts(api.tasks(g)), ...spread('approved', x.approved), ...spread('actual', x.actual) }; })],
    vendor_bids: (f) => [[...BID, col('received_date', 'Received on', 'date'), ...CONV, ...pair('received', 'Received'), ...pair('approved', 'Approved')], api.bids(f).sort((a, b) => a.vendor.localeCompare(b.vendor)).map((b) => ({ ...b, ...both('received', b.received_minor, b.currency, b.received_converted), ...both('approved', b.approved_minor, b.currency, b.approved_converted) }))],
    vendor_comparison: (f) => [[...SHOT, col('department', 'Department'), col('vendor', 'Vendor'), col('status', 'Status'), ...CONV, ...pair('received', 'Received'), col('position', 'Comparison')],
      groups(api.bids(f), 'shot_id').flatMap(([, v]) => groups(v, 'department').flatMap(([d, g]) => { const c = api.compare({ shot_id: g[0].shot_id, department: d }); return g.map((b) => { const r = c.bids.find((x) => x.id === b.id); return { ...b, ...both('received', b.received_minor, b.currency, b.received_converted), position: r.lowest ? 'Lowest current quote' : r.comparable_minor === null ? 'No exchange rate' : '' }; }); }))],
    received_approved: (f) => [[...BID, ...pair('received', 'Received'), ...pair('final', 'Final negotiated'), ...pair('approved', 'Approved'), ...pair('savings', 'Savings')], api.bids(f).filter((b) => b.status === 'Approved').map((b) => ({ ...b, ...inCur('received', b.received_minor, b.currency), ...inCur('final', b.negotiated_minor, b.currency), ...inCur('approved', b.approved_minor, b.currency), ...inCur('savings', b.received_minor - (b.negotiated_minor ?? b.approved_minor), b.currency) }))],
    actual_approved: (f) => [[...BID, ...pair('approved', 'Approved'), ...pair('actual', 'Actual'), ...pair('variance', 'Variance')], api.bids(f).filter((b) => b.status === 'Approved').map((b) => ({ ...b, ...inCur('approved', b.approved_minor, b.currency), ...inCur('actual', b.actual_minor, b.currency), ...inCur('variance', b.actual_minor === null ? null : b.actual_minor - b.approved_minor, b.currency) }))],
    eta_delay: (f) => [[...TASK, col('slip_days', 'Days slipped', 'number')], api.tasks(f).filter((t) => t.slip_days > 0).sort((a, b) => b.slip_days - a.slip_days)],
    overdue: (f) => [[...TASK, col('late', 'Days late', 'number')], api.tasks({ ...f, overdue: true }).map((t) => ({ ...t, late: -t.days_left })).sort((a, b) => b.late - a.late)],
    actual_costs: (f) => [[col('cost_date', 'Date', 'date'), ...SHOT, col('department', 'Department'), col('vendor', 'Vendor'), col('description', 'Description'), ...CONV, ...pair('amount', 'Amount')], api.costs(f).map((c) => ({ ...c, ...both('amount', c.amount_minor, c.currency, c.converted_minor) }))],
    monthly: (f) => { const t = api.tasks({ ...f, from: null, to: null }); const b = api.bids(f); const c = api.costs(f); const ok = (d) => d && (!f.from || d >= f.from) && (!f.to || d <= f.to); const m = I.monthOf; const done = (x) => x.completion_date || x.approved_date;
      const ms = new Set([...t.filter((x) => ok(x.assignment_date)).map((x) => m(x.assignment_date)), ...t.filter((x) => ok(done(x))).map((x) => m(done(x))), ...b.map((x) => m(x.received_date)), ...c.map((x) => m(x.cost_date))]);
      return [[col('month', 'Month'), col('assigned', 'Assigned', 'number'), col('done', 'Completed', 'number'), col('bids', 'Bids received', 'number'), ...pair('received', 'Received'), ...pair('actual', 'Actual')], [...ms].sort().map((k) => { const x = I.finance(b.filter((y) => m(y.received_date) === k), c.filter((y) => m(y.cost_date) === k)); return { month: k, assigned: t.filter((y) => ok(y.assignment_date) && m(y.assignment_date) === k).length, done: t.filter((y) => ok(done(y)) && m(done(y)) === k).length, bids: b.filter((y) => m(y.received_date) === k).length, ...spread('received', x.received), ...spread('actual', x.actual) }; })]; },
    currency: (f) => { const x = I.finance(api.bids(f), api.costs(f)); return [[col('measure', 'Measure'), ...pair('v', 'Amount')], [['received', 'Quoted (all vendors)'], ['lowest', 'Lowest quote per shot and department'], ['revised', 'Revised'], ['negotiated', 'Negotiated'], ['approved', 'Approved'], ['actual', 'Actual cost'], ['savings', 'Savings (approved bids)'], ['overrun', 'Overruns']].map(([k, l]) => ({ measure: l, ...spread('v', x[k]) }))]; },
  };
  function report({ id, filters = {} }) {
    const def = LIST.find((r) => r.id === id); if (!def) throw new AppError('Unknown report.');
    const [columns, rows] = make[id](filters);
    return { id, title: def.title, columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null]))) };
  }
  return { reportList: () => LIST, report };
}
module.exports = { createReports };
