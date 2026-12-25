// Data behind the chart on the options pages: past prices, how much the market moved, and what options price in.
import { HL } from './hl.js';

const DAY = 86400e3,
  YEAR = 365 * DAY;
// Hyperliquid lists stocks, indices and commodities under a venue prefix.
const NAMES = {
  US500: 'xyz:SP500',
  US100: 'xyz:XYZ100',
  XAU: 'xyz:GOLD',
  XAUT: 'xyz:GOLD',
  CL: 'xyz:CL',
  ANT: 'xyz:ANT',
  DRV: 'para:DRV',
};
const STOCKS = new Set(['NVDA', 'GOOGL', 'TSLA', 'AAPL', 'SNDK']);
export const coinOf = (u) => NAMES[u] || (STOCKS.has(u) ? 'xyz:' + u : u);

export const SPANS = { '1h': 36e5, '4h': 144e5, '1d': DAY };
const kept = new Map();
// One request per question, asked again after `life`. A failure is not kept.
function once(key, life, load) {
  const known = kept.get(key);
  if (known && Date.now() - known.at < life) return known.value;
  const value = load().catch((error) => {
    kept.delete(key);
    throw error;
  });
  kept.set(key, { at: Date.now(), value });
  return value;
}
export const candles = (u, span) =>
  once(u + span, 6e4, async () => {
    const rows = await HL.info({
      type: 'candleSnapshot',
      req: { coin: coinOf(u), interval: span, startTime: Date.now() - SPANS[span] * 500 },
    });
    return rows.map((k) => ({
      time: Math.floor(k.t / 1000),
      open: +k.o,
      high: +k.h,
      low: +k.l,
      close: +k.c,
      volume: +k.v,
    }));
  });

// A year of implied volatility. Deribit publishes an index for BTC and ETH only.
export const impliedPast = (u) =>
  !['BTC', 'ETH'].includes(u)
    ? Promise.resolve([])
    : once('iv' + u, 6e5, async () => {
        const now = Date.now();
        const r = await fetch(
          `https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=${u}&start_timestamp=${now - YEAR}&end_timestamp=${now}&resolution=43200`,
          { signal: AbortSignal.timeout(15000) },
        );
        const { result } = await r.json();
        return (result?.data || []).map(([t, , , , close]) => [t, close / 100]);
      });

// How much the price really moved: the yearly pace of the past `days` daily closes.
export function realized(bars, days = 30) {
  const moves = bars.slice(1).map((b, i) => Math.log(b.close / bars[i].close) ** 2);
  // Stocks have fewer trading days in a year.
  const span = bars.length > 1 ? (bars.at(-1).time - bars[0].time) / (bars.length - 1) : 86400;
  const perYear = (365 * 86400) / span;
  return bars.slice(days).map((b, i) => {
    const part = moves.slice(i, i + days);
    return [b.time * 1000, Math.sqrt((part.reduce((a, m) => a + m, 0) / days) * perYear)];
  });
}
// The share of the past values below the latest one.
export const rankOf = (list) =>
  list.length < 30 ? null : list.filter((p) => p[1] < list.at(-1)[1]).length / (list.length - 1);

// What today's contracts say, for one expiry.
export function insight(rows, exp, spot) {
  const quoted = rows.filter((r) => r.iv > 0 && spot > 0);
  // Out-of-the-money contracts set the price of volatility on their side.
  const smileAt = (e) =>
    quoted
      .filter(
        (r) => r.exp === e && (r.t === 'C' ? r.k >= spot : r.k < spot) && Math.abs(Math.log(r.k / spot)) < 0.9,
      )
      .map((r) => [r.k, r.iv])
      .sort((a, b) => a[0] - b[0]);
  const term = [...new Set(quoted.map((r) => r.exp))]
    .sort((a, b) => a - b)
    .flatMap((e) => {
      const [near] = smileAt(e).sort((a, b) => Math.abs(a[0] - spot) - Math.abs(b[0] - spot));
      return near ? [[e * 1000, near[1]]] : [];
    });
  const interest = new Map();
  for (const r of rows)
    if (r.exp === exp && r.oi > 0) interest.set(r.k, { C: 0, P: 0, ...interest.get(r.k), [r.t]: r.oi });
  return {
    smile: smileAt(exp),
    term,
    interest: [...interest].map(([k, v]) => ({ k, ...v })).sort((a, b) => a.k - b.k),
  };
}

function normal(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x)),
    d = 0.3989423 * Math.exp((-x * x) / 2),
    p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
// Black-Scholes without interest: what an option is worth at price `x` with `years` to go.
export function worthOf(call, x, k, iv, years) {
  const end = Math.max(0, call ? x - k : k - x),
    swing = iv * Math.sqrt(years);
  if (!(swing > 0) || !(x > 0)) return end;
  const d1 = Math.log(x / k) / swing + swing / 2,
    c = x * normal(d1) - k * normal(d1 - swing);
  return call ? c : c - x + k;
}
