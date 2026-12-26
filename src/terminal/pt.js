import { acted } from './activity.js';
import { ethers } from 'ethers';
import { venueFetch, measure, userError } from './runtime.js';
import { validatePendle, validateMarket } from './safety.js';
import {
  data,
  morphoId,
  MORPHO,
  ERC20,
  FORK,
  log,
  lx,
  levelOf,
  same,
  render,
  renderPositions,
  switchChain,
  sendTx,
  approve,
  send,
  loadPositions,
} from './app.js';
import { after, choose, readGas, roomy, STEPS } from './costs.js';
import { bestNet, levActions, levRoutes, levUnits, MIN_ROOM } from './leverage.js';
import { maxLeverage, levStats, planLegs, targetDebt } from './lev.js';
import { terminalState } from './state.js';
import { walletProvider, connect, signer } from './wallet.js';
import { $ } from './shared.js';
import { batched } from './multicall.js';
import { shortDate } from './format.js';
import { ptStore } from './stores.js';
import { heldBy, readFunds } from './funds.js';
import { bring, needOf, owned } from './need.js';
import { dropFound, elsewhere, scanEverywhere } from './home.js';
import { assetOf, assetOptions, exampleOf, figure, floorTo, heldIn, noDust, spendable } from './assets.js';
import { fmtAmt, PREVIEW_FROM } from './swap.js';
import { openBatch, flushBatch } from './transactions.js';
import { runningPrices } from './ptPrices.js';
import { verifyPendle } from './hold.js';

// PT Loop: leveraged fixed yield. Buy a Pendle PT (redeems 1:1 for its underlying at maturity), supply it as Morpho
// collateral, borrow the stablecoin, buy more PT; repeat. Uses lev.js's planner (every step stays under 90% of LLTV),
// Pendle's hosted convert API for every PT trade (buy, sell, and 1:1 redeem after maturity), and the EIP-5792 batch.
// Lifecycle: open · adjust · close (sell, or unlever and keep PT) · roll into a later maturity · redeem PT held in the wallet.
const PENDLE_SDK = 'https://api-v2.pendle.finance/core/v2/sdk';
const PT_EST_COST = 0.003; // preview-only estimate of Pendle fee + impact per trade; real quotes replace it on submit
let ptS = {
  key: null,
  L: 3,
  slip: 0.005,
  want: 'USDC',
  seq: 0,
  positions: [],
  cost: null,
  costKey: '',
};

// ---------- Pendle ----------
// Pendle allows ~200 compute units / min per IP (a convert costs ~7): back off on 429, like the Kyber client.
async function pendleQuote(market, tokenIn, tokenOut, amountIn, me, slip) {
  const started = performance.now();
  const chainId = market.chainId;
  const url =
    `${PENDLE_SDK}/${chainId}/convert?` +
    new URLSearchParams({
      receiver: me,
      slippage: slip,
      enableAggregator: true,
      tokensIn: tokenIn,
      amountsIn: String(amountIn),
      tokensOut: tokenOut,
    });
  let j;
  for (let i = 0; ; i++) {
    const r = await venueFetch(url).catch(() => null);
    if (r && r.status !== 429) {
      j = await r.json();
      if (r.ok) break;
      throw new Error('Pendle: ' + (j.message || r.status));
    }
    if (i === 4) throw new Error('Pendle is busy. Wait a minute and try again.');
    await new Promise((x) => setTimeout(x, [1500, 3000, 6000, 10000][i]));
  }
  const rt = j.routes?.[0];
  if (!rt?.tx) throw new Error('Pendle found no route for this trade.');
  const out = BigInt(rt.outputs[0].amount);
  const minimum = (out * BigInt(1e4 - Math.round(slip * 1e4) - 1)) / 10000n;
  validatePendle(j, market, tokenIn, tokenOut, amountIn, me, minimum);
  measure('vess.pt-quote', started);
  return {
    router: rt.tx.to,
    data: rt.tx.data,
    value: BigInt(rt.tx.value || 0),
    amountIn: BigInt(amountIn),
    out,
    action: j.action,
    min: minimum,
    approvals: j.requiredApprovals || [],
    impact: rt.data?.priceImpact ?? 0,
    feeUsd: rt.data?.fee?.usd ?? 0,
  };
}

