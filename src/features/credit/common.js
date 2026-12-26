import { useSyncExternalStore } from 'react';
import { amountText } from '../../components/ui.jsx';
import { money, pct } from '../../terminal/format.js';

export const useStore = (s) => useSyncExternalStore(s.subscribe, s.get);
// Enough digits to be useful: 1,250.5 or 0.000717, never eighteen decimals.
export const short = (n) =>
  !Number.isFinite(n)
    ? '—'
    : n >= 1000
      ? amountText(n, 0)
      : n >= 1
        ? amountText(n, 2)
        : amountText(+n.toPrecision(3), 8);
export const worth = (usd) => (usd > 0 && usd < 0.01 ? 'under $0.01' : money(usd));

// For an amount that fees eat up: what they come to, and where it starts to pay.
// Why one was picked. `passed`: what is left in the markets that look better. A loan or deposit should stay a small part
// of it, a twentieth, or taking it moves the rate.
export const chosenFor = (word, passed, usd, floor = 0) =>
  passed.some((left) => left < Math.max(floor, usd * 20))
    ? 'The ' + word + ' with enough room for this amount, after fees.'
    : 'The ' + word + ' for this amount, after fees.';
export const tooSmall = ({ cost, from }, price, symbol, when) =>
  'Fees come to about ' +
  money(Math.max(cost, 0.01)) +
  ', more than this earns ' +
  when +
  '.' +
  (from < 1e6 ? ' It pays from about ' + short(+(from / (price || 1)).toPrecision(2)) + ' ' + symbol + '.' : '');

// Rows for the asset picker. What the wallet holds comes first, everything else under its own title.
export function choices(options, { owner, rate, other = 'Needs a swap first' } = {}) {
  const some = owner && options.some((o) => o.held > 0);
  return options
    .slice()
    .sort((a, b) => (b.held > 0) - (a.held > 0))
    .map((o) => ({
      value: o.value,
      group: some ? (o.held > 0 ? 'In your wallet' : other) : undefined,
      detail: o.rate != null && rate ? rate + ' ' + pct(o.rate) : o.detail,
      figure: o.held > 0 ? short(o.held) : undefined,
      small: o.held > 0 ? worth(o.usd) : undefined,
    }));
}
