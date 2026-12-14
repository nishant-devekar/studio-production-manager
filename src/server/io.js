'use strict';
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const { AppError } = require('./money');
const { DEPARTMENTS, TASK_STATUSES, BID_STATUSES, PROJECT_STATUSES, PRIORITIES } = require('./db');

const F = (key, label, required = false, hint = '') => ({ key, label, required, hint });
const D = 'YYYY-MM-DD'; const DEP = DEPARTMENTS.join(' or ');
const FIELDS = {
  projects: [F('name', 'Project Name', true), F('client', 'Client Name'), F('manager', 'Project Manager'), F('start_date', 'Start Date', false, D), F('end_date', 'End Date', false, D), F('status', 'Project Status', false, PROJECT_STATUSES.join(', ')), F('budget', 'Project Budget'), F('budget_currency', 'Budget Currency', false, 'INR or USD'), F('description', 'Project Description'), F('notes', 'Internal Notes')],
  artists: [F('artist_name', 'Artist Name', true), F('designation', 'Designation'), F('department', 'Department', true, DEP)],
  vendors: [F('name', 'Vendor Name', true), F('company', 'Company Name'), F('contact_person', 'Contact Person'), F('email', 'Email'), F('phone', 'Phone Number'), F('location', 'Location'), F('specialization', 'Specialization'), F('status', 'Vendor Status', false, 'Active or Inactive'), F('notes', 'Notes')],
  tasks: [F('project', 'Project', true, 'Must already exist'), F('sequence', 'Sequence Number'), F('shot_number', 'Shot Number', true), F('department', 'Department', true, DEP), F('description', 'Task Description'), F('artist', 'Assigned Artist', false, 'Must already exist'), F('vendor', 'Vendor', false, 'Must already exist'), F('assignment_date', 'Assignment Date', false, D), F('start_date', 'Start Date', false, D), F('original_eta', 'Original ETA', false, D), F('revised_eta', 'Revised ETA', false, D), F('completion_date', 'Actual Completion Date', false, D), F('priority', 'Priority', false, PRIORITIES.join(', ')), F('status', 'Task Status', false, TASK_STATUSES.join(', ')), F('bid_qty', 'Bid Quantity'), F('bid_unit', 'Bid Unit'), F('bid_cost', 'Bid Cost'), F('currency', 'Currency', false, 'INR or USD'), F('notes', 'Production Notes')],
  bids: [F('project', 'Project', true, 'Must already exist'), F('sequence', 'Sequence Number'), F('shot_number', 'Shot Number', true), F('department', 'Department', true, DEP), F('vendor', 'Vendor Name', true, 'Must already exist'), F('received_date', 'Received Date', true, D), F('submission_date', 'Submission Date', false, D), F('reference', 'Bid Reference Number'), F('task_description', 'Task Description'), F('qty', 'Bid Quantity'), F('unit', 'Bid Unit'), F('unit_rate', 'Unit Bid Rate'), F('amount', 'Original Received Bid Amount', false, 'Or give quantity and unit rate'), F('currency', 'Original Currency', true, 'INR or USD'), F('rate', 'Exchange Rate', false, 'INR per USD'), F('revised', 'Revised Bid Amount'), F('negotiated', 'Negotiated Final Amount'), F('approved', 'Approved Bid Amount'), F('status', 'Bid Status', false, BID_STATUSES.join(', ')), F('notes', 'Notes')],
};
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false; const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') { if ('result' in v) return cellValue(v.result); if (v.richText) return v.richText.map((t) => t.text).join(''); if ('text' in v) return cellValue(v.text); if (v.error) return ''; return ''; }
  return v;
}
async function readTable(file) {
  if (fs.statSync(file).size > 50 * 1024 * 1024) throw new AppError('This file is larger than 50 MB.');
  let rows;
  if (/\.csv$/i.test(file)) rows = parseCsv(fs.readFileSync(file, 'utf8'));
  else if (/\.xlsx$/i.test(file)) {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.readFile(file); } catch { throw new AppError('This Excel file could not be read. Save it as .xlsx and try again.'); }
    const ws = wb.worksheets[0]; if (!ws) throw new AppError('The workbook has no sheets.');
    rows = []; ws.eachRow({ includeEmpty: true }, (r) => { const a = []; for (let i = 1; i <= ws.columnCount; i++) a.push(cellValue(r.getCell(i).value)); rows.push(a); });
  } else throw new AppError('Choose an .xlsx or .csv file.');
  const head = rows.findIndex((r) => r.some((c) => String(c).trim()));
  if (head < 0) throw new AppError('This file is empty.');
  return { headers: rows[head].map((h, i) => String(h).trim() || `Column ${i + 1}`), rows: rows.slice(head + 1).map((cells, i) => ({ line: head + i + 2, cells })).filter((r) => r.cells.some((c) => String(c).trim())) };
}