// ---------- markets & positions ----------
// loopable: not matured, Pendle can trade its loan token ⇄ PT, and there's something to borrow and to swap against
const ptLive = () =>
  (data.pt || []).filter(
    (r) => !r.expired && r.routable !== false && (r.liquidityUsd ?? 0) >= 10000 && r.pendleLiquidityUsd >= 50000,
  );
const ptKey = (r) => `${r.chainId}:${morphoId(r.tx.marketParams)}`.toLowerCase();
const ptDays = (r) => Math.max(0, (Date.parse(r.expiry) - Date.now()) / 864e5);
const ptNetAt = (r, L) => r.fixedApy * L - r.apy * (L - 1);
const ptDate = (r) => shortDate(r.expiry);
// Pendle puts the date in the symbol. The screen already shows it next to the name.
export const ptName = (r) => r.collateral.symbol.replace(/-\d{1,2}[A-Z]{3}\d{2,4}$/, '');
const ptPositions = () => [...ptS.positions, ...elsewhere('pt')];
const ptPos = (r) => r && ptPositions().find((e) => ptKey(e.r) === ptKey(r));
const ptByKey = (k) => (data.pt || []).find((r) => ptKey(r) === k);
const ptNet = (r) => ptNetAt(r, Math.min(ptS.L, maxLeverage(r.ltv)));
// The deposit does not have to be the loan token. Pendle takes other dollars for the first PT.
const payTokens = (r) => [r.asset, ...(r.inputs || []).filter((t) => !same(t.address, r.asset.address))];
const payWith = (r) => payTokens(r).find((t) => assetOf(t.symbol) === ptS.want);
const ptWanted = (r) => !!payWith(r);
// What is left after closing comes back in a plain dollar.
const plainDollar = (r) =>
  /^(USDC|USDT)$/.test(assetOf(r.asset.symbol))
    ? r.asset
    : payTokens(r).find((t) => t.symbol === 'USDC') || r.asset;
// What a deposit leaves by the date: the fixed yield at this leverage, less trades and network fees.
const ptLeaves = (r, usd, L) => {
  const l = Math.min(L, maxLeverage(r.ltv)),
    pay = payWith(r) || r.asset;
  return after({
    chainId: r.chainId,
    token: pay,
    amount: usd,
    usd,
    gain: usd * ptNetAt(r, l) * Math.min(1, ptDays(r) / 365),
    units: 2 * STEPS.loop(l),
    trade: l * PT_EST_COST,
  });
};
// Suggest what leaves the most for a year of it. Fees weigh more on a date that is close, and the loan and the trades
// should be a small part of their markets.
function ptMarket() {
  const chosen = ptByKey(ptS.key);
  if (chosen) return { pick: chosen };
  if (!ptLive().some(ptWanted)) ptS.want = assetOf(ptLive()[0]?.asset.symbol || ptS.want);
  const usd = ptS.touched
      ? +$('ptDep').value || 0
      : noDust(levUnits().find((u) => u.value === ptS.want)?.held, ptS.want) || exampleOf(ptS.want),
    live = ptLive().filter((r) => ptWanted(r) && !ptPos(r) && ptDays(r) >= 7),
    times = (r) => Math.min(ptS.L, maxLeverage(r.ltv)),
    wide = live.filter(
      (r) =>
        roomy(r.liquidityUsd, usd * (times(r) - 1), MIN_ROOM) &&
        roomy(r.pendleLiquidityUsd, usd * times(r), 250_000),
    ),
    yearly = (r) => ptLeaves(r, usd, ptS.L).keeps / Math.min(1, ptDays(r) / 365);
  const list = wide.length ? wide : live,
    held = heldIn(list, payWith);
  if (!list.length) return { pick: ptLive().filter(ptWanted)[0] || ptLive()[0] };
  return choose(list, yearly, (r) => held?.[r.chainId] >= usd * 0.99);
}
const ptState = (r, e) => ({
  col: e ? +ethers.formatUnits(e.col, r.collateral.decimals) : 0,
  debt: e ? +ethers.formatUnits(e.debt, r.asset.decimals) : 0,
});
const ptStats = (r, s) =>
  levStats({ ...s, P: r.oraclePx, lt: r.ltv, colApy: r.expired ? 0 : r.fixedApy, apy: r.apy });
