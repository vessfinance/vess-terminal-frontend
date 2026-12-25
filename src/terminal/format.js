const fmtUsd = (n) =>
  n == null
    ? '—'
    : n >= 1e9
      ? `$${(n / 1e9).toFixed(2)}B`
      : n >= 1e6
        ? `$${(n / 1e6).toFixed(1)}M`
        : n >= 1e3
          ? `$${(n / 1e3).toFixed(1)}k`
          : `$${n.toFixed(0)}`;
const money = (n) =>
  Number.isFinite(n)
    ? n.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0,
      })
    : '—';
const pct = (x) => (x * 100).toFixed(2) + '%';
const HEAT = [
  [0, [163, 223, 197]],
  [0.55, [162, 199, 232]],
  [0.8, [241, 214, 158]],
  [1, [255, 136, 151]],
];
function heat(t) {
  const j = HEAT.findIndex(([x]) => x >= t),
    [x1, c1] = HEAT[Math.max(j, 1)],
    [x0, c0] = HEAT[Math.max(j, 1) - 1],
    f = (t - x0) / (x1 - x0 || 1);
  return `rgb(${c0.map((v, i) => Math.round(v + (c1[i] - v) * f)).join(',')})`;
}
// Whole dollars for headline figures.
const dollars = (n) => (Number.isFinite(n) ? '$' + Math.round(Math.abs(n)).toLocaleString('en-US') : '—');
// "26 Feb", with the year only when it is needed to tell two dates apart.
const shortDate = (time) => {
  const date = new Date(time),
    far = date.getTime() - Date.now() > 300 * 864e5;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    ...(far && { year: 'numeric' }),
  });
};
export { fmtUsd, money, pct, heat, dollars, shortDate };

// Group the whole part without rounding the fractional digits through Number.
export function quantity(exact) {
  const [whole, fraction] = String(exact).split('.');
  return BigInt(whole).toLocaleString('en-US') + (fraction && fraction !== '0' ? '.' + fraction : '');
}
export function balanceUsd(value) {
  if (!Number.isFinite(value)) return '';
  if (value && Math.abs(value) < 0.01) return (value < 0 ? '−' : '') + '<$0.01';
  return value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

// The asset behind a token's name on one network.
export const assetOf = (symbol) =>
  /^USD(T|T0|₮0)$/.test(symbol) ? 'USDT' : /^W?ETH$/.test(symbol) ? 'ETH' : symbol;
