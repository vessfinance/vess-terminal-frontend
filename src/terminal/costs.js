import { assetPrice } from './assets.js';
import { gapOf } from './need.js';
import { withRpc } from './runtime.js';

// What getting in and out of a market costs, in dollars. An estimate on purpose: it decides what is worth suggesting for
// an amount. The exact figures come with each quote.
const GWEI = {
  1: 0.6,
  10: 0.002,
  130: 0.002,
  324: 0.05,
  1868: 0.002,
  8453: 0.01,
  34443: 0.002,
  42161: 0.02,
  57073: 0.002,
  59144: 0.05,
  534352: 0.02,
};
// Gas used from the first approval to the last withdrawal.
export const STEPS = { earn: 450e3, pt: 1.1e6, loan: 1.1e6, loop: (L) => 1.5e6 + 1.2e6 * (L - 1) };
// Only Ethereum's price matters to a decision. Elsewhere a step is a cent or two.
const live = { gwei: 0, at: 0, busy: false };
export function readGas(done) {
  if (live.busy || Date.now() - live.at < 300_000) return;
  live.busy = true;
  withRpc(1, (p) => p.send('eth_gasPrice', []))
    .then((price) => {
      live.gwei = Number(price) / 1e9;
      done();
    })
    .catch(() => {})
    .finally(() => Object.assign(live, { busy: false, at: Date.now() }));
}
export function gasUsd(chainId, units) {
  const gwei = (chainId === 1 && live.gwei) || GWEI[chainId];
  return gwei ? units * gwei * 1e-9 * (assetPrice('ETH') || 2000) : units * 1e-8;
}

// Coins that have to stay behind to pay for sending them.
export const keepFor = (chainId, price) =>
  price > 0 ? Math.max(gasUsd(chainId, 300e3) * 1.5, 0.01) / price : 0.0001;

// LI.FI keeps a quarter of a percent, and the bridge pays the gas on the other side.
export const MOVE_FEE = 0.0025;
export function bringCost(need) {
  if (need.bare) return { fixed: 0, part: 0 };
  const fixed =
    need.how === 'swap'
      ? gasUsd(need.chainId, 400e3)
      : gasUsd(need.chainId, 200e3) + gasUsd(need.from.chainId, 200e3);
  return { fixed, part: need.worth * MOVE_FEE };
}
// What an amount leaves once it is in and out again. gain: what it earns in that time, before any of that.
export function after({ chainId, token, amount, usd, gain, units, trade = 0 }) {
  const move = gapOf({ chainId, token, amount })?.move || { fixed: 0, part: 0 },
    fixed = move.fixed + gasUsd(chainId, units),
    part = move.part + usd * trade,
    rate = usd > 0 ? (gain - part) / usd : 0;
  // from: the amount in dollars where it starts to pay, rounded up to a figure people say.
  return {
    keeps: gain - fixed - part,
    cost: fixed + part,
    gain,
    from: rate > 0 ? roundUp(fixed / rate) : Infinity,
  };
}
const roundUp = (n) => {
  const step = 10 ** Math.floor(Math.log10(n));
  return Math.ceil(n / step) * step;
};

// How much has to be left in a market for an amount this size. Rates move with the share that is taken, so a loan or a
// deposit should be a small part of what is there: a twentieth. For a few dollars nearly every market has room, for a
// million only the deep ones do.
const SHARE = 20;
export const roomy = (left, usd, floor = 0) => left == null || left >= Math.max(floor, usd * SHARE);
// What to suggest: the best where the money already is, and what it would earn more to move, if that is worth the trouble.
export function choose(list, score, here) {
  const top = most(list, score),
    near = most(list.filter(here), score),
    // Too little to pay anywhere is no reason to move it either.
    pick = near && (score(near) > 0 || !(score(top) > 0)) ? near : top;
  return { pick, top, better: pick !== top && score(top) - score(pick) > 5 ? score(top) - score(pick) : 0 };
}
export const most = (list, score) => list.reduce((best, r) => (!best || score(r) > score(best) ? r : best), null);
