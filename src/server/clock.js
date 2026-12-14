'use strict';
// Dates follow the studio's time zone. Node uses the computer's own; Cloudflare runs in UTC, so it sets one.
let zone; let format;
function setZone(z) { format = new Intl.DateTimeFormat('en-CA', { timeZone: z || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); zone = z; }
setZone();
const parts = (d = new Date()) => Object.fromEntries(format.formatToParts(d).map((p) => [p.type, p.value]));
const day = (d) => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
const stamp = (d) => { const p = parts(d); return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}${String(d.getMilliseconds()).padStart(3, '0')}`; };
module.exports = { setZone, day, stamp, zone: () => zone };
