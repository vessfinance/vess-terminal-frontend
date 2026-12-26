import { acted } from './activity.js';
import { ethers } from 'ethers';
import {
  data,
  ERC20,
  FORK,
  freshLoan,
  levelOf,
  loadPositions,
  allLoans,
  log,
  lx,
  mkey,
  NATIVE,
  render,
  renderPositions,
  same,
  sendTx,
  switchChain,
  ensureCollateral,
  unwrap,
} from './app.js';
import {
  assetOf,
  assetOptions,
  ETH_GAS,
  exampleOf,
  noDust,
  figure,
  floorTo,
  heldIn,
  isNativeToken,
  kindOf,
  priceOf,
  spendable,
} from './assets.js';
import { after, choose, readGas, roomy, STEPS } from './costs.js';
import { readFunds } from './funds.js';
import { bring, needOf, owned } from './need.js';
import { dropFound, elsewhere, scanEverywhere } from './home.js';
import { approvals, lender, opensAtOnce, pooled, targetOf } from './lenders.js';
import { LEV, levStats, maxLeverage, planLegs, targetDebt } from './lev.js';
import { payTokens, ptLive, ptRoutes } from './pt.js';
import { prepareRepayment, repayAave, repayListed, runRepayment } from './repay.js';
import { measure, userError, venueFetch } from './runtime.js';
import { validateKyber, validateMarket } from './safety.js';
import { $ } from './shared.js';
import { terminalState } from './state.js';
import { levStore } from './stores.js';
import { flushBatch, openBatch } from './transactions.js';
import { connect, signer } from './wallet.js';

// Multiply: borrow against something, buy more of it, repeat. It works for any pair a listed lender takes and KyberSwap
// trades. When both sides follow the same price (wstETH and ETH, sUSDe and USDT) it earns the difference between what
// the collateral pays and what the loan costs. Otherwise it is a bet that the collateral rises.

// ---------- swaps ----------
// A fork freezes pool state while prop-AMMs reprice every block from off-chain feeds, so they revert there; fork mode sticks to classic AMMs.
const FORK_SOURCES = '&includedSources=uniswapv3,uniswap,uniswap-v4,curve';
const KYBER = {
  1: 'ethereum',
  10: 'optimism',
  56: 'bsc',
  137: 'polygon',
  143: 'monad',
  8453: 'base',
  9745: 'plasma',
  42161: 'arbitrum',
  43114: 'avalanche',
  59144: 'linea',
};
const HEADERS = { 'x-client-id': 'vess' };
const kyber = (chainId) => `https://aggregator-api.kyberswap.com/${KYBER[chainId]}/api/v1`;
export const canSwap = (chainId) => !!KYBER[chainId];
// Kyber allows 20 requests / 10 s per IP and a big plan needs 2 per swap. Over-limit replies carry no CORS headers,
// so the browser only sees "Failed to fetch": back off and retry, waiting out the 10 s window if needed.
async function kyberFetch(url, opts) {
  for (let i = 0; ; i++) {
    try {
      const r = await venueFetch(url, opts);
      if (r.status !== 429) return r.json();
    } catch {}
    if (i === 4) throw new Error('The swap service (KyberSwap) is busy. Wait ten seconds and try again.');
    if (i === 1) log('The swap service is busy. Waiting a few seconds…');
    await new Promise((r) => setTimeout(r, [1000, 3000, 6000, 10000][i]));
  }
}
// no RFQ sources: market-maker quotes expire in seconds, and a user may take longer than that to confirm
const routeUrl = (chainId, tokenIn, tokenOut, amountIn) =>
  `${kyber(chainId)}/routes?tokenIn=${tokenIn}&tokenOut=${tokenOut}&amountIn=${amountIn}&excludeRFQSources=true${FORK ? FORK_SOURCES : ''}`;