const ptEst = (r) => (d, x) =>
  d === 'buy' ? (x / r.oraclePx) * (1 - PT_EST_COST) : x * r.oraclePx * (1 - PT_EST_COST);

// PT loop positions (incl. matured markets) and PT sitting in the wallet, on one chain; p = any provider for it
async function scanPT(provider, chainId, me) {
  const p = batched(provider);
  const rows = (data.pt || []).filter((r) => r.chainId === chainId),
    pos = [];
  const positionsRead = Promise.all(
    rows.map(async (r) => {
      const m = new ethers.Contract(r.tx.morpho, MORPHO, p),
        id = morphoId(r.tx.marketParams),
        x = await m.position(id, me);
      if (x.borrowShares === 0n && x.collateral === 0n) return;
      const mk = await m.market(id);
      pos.push({
        r,
        col: x.collateral,
        shares: x.borrowShares,
        debt:
          (x.borrowShares * (mk.totalBorrowAssets + 1n) + mk.totalBorrowShares + 10n ** 6n - 1n) /
          (mk.totalBorrowShares + 10n ** 6n),
      });
    }),
  );
  await positionsRead;
  return { pos };
}
async function loadPT(provider, network) {
  const revision = terminalState.walletRevision,
    owner = terminalState.account;
  if (!terminalState.account) {
    ptS.positions = [];
    return renderPT();
  }
  try {
    const p = provider || new ethers.BrowserProvider(walletProvider()),
      chainId = network ?? ((n) => (n === FORK ? 1 : n))(Number((await p.getNetwork()).chainId));
    const { pos } = await scanPT(p, chainId, owner);
    if (revision !== terminalState.walletRevision) return;
    ptS.positions = pos;
  } catch (e) {
    log('Could not load your positions: ' + userError(e), 'bad');
  }
  renderPT();
}

// ---------- preview ----------
// open: deposit buys PT first (no borrow), then the planner loops. close/roll: unwind to zero debt.
async function ptPlan(r, mode, swap, s0, L) {
  if (mode === 'close' || mode === 'roll')
    return planLegs({ ...s0, P: r.oraclePx, ltv: r.ltv, target: 0, close: true }, swap);
  return planLegs({ ...s0, P: r.oraclePx, ltv: r.ltv, target: targetDebt(s0.col, s0.debt, r.oraclePx, L) }, swap);
}
// Start from the biggest holding that can be multiplied. Only once, and never over a choice the person made.
function startFromWallet() {
  const mine = levUnits().find((u) => u.usd > 0);
  if (ptS.chosen || !mine || !ptLive().length) return;
  ptS.chosen = true;
  if (ptActions.takes(mine.value)) return void (ptS.want = mine.value);
  levActions.unit(mine.value);
  if (location.hash === '#pt') location.replace('#leverage');
}
// Rows for the shared market list.
export const ptRoutes = (unit, L, usd) =>
  ptLive()
    .filter((r) => !unit || payTokens(r).some((t) => assetOf(t.symbol) === unit))
    .filter(
      (r) =>
        ptKey(r) === ptS.key ||
        ptPos(r) ||
        r.liquidityUsd >= Math.max(MIN_ROOM, usd * (Math.min(L, maxLeverage(r.ltv)) - 1)),
    )
    .map((m) => ({
      kind: 'pt',
      key: ptKey(m),
      units: payTokens(m).map((t) => assetOf(t.symbol)),
      yours: !!ptPos(m),
      icon: ptName(m),
      name: ptName(m),
      detail: m.chain + ', to ' + ptDate(m),
      pays: m.fixedApy,
      costs: m.apy,
      asset: m.asset.symbol,
      room: m.liquidityUsd,
      net: ptNetAt(m, Math.min(L, maxLeverage(m.ltv))),
    }));
