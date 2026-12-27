import { chainLabel } from './app.js';
import { assetOf, assetPrice, ETH_GAS, floorTo, heldIn, spendable, wrapsEth } from './assets.js';
import { bringCost } from './costs.js';
import { askNetwork, heldBy, nativeEth } from './funds.js';
import { Funding, openFunding } from './funding.js';
import { fundsStore } from './stores.js';

// Money that is not where a market needs it: how much is missing, and what in the wallet can become it.
const GAS = {
  56: 'BNB',
  137: 'POL',
  143: 'MON',
  196: 'OKB',
  999: 'HYPE',
  5000: 'MNT',
  9745: 'XPL',
  42220: 'CELO',
  43114: 'AVAX',
};
// Everything in the wallet that is worth something here, one entry per asset and network, the most first.
let rows = [],
  rowsOf = null;
function sources() {
  const funds = fundsStore.get();
  if (!funds) return [];
  if (rowsOf === funds) return rows;
  rowsOf = funds;
  rows = [...funds.balances]
    .flatMap(([id, list]) =>
      [...list.values()].map((t) => ({
        chainId: +id,
        chain: chainLabel(+id),
        name: assetOf(t.symbol),
        amt: t.amt,
        usd: t.usd || 0,
      })),
    )
    // ETH and WETH on one network are one amount.
    .reduce((all, t) => {
      const twin = all.find((x) => x.chainId === t.chainId && x.name === t.name);
      if (twin) Object.assign(twin, { amt: twin.amt + t.amt, usd: twin.usd + t.usd });
      return twin ? all : [...all, t];
    }, [])
    .sort((a, b) => b.usd - a.usd);
  return rows;
}
// All of an asset in the wallet, on every network.
export const owned = (name) => sources().reduce((n, t) => n + (t.name === name ? t.amt : 0), 0);
// What is missing, from what is known already. exact: only this very token will do, so WETH is not ETH.
export function gapOf({ chainId, token, amount, exact }) {
  const held = exact ? heldBy([[chainId, token]]) : heldIn([{ chainId }], () => token);
  if (!held || !(amount > 0)) return null;
  const name = exact ? token.symbol : assetOf(token.symbol),
    have = held[chainId] || 0,
    missing = amount - have;
  if (missing <= amount * 1e-6) return null;
  const price = assetPrice(assetOf(name)),
    worth = missing * price,
    others = sources().filter(
      (t) => t.usd > 0.01 && assetPrice(t.name) > 0 && !(t.chainId === chainId && t.name === name),
    ),
    // The same asset from another network, else whatever is enough for it, else the most there is.
    enough = (t) => t.usd >= worth * 0.97,
    from =
      others.find((t) => t.name === name && enough(t)) ||
      others.find((t) => t.chainId === chainId && enough(t)) ||
      others.find(enough) ||
      others.find((t) => t.name === name) ||
      others[0] ||
      null,
    gas = ETH_GAS.has(chainId) ? 'ETH' : GAS[chainId];
  // Nothing in the wallet covers it, as far as we can see.
  const bare = !from || !enough(from),
    here = exact ? have : spendable([{ chainId }], () => token, chainId),
    // Getting it here takes a little off.
    there = from && price > 0 ? (from.usd * 0.97) / price : 0;
  const need = {
    chainId,
    chain: chainLabel(chainId),
    token,
    exact,
    name,
    amount,
    have,
    missing,
    worth,
    from,
    bare,
    price,
    wallet: sources().reduce((n, t) => n + t.usd, 0),
    can: bare ? floorTo(Math.max(here, there)) : 0,
    how: !from ? 'get' : from.chainId === chainId ? 'swap' : from.name === name ? 'bridge' : 'both',
    // Nothing happens on a network without its own coin to pay for it.
    gas: gas && name !== gas && !heldBy([[chainId, nativeEth]])?.[chainId] ? gas : null,
  };
  return { ...need, move: bringCost(need) };
}
// The same for the market on the page. When the wallet seems short, the network itself is asked as well, so money that
// has just arrived counts.
// sure: say nothing until the network has confirmed it, for a button that already worked without us.
export function needOf(ask) {
  const need = gapOf(ask);
  if (need && (need.bare || ask.sure)) {
    const { chainId, token, exact } = ask;
    const said = askNetwork(chainId, !exact && wrapsEth(chainId, token) ? [token, nativeEth] : [token]);
    if (ask.sure && said !== 'read') return null;
  }
  return need;
}
// ETH arrives as ETH, so there is some for network fees as well. The lender's own step wraps it.
export const arrivesAs = (chainId, token) => (wrapsEth(chainId, token) ? { ...nativeEth, symbol: 'ETH' } : token);
export function bring(need, more = {}) {
  const { chainId, token, name, chain, worth, from, exact } = need,
    eth = !exact && wrapsEth(chainId, token);
  return openFunding({
    ...Funding.wallet(name + ' on ' + chain, chainId, exact ? token : arrivesAs(chainId, token)),
    countsEth: eth,
    missing: need.missing,
    // ETH also pays for the steps that follow.
    wantUsd: worth + (eth ? (chainId === 1 ? 4 : 0.2) : 0),
    from,
    ...more,
  });
}
export const needActions = {
  of: needOf,
  bring,
  gas: ({ chainId, chain, gas, from }) =>
    openFunding({
      ...Funding.wallet(gas + ' on ' + chain, chainId, { ...nativeEth, symbol: gas }),
      wantUsd: chainId === 1 ? 10 : 2,
      from,
    }),
};