// slip: hundredths of a percent the price may move before the trade is refused.
export async function kyberQuote(chainId, tokenIn, tokenOut, amountIn, me, slip = LEV.SLIP_BPS) {
  const started = performance.now();
  const q = await kyberFetch(routeUrl(chainId, tokenIn, tokenOut, amountIn), { headers: HEADERS });
  if (!q.data?.routeSummary) throw new Error(`No swap route: ${q.message || 'unknown error'}`);
  const b = await kyberFetch(`${kyber(chainId)}/route/build`, {
    method: 'POST',
    headers: { ...HEADERS, 'content-type': 'application/json' },
    body: JSON.stringify({
      routeSummary: q.data.routeSummary,
      sender: me,
      recipient: me,
      slippageTolerance: slip,
    }),
  });
  if (!b.data?.data) throw new Error(`Swap couldn't be built: ${b.message || 'unknown error'}`);
  validateKyber(q.data.routeSummary, b.data, tokenIn, tokenOut, amountIn, me, slip);
  measure('vess.leverage-quote', started);
  // 1 bp under Kyber's own floor, so what we supply/repay is always covered by what the swap guarantees
  return {
    router: b.data.routerAddress,
    data: b.data.data,
    value: isNativeToken({ address: tokenIn }) ? BigInt(amountIn) : 0n,
    amountIn: BigInt(amountIn),
    min: (BigInt(b.data.amountOut) * BigInt(1e4 - slip - 1)) / 10000n,
  };
}
// The price alone, for showing what a trade of this size loses.
export async function kyberPrice(chainId, tokenIn, tokenOut, amountIn) {
  const r = await venueFetch(routeUrl(chainId, tokenIn, tokenOut, amountIn), { headers: HEADERS });
  const { data: found } = await r.json();
  return found?.routeSummary ? BigInt(found.routeSummary.amountOut) : null;
}
export const units = (x, decimals) => ethers.parseUnits(Math.max(0, x).toFixed(decimals), decimals);

// ---------- markets ----------
const kinds = (r) => [kindOf(r.collateral.symbol), kindOf(r.asset.symbol)];
// Both sides follow the same price.
export const isPair = (r) => {
  const [a, b] = kinds(r);
  return a === b;
};
const plain = (r) => assetOf(r.collateral.symbol);
// Two lenders of the same kind of asset move less apart, so less room is left for the price.
const slipOf = (r) => (isPair(r) ? 30 : LEV.SLIP_BPS);
const priceIn = (r) => priceOf(r.collateral) / (priceOf(r.asset) || 1);
const dustOf = (r) => 0.01 / (priceOf(r.asset) || 1);
// Fluid is left out: its positions are NFTs whose id isn't known before the batch runs.
const canLever = (r) => !opensAtOnce(r.tx) && canSwap(r.chainId) && priceIn(r) > 0;
export const levOk = (r) => {
  if (!canLever(r) || r.full || r.tradable === false || (r.liquidityUsd != null && r.liquidityUsd < 1000))
    return false;
  const [backing, loan] = kinds(r);
  // The same kind on both sides needs a yield to earn. Anything else is a bet on the collateral, with a dollar loan.
  return backing === loan ? r.colYield > 0 : backing !== 'USD' && loan === 'USD';
};
export const netAt = (r, L) => (r.colApy || 0) * L - r.apy * (L - 1);
const netOf = (r, L) => netAt(r, Math.min(L, maxLeverage(r.ltv)));

let lev = { key: null, L: 2, unit: 'ETH', loan: null, seq: 0, costKey: '', cost: null };

// WETH on a network, where one of the markets uses it.
export const wethOn = (chainId) => {
  tokenOn(chainId, '');
  return known.get(chainId + 'ETH');
};
// The token called `asset` on a network. ETH is the gas token itself where there is one.
let known = null,
  knownFrom = null;
export function tokenOn(chainId, asset) {
  if (asset === 'ETH' && ETH_GAS.has(chainId)) return { symbol: 'ETH', address: NATIVE, decimals: 18 };
  if (knownFrom !== data) {
    knownFrom = data;
    known = new Map();
    for (const r of [...data.loans, ...(data.lend || [])])
      for (const t of [r.asset, r.collateral]) {
        const key = t && r.chainId + assetOf(t.symbol);
        if (t && !isNativeToken(t) && !known.has(key)) known.set(key, t);
      }
  }
  return known.get(chainId + asset);
}
// What someone pays with in this market: the collateral itself, or something that is swapped into it first.
const payIn = (r, unit) => (plain(r) === unit ? r.collateral : tokenOn(r.chainId, unit));
const fitsUnit = (r, unit) =>
  plain(r) === unit || (kindOf(unit) === kindOf(r.collateral.symbol) && !!payIn(r, unit));
export const MIN_ROOM = 25_000;
const loanOf = (r) => (isPair(r) ? 'same' : 'USD');

