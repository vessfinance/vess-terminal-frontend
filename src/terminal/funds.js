import { terminalState } from './state.js';
import { activityStore, fundsStore } from './stores.js';
import { home } from './home.js';
import { holding, walletBalances } from './balances.js';

// What the connected wallet holds on each network. Only used to suggest a route and size the Max button:
// every transaction still reads its own balance on chain before it asks for a signature.
let reading = null;
activityStore.subscribe(() => fundsStore.set(null));

export function readFunds(done) {
  const { account, walletRevision } = terminalState;
  const known = fundsStore.get();
  if (!account) return known && fundsStore.set(null);
  // A finished scan of every network knows more than the quick read that came before it.
  const fresh = known?.at > (home.owner === account && home.at ? +home.at : 0);
  if (known?.owner === account && known.revision === walletRevision && fresh && Date.now() - known.at < 60000)
    return;
  if (reading === account + walletRevision) return;
  reading = account + walletRevision;
  walletBalances()
    .then((balances) => {
      if (terminalState.account !== account || terminalState.walletRevision !== walletRevision) return;
      fundsStore.set({ owner: account, revision: walletRevision, at: Date.now(), balances });
      done();
    })
    .catch(() => {})
    .finally(() => (reading = null));
}

// { chainId: amount } for one kind of asset. `tokens` are [chainId, token] pairs; ETH and WETH can be added together.
export function heldBy(tokens) {
  const funds = fundsStore.get();
  if (!terminalState.account || funds?.owner !== terminalState.account) return null;
  const held = {},
    seen = new Set();
  for (const [chainId, token] of tokens) {
    const id = (chainId + ':' + token.address).toLowerCase().replace(/:0xe{40}$/, ':' + nativeEth.address);
    if (seen.has(id)) continue;
    seen.add(id);
    const row = holding(funds.balances, { ...token, chainId });
    if (row?.amt > 0) held[chainId] = (held[chainId] || 0) + row.amt;
  }
  return held;
}
export const nativeEth = { address: '0x' + '0'.repeat(40), decimals: 18 };
export const totalHeld = (held) => Object.values(held || {}).reduce((a, b) => a + b, 0);
