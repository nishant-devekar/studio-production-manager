'use strict';
const { AppError } = require('./money');
// Every function the browser may call, with the permission it needs. Anything not listed is refused.
const NEEDS = {};
const set = (perm, names) => names.split(' ').forEach((n) => { NEEDS[n] = perm; });
set('view', 'meta info pulse search projects projectDetail artists artistDetail vendors vendorDetail tasks taskDetail tracker shotDetail dashboard activity attachments reportList report changePassword');
set('edit', 'saveProject saveArtist saveVendor setArchived saveTask patchTasks reviseEta removeAttachment importFields importPreview importCommit');
set('money', 'bids bidDetail compare addBid editBid bidPrice approveBid setBidStatus setBidRate costs addCost voidCost costSummary rates addRate rateFor');
set('admin', 'users addUser editUser setUserDisabled resetUserPassword saveSettings backups backupNow verifyBackup deleteBackup restore setBackupFolder integrity');

const MONEY_KEY = /(_minor|_converted|_INR|_USD|^rate_.*|^finance|^received|^approved|^actual|^budget.*|^currency|^bids|^bid_.*|^costs|^recentBids|^undecided|^received_bids|^approved_bids|^rejected_bids)$/;
const MONEY_ENTITY = ['bid', 'cost', 'exchange_rate'];
const HISTORY = (x) => x && typeof x === 'object' && 'action' in x && 'field' in x;
// Removes every financial value from a response for people without the money permission.
function redact(v, parent) {
  if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === 'object' && (MONEY_ENTITY.includes(x.entity) || x.type === 'bid' || (HISTORY(x) && x.field && MONEY_KEY.test(x.field))))).map((x) => redact(x));
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !MONEY_KEY.test(k) && !(parent === 'charts' && ['vendors', 'money'].includes(k))).map(([k, x]) => [k, redact(x, k)]));
}
const OPEN_REPORTS = ['artist_workload', 'artist_history', 'project_progress', 'shot_status', 'department', 'eta_delay', 'overdue', 'monthly'];
const reportAllowed = (id, can) => can.money || OPEN_REPORTS.includes(id);
function trimReport(rep, can) {
  if (can.money) return rep;
  const columns = rep.columns.filter((c) => !['INR', 'USD', 'rate'].includes(c.type) && !MONEY_KEY.test(c.key));
  return { ...rep, columns, rows: rep.rows.map((r) => Object.fromEntries(columns.map((c) => [c.key, r[c.key]]))) };
}
const refuse = () => { throw new AppError('Your role does not allow this.', 'FORBIDDEN'); };
const MONEY_INPUT = { tasks: ['bid_qty', 'bid_unit', 'bid_cost', 'currency'], projects: ['budget', 'budget_currency'] };
module.exports = { NEEDS, redact, trimReport, reportAllowed, refuse, MONEY_INPUT, MONEY_ENTITY };