// every: all of them, also the ones the deposit has to be swapped or bridged for.
const marketsFor = (unit, L, every) =>
  data.loans.filter((r) => levOk(r) && (every || fitsUnit(r, unit))).sort((a, b) => netOf(b, L) - netOf(a, L));
const every = () => lev.loan === 'all';
const goodMarket = (r) => !levPos(r) && !levBlocked(r);
const atMost = (r, L) => Math.min(L, maxLeverage(r.ltv));
// The deposit in dollars, before a market is chosen: what was typed, or what the page is about to fill in.
function sizeUsd() {
  if (lev.touched) return (+$('levDep').value || 0) * priceOf({ symbol: lev.unit });
  return (
    (noDust(levUnits().find((u) => u.value === lev.unit)?.held, lev.unit) || exampleOf(lev.unit)) *
    priceOf({ symbol: lev.unit })
  );
}
// What a deposit leaves after a year: the yield at this leverage, less every swap and network fee in and out.
const leaves = (r, usd, L) => {
  const l = atMost(r, L),
    pay = payIn(r, lev.unit),
    trades = l - 1 + (plain(r) === lev.unit ? 0 : 1);
  return after({
    chainId: r.chainId,
    token: pay,
    amount: usd / (priceOf(pay) || 1),
    usd,
    gain: usd * netAt(r, l),
    units: STEPS.loop(l),
    trade: trades * 2 * (isPair(r) ? 0.0006 : 0.0015),
  });
};
export const levMarket = () => levPick().pick;
function levPick(loan = lev.loan, key = lev.key) {
  // Any asset can pay for any market on its own network.
  const chosen = key && data.loans.find((r) => mkey(r) === key && levOk(r) && payIn(r, lev.unit));
  if (chosen) return { pick: chosen };
  const usd = sizeUsd(),
    all = marketsFor(lev.unit, lev.L, loan === 'all').filter((r) => payIn(r, lev.unit)),
    // Earning comes first. Going long is a choice someone makes.
    goal = loan || (all.some((r) => loanOf(r) === 'same') ? 'same' : 'USD'),
    fits = all.filter((r) => goodMarket(r) && (goal === 'all' || loanOf(r) === goal)),
    // A bet on ETH starts with ETH itself.
    own = goal === 'USD' ? fits.filter((r) => plain(r) === lev.unit) : [],
    free = own.length ? own : fits,
    // The loan should be a small part of what is left to borrow, whatever its size.
    wide = free.filter((r) => roomy(r.liquidityUsd, usd * (atMost(r, lev.L) - 1), MIN_ROOM));
  const list = wide.length ? wide : free,
    score = (r) => leaves(r, usd, lev.L).keeps,
    held = heldIn(list, (r) => payIn(r, lev.unit));
  if (!list.length) return { pick: all[0] };
  return choose(list, score, (r) => held?.[r.chainId] * priceOf(payIn(r, lev.unit)) >= usd * 0.99);
}
// The best net rate of one kind, for the choices on top.
export const bestNet = (rows) => rows.reduce((best, m) => (m.net > (best ?? -Infinity) ? m.net : best), null);
export const levPos = (r) => r && allLoans().find((e) => mkey(e.r) === mkey(r) && (e.col > 0n || e.debt > 0n));
// These lenders count every loan in an account together, and the leverage maths knows only one.
const levBlocked = (r) =>
  pooled(r.tx) &&
  allLoans().some(
    (p) =>
      p.debt > 0n && p.r.chainId === r.chainId && same(targetOf(p.r.tx), targetOf(r.tx)) && mkey(p.r) !== mkey(r),
  );
// The latest rates for an open position, with the limits that apply to it.
export const levRow = (e) => {
  const r = canLever(e.r) && data.loans.find((x) => mkey(x) === mkey(e.r));
  return r ? { ...r, ltv: e.r.ltv, lt: e.r.lt } : null;
};
const posState = (r, e) => ({
  col: e ? +ethers.formatUnits(e.col, r.collateral.decimals) : 0,
  debt: e ? +ethers.formatUnits(e.debt, r.asset.decimals) : 0,
});
// Money in dollars. The drop is how far the collateral can fall against the loan.
function statsOf(r, s) {
  const usd = priceOf(r.asset) || 1,
    P = priceIn(r),
    x = levStats({ ...s, P, lt: r.lt || r.ltv, colApy: r.colApy || 0, apy: r.apy });
  return {
    ...x,
    value: x.value * usd,
    equity: x.equity * usd,
    liqPrice: x.liqPrice * usd,
    drop: x.liqPrice ? Math.max(0, 1 - x.liqPrice / P) : null,
    pair: isPair(r),
  };
}
const estSwap = (r) => (dir, x) => {
  const kept = 1 - (isPair(r) ? 0.001 : LEV.SLIP_BPS / 1e4);
  return dir === 'buy' ? (x / priceIn(r)) * kept : x * priceIn(r) * kept;
};