const ptMax = (r) => Math.floor(maxLeverage(r.ltv) * 20) / 20;
async function renderPT() {
  if (document.body.dataset.view !== 'pt' || !data.pt) return;
  readFunds(renderPT);
  readGas(renderPT);
  scanEverywhere();
  startFromWallet();
  const seq = ++ptS.seq,
    live = ptLive(),
    { pick: r, top, better } = ptMarket();
  if (!r)
    return ptStore.set({
      kind: 'pt',
      pending: !!data.pending?.includes('pt'),
      failed: !!data.errors?.['Pendle PT'],
      routes: [],
      units: levUnits(),
      positions: ptPositions(),
    });
  const cur = ptState(r, ptPos(r)),
    pay = payWith(r) || r.asset,
    max = ptMax(r);
  ptS.L = Math.min(Math.max(ptS.L, 1.1), max);

  // preview with estimated Pendle prices (same planner as the real thing)
  const most = floorTo(spendable([r], () => pay, r.chainId));
  if (ptS.coming && most >= +$('ptDep').value * 0.9) $('ptDep').value = Math.min(most, +$('ptDep').value);
  if (ptS.coming && most > 0) ptS.coming = false;
  const away = Math.max(0, ...Object.values(heldIn(ptLive().filter(ptWanted), payWith) || {}));
  const all = owned(assetOf(pay.symbol));
  if (!ptS.touched)
    $('ptDep').value =
      noDust(most || floorTo(away) || floorTo(all * 0.97), assetOf(pay.symbol)) || exampleOf(assetOf(pay.symbol));
  const typed = +$('ptDep').value || 0,
    est = ptEst(r),
    s0 = { col: cur.col + (typed ? est('buy', typed) : 0), debt: cur.debt };
  let plan = null,
    error = '';
  try {
    if (s0.col > 0) plan = await ptPlan(r, 'open', est, s0, ptS.L);
    if (plan?.debt < cur.debt - 0.01)
      error = 'Your position here has more leverage than that. Lower it under Your positions.';
  } catch (x) {
    error = x.message;
  }
  if (seq !== ptS.seq) return;
  const nx = plan || s0,
    ns = ptStats(r, nx),
    buys = typed + (plan?.legs || []).reduce((a, l) => a + (l.borrow || 0), 0),
    held = heldBy([[r.chainId, pay]]);
  const routes = [...ptRoutes(assetOf(pay.symbol), ptS.L, typed), ...levRoutes(assetOf(pay.symbol), ptS.L, typed)]
    .map((m) => ({ ...m, selected: m.key === ptKey(r) }))
    .sort((a, b) => b.net - a.net);
  ptStore.set({
    kind: 'pt',
    units: levUnits(),
    unit: assetOf(pay.symbol),
    amount: typed,
    amountUsd: typed,
    adding: cur.col > 0,
    L: ptS.L,
    min: 1.1,
    max,
    next: ns,
    borrows: Math.max(0, nx.debt - cur.debt),
    asset: r.asset.symbol,
    selected: r,
    picked: !!ptS.key,
    held: held && Math.max(held[r.chainId] || 0, all),
    most,
    need: needOf({ chainId: r.chainId, token: pay, amount: typed }),
    loans: [],
    nets: {
      same: bestNet(routes),
      all: bestNet([...ptRoutes(null, ptS.L, typed), ...levRoutes(assetOf(pay.symbol), ptS.L, typed, 'all')]),
    },
    stays: !!top && top !== r,
    better: better && { name: ptName(top), chain: top.chain, usd: better },
    keeps: typed > 0 ? ptLeaves(r, typed, ptS.L) : null,
    chain: r.chain,
    until: ptDate(r),
    days: ptDays(r),
    breakeven: ns.lev > 1 && isFinite(ns.lev) ? (r.fixedApy * ns.lev) / (ns.lev - 1) : null,
    drop: ns.liqPrice ? 1 - ns.liqPrice / r.oraclePx : null,
    risky: levelOf(ns.used) === 'risky',
    cost: buys && ptS.costKey === r.market + buys.toFixed(0) ? ptS.cost : null,
    slip: ptS.slip,
    error,
    disabled: terminalState.busy || !!error || !(typed > 0),
    busy: terminalState.busy,
    positions: ptPositions(),
    routes,
  });
  if (typed) ptCostQuote(r, buys);
}
// Later dates on the same loan token, for rolling over.
const ptLater = (r) =>
  ptLive().filter(
    (x) =>
      x.chainId === r.chainId &&
      same(x.asset.address, r.asset.address) &&
      ptKey(x) !== ptKey(r) &&
      Date.parse(x.expiry) > Date.parse(r.expiry) - 864e5,
  );
