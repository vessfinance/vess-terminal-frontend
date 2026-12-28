import { vaultHolding } from './format.js';
import { merklRewards } from './merkl.js';
import { homeGroups } from './homeGroups.js';
import { readHistory, saveHistory } from './history.js';
import { ethers } from 'ethers';
import { data, FORK, scanLoans, same, chainLabel, selectBorrowMarket, mkey, renderActive } from './app.js';
import { RPCS, rpcProvider, measure } from './runtime.js';
import { scanDeposits, fits } from './lend.js';
import { scanPT, ptState, ptStats } from './pt.js';
import { Portfolio } from './portfolio.js';
import { walletProvider } from './wallet.js';
import { terminalState } from './state.js';
import { loadAgg } from './perps.js';
import { fxFetchPositions, fxTok, fxAmtOf } from './fixed.js';
import { marketJson } from './options.js';
import { $, features } from './shared.js';
import { levStats } from './lev.js';
import { pooled, targetOf } from './lenders.js';
import { assetOf, floorTo, priceOf } from './assets.js';
import { holdingsStore } from './stores.js';

const usdOf = (sym, amt) => amt * priceOf({ symbol: sym });
const emptyHome = (owner) => ({
  owner,
  chains: {},
  reads: {},
  started: 0,
  index: [],
  exchanges: [],
  fixed: [],
  vaults: [],
  issues: new Set(),
  retries: 0,
  ids: [],
  loading: false,
});
let home = emptyHome(null);
function homeDirty() {
  home.dirty = true;
}

async function scanChain(id, owner, catalog) {
  const urls = FORK ? ['wallet'] : RPCS[id] || [];
  const c = { loans: [], deposits: [], tokens: [], pt: [] };
  const sources = {
    loans: (p) => scanLoans(p, id, owner),
    deposits: (p) => scanDeposits(p, id, owner),
    pt: async (p) => (await scanPT(p, id, owner)).pos,
    tokens: async (p) => Portfolio.wallet(p, id, owner, (await catalog)[id] || []),
  };
  // Retry only failed sources. A failed market call must not erase this chain's wallet.
  for (const url of urls) {
    const p = url === 'wallet' ? new ethers.BrowserProvider(walletProvider()) : rpcProvider(url, id);
    try {
      await Promise.all(
        Object.entries(sources).map(async ([key, read]) => {
          try {
            if (key === 'tokens') await catalog;
            const result = await Portfolio.timeout(read(p), 11000);
            c[key] = key === 'tokens' ? result.list : result;
            if (!result.partial) delete sources[key];
          } catch {
            /* retry on the next endpoint */
          }
        }),
      );
    } finally {
      p.destroy?.();
    }
    if (!Object.keys(sources).length) break;
  }
  c.missing = Object.keys(sources);
  return c;
}

// Lockstep vault shares, valued at the published share price.
async function scanVaults(owner, warn) {
  const feed = await marketJson('/api/yield/lockstep');
  const { vaultBalance } = await import('./yieldVaults.js');
  const rows = await Promise.all(
    (feed.vaults?.rows || []).map(async (v) => {
      try {
        const mine = vaultHolding(await vaultBalance(v, owner), v.price);
        return mine.usd > 0 ? { name: v.name, slug: v.slug, chain: v.chain, contract: v.contract, ...mine } : null;
      } catch {
        warn(v.name + ' vault');
      }
    }),
  );
  return rows.filter(Boolean);
}

// A source that was just busy or restarting is asked again, so the page repairs itself.
const AGAIN = [8000, 30000, 120000];
let again;
function checkAgain(run) {
  clearTimeout(again);
  if (FORK || !run.issues.size || run.retries >= AGAIN.length) return;
  again = setTimeout(() => {
    if (run !== home || run.loading) return;
    homeDirty();
    renderHome();
  }, AGAIN[run.retries]);
}