// What a plan leads to. target: the debt to end with, in the loan token. Leverage sets it otherwise.
async function levPlan(r, cur, { deposit = 0, L, target, close }) {
  const start = { col: cur.col + deposit, debt: cur.debt },
    P = priceIn(r),
    goal = close ? 0 : (target ?? targetDebt(start.col, start.debt, P, L)),
    reducing = goal < cur.debt,
    est = estSwap(r);
  if (reducing && repayListed(r)) {
    const withdraw = (cur.debt - goal) / est('sell', 1);
    return { col: start.col - withdraw, debt: goal, legs: [{ withdraw }], reducing };
  }
  if (!(start.col > 0)) return { ...start, legs: [], reducing };
  const plan = await planLegs({ ...start, P, ltv: r.ltv, target: goal, close, dust: dustOf(r) }, est);
  return { ...plan, reducing };
}
const levMax = (r) => Math.floor(maxLeverage(r.ltv) * 20) / 20;
// What is left after closing: ETH and dollars come back plain, anything else as it is.
function comesBack(r) {
  const kind = kindOf(r.collateral.symbol);
  if (kind === 'ETH') return tokenOn(r.chainId, 'ETH') || r.collateral;
  if (kind === 'USD') return tokenOn(r.chainId, 'USDC') || r.asset;
  return r.collateral;
}
const sellsRest = (r) => assetOf(comesBack(r).symbol) !== plain(r);

// The long list names every asset once, at its best market. Choosing it opens the rest of its markets.
const onePerAsset = () => {
  const seen = new Set();
  return (m, i, all) => {
    const name = m.kind === 'pt' ? m.name + m.detail : m.name,
      other = !m.selected && all.some((x) => x.selected && x.name === m.name && x.kind === m.kind);
    if (seen.has(name) || (other && m.kind === 'lev')) return false;
    return seen.add(name);
  };
};
// Rows for the shared market list. PT loops and these stand in one list, best first.
// usd: the deposit. A market that cannot lend what this leverage needs is left out.
export function levRoutes(unit, L, usd, loan) {
  const seen = new Set();
  return marketsFor(unit, L, loan === 'all')
    .filter((r) => !loan || loan === 'all' || loanOf(r) === loan)
    .filter((r) => {
      if (mkey(r) === lev.key || levPos(r)) return true;
      if (r.liquidityUsd < Math.max(MIN_ROOM, usd * (Math.min(L, maxLeverage(r.ltv)) - 1))) return false;
      // One lender often takes the same bet with every dollar it has. The cheapest one stands for it.
      const bet = !isPair(r) && [plain(r), r.protocol, r.market, r.chainId].join();
      return !bet || (!seen.has(bet) && !!seen.add(bet));
    })
    .map((m) => ({
      kind: 'lev',
      key: mkey(m),
      yours: !!levPos(m),
      icon: plain(m),
      name: plain(m),
      detail: m.protocol + ', ' + m.chain,
      pays: m.colApy || 0,
      costs: m.apy,
      asset: m.asset.symbol,
      room: m.liquidityUsd,
      net: netOf(m, L),
    }));
}

