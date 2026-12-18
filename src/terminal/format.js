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
export { fmtUsd, money, pct, heat };
