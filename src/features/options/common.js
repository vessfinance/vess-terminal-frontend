import { shortDate } from '../../terminal/format.js';

export const day = (seconds) => shortDate(seconds * 1000);
// "$1,560.5", "$48,300", "$0.0031": as many digits as the price needs.
export function price(n, digits) {
  if (!Number.isFinite(n)) return '—';
  const size = Math.abs(n);
  const d =
    digits ??
    (size >= 10000 ? 0 : size >= 1000 ? 1 : size >= 1 ? 2 : Math.min(8, 3 - Math.floor(Math.log10(size || 1))));
  return (n < 0 ? '−$' : '$') + size.toLocaleString('en-US', { maximumFractionDigits: d });
}
export const cents = (n) =>
  (n < 0 ? '−$' : '$') +
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const amount = (n) => Number((n || 0).toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 6 });

// Chance that the price ends above `level`, from the volatility the option is priced at.
function normal(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
export function chanceAbove(spot, level, swing) {
  if (!(spot > 0) || !(level > 0) || !(swing > 0)) return null;
  return normal(Math.log(spot / level) / swing - swing / 2);
}
export const OPTION = /^([A-Z0-9]+)-(\d{4})(\d\d)(\d\d)-([0-9.]+)-([CP])$/;
