import { ethers } from 'ethers';
import { assetOf } from './format.js';
import { data } from './app.js';
import { fundsStore } from './stores.js';
import { heldBy, nativeEth, totalHeld } from './funds.js';

// Credit works in assets ("ETH", "USDT"). Markets use tokens (WETH on Base, USD₮0 on Arbitrum).
// chains whose gas token is ETH, so ETH can be wrapped into WETH; elsewhere the user must already hold WETH
export const ETH_GAS = new Set([1, 10, 8453, 42161, 59144, 534352, 324, 1868, 57073, 130, 4326]);
const DOLLAR = /^(USDC|USDT|DAI|USDS|USDe|PYUSD|GHO|RLUSD|USDG|AUSD|frxUSD|USD1|U|lisUSD|crvUSD|BOLD)$/;
const ORDER = 'USDC USDT ETH WBTC cbBTC wstETH weETH USDS DAI GHO USDe sUSDe'.split(' ');
const rank = (asset) => (ORDER.includes(asset) ? ORDER.indexOf(asset) : 99);
export const isNativeToken = (t) => /^0x(0{40}|e{40})$/i.test(t.address);
export { assetOf };
// What a price follows. Collateral and a loan of the same kind move together, so only their yields matter.
export const kindOf = (symbol) =>
  /ETH/i.test(symbol)
    ? 'ETH'
    : /BTC/i.test(symbol)
      ? 'BTC'
      : /USD|DAI|GHO|^(PRIME|PST|U|BOLD)$/i.test(symbol)
        ? 'USD'
        : /BNB/.test(symbol)
          ? 'BNB'
          : symbol;
// ETH in the wallet can stand in for WETH here.
export const wrapsEth = (chainId, token) =>
  ETH_GAS.has(chainId) && assetOf(token.symbol) === 'ETH' && !isNativeToken(token);

let table = null,
  tableOf = null;
// Dollars for one token. Some feeds leave the price out, so other markets with the same token fill it in.
export function priceOf(token) {
  if (token.usd > 0) return token.usd;
  if (tableOf !== data) {
    tableOf = data;
    table = new Map();
    for (const r of [...(data.loans || []), ...(data.lend || [])])
      for (const t of [r.asset, r.collateral]) if (t?.usd > 0) table.set(assetOf(t.symbol), t.usd);
  }
  const asset = assetOf(token.symbol);
  if (asset === 'ETH' && data.ethUsd) return data.ethUsd;
  return table.get(asset) ?? (DOLLAR.test(asset) ? 1 : 0);
}
export const assetPrice = (asset) => priceOf({ symbol: asset });

// { chainId: amount } the wallet can use in these markets, ETH and WETH together.
export function heldIn(rows, pick) {
  return heldBy(
    rows.flatMap((r) => {
      const token = pick(r);
      return [[r.chainId, token], ...(wrapsEth(r.chainId, token) ? [[r.chainId, nativeEth]] : [])];
    }),
  );
}
const GAS = (chainId) => (chainId === 1 ? 0.002 : 0.00005);
// The most one network can put in, with a little ETH left for gas.
export function spendable(rows, pick, chainId) {
  const here = rows.filter((r) => r.chainId === +chainId),
    held = heldIn(here, pick)?.[chainId] || 0;
  const row = here[0] && pick(here[0]);
  if (!held || !row || assetOf(row.symbol) !== 'ETH' || !ETH_GAS.has(+chainId)) return held;
  const gas = heldBy([[+chainId, nativeEth]])?.[chainId] || 0;
  return Math.max(0, held - Math.min(gas, GAS(+chainId)));
}
// A handful of digits, rounded down so it never asks for more than there is.
export function floorTo(n, digits = n < 1 ? 4 : 6) {
  if (!(n > 0)) return 0;
  const step = 10 ** (Math.floor(Math.log10(n)) + 1 - digits);
  return +(Math.floor(n / step + 1e-9) * step).toPrecision(digits);
}
// An amount to read: a handful of digits, never more than there is. `up` for what has to be there at least.
export function figure(value, token, up) {
  const n = +ethers.formatUnits(value, token.decimals),
    low = floorTo(n),
    shown = up && low < n ? +(low * (1 + 10 ** (n < 1 ? -4 : -6))).toPrecision(n < 1 ? 4 : 6) : low;
  return (
    (shown > 0 ? shown.toLocaleString('en-US', { maximumFractionDigits: 10 }) : 'under 0.000001') +
    ' ' +
    token.symbol
  );
}
// What an earlier trade left behind, worth less than a cent, is no amount to start from.
export const noDust = (amount, asset) => (amount * assetPrice(asset) < 0.01 ? 0 : amount);
// A round example amount worth about $1,000 (or 1 ETH, 0.1 BTC).
export function exampleOf(asset) {
  const price = assetPrice(asset);
  return !price || price < 5 ? 1000 : price > 10000 ? 0.1 : 1;
}

// What the wallet holds of an asset on networks these markets do not cover. It can be brought over.
function elsewhere(asset) {
  if (!heldBy([])) return 0;
  let sum = 0;
  for (const list of fundsStore.get().balances.values())
    for (const t of list.values()) if (t.usd > 0 && assetOf(t.symbol) === asset) sum += t.amt;
  return sum;
}
// Every asset in these markets, what the wallet holds of it, and the best rate. What you own comes first.
export function assetOptions(rows, pick, better) {
  const groups = new Map();
  for (const r of rows) {
    const asset = assetOf(pick(r).symbol);
    if (!groups.has(asset)) groups.set(asset, []);
    groups.get(asset).push(r);
  }
  return [...groups]
    .map(([asset, list]) => {
      const held = heldIn(list, pick),
        total = totalHeld(held) || elsewhere(asset);
      return {
        value: asset,
        held: total,
        usd: total * assetPrice(asset),
        rate: better && list.map((r) => r.apy).reduce((a, b) => (better(a, b) ? a : b)),
        price: assetPrice(asset),
      };
    })
    .sort((a, b) => b.usd - a.usd || rank(a.value) - rank(b.value) || a.value.localeCompare(b.value));
}