function createImporter(services) {
  const { api, internal: I } = services;
  const fields = (entity) => { if (!Object.hasOwn(FIELDS, entity)) throw new AppError('Choose what to import.'); return FIELDS[entity]; };
  function guess(entity, headers) {
    return Object.fromEntries(fields(entity).map((f) => { const i = headers.findIndex((h) => norm(h) === norm(f.label) || norm(h) === norm(f.key)); return [f.key, i < 0 ? null : i]; }));
  }
  function toPayload(entity, row, mapping) {
    const o = {};
    for (const f of fields(entity)) { const i = mapping[f.key]; const v = i === null || i === undefined || i === '' ? '' : row.cells[Number(i)]; o[f.key] = typeof v === 'string' ? v.trim() : v; if (f.required && String(o[f.key] ?? '').trim() === '') throw new AppError(`${f.label} is required.`); }
    if (entity === 'tasks' || entity === 'bids') {
      const find = (table, colName, v, label) => { if (!v) return null; const r = I.one(`SELECT id FROM ${table} WHERE ${colName}=? COLLATE NOCASE AND archived_at IS NULL`, String(v)); if (!r) throw new AppError(`${label} "${v}" does not exist. Add it first.`); return r.id; };
      o.project_id = find('projects', 'name', o.project, 'Project'); o.vendor_id = find('vendors', 'name', o.vendor, 'Vendor');
      if (entity === 'tasks') o.artist_id = find('artists', 'artist_name', o.artist, 'Artist');
      o.sequence = String(o.sequence ?? ''); o.shot_number = String(o.shot_number);
    }
    return o;
  }
  function duplicate(entity, o) {
    if (entity === 'projects') return !!I.one('SELECT 1 x FROM projects WHERE name=?', String(o.name));
    if (entity === 'artists') return !!I.one('SELECT 1 x FROM artists WHERE artist_name=? AND archived_at IS NULL', String(o.artist_name));
    if (entity === 'vendors') return !!I.one('SELECT 1 x FROM vendors WHERE name=? AND archived_at IS NULL', String(o.name));
    const s = I.one('SELECT id FROM shots WHERE project_id=? AND sequence=? AND shot_number=?', o.project_id, o.sequence, o.shot_number); if (!s) return false;
    if (entity === 'tasks') return !!I.one("SELECT 1 x FROM tasks WHERE archived_at IS NULL AND shot_id=? AND department=? COLLATE NOCASE AND artist_id IS ? AND COALESCE(description,'')=?", s.id, String(o.department), o.artist_id, String(o.description ?? ''));
    return !!I.one("SELECT 1 x FROM bids WHERE archived_at IS NULL AND shot_id=? AND department=? COLLATE NOCASE AND vendor_id=? AND COALESCE(reference,'')=?", s.id, String(o.department), o.vendor_id, String(o.reference ?? ''));
  }
  const save = { projects: api.saveProject, artists: api.saveArtist, vendors: api.saveVendor, tasks: api.saveTask, bids: api.addBid };
  // Preview and commit share this path: a preview runs the real save and rolls it back,
  // so what the preview accepts is exactly what the import will accept.
  function process(entity, table, mapping, commit, acceptWarnings) {
    const out = []; I.db().exec('BEGIN IMMEDIATE');
    try {
      table.rows.forEach((row, n) => {
        const r = { line: row.line, status: 'ready', message: '' }; const sp = `r${n}`;
        I.db().exec(`SAVEPOINT ${sp}`);
        try {
          const o = toPayload(entity, row, mapping); r.values = Object.fromEntries(fields(entity).map((f) => [f.key, o[f.key]]));
          if (duplicate(entity, o)) { r.status = 'duplicate'; r.message = 'Already exists, will be skipped.'; }
          else {
            try { I.nested(() => save[entity]({ ...o })); }
            catch (e) { if (e.code !== 'CONFIRM') throw e; I.db().exec(`ROLLBACK TO ${sp}`); r.status = 'warning'; r.message = e.message; if (acceptWarnings) I.nested(() => save[entity]({ ...o, confirm: true })); }
          }
        } catch (e) { I.db().exec(`ROLLBACK TO ${sp}`); r.status = 'error'; r.message = e.code === 'INVALID' ? e.message : `This row could not be saved: ${e.message}`; r.values ||= Object.fromEntries(fields(entity).map((f) => [f.key, row.cells[Number(mapping[f.key] ?? -1)] ?? ''])); }
        I.db().exec(`RELEASE ${sp}`); out.push(r);
      });
      I.db().exec(commit ? 'COMMIT' : 'ROLLBACK');
    } catch (e) { I.db().exec('ROLLBACK'); throw e; }
    const n = (s) => out.filter((r) => r.status === s).length;
    return { rows: out, ready: n('ready'), duplicates: n('duplicate'), warnings: n('warning'), errors: n('error') };
  }
  async function template(entity, file) {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Data'); const fs_ = fields(entity);
    ws.columns = fs_.map((f) => ({ header: f.label, key: f.key, width: Math.max(16, f.label.length + 4) })); ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    const h = wb.addWorksheet('Guide'); h.columns = [{ header: 'Column', width: 32 }, { header: 'Required', width: 12 }, { header: 'Allowed values', width: 70 }]; h.getRow(1).font = { bold: true };
    fs_.forEach((f) => h.addRow([f.label, f.required ? 'Yes' : 'No', f.hint])); await wb.xlsx.writeFile(file);
  }
  return { fields, guess, process, template };
}