// ---------- screen ----------
// One quote for everything that has to be bought, against what it is worth.
let costTimer = null;
function costQuote(r, spend) {
  const key = [mkey(r), spend.toPrecision(3)].join();
  if (lev.costKey === key) return;
  Object.assign(lev, { costKey: key, cost: null });
  clearTimeout(costTimer);
  if (!(spend > 0)) return;
  costTimer = setTimeout(async () => {
    try {
      const got = await kyberPrice(
        r.chainId,
        r.asset.address,
        r.collateral.address,
        units(spend, r.asset.decimals),
      );
      if (lev.costKey !== key || got == null) return;
      const out = +ethers.formatUnits(got, r.collateral.decimals);
      lev.cost = Math.max(0, (spend - out * priceIn(r)) * (priceOf(r.asset) || 1));
      renderLev();
    } catch {
      /* the estimate is optional; the real quotes are checked before signing */
    }
  }, 700);
}
// The top of the page only opens. Whatever is open already is changed in its own row.
export async function renderLev() {
  if (document.body.dataset.view !== 'lev' || !data.loans.length) return;
  readFunds(renderLev);
  readGas(renderLev);
  scanEverywhere();
  const seq = ++lev.seq,
    all = marketsFor(lev.unit, lev.L),
    { pick: r, top, better } = levPick();
  if (!r) return levStore.set({ kind: 'lev', unit: lev.unit, pending: false, routes: [], units: levUnits() });
  const cur = posState(r, levPos(r)),
    max = levMax(r),
    pay = payIn(r, lev.unit),
    swapped = plain(r) !== lev.unit;
  lev.L = Math.min(Math.max(lev.L, 1.1), max);
  const most = floorTo(spendable([r], () => pay, r.chainId));
  // What arrives from another network is a little less than what was asked for.
  if (lev.coming && most >= +$('levDep').value * 0.9) $('levDep').value = Math.min(most, +$('levDep').value);
  if (lev.coming && most > 0) lev.coming = false;
  // Nothing on this network, but some on another one: start from that.
  const away = Math.max(0, ...Object.values(heldIn(all, (x) => payIn(x, lev.unit) || pay) || {}));
  if (!lev.touched)
    $('levDep').value =
      noDust(most || floorTo(away || levUnits().find((u) => u.value === lev.unit)?.held), lev.unit) ||
      exampleOf(lev.unit);
  const typed = +$('levDep').value || 0,
    // Into the collateral, at today's price.
    deposit = swapped ? ((typed * priceOf(pay)) / priceOf(r.collateral)) * 0.999 : typed;
  let plan = null,
    error = '';
  try {
    plan = await levPlan(r, cur, { deposit, L: lev.L });
    if (plan.reducing) error = 'Your position here has more leverage than that. Lower it under Your positions.';
  } catch (x) {
    error = x.message;
  }
  if (levBlocked(r))
    error = `You owe ${r.protocol} on ${r.chain} another asset. Pay that back first, or pick another lender.`;
  if (seq !== lev.seq) return; // a newer render started while this one awaited
  const nx = plan || { col: cur.col + deposit, debt: cur.debt },
    ns = statsOf(r, nx),
    held = heldIn([r], () => pay),
    borrows = Math.max(0, nx.debt - cur.debt),
    usd = priceOf(r.asset) || 1,
    loan = loanOf(r);
  const loans = [...new Set(all.map(loanOf))],
    list = every() ? 'all' : loans.length > 1 ? loan : null;
  costQuote(r, borrows + (swapped ? (typed * priceOf(pay)) / usd : 0));
  const worth = typed * priceOf(pay),
    earns = levPick('same', null).pick,
    routes = levRoutes(lev.unit, lev.L, worth, list),
    pts = ptRoutes(null, lev.L, worth);
  levStore.set({
    kind: 'lev',
    units: levUnits(),
    unit: lev.unit,
    amount: typed,
    amountUsd: typed * priceOf(pay),
    adding: cur.col > 0,
    L: lev.L,
    min: 1.1,
    max,
    next: ns,
    borrows: borrows * usd,
    price: priceOf(r.collateral),
    asset: r.asset.symbol,
    collateral: plain(r),
    selected: r,
    picked: !!lev.key,
    // ETH can borrow ETH against its staked kind, or dollars.
    loan: list,
    loans,
    // What each choice pays at best, and what is left of this one once fees are paid.
    nets: {
      same: earns && loanOf(earns) === 'same' ? netAt(earns, atMost(earns, lev.L)) : null,
      all: bestNet([...levRoutes(lev.unit, lev.L, worth, 'all'), ...pts]),
    },
    bet: loan === 'USD',
    stays: !!top && top !== r,
    better: better && { name: plain(top), chain: top.chain, usd: better },
    value: ns.value,
    keeps: worth > 0 ? leaves(r, worth, lev.L) : null,
    held: held && Math.max(held[r.chainId] || 0, owned(lev.unit)),
    most,
    swaps: swapped,
    need: needOf({ chainId: r.chainId, token: pay, amount: typed }),
    chain: r.chain,
    cost: lev.cost,
    risky: levelOf(ns.used) === 'risky',
    error,
    disabled: terminalState.busy || !!error || !(typed > 0),
    busy: terminalState.busy,
    routes: [...routes, ...(every() ? pts : kindOf(lev.unit) === 'USD' ? ptRoutes(lev.unit, lev.L, worth) : [])]
      .map((m) => ({ ...m, selected: m.key === mkey(r) }))
      .sort((a, b) => b.net - a.net)
      .filter(every() ? onePerAsset() : () => true),
  });
}
// Multiply is one screen. Dollars open fixed yield (PT) or a loop of a dollar that earns. What you hold comes first.
export function levUnits() {
  const direct = assetOptions(data.loans.filter(levOk), (r) => r.collateral);
  const dollars = assetOptions(
    ptLive().flatMap((r) => payTokens(r).map((asset) => ({ chainId: r.chainId, asset }))),
    (r) => r.asset,
  );
  const out = new Map();
  for (const u of [...dollars, ...direct]) {
    const main = /^(USDC|USDT|ETH|WBTC|cbBTC)$/.test(u.value),
      own = !['USD', 'ETH', 'BTC'].includes(kindOf(u.value));
    // Staked and yield-bearing tokens are what gets multiplied. As a deposit they matter once someone holds them.
    if ((main || own || u.held > 0) && !out.has(u.value)) out.set(u.value, u);
  }
  return [...out.values()].sort((a, b) => b.usd - a.usd);
}
export const levActions = {
  unit(unit) {
    Object.assign(lev, { unit, key: null, loan: null, touched: false });
    renderLev();
  },
  loan(loan) {
    // The market on screen stays when the list only gets longer.
    const r = loan === 'all' && levMarket();
    Object.assign(lev, { loan, key: r ? mkey(r) : null });
    renderLev();
  },
  leverage(L) {
    lev.L = L;
    renderLev();
  },
  // `from`: what was on the PT side of the page when a row here was picked there.
  select(key, from) {
    if (from) {
      Object.assign(lev, { unit: from.unit, L: from.L, loan: from.loan || null, touched: true });
      $('levDep').value = from.amount;
    }
    lev.key = key;
    const r = key && data.loans.find((x) => mkey(x) === key);
    if (r && !fitsUnit(r, lev.unit)) {
      // On the same network the deposit is swapped on the way in. From anywhere else it has to become this asset first.
      const pay = payIn(r, lev.unit),
        held = pay && heldIn([r], () => pay);
      if (!pay || (held && !(held[r.chainId] > 0))) {
        const usd = (+$('levDep').value || 0) * priceOf({ symbol: lev.unit });
        Object.assign(lev, { unit: plain(r), touched: true });
        $('levDep').value = floorTo(usd / priceOf(r.collateral), 5) || '';
      }
    }
    renderLev();
  },
  go() {
    const shown = levStore.get(); // exactly the market on screen
    if (shown?.selected) runLev(shown.selected, 'open', { L: shown.L });
  },
  fund() {
    const { need, selected } = levStore.get();
    if (!need) return;
    // The page keeps this market while the money is on its way.
    Object.assign(lev, { key: mkey(selected), touched: true, coming: true });
    bring(need);
  },
  // Loans this page can change.
  mine: (e) => e.debt > 0n && !!levRow(e) && (isPair(e.r) || kindOf(e.r.collateral.symbol) !== 'USD'),
  nameOf: (r) => plain(r),
  // Selling collateral to pay a loan back, without a deposit.
  sellable: (e) => e.debt > 0n && !!levRow(e) && !levBlocked(e.r),
  stats: (e) => statsOf(levRow(e), posState(e.r, e)),
  async preview(e, { mode, L, target, keep }) {
    const r = levRow(e),
      cur = posState(r, e),
      now = statsOf(r, cur),
      base = {
        now,
        owed: cur.debt * (priceOf(r.asset) || 1),
        min: 1,
        max: Math.max(levMax(r), +now.lev.toFixed(2) || 1),
        price: priceOf(r.collateral),
        keeps: sellsRest(r) ? plain(r) : null,
      };
    try {
      const plan = await levPlan(r, cur, { L, target, close: mode === 'close' });
      const next = statsOf(r, mode === 'close' ? { col: 0, debt: 0 } : plan),
        back = comesBack(r);
      return {
        ...base,
        next,
        sells: cur.col - plan.col,
        risky: levelOf(next.used) === 'risky',
        still: mode !== 'close' && !plan.legs.length,
        returns:
          mode !== 'close'
            ? null
            : keep || !sellsRest(r)
              ? { amount: plan.col, symbol: plain(r) }
              : {
                  amount: (plan.col * priceOf(r.collateral)) / (priceOf(back) || 1),
                  symbol: assetOf(back.symbol),
                },
      };
    } catch (x) {
      return { ...base, next: base.now, error: x.message };
    }
  },
  change: (e, { mode, ...rest }) => runLev(levRow(e), mode, rest),
};
$('levDep').oninput = () => {
  lev.touched = true;
  renderLev();
};

