import { terminalState } from './state.js';
import { activityStore, fundsStore } from './stores.js';
import { home } from './home.js';
import { balanceKey, holding, walletBalances } from './balances.js';
import { assetOf, assetPrice } from './assets.js';
import { deadline } from './runtime.js';
import { tokenBalance } from './swap.js';

// What the connected wallet holds on each network. Only used to suggest a route and size the Max button:
// every transaction still reads its own balance on chain before it asks for a signature.
let reading = null,
  again = null;
const reads = new Map();
activityStore.subscribe(() => {
  reads.clear();
  fundsStore.set(null);
});

export function readFunds(done) {
  again = done;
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
      fundsStore.set({ owner: account, revision: walletRevision, at: Date.now(), balances: corrected(balances) });
      done();
    })
    .catch(() => {})
    .finally(() => (reading = null));
}

// A quick look at every network can miss a token. Where that decides something, the network itself is asked.
// Returns 'busy', 'read' or 'failed'.
export function askNetwork(chainId, tokens) {
  const { account, walletRevision } = terminalState;
  const states = tokens.map((token) => {
    const key = [account, walletRevision, chainId, balanceKey(token)].join(':'),
      last = reads.get(key);
    if (last && (last.busy || Date.now() - last.at < 60000)) return last.state;
    const next = { ...last, account, chainId, token, state: last?.state || 'busy', busy: true };
    reads.set(key, next);
    deadline(tokenBalance(chainId, token, true), 6000, 'Balance unavailable')
      .then((exact) => {
        if (exact == null) throw Error('Balance unavailable');
        Object.assign(next, { state: 'read', exact, amt: +exact });
      })
      .catch(() => (next.state = last?.state || 'failed'))
      .finally(() => {
        Object.assign(next, { busy: false, at: Date.now() });
        const funds = fundsStore.get();
        if (terminalState.account !== account || !funds) return;
        fundsStore.set({ ...funds, balances: corrected(funds.balances) });
        again?.();
      });
    return next.state;
  });
  return ['busy', 'failed'].find((s) => states.includes(s)) || 'read';
}
// The same balances, with what the networks themselves said on top.
function corrected(balances) {
  const all = Object.assign(new Map(balances), { partial: balances.partial });
  for (const r of reads.values()) {
    if (r.state !== 'read' || r.account !== terminalState.account || Date.now() - r.at > 120000) continue;
    const key = balanceKey(r.token),
      list = new Map(all.get(r.chainId)),
      old = list.get(key),
      price = old?.usd > 0 ? old.usd / old.amt : assetPrice(assetOf(r.token.symbol));
    if (r.amt > 0)
      list.set(key, {
        ...r.token,
        ...old,
        chainId: r.chainId,
        exact: r.exact,
        amt: r.amt,
        usd: price * r.amt || null,
      });
    else list.delete(key);
    all.set(r.chainId, list);
  }
  return all;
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
export const nativeEth = { address: '0x' + '0'.repeat(40), decimals: 18, symbol: 'ETH' };
export const totalHeld = (held) => Object.values(held || {}).reduce((a, b) => a + b, 0);