// ---------- export ----------
const plain = (v, t) => (v === null ? null : t === 'INR' || t === 'USD' ? v / 100 : t === 'rate' ? v / 10000 : v);
async function exportXlsx(rep, file, subtitle) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(rep.title.slice(0, 31));
  ws.addRow([rep.title]).font = { bold: true, size: 14 }; ws.addRow([subtitle]).font = { color: { argb: 'FF666666' } }; ws.addRow([]);
  const h = ws.addRow(rep.columns.map((c) => c.label)); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } }; });
  rep.rows.forEach((r) => ws.addRow(rep.columns.map((c) => plain(r[c.key], c.type))));
  rep.columns.forEach((c, i) => { const k = ws.getColumn(i + 1); k.width = Math.max(12, c.label.length + 3); k.numFmt = c.type === 'INR' ? '"₹"#,##0.00' : c.type === 'USD' ? '"$"#,##0.00' : c.type === 'rate' ? '0.00##' : 'General'; });
  ws.views = [{ state: 'frozen', ySplit: 4 }]; ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: rep.columns.length } };
  await wb.xlsx.writeFile(file);
}
const fixed = (v, t) => (v === null ? '' : t === 'INR' || t === 'USD' ? (v / 100).toFixed(2) : t === 'rate' ? String(v / 10000) : String(v));
function exportCsv(rep, file) {
  // A leading apostrophe stops spreadsheet apps from running text as a formula.
  const esc = (s, t) => { let x = s; if (t === 'text' && /^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",\r\n]/.test(x) ? `"${x.replaceAll('"', '""')}"` : x; };
  fs.writeFileSync(file, `﻿${[rep.columns.map((c) => esc(c.label, 'text')).join(','), ...rep.rows.map((r) => rep.columns.map((c) => esc(fixed(r[c.key], c.type), c.type)).join(','))].join('\r\n')}\r\n`);
}
module.exports = { FIELDS, readTable, parseCsv, createImporter, exportXlsx, exportCsv };