async function loadHome() {
  const owner = terminalState.account;
  if (!owner) return;
  const started = performance.now();
  const run = emptyHome(owner);
  run.loading = true;
  run.started = Date.now();
  // Credit keeps showing what the last scan found until this one replaces it, network by network.
  if (home.owner === owner) {
    if (home.issues.size) run.retries = home.retries + 1;
    Object.assign(run, { previous: { ...home.previous, ...home.chains }, reads: home.reads });
  }
  run.ids = FORK ? [1] : Object.keys(RPCS).map(Number);
  home = run;
  // Ignore late responses from previous refreshes and wallets.
  const paint = () => {
    if (run !== home || terminalState.account !== owner || run.frame) return;
    if (
      !run.firstPosition &&
      (run.exchanges.length ||
        run.fixed.length ||
        Object.values(run.chains).some((c) => c.loans.length || c.deposits.length || c.pt.length))
    ) {
      run.firstPosition = true;
      measure('vess.first-position', started);
    }
    run.frame = requestAnimationFrame(() => {
      run.frame = null;
      if (run !== home || terminalState.account !== owner) return;
      const view = document.body.dataset.view;
      if (['lend', 'borrow', 'lev', 'pt'].includes(view)) renderActive(view);
      if (view === 'borrow' || view === 'lev' || view === 'pt') features.renderPositions?.();
      renderHome();
    });
  };
  const warn = (name) => {
    run.issues.add(name);
    console.warn('Balance scan: ' + name + ' could not be read');
  };
  const add = (row) => {
    run.exchanges.push(row);
    paint();
  };
  const tasks = [features.initialRates];
  if (!FORK) {
    merklRewards(owner)
      .catch(() => null)
      .then((rows) => {
        run.rewards = rows;
        paint();
      });
    run.discovery = Portfolio.discover(
      owner,
      (t) => {
        run.index.push(t);
        paint();
      },
      warn,
    );
    run.discovery.then(() => (run.found = true)).catch(() => {});
    const markets = loadAgg();
    tasks.push(
      scanVaults(owner, warn)
        .then((rows) => {
          run.vaults = rows;
          paint();
        })
        .catch(() => warn('Yield vaults')),
    );
    tasks.push(
      Portfolio.earlyBalances(owner, (t) => {
        if (!run.index.some((v) => v.chainId === t.chainId && same(v.address, t.address))) run.index.push(t);
        paint();
      }).catch(() => warn('Initial token balances')),
      Portfolio.derive(owner, add, warn).catch(() => warn('Derive')),
      Portfolio.hyper(owner, add, warn, markets).catch(() => warn('Hyperliquid')),
      Portfolio.pools(owner, add, warn, markets).catch(() => warn('GMX and gTrade')),
      run.discovery
        .then(() => Portfolio.priceMissing(run.index))
        .then(paint)
        .catch(() => warn('Token index')),
      Portfolio.timeout(
        fxFetchPositions(owner, (name) => warn('Fixed rates on ' + name)),
        95000,
      )
        .then((rows) => {
          run.fixed = rows;
          paint();
        })
        .catch(() => warn('Fixed rates')),
    );
  }
  const catalog = FORK
    ? {}
    : marketJson('/api/portfolio/tokens').catch(() => {
        warn('Token prices and discovery');
        return {};
      });
  if (run !== home || terminalState.account !== owner) return;
  for (const id of run.ids)
    tasks.push(
      scanChain(id, owner, catalog)
        .then(async (c) => {
          run.chains[id] = c;
          if (c.missing.length) warn(chainLabel(id) + ' (' + c.missing.join(', ') + ')');
          paint();
          if (!FORK && run === home && terminalState.account === owner && c.tokens.length) {
            await Portfolio.priceMissing(c.tokens);
            paint();
          }
        })
        .catch(() => warn(chainLabel(id))),
    );
  run.ready = Promise.all(tasks);
  await run.ready;
  run.catalog = await catalog;
  if (run === home) measure('vess.home-scan', started);
  run.loading = false;
  run.at = new Date();
  paint();
  if (run === home) checkAgain(run);
}

