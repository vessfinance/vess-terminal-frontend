import { chainLabel } from './app.js';
import { assetOf, assetPrice, ETH_GAS, heldIn, wrapsEth } from './assets.js';
import { heldBy, nativeEth } from './funds.js';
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
export function needOf({ chainId, token, amount }) {
  const funds = fundsStore.get(),
    held = heldIn([{ chainId }], () => token);
  if (!held || !(amount > 0)) return null;
  const name = assetOf(token.symbol),
    have = held[chainId] || 0,
    missing = amount - have;
  if (missing <= amount * 1e-6) return null;
  const rows = [...funds.balances]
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
    .filter((t) => t.usd > 0.01 && assetPrice(t.name) > 0 && !(t.chainId === chainId && t.name === name))
    .sort((a, b) => b.usd - a.usd);
  const same = rows.find((t) => t.name === name),
    from = same || rows[0] || null,
    gas = ETH_GAS.has(chainId) ? 'ETH' : GAS[chainId];
  return {
    chainId,
    chain: chainLabel(chainId),
    token,
    name,
    amount,
    have,
    missing,
    worth: missing * assetPrice(name),
    from,
    how: !from ? 'get' : from.chainId === chainId ? 'swap' : same ? 'bridge' : 'both',
    // Nothing happens on a network without its own coin to pay for it.
    gas: gas && name !== gas && !heldBy([[chainId, nativeEth]])?.[chainId] ? gas : null,
  };
}
// ETH arrives as ETH, so there is some for network fees as well. The lender's own step wraps it.
export const arrivesAs = (chainId, token) => (wrapsEth(chainId, token) ? { ...nativeEth, symbol: 'ETH' } : token);
export function bring(need, more = {}) {
  const { chainId, token, name, chain, worth, from } = need;
  return openFunding({
    ...Funding.wallet(name + ' on ' + chain, chainId, arrivesAs(chainId, token)),
    countsEth: wrapsEth(chainId, token),
    // ETH also pays for the steps that follow.
    wantUsd: worth + (wrapsEth(chainId, token) ? (chainId === 1 ? 4 : 0.2) : 0),
    from,
    ...more,
  });
}
export const needActions = {
  gas: ({ chainId, chain, gas, from }) =>
    openFunding({
      ...Funding.wallet(gas + ' on ' + chain, chainId, { ...nativeEth, symbol: gas }),
      wantUsd: chainId === 1 ? 10 : 2,
      from,
    }),
};