async function ptPreview(e, { mode, L, keep }) {
  const { r } = e,
    cur = ptState(r, e),
    now = ptStats(r, cur),
    unwind = mode !== 'adjust',
    est = ptEst(r);
  const base = {
    now,
    owed: cur.debt,
    min: 1,
    max: ptMax(r),
    price: r.oraclePx,
    until: ptDate(r),
    later: ptLater(r).map((x) => ({
      key: ptKey(x),
      name: ptName(x),
      until: ptDate(x),
      net: ptNetAt(x, Math.min(L, maxLeverage(x.ltv))),
    })),
  };
  try {
    const plan = await ptPlan(r, mode, est, cur, L);
    const next = ptStats(r, unwind ? { col: 0, debt: 0 } : plan);
    return {
      ...base,
      next,
      risky: levelOf(next.used) === 'risky',
      still: !unwind && !plan.legs.length,
      returns: !unwind
        ? null
        : keep && mode === 'close'
          ? { amount: plan.col, symbol: r.collateral.symbol }
          : { amount: est('sell', plan.col), symbol: plainDollar(r).symbol },
    };
  } catch (x) {
    return { ...base, next: now, error: x.message };
  }
}

// entry cost: one Pendle quote for the whole buy volume vs the oracle value of what it buys (debounced)
let ptCostT = null;
function ptCostQuote(r, vol) {
  const k = r.market + vol.toFixed(0);
  if (ptS.costKey === k || ptS.costTried === k) return;
  clearTimeout(ptCostT);
  ptCostT = setTimeout(async () => {
    ptS.costTried = k;
    try {
      const q = await pendleQuote(
        r,
        r.asset.address,
        r.collateral.address,
        ethers.parseUnits(vol.toFixed(r.asset.decimals), r.asset.decimals),
        terminalState.account || PREVIEW_FROM,
        ptS.slip,
      );
      const imp = Math.max(0, -q.impact);
      ptS.cost = vol * imp + q.feeUsd;
      ptS.costKey = k;
      renderPT();
    } catch {
      /* the estimate is optional; the real quotes are checked before signing */
    }
  }, 600);
}

