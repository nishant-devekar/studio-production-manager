'use strict';
// Sample records for `npm run demo`. Uses its own data folder and the same rules as real entries.
// Published sample logins. The demo refuses to run where other computers can reach it.
const ACCOUNTS = [['Admin', 'Meera Admin'], ['Producer', 'Rohan Producer'], ['Coordinator', 'Sana Coordinator'], ['Viewer', 'Vik Viewer']].map(([role, name]) => ({ role, name, username: role.toLowerCase(), password: 'demo-only-password' }));
function seed({ api: a }) {
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  a.addRate({ rate_date: day(-200), rate: '84.5', notes: 'Sample rate' }); a.addRate({ rate_date: day(-40), rate: '85', notes: 'Sample rate' });
  const P = [['Project Alpha', 'Northlight Pictures', 'INR', '1500000'], ['Harbour Lights', 'Quayside Films', 'USD', '18000'], ['The Long Orbit', 'Meridian Studio', 'INR', '900000']].map(([name, client, budget_currency, budget], i) => a.saveProject({ name, client, manager: ['R. Menon', 'S. Iyer', 'R. Menon'][i], budget, budget_currency, start_date: day(-150 + i * 20), end_date: day(60 + i * 30), status: 'Active' }));
  const A = [['Asha Nair', 'Lead Matchmove Artist', 'Matchmove'], ['Dev Kulkarni', 'Matchmove Artist', 'Matchmove'], ['Imran Shaikh', 'Matchmove Artist', 'Matchmove'], ['Leela Das', 'Lead Rotoanim Artist', 'Rotoanim'], ['Nikhil Rao', 'Rotoanim Artist', 'Rotoanim'], ['Tara Bose', 'Rotoanim Artist', 'Rotoanim']].map(([artist_name, designation, department]) => a.saveArtist({ artist_name, designation, department }));
  const V = [['Trackline VFX', 'Pune'], ['Frameworks Post', 'Chennai'], ['Parallax Works', 'Vancouver'], ['Solve Studio', 'Hyderabad']].map(([name, location], i) => a.saveVendor({ name, location, company: `${name} Pvt Ltd`, specialization: i % 2 ? 'Rotoanim' : 'Matchmove', contact_person: 'Bidding desk', email: `bids@vendor${i + 1}.example` }));
  const st = ['Completed', 'Completed', 'Approved', 'In Progress', 'Submitted', 'Under Review', 'Assigned', 'Revision', 'Completed', 'In Progress', 'Client Feedback', 'On Hold'];
  for (let i = 0; i < 48; i++) {
    const project_id = P[i % 3]; const department = i % 5 < 3 ? 'Matchmove' : 'Rotoanim'; const seq = String(10 * (1 + (Math.floor(i / 3) % 4))).padStart(3, '0'); const shot = { project_id, sequence: seq, shot_number: `${seq}_${String(10 * (Math.floor(i / 12) + 1)).padStart(3, '0')}`, department };
    const status = st[(i * 5) % 12]; const done = ['Completed', 'Approved'].includes(status); const offset = done ? -(8 + (i * 11) % 130) : -6 + (i * 7) % 28; const inhouse = i % 3 !== 2;
    const unassigned = i % 13 === 12; const t = a.saveTask({ ...shot, description: department === 'Matchmove' ? 'Camera track and layout' : 'Body rotoanimation', artist_id: inhouse && !unassigned ? A[(department === 'Matchmove' ? 0 : 3) + (i % 3)] : null, vendor_id: !inhouse && !unassigned ? V[i % 4] : null, assignment_date: day(Math.min(offset - 12, -(i % 6))), start_date: day(Math.min(offset - 10, 1)), original_eta: day(offset), status: unassigned ? 'Unassigned' : status, completion_date: status === 'Completed' ? day(offset + (i % 3)) : null, priority: ['Normal', 'High', 'Low', 'Urgent'][i % 4], bid_qty: 2 + (i % 5), bid_unit: 'Days', bid_cost: (2 + (i % 5)) * 4500 });
    if (!done && i % 4 === 1) a.reviseEta({ task_id: t, new_eta: day(offset + 4), reason: 'Updated plate received' });
    if (inhouse && i % 4) continue;
    const date = day(offset - 20); const n = 1 + (i % 3); const ids = [];
    for (let k = 0; k < n; k++) { const v = (i + k) % 4; const usd = v === 2; const q = 4 + ((i + k) % 4); ids.push(a.addBid({ ...shot, vendor_id: V[v], received_date: date, submission_date: date, reference: `Q-${1000 + i}-${k + 1}`, task_description: 'Full shot', qty: q, unit: 'Days', unit_rate: usd ? '62' : String(4600 + v * 350), currency: usd ? 'USD' : 'INR' })); }
    if (i % 5 !== 2) { const b = a.bidDetail({ id: ids[0] }); if (i % 2) a.bidPrice({ bid_id: b.id, kind: 'negotiated', amount: String(Math.round(b.received_minor * 0.92 / 100)), reason: 'Agreed on call' }); a.approveBid({ bid_id: b.id }); const ok = a.bidDetail({ id: b.id }); if (done) a.addCost({ bid_id: b.id, cost_date: day(offset + 1), amount: String(Math.round(ok.approved_minor * (i % 4 === 0 ? 1.08 : 0.98) / 100)), description: 'Vendor invoice' }); }
  }
}
module.exports = { seed, ACCOUNTS };
