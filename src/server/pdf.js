'use strict';
const pdfMake = require('pdfmake/build/pdfmake'); // self-contained build: reads nothing from disk, so it also runs on Cloudflare
const vfsModule = require('pdfmake/build/vfs_fonts');
pdfMake.vfs = vfsModule.pdfMake?.vfs || vfsModule.vfs || vfsModule;
pdfMake.fonts = { Roboto: { normal: 'Roboto-Regular.ttf', bold: 'Roboto-Medium.ttf', italics: 'Roboto-Regular.ttf', bolditalics: 'Roboto-Medium.ttf' } };
const isNum = (t) => !['text', 'date'].includes(t);
function show(v, t) {
  if (v === null) return '';
  if (v === 0 && (t === 'INR' || t === 'USD')) return '–';
  if (t === 'INR' || t === 'USD') return `${v < 0 ? '-' : ''}${t === 'INR' ? '₹' : '$'}${(Math.abs(v) / 100).toLocaleString(t === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2 })}`;
  return t === 'rate' ? String(v / 10000) : String(v);
}
function reportPdf(rep, subtitle) {
  // Columns with no values at all are dropped so wide reports stay readable on paper.
  const cols = rep.columns.filter((c) => !rep.rows.length || rep.rows.some((r) => r[c.key] !== null && r[c.key] !== ''));
  const size = cols.length > 14 ? 6 : cols.length > 10 ? 7 : 9;
  const content = [{ text: rep.title, fontSize: 16, bold: true }, { text: subtitle, fontSize: 9, color: '#666666', margin: [0, 2, 0, 10] }];
  content.push(rep.rows.length ? { fontSize: size, layout: { hLineWidth: (i) => (i === 1 ? 1 : 0.4), vLineWidth: () => 0, hLineColor: (i) => (i === 1 ? '#1f3a5f' : '#dddddd'), paddingTop: () => 3, paddingBottom: () => 3, paddingLeft: () => 3, paddingRight: () => 3 },
    table: { headerRows: 1, dontBreakRows: true, widths: cols.map((c) => (c.type === 'text' ? '*' : 'auto')), body: [cols.map((c) => ({ text: c.label, bold: true, alignment: isNum(c.type) ? 'right' : 'left' })), ...rep.rows.map((r) => cols.map((c) => ({ text: show(r[c.key], c.type), alignment: isNum(c.type) ? 'right' : 'left' })))] } } : { text: 'No records match these filters.' });
  const doc = pdfMake.createPdf({ pageSize: cols.length > 14 ? 'A3' : 'A4', pageOrientation: 'landscape', pageMargins: [28, 28, 28, 34], info: { title: rep.title }, content, footer: (p, n) => ({ text: `Page ${p} of ${n}`, alignment: 'right', fontSize: 8, color: '#666666', margin: [0, 8, 28, 0] }) });
  return new Promise((ok, no) => { try { doc.getBuffer((b) => ok(Buffer.from(b))); } catch (e) { no(e); } });
}
module.exports = { reportPdf };