// ---------- execution ----------
async function runPT(r, mode, { L = ptS.L, keep: keepPT = false, rollTo } = {}) {
  terminalState.busy = true;
  renderPT();
  render();
  renderPositions();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      cd = r.collateral.decimals,
      dd = r.asset.decimals,
      slip = ptS.slip;
    const e = (await scanPT(s.provider, r.chainId, me)).pos.find((x) => ptKey(x.r) === ptKey(r)),
      cur = ptState(r, e);
    if (!e && mode !== 'open') throw new Error(`You have nothing open here to change.`);
    const units = (x, d) => ethers.parseUnits(Math.max(0, x).toFixed(d), d);
    const m = new ethers.Contract(r.tx.morpho, MORPHO, s),
      mp = r.tx.marketParams,
      loanTok = new ethers.Contract(r.asset.address, ERC20, s);
    const legQuotes = [],
      price = runningPrices({ ask: pendleQuote, keyOf: ptKey, me, slip }),
      quote = (mk, dir, x) => price(mk, dir, units(x, dir === 'buy' ? mk.asset.decimals : mk.collateral.decimals));
    const swapFor = (mk, bucket) => async (dir, x) => {
      log('Pricing PT swap ' + (bucket.length + 1) + '…');
      const q = await quote(mk, dir, x);
      bucket.push(q);
      return +ethers.formatUnits(q.min, dir === 'buy' ? mk.collateral.decimals : mk.asset.decimals);
    };
    log(`Asking Pendle for a price…`);

    // 1) plan the unwind / lever change on this market with real Pendle quotes
    let s0 = { ...cur },
      depQ = null;
    if (mode === 'open') {
      const pay = payWith(r) || r.asset,
        dep = ethers.parseUnits($('ptDep').value || '0', pay.decimals),
        have = await new ethers.Contract(pay.address, ERC20, s).balanceOf(me);
      if (have < dep)
        throw new Error(
          `You have ${figure(have, { ...pay, symbol: assetOf(pay.symbol) })}, not ${$('ptDep').value}.`,
        );
      depQ = same(pay.address, r.asset.address)
        ? await quote(r, 'buy', +ethers.formatUnits(dep, dd))
        : await pendleQuote(r, pay.address, r.collateral.address, dep, me, slip);
      s0.col += +ethers.formatUnits(depQ.min, cd);
    }
    const plan = await ptPlan(r, mode, swapFor(r, legQuotes), s0, L),
      up = plan.legs[0]?.borrow != null;
    const unwind = mode === 'close' || mode === 'roll',
      keep = mode === 'close' && keepPT;
    const left = unwind ? e.col - legQuotes.reduce((a, q) => a + q.amountIn, 0n) : 0n;
    const out = mode === 'roll' ? r.asset : plainDollar(r);
    let sellQ = null;
    if (unwind && !keep && left > 0n)
      sellQ = same(out.address, r.asset.address)
        ? await price(r, 'sell', left)
        : // Sold last, after the trades that pay back the loan, so it gets a little more room.
          await pendleQuote(r, r.collateral.address, out.address, left, me, slip + 0.003);

    // 2) roll: open the new maturity with what the unwind frees up (sale proceeds − debt, with interest headroom)
    let T = null,
      rollDep = null,
      rollQ = null,
      rollPlan = null;
    const rollQuotes = [];
    if (mode === 'roll') {
      T = ptByKey(rollTo);
      if (!T) throw new Error('Choose a new date.');
      validateMarket(T);
      if (T.chainId !== r.chainId || !same(T.asset.address, r.asset.address))
        throw Error('Choose a date on the same network and asset.');
      const freed = legQuotes.reduce((a, q) => a + q.min, 0n) + (sellQ?.min || 0n) - (e.debt + e.debt / 300n + 1n);
      if (freed <= 0n) throw new Error('Nothing is left after paying back the loan.');
      rollDep = freed;
      rollQ = await quote(T, 'buy', +ethers.formatUnits(freed, T.asset.decimals));
      rollPlan = await planLegs(
        {
          col: +ethers.formatUnits(rollQ.min, T.collateral.decimals),
          debt: 0,
          P: T.oraclePx,
          ltv: T.ltv,
          target: targetDebt(
            +ethers.formatUnits(rollQ.min, T.collateral.decimals),
            0,
            T.oraclePx,
            Math.min(L, maxLeverage(T.ltv)),
          ),
        },
        swapFor(T, rollQuotes),
      );
    }
    const all = [depQ, ...legQuotes, sellQ, rollQ, ...rollQuotes].filter(Boolean),
      router = all[0]?.router;
    if (all.some((q) => !same(q.router, router))) throw new Error('The price moved. Try again.');
    log(
      `${mode === 'open' ? 'Open' : mode === 'roll' ? 'Roll' : mode === 'close' ? 'Close' : 'Adjust'}: ${all.length} Pendle trade${all.length === 1 ? '' : 's'} priced.`,
    );

    // 3) approvals, summed per token: what Pendle says it pulls, PT into Morpho, stablecoin into Morpho for repays
    const need = new Map(),
      add = (tok, spender, amt, sym) => {
        const k = tok.toLowerCase() + spender.toLowerCase(),
          o = need.get(k);
        need.set(k, { tok, spender, amt: (o?.amt || 0n) + amt, sym });
      };
    for (const q of all)
      for (const a of q.approvals) add(a.token, q.router, BigInt(a.amount), a.token.slice(0, 8));
    if (depQ) add(r.collateral.address, r.tx.morpho, depQ.min, r.collateral.symbol);
    if (up) for (const q of legQuotes) add(r.collateral.address, r.tx.morpho, q.min, r.collateral.symbol);
    else if (plan.legs.length) for (const q of legQuotes) add(r.asset.address, r.tx.morpho, q.min, r.asset.symbol);
    if (rollQ) {
      add(T.collateral.address, T.tx.morpho, rollQ.min, T.collateral.symbol);
      for (const q of rollQuotes) add(T.collateral.address, T.tx.morpho, q.min, T.collateral.symbol);
    }
    const pendleTx = (q, label) => sendTx(label, s, { to: q.router, data: q.data, value: q.value });

    validateMarket(r);
    await verifyPendle(s.provider, { chainId: r.chainId, market: r.pendleMarket, pt: r.collateral.address });
    if (T)
      await verifyPendle(s.provider, { chainId: T.chainId, market: T.pendleMarket, pt: T.collateral.address });
    await openBatch(r.chainId, s);
    for (const a of need.values()) await approve(new ethers.Contract(a.tok, ERC20, s), a.spender, a.amt, a.sym);
    if (depQ) {
      await pendleTx(depQ, `Buy ${r.collateral.symbol}`);
      await send('Supply PT', m, 'supplyCollateral', [mp, depQ.min, me, '0x']);
    }
    if (up)
      for (const q of legQuotes) {
        await send(`Borrow ${r.asset.symbol}`, m, 'borrow', [mp, q.amountIn, 0, me, me]);
        await pendleTx(q, `Buy ${r.collateral.symbol}`);
        await send('Supply PT', m, 'supplyCollateral', [mp, q.min, me, '0x']);
      }
    else if (plan.legs.length) {
      // repay by shares so the final leg repays exactly what's left (see runLev)
      const mk = await m.market(morphoId(mp));
      let sharesLeft = e.shares;
      const sharesFor = (a) =>
        (((a * 999n) / 1000n) * (mk.totalBorrowShares + 10n ** 6n)) / (mk.totalBorrowAssets + 1n);
      for (const [i, q] of legQuotes.entries()) {
        await send('Withdraw PT', m, 'withdrawCollateral', [mp, q.amountIn, me, me]);
        await pendleTx(q, `${r.expired ? 'Redeem' : 'Sell'} ${r.collateral.symbol}`);
        const all_ = plan.legs[i].repay === 'all',
          sh = all_ ? sharesLeft : sharesFor(q.min);
        sharesLeft -= sh;
        await send(all_ ? 'Repay all' : `Repay ${r.asset.symbol}`, m, 'repay', [mp, 0n, sh, me, '0x']);
      }
    }
    if (unwind && left > 0n) {
      await send(keep ? 'Withdraw PT to wallet' : 'Withdraw the rest', m, 'withdrawCollateral', [
        mp,
        left,
        me,
        me,
      ]);
      if (sellQ) await pendleTx(sellQ, `${r.expired ? 'Redeem' : 'Sell'} the rest`);
    }
    if (rollQ) {
      const tm = new ethers.Contract(T.tx.morpho, MORPHO, s),
        tp = T.tx.marketParams;
      await pendleTx(rollQ, `Buy ${T.collateral.symbol}`);
      await send('Supply PT', tm, 'supplyCollateral', [tp, rollQ.min, me, '0x']);
      for (const q of rollQuotes) {
        await send(`Borrow ${T.asset.symbol}`, tm, 'borrow', [tp, q.amountIn, 0, me, me]);
        await pendleTx(q, `Buy ${T.collateral.symbol}`);
        await send('Supply PT', tm, 'supplyCollateral', [tp, q.min, me, '0x']);
      }
    }
    const what =
      mode === 'open'
        ? `Open ${lx(L)} on ${r.market}`
        : mode === 'roll'
          ? `Roll ${r.market} → ${T.market}`
          : mode === 'close'
            ? `Close ${r.market}`
            : `Adjust ${r.market} to ${lx(L)}`;
    await flushBatch(what);
    // The page suggests something new next. What is open now has its own row.
    if (mode === 'open') Object.assign(ptS, { key: null, touched: false });
    if (unwind) {
      ptS.positions = ptS.positions.filter((x) => ptKey(x.r) !== ptKey(r));
      for (const x of elsewhere('pt')) if (ptKey(x.r) === ptKey(r)) dropFound('pt', x);
    }
    terminalState.busy = false;
    acted(
      r.protocol,
      mode === 'open'
        ? `Multiplied ${r.market} to ${lx(L)}`
        : mode === 'roll'
          ? `Moved ${r.market} to ${T.market}`
          : mode === 'close'
            ? `Closed the multiplied ${r.market}`
            : `Changed ${r.market} to ${lx(L)}`,
      r,
    );
    log(`${what} done.`, 'ok');
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  }
  terminalState.busy = false;
  render();
  renderPositions();
  await loadPositions();
}

