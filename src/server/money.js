'use strict';
// Exact decimal arithmetic. Money is integer minor units (paise / cents),
// quantities are thousandths and exchange rates (INR per USD) are ten-thousandths.
class AppError extends Error {
  constructor(message, code = 'INVALID') { super(message); this.code = code; }
}
function parseDecimal(value, scale, label) {
  if (value === null || value === undefined || value === '') return null;
  let s = typeof value === 'number' ? value.toFixed(scale) : String(value);
  s = s.replace(/[,\s₹$]/g, '');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new AppError(`${label} must be a positive number.`);
  const frac = (m[2] || '').replace(/0+$/, '');
  if (frac.length > scale) throw new AppError(`${label} can have at most ${scale} decimal places.`);
  const n = Number(BigInt(m[1]) * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, '0') || '0'));
  if (!Number.isSafeInteger(n)) throw new AppError(`${label} is too large.`);
  return n;
}
function divRound(a, b) { return Number((a * 2n + b) / (b * 2n)); } // half-up, non-negative
const multiply = (qtyMilli, rateMinor) => divRound(BigInt(qtyMilli) * BigInt(rateMinor), 1000n);
// Converts to the other of the two supported currencies at a saved rate.
function convert(minor, currency, rateE4) {
  if (minor === null || minor === undefined || !rateE4) return null;
  return currency === 'USD'
    ? divRound(BigInt(minor) * BigInt(rateE4), 10000n)
    : divRound(BigInt(minor) * 10000n, BigInt(rateE4));
}
const money = (v, label) => parseDecimal(v, 2, label);
const quantity = (v, label) => parseDecimal(v, 3, label);
const rate = (v) => {
  const r = parseDecimal(v, 4, 'Exchange rate');
  if (r === 0) throw new AppError('Exchange rate must be greater than zero.');
  return r;
};
module.exports = { AppError, parseDecimal, multiply, convert, money, quantity, rate };
