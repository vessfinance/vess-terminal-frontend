import { ethers } from 'ethers';
import { home } from './home.js';
import { Portfolio } from './portfolio.js';
import { FORK } from './app.js';
import { terminalState } from './state.js';
import { isNative, sw, chainOf, tokenBalance } from './swap.js';
import { RPCS, withRpc, apiJson } from './runtime.js';
import { balanceUsd, quantity } from './format.js';

export const balanceKey = (t) => (isNative(t) ? ethers.ZeroAddress : t.address.toLowerCase());

function groupBalances(rows) {
  const result = new Map();
  for (const t of rows) {
    if (!(t.amt > 0) || !Number.isFinite(t.amt)) continue;
    const id = Number(t.chainId);
    if (!result.has(id)) result.set(id, new Map());
    result.get(id).set(balanceKey(t), t);
  }
  return result;
}
export function holding(balances, t) {
  if (!t?.address) return null;
  const row = balances?.get(+t.chainId)?.get(balanceKey(t));
  return row && (row.decimals == null || t.decimals == null || row.decimals === t.decimals) ? row : null;
}
export function networkBalance(rows) {
  if (!rows.length) return {};
  const priced = rows.filter((t) => Number.isFinite(t.usd));
  const usd = priced.reduce((sum, t) => sum + t.usd, 0);
  const missing = rows.length - priced.length;
  return {
    rank: usd,
    hint: priced.length ? balanceUsd(usd) + (missing ? ' + unpriced' : '') : 'Unpriced',
    detail: rows[0].exact
      ? quantity(rows[0].exact) +
        ' ' +
        rows[0].symbol +
        (rows.length > 1 ? ' + ' + (rows.length - 1) + '\u00a0more' : '')
      : '',
  };
}

// Direct links can open a selector before Home. Share wallet reads without loading exchange accounts.
async function scan(owner, current) {
  const index = [],
    chains = {};
  let found = false;
  const catalog = apiJson('/api/portfolio/tokens').catch(() => ({}));
  const reads = Object.keys(RPCS).map(async (key) => {
    const id = Number(key),
      tokens = (await catalog)[id] || [];
    const wallet = await withRpc(id, (p) => Portfolio.wallet(p, id, owner, tokens));
    chains[id] = { tokens: wallet.list, loans: [], deposits: [] };
  });
  // A transfer-only chain may not be covered by the portfolio RPC list.
  const gas = chainOf(current)?.nativeToken;
  if (!RPCS[current] && gas) {
    const token = { ...gas, chainId: current, address: ethers.ZeroAddress };
    reads.push(
      tokenBalance(current, token, true).then((exact) => {
        if (+exact > 0)
          index.push({ ...token, exact, amt: +exact, usd: +gas.priceUSD > 0 ? +exact * gas.priceUSD : null });
      }),
    );
  }
  reads.push(
    Portfolio.discover(
      owner,
      (t) => index.push(t),
      () => {},
    ).then(() => (found = true)),
    Portfolio.earlyBalances(owner, (t) => index.push(t)),
  );
  await Portfolio.timeout(Promise.allSettled(reads), 3500).catch(() => {});
  return { rows: Portfolio.merge(index, chains), found };
}
// Without the index of every network, a token can be missing without anyone knowing.
const marked = (balances, found) => Object.assign(balances, { partial: !found });
let pending;
export async function walletBalances(current = terminalState.walletChainId) {
  const { account, walletRevision } = terminalState;
  if (!account) return new Map();
  const snapshot = home;
  if (
    snapshot.owner === account &&
    !snapshot.dirty &&
    (snapshot.loading || (snapshot.at && Date.now() - snapshot.at < 120000))
  ) {
    if (snapshot.loading) await Portfolio.timeout(snapshot.ready, 3500).catch(() => {});
    return marked(groupBalances(Portfolio.merge(snapshot.index, snapshot.chains)), snapshot.found);
  }
  if (FORK) return new Map();
  if (
    !pending ||
    pending.owner !== account ||
    pending.current !== current ||
    pending.revision !== walletRevision ||
    pending.cache !== sw.bal ||
    Date.now() - pending.time > 60000
  )
    pending = {
      owner: account,
      current,
      revision: walletRevision,
      cache: sw.bal,
      time: Date.now(),
      scan: scan(account, current),
    };
  const { rows, found } = await pending.scan;
  return marked(groupBalances(rows), found);
}