// Positions on every network except the one that was read through the wallet itself.
export function elsewhere(kind) {
  if (!terminalState.account || home.owner !== terminalState.account) return [];
  const chains = { ...home.previous, ...home.reads, ...home.chains };
  return Object.keys(chains).flatMap((id) => {
    if (+id === terminalState.readChainId) return [];
    // What the wallet read after the scan began is newer: a loan closed there must not come back.
    const read = home.reads[id],
      latest = read && (!home.chains[id] || read.at > home.started) ? read : chains[id];
    return latest[kind] ?? home.previous?.[id]?.[kind] ?? [];
  });
}
// A loan or deposit that was just closed leaves every list, also when the next read fails.
export function dropFound(kind, item) {
  for (const found of [home.chains, home.previous, home.reads].flatMap((x) => Object.values(x || {})))
    if (found[kind]?.includes(item)) found[kind] = found[kind].filter((x) => x !== item);
}
// Keeps the last read of a network for when the wallet moves to another one.
export function noteRead(chainId, found) {
  if (home.owner === terminalState.account) home.reads[chainId] = { ...found, at: Date.now() };
}
export const scanning = () => home.owner === terminalState.account && home.loading;
// Credit shows positions from every network, so it needs the same scan as Home.
export function scanEverywhere() {
  if (!terminalState.account || FORK) return;
  if (home.owner !== terminalState.account) {
    home = emptyHome(terminalState.account);
    holdingsStore.set(null);
  }
  // A transaction only changes the wallet's own network, and that one is read again right away.
  if (!home.loading && (!home.at || Date.now() - home.at > 300000)) loadHome();
}

function homeItems(want) {
  const items = [];
  for (const [id, c] of Object.entries(home.chains)) {
    if (c.err || (want && want !== id)) continue;
    for (const e of c.loans) {
      const r = e.r,
        col = +ethers.formatUnits(e.col, r.collateral.decimals),
        debt = +ethers.formatUnits(e.debt, r.asset.decimals);
      const others = (e.others || []).reduce(
        (sum, o) => sum + +ethers.formatUnits(o.amount, o.token.decimals) * priceOf(o.token),
        0,
      );
      const P = priceOf(r.collateral),
        owed = debt * (priceOf(r.asset) || 1);
      const st = levStats({ col, debt: owed, P, lt: r.lt || r.ltv, colApy: r.colApy || 0, apy: r.apy });
      items.push({
        kind: 'loan',
        e,
        r,
        col,
        debt: owed,
        owed: debt,
        st,
        supplied: col * P + others,
        colKey: pooled(r.tx) ? id + targetOf(r.tx) : null,
        type: debt ? ['Loan', 'loan'] : ['Supply', 'dep'],
      }); // a plain borrow and a looped one look the same on-chain
    }
    for (const e of c.pt || []) {
      // PT loops: PT collateral valued by Morpho's oracle
      const r = e.r,
        s0 = ptState(r, e),
        st = ptStats(r, s0);
      items.push({
        kind: 'pt',
        e,
        r,
        col: s0.col,
        debt: s0.debt,
        st,
        supplied: s0.col * r.oraclePx,
        type: ['PT loop', 'lev'],
      });
    }
    for (const d of c.deposits)
      items.push({
        kind: 'deposit',
        e: d,
        r: d.r,
        amount: +ethers.formatUnits(d.assets, d.r.asset.decimals),
        supplied: +ethers.formatUnits(d.assets, d.r.asset.decimals) * (priceOf(d.r.asset) || 1),
        debt: 0,
        type: ['Deposit', 'dep'],
      });
  }
  for (const p of home.fixed.filter((p) => !want || String(p.chain_id) === want)) {
    // fixed-rate positions: values in the loan token
    const t = fxTok(p.token, p.chain_id),
      now = fxAmtOf(p.balance?.current_value, t),
      lend = p.side === 'lend';
    const collateral = (p.collateral || []).map((c) => {
      const token = fxTok(c.token, p.chain_id);
      return { ...token, amt: fxAmtOf(c.amount, token), usd: usdOf(t.symbol, fxAmtOf(c.value_in_loan, t)) };
    });
    const supplied = lend ? usdOf(t.symbol, now) : collateral.reduce((a, c) => a + c.usd, 0);
    items.push({
      kind: 'fixed',
      p,
      t,
      lend,
      now,
      collateral,
      supplied,
      debt: lend ? 0 : usdOf(t.symbol, now),
      type: [lend ? 'Fixed lend' : 'Fixed borrow', lend ? 'dep' : 'loan'],
    });
  }
  return items;
}

