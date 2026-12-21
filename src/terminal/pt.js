import { setPicker } from './picker.js';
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
  pct,
  lx,
  levelOf,
  esc,
  gauge,
  money,
  fmtUsd,
  same,
  render,
  switchChain,
  sendTx,
  approve,
  send,
  loadPositions,
} from './app.js';
import { maxLeverage, levStats, planLegs, targetDebt } from './lev.js';
import { terminalState } from './state.js';
import { walletProvider, connect, signer } from './wallet.js';
import { $ } from './shared.js';
import { fmtAmt, PREVIEW_FROM } from './swap.js';
import { openBatch, flushBatch } from './transactions.js';

// PT Loop: leveraged fixed yield. Buy a Pendle PT (redeems 1:1 for its underlying at maturity), supply it as Morpho
// collateral, borrow the stablecoin, buy more PT; repeat. Uses lev.js's planner (every step stays under 90% of LLTV),
// Pendle's hosted convert API for every PT trade (buy, sell, and 1:1 redeem after maturity), and the EIP-5792 batch.
// Lifecycle: open · adjust · close (sell, or unlever and keep PT) · roll into a later maturity · redeem PT held in the wallet.
const PENDLE_SDK = 'https://api-v2.pendle.finance/core/v2/sdk';
const PT_EST_COST = 0.003; // preview-only estimate of Pendle fee + impact per trade; real quotes replace it on submit
let ptS = {
  key: null,
  L: 3,
  tab: 'adjust',
  slip: 0.005,
  seq: 0,
  positions: [],
  wallet: [],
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
    if (i === 4) throw new Error('Pendle is rate-limiting. Wait a minute and try again.');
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
const ptDate = (r) =>
  new Date(r.expiry).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const matTag = (r) =>
  r.expired
    ? '<span class="mat done">MATURED</span>'
    : ptDays(r) < 14
      ? `<span class="mat soon">${Math.ceil(ptDays(r))}d left</span>`
      : `<span class="mat">${Math.round(ptDays(r))}d</span>`;
const ptPos = (r) => r && ptS.positions.find((e) => ptKey(e.r) === ptKey(r));
const ptByKey = (k) => (data.pt || []).find((r) => ptKey(r) === k);
function ptMarket() {
  const live = ptLive()
    .filter((r) => ptDays(r) >= 7 && (r.liquidityUsd ?? 0) >= 50000)
    .sort((a, b) => ptNetAt(b, Math.min(3, maxLeverage(b.ltv))) - ptNetAt(a, Math.min(3, maxLeverage(a.ltv))));
  return ptByKey(ptS.key) || ptS.positions[0]?.r || live[0] || ptLive()[0];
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
async function scanPT(p, chainId, me) {
  const rows = (data.pt || []).filter((r) => r.chainId === chainId),
    pos = [],
    seen = new Map();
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
  for (const r of rows)
    if (!seen.has(r.collateral.address.toLowerCase())) seen.set(r.collateral.address.toLowerCase(), r);
  const [, balances] = await Promise.all([
    positionsRead,
    Promise.all(
      [...seen.values()].map(async (r) => ({
        r,
        bal: await new ethers.Contract(r.collateral.address, ERC20, p).balanceOf(me),
      })),
    ),
  ]);
  const wallet = balances.filter((w) => w.bal > 0n);
  return { pos, wallet };
}
async function loadPT(provider, network) {
  const revision = terminalState.walletRevision,
    owner = terminalState.account;
  if (!terminalState.account) {
    ptS.positions = [];
    ptS.wallet = [];
    return renderPT();
  }
  try {
    const p = provider || new ethers.BrowserProvider(walletProvider()),
      chainId = network ?? ((n) => (n === FORK ? 1 : n))(Number((await p.getNetwork()).chainId));
    const { pos, wallet } = await scanPT(p, chainId, owner);
    if (revision !== terminalState.walletRevision) return;
    ptS.positions = pos;
    ptS.wallet = wallet;
  } catch (e) {
    log('Could not load PT positions: ' + userError(e), 'bad');
  }
  renderPT();
}

// ---------- preview ----------
// open: deposit buys PT first (no borrow), then the planner loops. close/roll: unwind to zero debt.
async function ptPlan(r, mode, swap, s0) {
  if (mode === 'close' || mode === 'roll')
    return planLegs({ ...s0, P: r.oraclePx, ltv: r.ltv, target: 0, close: true }, swap);
  return planLegs(
    { ...s0, P: r.oraclePx, ltv: r.ltv, target: targetDebt(s0.col, s0.debt, r.oraclePx, ptS.L) },
    swap,
  );
}
async function renderPT() {
  if (document.body.dataset.view !== 'pt' || !data.pt) return;
  const seq = ++ptS.seq,
    live = ptLive(),
    r = ptMarket();
  $('ptStatMkts').textContent = live.length || '—';
  $('ptStatFix').textContent = live.length ? pct(Math.max(...live.map((x) => x.fixedApy))) : '—';
  $('ptStatNet').textContent = live.length
    ? pct(Math.max(...live.filter((x) => ptDays(x) >= 7).map((x) => ptNetAt(x, Math.min(3, maxLeverage(x.ltv))))))
    : '—';
  renderPTTable(live, r);
  renderPTWallet();
  if (!r) {
    const message = data.errors?.['Pendle PT']
      ? 'Pendle PT data unavailable. Retrying…'
      : data.pending?.includes('pt')
        ? 'Loading Pendle markets…'
        : 'No PT loop markets right now.';
    $('ptOv').innerHTML = `<p class="empty" style="padding:24px">${message}</p>`;
    return;
  }
  ptS.key = ptKey(r);
  const e = ptPos(r),
    has = !!e,
    cur = ptState(r, e),
    cs = ptStats(r, cur),
    maxL = maxLeverage(r.ltv);
  const mode = !has ? 'open' : r.expired && ptS.tab === 'adjust' ? 'close' : ptS.tab;
  const sl = $('ptL');
  sl.min = has ? 1 : 1.1;
  sl.max = Math.floor(maxL * 20) / 20;
  ptS.L = Math.min(Math.max(ptS.L, +sl.min), +sl.max);
  sl.value = ptS.L;
  sl.style.setProperty('--p', ((ptS.L - sl.min) / (sl.max - sl.min)) * 100 + '%');
  $('ptLx').textContent = lx(ptS.L);
  $('ptChips').innerHTML = [...new Set([has ? 1 : 2, 3, 4, 5].filter((x) => x <= +sl.max).concat(+sl.max))]
    .map(
      (x) =>
        `<button type="button" data-l="${x}" class="${Math.abs(x - ptS.L) < 1e-9 ? 'on' : ''}">${x === +sl.max ? 'Max' : x === 1 ? 'No debt' : x + '×'}</button>`,
    )
    .join('');
  document.querySelectorAll('#ptSlip button').forEach((b) => b.classList.toggle('on', +b.dataset.s === ptS.slip));

  // preview with estimated Pendle prices (same planner as the real thing)
  const dep = mode === 'open' ? +$('ptDep').value || 0 : 0,
    est = ptEst(r);
  let s0 = { ...cur },
    plan = null,
    err = '';
  if (dep) s0.col += est('buy', dep);
  try {
    if (s0.col > 0) plan = await ptPlan(r, mode, est, s0);
  } catch (x) {
    err = x.message;
  }
  const roll = mode === 'roll' ? ptByKey($('ptRollTo').value) : null;
  if (seq !== ptS.seq) return;
  const keep = mode === 'close' && $('ptKeep').checked;
  const nx = plan ? { col: mode === 'close' || mode === 'roll' ? 0 : plan.col, debt: plan.debt } : s0,
    ns = ptStats(r, nx),
    changed = !!plan && (plan.legs.length || dep);
  const arrow = (a, b, f) =>
    !changed || !has || f(a) === f(b) ? f(b) : `${f(a)} <span class="to">→ ${f(b)}</span>`;
  const show = has || changed ? ns : cs,
    lv = levelOf(show.used),
    days = ptDays(r);
  const profit = !r.expired ? (show.equity * show.netApy * days) / 365 : 0,
    breakeven = show.lev > 1 ? (r.fixedApy * show.lev) / (show.lev - 1) : Infinity;

  $('ptOv').innerHTML = `
    <div class="panel-h"><h2>${has ? 'Your PT loop' : 'Loop preview'} <span class="muted">· ${esc(r.market)} → ${esc(r.asset.symbol)} · ${esc(r.chain)}</span></h2>${matTag(r)}</div>
    <div class="ov"><div class="ov-l">
      <div class="ov-ratio"><span>Liquidation limit used</span><b class="num lv-${lv}">${Math.round(show.used * 100)}%</b>${changed && has ? `<span class="to">was ${Math.round(cs.used * 100)}%</span>` : ''}</div>
      <div class="gauge" aria-hidden="true">${gauge(show.used, 28, true)}</div>
      <div class="gauge-scale" aria-hidden="true"><span>Safe</span><span>80%</span><span>Limit</span></div>
      <div class="ov-bar"><div class="hd"><span>PT collateral</span><b class="num">${arrow(cs.value, ns.value, money)}</b></div>
        <div class="bar"><i style="width:${(ns.value / Math.max(cs.value, ns.value, 1)) * 100}%"></i></div>
        <small>${fmtAmt(nx.col)} ${esc(r.collateral.symbol)} · valued ${r.oraclePx.toFixed(4)} ${esc(r.asset.symbol)} each by Morpho's oracle</small></div>
      <div class="ov-bar"><div class="hd"><span>Borrowing</span><b class="num">${arrow(cur.debt, nx.debt, money)}</b></div>
        <div class="bar debt"><i style="width:${(nx.debt / Math.max(cs.value, ns.value, 1)) * 100}%"></i></div>
        <small>${fmtAmt(nx.debt)} ${esc(r.asset.symbol)} · variable ${pct(r.apy)}</small></div>
    </div>
    <dl class="ov-facts">
      <div><dt>Fixed APY (until ${ptDate(r)})</dt><dd>${r.expired ? 'matured' : pct(r.fixedApy)}</dd></div>
      <div><dt>Leverage</dt><dd>${arrow(cs.lev, ns.lev, (x) => (isFinite(x) && (nx.col || cur.col) ? lx(x) : '—'))}</dd></div>
      <div><dt>Net APY</dt><dd class="${show.netApy >= 0 ? 'pos' : 'neg'}">${arrow(cs.netApy, ns.netApy, (x) => (x >= 0 ? '+' : '') + pct(x))}</dd></div>
      <div><dt>${r.expired ? 'Matured' : 'Profit if held to maturity'}</dt><dd class="${profit >= 0 ? 'pos' : 'neg'}">${r.expired ? 'redeem 1:1 now' : (profit >= 0 ? '+' : '') + money(profit)}</dd></div>
      <div title="The borrow rate is variable: above this, the loop earns less than nothing."><dt>Unprofitable if borrow APY &gt;</dt><dd>${isFinite(breakeven) ? pct(breakeven) : '—'}</dd></div>
      <div><dt>Your equity</dt><dd>${arrow(cs.equity, ns.equity, (x) => money(Math.max(0, x)))}</dd></div>
      <div><dt>PT liquidity (Pendle)</dt><dd>${fmtUsd(r.pendleLiquidityUsd)}</dd></div>
    </dl></div>
    ${
      r.expired
        ? `<p class="ov-warn">This PT has matured: it now redeems 1:1 for its underlying with no price impact. Close to repay and take your funds out.</p>`
        : days < 14
          ? `<p class="ov-warn">Matures in ${Math.ceil(days)} days. Entering this close to maturity rarely covers the swap costs; selling before maturity costs the spread again, holding to maturity doesn't.</p>`
          : ''
    }
    ${
      terminalState.account && terminalState.walletChainId && terminalState.walletChainId !== r.chainId
        ? `<p class="ov-note">Your wallet is on another network, so a position on ${esc(r.chain)} won't show yet. <button class="link" data-action="switch" data-chain="${r.chainId}">Switch to ${esc(r.chain)}</button></p>`
        : !terminalState.account
          ? `<p class="ov-note">Connect your wallet to see and manage your PT loops. <button class="link" data-action="connect">Connect wallet</button></p>`
          : ''
    }`;

  // ticket
  $('ptTabs').hidden = !has;
  document.querySelectorAll('#ptTabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.t === mode);
    b.hidden = b.dataset.t === 'adjust' && r.expired;
  });
  $('ptTitle').textContent = !has ? 'Open PT loop' : r.expired ? 'Redeem & close' : 'Manage';
  $('ptMkt').innerHTML =
    `<span><b>${esc(r.market)}</b><small>${esc(r.chain)} · borrow ${esc(r.asset.symbol)} · ${ptDate(r)}</small></span><span class="num">fixed ${r.expired ? '—' : pct(r.fixedApy)}<br>borrow ${pct(r.apy)}</span>`;
  $('ptFund').hidden = mode !== 'open';
  $('ptDepF').hidden = mode !== 'open';
  $('ptLF').hidden = mode === 'close';
  $('ptKeepF').hidden = mode !== 'close';
  $('ptRollF').hidden = mode !== 'roll';
  $('ptDepUnit').textContent = r.asset.symbol;
  $('ptDepHint').textContent = dep
    ? `Buys ≈ ${fmtAmt(est('buy', dep))} ${r.collateral.symbol} before any borrowing.`
    : `How much ${r.asset.symbol} to put in.`;
  if (mode === 'roll') {
    const opts = ptLive().filter(
      (x) =>
        x.chainId === r.chainId &&
        same(x.asset.address, r.asset.address) &&
        ptKey(x) !== ptKey(r) &&
        Date.parse(x.expiry) > Date.parse(r.expiry) - 864e5,
    );
    const cur = $('ptRollTo').value;
    setPicker(
      $('ptRollTo'),
      opts.length
        ? opts.map((x) => ({
            value: ptKey(x),
            label: x.market + ' · ' + ptDate(x),
            detail:
              'Fixed ' +
              pct(x.fixedApy) +
              ' · net ' +
              pct(ptNetAt(x, Math.min(ptS.L, maxLeverage(x.ltv)))) +
              ' at ' +
              lx(Math.min(ptS.L, maxLeverage(x.ltv))),
            token: { ...x.collateral, chainId: x.chainId },
          }))
        : [{ value: '', label: 'No later maturity with the same borrow asset' }],
      cur,
    );
  }
  const n = plan?.legs.length || 0,
    up = plan?.legs[0]?.borrow != null;
  $('ptRoute').innerHTML =
    mode === 'open' && dep
      ? `<b>Buy PT</b><i>→</i><b>Supply</b>${n ? `<i>→</i><b>Borrow</b><i>→</i><b>Buy PT</b><span class="x">×${n}</span>` : ''}`
      : !n
        ? ''
        : up
          ? `<b>Borrow ${esc(r.asset.symbol)}</b><i>→</i><b>Buy PT</b><i>→</i><b>Supply</b><span class="x">×${n}</span>`
          : `<b>Withdraw PT</b><i>→</i><b>${r.expired ? 'Redeem' : 'Sell'} PT</b><i>→</i><b>Repay</b><span class="x">×${n}</span>`;
  const ptBack = (mode === 'close' || mode === 'roll') && plan ? plan.col : 0,
    cashBack = mode === 'close' && !keep ? est('sell', ptBack) : 0;
  const vol = (mode === 'open' ? dep : 0) + (plan?.legs || []).reduce((a, l) => a + (l.borrow || 0), 0);
  $('ptSum').innerHTML =
    mode === 'close' || mode === 'roll'
      ? `
      <div><dt>Repay</dt><dd class="num">${money(cur.debt)}</dd></div>
      <div><dt>${r.expired ? 'PT redeemed' : 'PT sold'} to repay</dt><dd class="num">${fmtAmt(cur.col - ptBack)}</dd></div>
      <div><dt>${mode === 'roll' ? 'Rolled into new PT' : keep ? 'PT back to your wallet' : 'Back to your wallet'}</dt><dd class="num">${keep || mode === 'roll' ? fmtAmt(ptBack) + ' PT' : '≈ ' + money(cashBack)}</dd></div>
      <div><dt>Steps</dt><dd class="num">${n + (keep || mode === 'roll' ? 0 : 1)} trades</dd></div>`
      : `<div><dt>${up || mode === 'open' ? 'Total PT bought with' : 'You repay'}</dt><dd class="num">${money(up || mode === 'open' ? vol : Math.abs(cur.debt - nx.debt))}</dd></div>
       <div><dt>PT exposure</dt><dd class="num">${fmtAmt(nx.col)}</dd></div>
       <div><dt>Entry cost (est.)</dt><dd class="num" id="ptCost" title="Pendle's price impact for the whole buy, plus its swap fee. Exiting before maturity costs about the same again; redeeming at maturity costs nothing.">${ptS.cost && ptS.costKey === r.market + vol.toFixed(0) ? ptCostText() : vol ? '…' : '—'}</dd></div>
       <div><dt>Net APY</dt><dd class="num ${ns.netApy >= 0 ? 'pos' : 'neg'}">${(ns.netApy >= 0 ? '+' : '') + pct(ns.netApy)}</dd></div>`;
  const go = $('ptGo'),
    noop = mode !== 'close' && mode !== 'roll' && !n && !(mode === 'open' && dep > 0);
  go.className = 'cta' + (levelOf(ns.used) === 'risky' && mode !== 'close' ? ' warn' : '');
  go.disabled =
    terminalState.busy ||
    !!err ||
    noop ||
    (mode === 'open' && !(dep > 0)) ||
    (mode === 'roll' && !$('ptRollTo').value);
  go.textContent = terminalState.busy
    ? 'Waiting for your wallet…'
    : err
      ? err
      : !terminalState.account
        ? 'Connect wallet'
        : mode === 'roll'
          ? 'Roll into the new maturity'
          : mode === 'close'
            ? r.expired
              ? 'Redeem, repay & withdraw'
              : keep
                ? 'Repay & keep PT'
                : 'Close loop'
            : mode === 'open'
              ? dep > 0
                ? `Open ${lx(ptS.L)} PT loop`
                : 'Enter a deposit'
              : noop
                ? 'Move the slider to change leverage'
                : ptS.L > cs.lev
                  ? `Boost to ${lx(ptS.L)}`
                  : ptS.L <= 1
                    ? 'Repay all debt (keep PT)'
                    : `Reduce to ${lx(ptS.L)}`;
  go.onclick = !terminalState.account ? connect : () => runPT(r, mode);
  $('ptFine').textContent =
    `PT trades via Pendle (max ${+(ptS.slip * 100).toFixed(2)}% slippage each). Borrow rate is variable; fixed APY holds only to ${ptDate(r)}. One confirmation in wallets that batch.`;
  if (vol && (mode === 'open' || up)) ptCostQuote(r, vol);
}

const ptCostText = () =>
  `${money(ptS.cost.usd)} · ${(ptS.cost.pct * 100).toFixed(2)}% impact + ${money(ptS.cost.fee)} fee`;
// entry cost: one Pendle quote for the whole buy volume vs the oracle value of what it buys (debounced)
let ptCostT = null;
function ptCostQuote(r, vol) {
  const k = r.market + vol.toFixed(0);
  if (ptS.costKey === k) return;
  clearTimeout(ptCostT);
  ptCostT = setTimeout(async () => {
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
      ptS.cost = { usd: vol * imp + q.feeUsd, pct: imp, fee: q.feeUsd };
      ptS.costKey = k;
      if ($('ptCost')) $('ptCost').textContent = ptCostText();
    } catch {
      if ($('ptCost')) $('ptCost').textContent = 'n/a';
    }
  }, 600);
}

function renderPTTable(live, sel) {
  $('ptCount').textContent = live.length ? `· ${live.length}` : '';
  $('ptNetTh').textContent = `Net APY at ${lx(ptS.L)}`;
  const rows = live
    .slice()
    .sort(
      (a, b) => ptNetAt(b, Math.min(ptS.L, maxLeverage(b.ltv))) - ptNetAt(a, Math.min(ptS.L, maxLeverage(a.ltv))),
    );
  $('ptRows').innerHTML =
    rows
      .map((m, i) => {
        const L = Math.min(ptS.L, maxLeverage(m.ltv)),
          net = ptNetAt(m, L);
        return `<tr class="${sel && ptKey(m) === ptKey(sel) ? 'sel' : ''}">
      <td class="proto"><b>${esc(m.market)}</b><span>${esc(m.chain)} · borrow ${esc(m.asset.symbol)}</span></td>
      <td class="hide-sm">${ptDate(m)} ${matTag(m)}</td><td class="r num"><b>${pct(m.fixedApy)}</b></td><td class="r num hide-sm">${pct(m.apy)}</td>
      <td class="r num hide-sm hide-md">${pct(m.ltv)}</td><td class="r num hide-sm">${lx(maxLeverage(m.ltv))}</td>
      <td class="r num ${net >= 0 ? 'pos' : 'neg'}"><b>${(net >= 0 ? '+' : '') + pct(net)}</b></td><td class="r num hide-sm hide-md">${fmtUsd(m.liquidityUsd)}</td>
      <td class="r"><button class="btn btn-sm" data-ptm="${ptKey(m)}">${sel && ptKey(m) === ptKey(sel) ? 'Selected' : 'Select'}</button></td></tr>`;
      })
      .join('') ||
    `<tr><td colspan="9" class="empty">${data.errors?.['Pendle PT'] ? 'Pendle PT data unavailable. Retrying…' : data.pending?.includes('pt') ? 'Loading Pendle quotes…' : 'No live PT loop markets right now.'}</td></tr>`;
  document.querySelectorAll('button[data-ptm]').forEach(
    (b) =>
      (b.onclick = () => {
        ptS.key = b.dataset.ptm;
        ptS.tab = 'adjust';
        ptS.costKey = '';
        renderPT();
        $('ptGrid').scrollIntoView({ behavior: 'smooth' });
      }),
  );
}
function renderPTWallet() {
  $('ptWalletP').hidden = !ptS.wallet.length;
  $('ptWallet').innerHTML = ptS.wallet
    .map((w, i) => {
      const r = w.r,
        amt = +ethers.formatUnits(w.bal, r.collateral.decimals);
      return `<div class="ptw"><div><b>${esc(r.market)}</b><small>${esc(r.chain)} · ${ptDate(r)} ${matTag(r)}</small></div>
      <div><small>Balance</small><b class="num">${fmtAmt(amt)}</b></div><div><small>${r.expired ? 'Redeems for' : 'Worth now'}</small><b class="num">≈ ${money(amt * r.oraclePx)}</b></div>
      <button class="btn btn-sm" data-ptw="${i}" ${terminalState.busy ? 'disabled' : ''}>${r.expired ? 'Redeem' : 'Sell now'}</button></div>`;
    })
    .join('');
  document
    .querySelectorAll('button[data-ptw]')
    .forEach((b) => (b.onclick = () => ptSellWallet(ptS.wallet[+b.dataset.ptw])));
}

// ---------- execution ----------
async function runPT(r, mode) {
  terminalState.busy = true;
  renderPT();
  render();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      cd = r.collateral.decimals,
      dd = r.asset.decimals,
      slip = ptS.slip;
    const e = (await scanPT(s.provider, r.chainId, me)).pos.find((x) => ptKey(x.r) === ptKey(r)),
      cur = ptState(r, e);
    if (!e && mode !== 'open') throw new Error(`No PT loop on ${r.market} to change.`);
    const units = (x, d) => ethers.parseUnits(Math.max(0, x).toFixed(d), d);
    const m = new ethers.Contract(r.tx.morpho, MORPHO, s),
      mp = r.tx.marketParams,
      loanTok = new ethers.Contract(r.asset.address, ERC20, s);
    const legQuotes = [],
      quote = (mk, dir, x) =>
        pendleQuote(
          mk,
          dir === 'buy' ? mk.asset.address : mk.collateral.address,
          dir === 'buy' ? mk.collateral.address : mk.asset.address,
          units(x, dir === 'buy' ? mk.asset.decimals : mk.collateral.decimals),
          me,
          slip,
        );
    const swapFor = (mk, bucket) => async (dir, x) => {
      log('Pricing PT swap ' + (bucket.length + 1) + '…');
      const q = await quote(mk, dir, x);
      bucket.push(q);
      return +ethers.formatUnits(q.min, dir === 'buy' ? mk.collateral.decimals : mk.asset.decimals);
    };
    log(`Pricing PT trades on Pendle for ${r.market}…`);

    // 1) plan the unwind / lever change on this market with real Pendle quotes
    let s0 = { ...cur },
      depQ = null;
    if (mode === 'open') {
      const dep = ethers.parseUnits($('ptDep').value || '0', dd),
        have = await loanTok.balanceOf(me);
      if (have < dep)
        throw new Error(
          `You have ${ethers.formatUnits(have, dd)} ${r.asset.symbol}, not ${ethers.formatUnits(dep, dd)}.`,
        );
      depQ = await quote(r, 'buy', +ethers.formatUnits(dep, dd));
      s0.col += +ethers.formatUnits(depQ.min, cd);
    }
    const plan = await ptPlan(r, mode, swapFor(r, legQuotes), s0),
      up = plan.legs[0]?.borrow != null;
    const unwind = mode === 'close' || mode === 'roll',
      keep = mode === 'close' && $('ptKeep').checked;
    const left = unwind ? e.col - legQuotes.reduce((a, q) => a + q.amountIn, 0n) : 0n;
    const sellQ =
      unwind && !keep && left > 0n
        ? await pendleQuote(r, r.collateral.address, r.asset.address, left, me, slip)
        : null;

    // 2) roll: open the new maturity with what the unwind frees up (sale proceeds − debt, with interest headroom)
    let T = null,
      rollDep = null,
      rollQ = null,
      rollPlan = null;
    const rollQuotes = [];
    if (mode === 'roll') {
      T = ptByKey($('ptRollTo').value);
      if (!T) throw new Error('Pick a maturity to roll into.');
      validateMarket(T);
      if (T.chainId !== r.chainId || !same(T.asset.address, r.asset.address))
        throw Error('Roll must stay on the same network and asset.');
      const freed = legQuotes.reduce((a, q) => a + q.min, 0n) + (sellQ?.min || 0n) - (e.debt + e.debt / 300n + 1n);
      if (freed <= 0n) throw new Error('Nothing left to roll after repaying.');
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
            Math.min(ptS.L, maxLeverage(T.ltv)),
          ),
        },
        swapFor(T, rollQuotes),
      );
    }
    const all = [depQ, ...legQuotes, sellQ, rollQ, ...rollQuotes].filter(Boolean),
      router = all[0]?.router;
    if (all.some((q) => !same(q.router, router)))
      throw new Error('Pendle router changed between quotes. Try again.');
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
        ? `Open ${lx(ptS.L)} on ${r.market}`
        : mode === 'roll'
          ? `Roll ${r.market} → ${T.market}`
          : mode === 'close'
            ? `Close ${r.market}`
            : `Adjust ${r.market} to ${lx(ptS.L)}`;
    await flushBatch(what);
    if (mode === 'roll') ptS.key = ptKey(T);
    terminalState.busy = false;
    log(`${what} done.`, 'ok');
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  }
  terminalState.busy = false;
  render();
  await loadPositions();
}

// PT held in the wallet: sell (before maturity) or redeem 1:1 (after) into the market's stablecoin
async function ptSellWallet(w) {
  const r = w.r;
  terminalState.busy = true;
  renderPT();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      q = await pendleQuote(r, r.collateral.address, r.asset.address, w.bal, me, ptS.slip);
    validateMarket(r);
    await openBatch(r.chainId, s);
    for (const a of q.approvals)
      await approve(new ethers.Contract(a.token, ERC20, s), q.router, BigInt(a.amount), r.collateral.symbol);
    await sendTx(`${r.expired ? 'Redeem' : 'Sell'} ${r.collateral.symbol}`, s, {
      to: q.router,
      data: q.data,
      value: q.value,
    });
    await flushBatch(`${r.expired ? 'Redeem' : 'Sell'} ${r.collateral.symbol}`);
    terminalState.busy = false;
    log(
      `${r.expired ? 'Redeemed' : 'Sold'} ${r.collateral.symbol} for ≈ ${fmtAmt(+ethers.formatUnits(q.out, r.asset.decimals))} ${r.asset.symbol}.`,
      'ok',
    );
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  }
  terminalState.busy = false;
  await loadPositions();
}

// ---------- wiring ----------
$('ptL').oninput = (e) => {
  ptS.L = +e.target.value;
  renderPT();
};
$('ptDep').oninput = () => renderPT();
$('ptKeep').onchange = () => renderPT();
$('ptRollTo').onchange = () => renderPT();
$('ptChips').onclick = (e) => {
  const b = e.target.closest('[data-l]');
  if (b) {
    ptS.L = +b.dataset.l;
    renderPT();
  }
};
document.querySelectorAll('#ptTabs button').forEach(
  (b) =>
    (b.onclick = () => {
      ptS.tab = b.dataset.t;
      renderPT();
    }),
);
document.querySelectorAll('#ptSlip button').forEach(
  (b) =>
    (b.onclick = () => {
      ptS.slip = +b.dataset.s;
      ptS.costKey = '';
      renderPT();
    }),
);
$('ptChange').onclick = $('ptMkt').onclick = () => $('ptMarketsP').scrollIntoView({ behavior: 'smooth' });

export { loadPT, renderPT, ptMarket, scanPT, ptState, ptStats, ptS, ptKey };
