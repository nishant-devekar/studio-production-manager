'use strict';
// Just enough of the .tar format to write and read backup files as a stream.
const BLOCK = 512;
function header(name, size) {
  const h = Buffer.alloc(BLOCK); h.write(name, 0, 100); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(`${size.toString(8).padStart(11, '0')}\0`, 124); h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\x0000', 257);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148); return h;
}
// entries: iterator of [name, size, iterable of Buffers]
function pack(entries) {
  const bytes = (function* () { for (const [name, size, data] of entries) { yield header(name, size); let n = 0; for (const d of data) { n += d.length; yield d; } if (n !== size) throw new Error(`${name} has the wrong size`); if (size % BLOCK) yield Buffer.alloc(BLOCK - (size % BLOCK)); } yield Buffer.alloc(BLOCK * 2); }());
  return new ReadableStream({ pull(c) { const { value, done } = bytes.next(); if (done) c.close(); else if (value.length) c.enqueue(new Uint8Array(value)); else this.pull(c); } });
}
async function* unpack(stream) {
  const reader = stream.getReader(); let buf = Buffer.alloc(0); let end = false;
  const take = async (n) => { const got = [buf]; let have = buf.length; while (have < n && !end) { const { value, done } = await reader.read(); if (done) end = true; else { got.push(Buffer.from(value)); have += value.length; } } const all = Buffer.concat(got); if (all.length < n) throw new Error('The file ends too early'); buf = all.subarray(n); return all.subarray(0, n); };
  for (;;) {
    const h = await take(BLOCK); if (h.every((x) => x === 0)) return;
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/s, ''); const size = parseInt(h.toString('latin1', 124, 136), 8); if (!name || !(size >= 0) || h.toString('latin1', 257, 262) !== 'ustar') throw new Error('Not a tar file');
    let left = size; const parts = async function* (max) { while (left) { const n = Math.min(max, left); const d = await take(n); left -= n; yield d; } };
    const all = async () => { const a = []; for await (const d of parts(1048576)) a.push(d); return Buffer.concat(a); }; const skip = async () => { for await (const d of parts(1048576)) void d; };
    yield { name, size, parts, all, skip }; await skip(); if (size % BLOCK) await take(BLOCK - (size % BLOCK));
  }
}
module.exports = { pack, unpack };