// ---------- wiring ----------
$('ptDep').oninput = () => {
  ptS.touched = true;
  renderPT();
};
export const ptActions = {
  takes: (unit) => ptLive().some((r) => payTokens(r).some((t) => assetOf(t.symbol) === unit)),
  unit(symbol) {
    Object.assign(ptS, { want: symbol, key: null, chosen: true, touched: false });
    renderPT();
  },
  leverage(L) {
    ptS.L = L;
    renderPT();
  },
  // `from`: what was on the other side of the page when a PT was picked there.
  select(key, from) {
    if (from) {
      Object.assign(ptS, { want: from.unit, L: from.L, chosen: true, touched: true });
      $('ptDep').value = from.amount;
    }
    ptS.key = key;
    ptS.costKey = '';
    renderPT();
  },
  slippage(value) {
    ptS.slip = value;
    ptS.costKey = ptS.costTried = '';
    renderPT();
  },
  go() {
    const shown = ptStore.get(); // exactly the market and action on screen
    if (!terminalState.account) return connect();
    if (shown?.selected) runPT(shown.selected, 'open');
  },
  stats: (e) => ptStats(e.r, ptState(e.r, e)),
  preview: ptPreview,
  change: (e, { mode, ...rest }) => runPT(e.r, mode, rest),
  positions: ptPositions,
  fund() {
    const { need, selected } = ptStore.get();
    if (!need) return;
    Object.assign(ptS, { key: ptKey(selected), touched: true, coming: true });
    bring(need);
  },
};

export { payTokens, pendleQuote, ptLive, loadPT, renderPT, scanPT, ptState, ptStats, ptS, ptKey };