// Fill the Credit form with a better market. Nothing is sent from here.
export function reviewIdea({ loan, target, amount, col }) {
  // Ideas are in dollars. The forms take the token.
  const units = String(floorTo(amount / (priceOf(target.asset) || 1), 8));
  if (loan) selectBorrowMarket(target, units, col);
  else {
    $('lendAmt').value = units;
    Object.assign(terminalState, {
      lendTouched: true,
      lendWant: assetOf(target.asset.symbol),
      lendChain: String(target.chainId),
      lendKey: mkey(target),
      merklOnly: false,
    });
  }
  location.hash = loan ? '#borrow' : '#lend';
}

function renderHome() {
  if (home.owner !== terminalState.account) {
    home = emptyHome(terminalState.account);
    holdingsStore.set(null);
  }
  if (document.body.dataset.view !== 'home' || !terminalState.account) return;
  if (!home.loading && (!home.at || home.dirty)) loadHome();
  // Keep the last complete figures on screen while a refresh runs.
  if (home.loading) {
    const last = holdingsStore.get();
    if (last?.owner !== home.owner)
      holdingsStore.set({ owner: home.owner, loading: true, days: readHistory(home.owner).length });
    else if (!last.loading && !last.refreshing) holdingsStore.set({ ...last, refreshing: true });
    return;
  }
  const shares = new Set(home.vaults.map((v) => v.contract?.toLowerCase()));
  const tokens = Portfolio.merge(home.index, home.chains).filter((t) => !shares.has(t.address?.toLowerCase()));
  const items = homeItems('');
  const groups = homeGroups({
    tokens,
    items,
    exchanges: home.exchanges,
    vaults: home.vaults,
    logoOf: (t) => Portfolio.icon(t, home.catalog),
  });
  const net = groups.reduce((sum, g) => sum + g.value, 0);
  const open = groups.filter((g) => g.profit != null);
  const complete = !home.issues.size && data.rates.length > 0;
  const values = Object.fromEntries(groups.map((g) => [g.key, g.value]));
  const history = complete ? saveHistory(home.owner, net, values) : readHistory(home.owner);
  for (const g of groups) g.trend = history.map((r) => r[g.key]).filter(Number.isFinite);
  const notes = [];
  if (home.issues.size) notes.push('Some balances are missing, so your total may be low.');
  const unpriced = [...tokens, ...home.exchanges].filter((t) => t.usd == null).length;
  if (unpriced)
    notes.push(
      unpriced +
        (unpriced === 1 ? ' token has no price and is' : ' tokens have no price and are') +
        ' not counted.',
    );
  if (!data.rates.length) notes.push('Credit markets are still loading.');
  const rewards = (home.rewards || []).filter((r) => r.claimable > 0);
  holdingsStore.set({
    owner: home.owner,
    net,
    groups,
    notes,
    change: history.length > 1 ? net - history[0].net : null,
    since: history[0]?.day,
    history: history.map((r) => r.net),
    dates: history.map((r) => Date.parse(r.day)),
    profit: open.length ? open.reduce((sum, g) => sum + g.profit, 0) : null,
    ideas: Portfolio.comparisons(items, { ...data, rates: data.loans }, fits),
    vaultClaim: home.vaults.find((v) => v.claim > 0) || null,
    rewards: rewards.length
      ? {
          usd: rewards.every((r) => r.price) ? rewards.reduce((a, r) => a + r.claimable * r.price, 0) : null,
          symbols: rewards.map((r) => r.symbol),
        }
      : null,
    at: home.at,
  });
}
export const homeActions = {
  // Everything is read again. The figures on screen stay until the new ones are complete.
  refresh() {
    if (home.loading) return;
    homeDirty();
    renderHome();
  },
  review: reviewIdea,
};

export { renderHome, homeDirty, usdOf, home };