// ---------- transactions ----------
// mode: 'open' (deposit + lever up) | 'adjust' (to L or to a debt, either way) | 'close' (sell what the loan needs, the rest comes back)
async function runLev(r, mode, { L = lev.L, target: wanted, keep = false } = {}) {
  if (!terminalState.account) return connect();
  const shown = levPos(r),
    P = priceIn(r),
    slip = slipOf(r),
    name = plain(r);
  // A closed position leaves the list right away. The next read confirms it.
  const settled = () => {
    if (mode !== 'close') return;
    terminalState.positions = terminalState.positions.filter((x) => x !== shown);
    dropFound('loans', shown);
  };
  let done = false;
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    if (!shown && mode !== 'open') throw new Error(`No ${r.protocol} position on ${r.chain} to change.`);
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      e = shown && (await freshLoan(shown, s.provider, me)),
      cd = r.collateral.decimals,
      dd = r.asset.decimals;
    if (levBlocked(r))
      throw new Error(
        `You also owe another asset in this ${r.protocol} market. Pay it back on Borrow first. Leverage maths assumes one loan.`,
      );
    const cur = posState(r, e),
      opening = mode === 'open',
      pay = opening ? payIn(r, lev.unit) : null,
      swapped = opening && plain(r) !== lev.unit,
      typed = opening ? ethers.parseUnits($('levDep').value || '0', pay.decimals) : 0n;
    let quoted = 0;
    // Trades run one after another through the same pools, so each next one gets a little more room.
    const ask = (from, to, amount, who = me) => {
      log('Pricing swap ' + ++quoted + '…');
      return kyberQuote(r.chainId, from.address, to.address, amount, who, Math.min(100, slip + 5 * (quoted - 1)));
    };
    let depQ = null,
      dep = typed;
    if (swapped) {
      const have = isNativeToken(pay)
        ? await s.provider.getBalance(me)
        : await new ethers.Contract(pay.address, ERC20, s).balanceOf(me);
      if (have < typed)
        throw new Error(`You have ${figure(have, { ...pay, symbol: lev.unit })}, not ${$('levDep').value}.`);
      depQ = await ask(pay, r.collateral, typed);
      dep = depQ.min;
    }
    const s0 = { col: cur.col + +ethers.formatUnits(dep, cd), debt: cur.debt };
    const target = mode === 'close' ? 0 : (wanted ?? targetDebt(s0.col, s0.debt, P, L));
    const reducing = target < cur.debt;
    let helper;
    const pair = assetOf(r.collateral.symbol),
      reduced =
        mode === 'close'
          ? `Closed the multiplied ${pair}`
          : `Paid back part of the ${assetOf(r.asset.symbol)} loan`;
    if (reducing) {
      validateMarket(r);
      await openBatch(r.chainId, s);
      if (repayListed(r)) {
        if (await repayAave(r, s, me, units(target, dd), mode === 'close')) {
          terminalState.busy = false;
          settled();
          acted(r.protocol, reduced, r);
          log(mode === 'close' ? 'Debt repaid and collateral withdrawn.' : 'Paid back.', 'ok');
          return true;
        }
      }
      if (!terminalState.batch.atomic && repayListed(r, true))
        helper = await prepareRepayment(r, s, me, target === 0, mode === 'close');
    }
    log(`Pricing swaps for ${r.protocol} on ${r.chain}…`);
    const quotes = [];
    const swap = async (dir, x) => {
      const buy = dir === 'buy',
        q = await ask(
          buy ? r.asset : r.collateral,
          buy ? r.collateral : r.asset,
          units(x, buy ? dd : cd),
          helper?.address || me,
        );
      quotes.push(q);
      return +ethers.formatUnits(q.min, buy ? cd : dd);
    };
    const plan = await planLegs(
      {
        ...s0,
        P,
        ltv: r.ltv,
        target,
        close: mode === 'close',
        dust: dustOf(r),
        slip: slip / 1e4,
      },
      swap,
    );
    const up = plan.legs[0]?.borrow != null,
      sum = (f) => quotes.reduce((a, q) => a + f(q), 0n),
      left = mode === 'close' ? e.col - (up ? 0n : sum((q) => q.amountIn)) : 0n,
      back = comesBack(r);
    // Sold last, after the trades that pay the loan back.
    const restQ =
      mode === 'close' && !helper && !keep && sellsRest(r) && left > 0n
        ? await ask(r.collateral, back, left)
        : null;
    const router = (depQ || quotes[0] || restQ)?.router;
    if ([depQ, restQ, ...quotes].some((q) => q && !same(q.router, router)))
      throw new Error('The price moved. Try again.');
    if (helper) {
      await runRepayment(r, s, e, helper, quotes, mode === 'close');
      settled();
      terminalState.busy = false;
      acted(r.protocol, reduced, r);
      log('Paid back.', 'ok');
      return true;
    }
    const to = lender(r, s, me, e);
    const swapTx = (q, label) => sendTx(label, s, { to: q.router, data: q.data, value: q.value });
    const what = opening
      ? `Open ${lx(L)}`
      : mode === 'close'
        ? 'Close'
        : wanted != null
          ? 'Repay'
          : `Leverage to ${lx(L)}`;
    log(`${what}: ${quoted} swap${quoted === 1 ? '' : 's'} priced.`);

    validateMarket(r);
    if (!reducing) await openBatch(r.chainId, s);
    const need = approvals(s);
    if (depQ) need.add(pay, router, typed);
    if (up) {
      need.add(
        r.asset,
        router,
        sum((q) => q.amountIn),
      );
      if (depQ || !dep) need.add(r.collateral, to.to, dep + sum((q) => q.min));
    } else {
      need.add(r.collateral, router, sum((q) => q.amountIn) + (restQ?.amountIn || 0n));
      need.add(
        r.asset,
        to.owe ?? to.to,
        sum((q) => q.min),
      );
      if (depQ) need.add(r.collateral, to.to, dep);
    }
    if (dep > 0n && !depQ) await ensureCollateral(s, r, dep, to.to, dep + (up ? sum((q) => q.min) : 0n));
    await need.send();
    if (depQ) await swapTx(depQ, `Swap ${lev.unit} → ${name}`);
    if (up) await to.prepare();
    if (dep > 0n) {
      await to.supply(dep, `Supply ${ethers.formatUnits(dep, cd)} ${name}`);
      await to.enable();
    }
    if (up)
      for (const q of quotes) {
        await to.borrow(q.amountIn);
        await swapTx(q, `Swap ${r.asset.symbol} → ${name}`);
        await to.supply(q.min, 'Supply ' + name);
      }
    else
      for (const [i, q] of quotes.entries()) {
        await to.withdraw(q.amountIn, 'Withdraw ' + name);
        await swapTx(q, `Swap ${name} → ${r.asset.symbol}`);
        await (plan.legs[i].repay === 'all' ? to.repayAll(q.min) : to.repay(q.min));
      }
    if (mode === 'close' && left > 0n) {
      await to.withdrawAll(left, 'Withdraw the rest');
      if (restQ) await swapTx(restQ, `Swap the rest to ${assetOf(back.symbol)}`);
      else await unwrap(s, r, left);
    }
    await flushBatch(what);
    settled();
    if (opening) Object.assign(lev, { key: null, touched: false });
    terminalState.busy = false;
    acted(
      r.protocol,
      opening
        ? `Multiplied ${pair} to ${lx(L)}`
        : mode === 'close' || wanted != null
          ? reduced
          : `Changed ${pair} to ${lx(L)}`,
      r,
    );
    log(`${what} done.`, 'ok');
    done = true;
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  } finally {
    render();
    renderPositions();
    await loadPositions();
  }
  return done;
}
