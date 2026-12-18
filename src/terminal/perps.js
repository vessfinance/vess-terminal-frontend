import { ethers } from 'ethers';
import { tradingKey, keyLifetime, saveKey } from './sessions.js';
import {
  VENUES,
  gmxPositions,
  gnsPositions,
  arbUsdc,
  gmxOpen,
  gnsOpen,
  gmxClose,
  gnsClose,
  extBook,
  venueName,
  rankVenues,
  hlRate,
  entryRate,
  recommend,
  depthOf,
} from './venues.js';
import { apiJson, userError, venueFetch, timing } from './runtime.js';
import { sourceStatus, log, money, switchChain, ERC20, send, esc, pct, fmtUsd } from './app.js';
import { HL } from './hl.js';
import { terminalState } from './state.js';
import { connect, walletProvider, signer } from './wallet.js';
import { $ } from './shared.js';
import { img } from './swap.js';
import { openFunding, Funding } from './funding.js';

// Perps aggregator: every market on Hyperliquid (incl. its HIP-3 TradFi dexes), GMX, gTrade, Lighter, Aster and dYdX in one
// picker, a recommended venue per asset, and a trading screen that switches layout with the venue:
// order-book venues get the book, pool venues (GMX, gTrade) get the pool panel. Hyperliquid, GMX and gTrade trade in-app;
// the others show live data and link out.
// Hyperliquid: one-time setup signed by the user's wallet (builder fee + a browser "agent" key that can trade but never withdraw);
// after that orders are signed locally, no wallet pop-ups. HIP-3 dexes keep separate margin: USDC moves there with a wallet signature.
const BUILDER = '0x92f77d44895c22618d1515c3446a9a18559166f8'; // fee recipient; needs ≥100 USDC on Hyperliquid to be accepted
const BUILDER_F = 10,
  BUILDER_MAX = '0.01%'; // f is in tenths of a basis point: 10 = 0.01%
const HL_BRIDGE = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7',
  ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  HL_MIN_DEPOSIT = 5;
const HL_USDC = 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054'; // spot token id, used by sendAsset between dexes
const MKT_SLIP = 0.03; // Hyperliquid market orders are IOC limits this far through the mid
let pp = {
  coin: 'ETH',
  sel: { v: 'hl', id: 'ETH' },
  side: 'long',
  type: 'market',
  lev: 5,
  tf: '1h',
  tab: 'pos',
  bookTab: 'book',
  markets: [],
  mids: {},
  st: null,
  dst: {},
  orders: [],
  fills: [],
  book: null,
  trades: [],
  last: null,
  builderOk: null,
  approved: 0,
  agentOk: false,
  fee: 0.00045,
  levSet: {},
  nonce: 0,
  timer: null,
  userFor: null,
  chartFor: '',
  agg: null,
  aggAt: 0,
  unified: false,
  spotUsdc: 0,
  pool: { pos: [], pending: [], at: 0, usdc: null },
  pslip: 0.005,
  pick: { tab: 'all', sub: 'all', venue: 'all', sort: 'vol', dir: -1, q: '', i: 0 },
  favs: new Set(
    JSON.parse(
      (() => {
        try {
          return localStorage.getItem('pp-favs');
        } catch {}
      })() || '[]',
    ),
  ),
};

const market = (c = pp.coin) => pp.markets.find((m) => m.name === c);
const midOf = (m) => +pp.mids[m.name] || +m.midPx || +m.markPx;
const agentKey = () => tradingKey('hl')?.key;
const fmtPx = (x) =>
  !isFinite(x) || x == null
    ? '—'
    : x >= 1000
      ? x.toLocaleString(undefined, { maximumFractionDigits: 1 })
      : x >= 1
        ? x.toLocaleString(undefined, { maximumFractionDigits: 3 })
        : x.toPrecision(4);
const sgn = (x, f) => (x >= 0 ? '+' : '') + f(x);
const yr = (x) => (x == null ? '—' : (x >= 0 ? '' : '−') + (Math.abs(x) * 100).toFixed(2) + '%'); // yearly holding cost
const coinIcon = (s) => `https://app.hyperliquid.xyz/coins/${encodeURIComponent(s)}.svg`;

// ---------- selected market ----------
const aggRows = () => pp.agg?.rows || [];
const rowOf = (v, id) => aggRows().find((r) => r.v === v && String(r.id) === String(id));
function selRow() {
  const { v, id } = pp.sel,
    r = rowOf(v, id);
  if (r) return r;
  const m = v === 'hl' && market(id); // before /api/perps arrives: Hyperliquid's own data
  return m
    ? { v: 'hl', dex: m.dex || '', id: m.name, s: m.name, n: m.name, px: +m.markPx, lev: m.maxLeverage }
    : null;
}
const sibs = (r) => aggRows().filter((x) => x.s === r.s);
const isHl = (r) => r?.v === 'hl',
  isPool = (r) => VENUES[r?.v]?.kind === 'pool',
  canTrade = (r) => !!VENUES[r?.v]?.trade;
const curDex = () => (isHl(selRow()) ? selRow().dex || '' : '');
// chart: the venue's own candles where Vess has them (Hyperliquid, GMX), else Hyperliquid's market for the same asset
function chartSrc(r) {
  if (isHl(r)) return { hl: r.id };
  if (r.v === 'gmx' && r.pool?.sym) return { gmx: r.pool.sym };
  const h = sibs(r)
    .filter(isHl)
    .sort((a, b) => (a.dex ? 1 : 0) - (b.dex ? 1 : 0) || b.vol - a.vol)[0];
  if (h) return { hl: h.id, via: 'Hyperliquid' };
  const g = sibs(r).find((x) => x.v === 'gmx');
  return g ? { gmx: g.pool.sym, via: 'GMX' } : null;
}

// ---------- data ----------
function loadAgg() {
  return (pp.aggPending ??= fetchAgg().finally(() => {
    pp.aggPending = null;
  }));
}
async function fetchAgg() {
  const d = await apiJson('/api/perps');
  if (!d.rows) throw new Error(d.error?.message || 'No perp markets available');
  pp.agg = d;
  pp.aggAt = Date.now();
  sourceStatus();
  pp.gnsPairs = Object.fromEntries(d.rows.filter((r) => r.v === 'gtrade').map((r) => [r.id, r]));
  // first paint: Hyperliquid markets from our cached list (Hyperliquid's own API is ~1.3 s away); live data replaces it on the next tick
  if (!pp.markets.length)
    for (const r of d.rows)
      if (r.v === 'hl' && !r.dex)
        pp.markets.push({
          name: r.id,
          i: r.a,
          dex: '',
          szDecimals: r.sz,
          maxLeverage: r.lev,
          onlyIsolated: r.iso,
          markPx: String(r.px),
          midPx: String(r.px),
          oraclePx: String(r.px),
          prevDayPx: String(r.ch != null ? r.px / (1 + r.ch) : r.px),
          funding: String((r.fl || 0) / 8760),
          dayNtlVlm: String(r.vol || 0),
          openInterest: String((r.oi || 0) / r.px),
          seeded: true,
        });
  return d;
}
let dexIdx = null;
const marketReads = new Map();
function loadMarkets(dex = curDex()) {
  if (!marketReads.has(dex))
    marketReads.set(
      dex,
      fetchMarkets(dex).finally(() => marketReads.delete(dex)),
    );
  return marketReads.get(dex);
}
async function fetchMarkets(dex) {
  if (dex && !dexIdx)
    dexIdx = Object.fromEntries((await HL.info({ type: 'perpDexs' })).map((d, i) => [d?.name || '', i]));
  const [meta, ctx] = await HL.info(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' });
  const k = dex ? dexIdx[dex] : 0; // HIP-3 asset id = 100000 + dex index × 10000 + index in that dex
  const ms = meta.universe
    .map((u, i) => ({ ...u, i: dex ? 100000 + k * 10000 + i : i, dex, ...ctx[i], updated: Date.now() }))
    .filter((m) => !m.isDelisted && m.markPx);
  pp.markets = [...pp.markets.filter((m) => (m.dex || '') !== dex), ...ms];
  for (const m of ms) pp.mids[m.name] = m.midPx || m.markPx;
}
// Keep polling previously seen dexes even if a partial markets refresh omits them.
const hlDexes = () => [
  ...new Set([
    '',
    curDex(),
    ...Object.keys(pp.dst),
    ...aggRows()
      .filter(isHl)
      .map((r) => r.dex || ''),
  ]),
];

// Each account has independent reads for each dex. Regular ticks share in-flight
// requests. A refresh after trading supersedes an older read for the same key.
function refreshHl(sync, key, read, apply, force = false) {
  if (!force && sync.pending.has(key)) return sync.pending.get(key);
  const current = () => pp.sync === sync && sync.pending.get(key) === task;
  const task = Promise.resolve()
    .then(read)
    .then((value) => {
      if (!current()) return;
      apply(value);
      sync.failed.delete(key);
    })
    .catch(() => {
      if (current()) sync.failed.add(key);
    })
    .finally(() => {
      if (!current()) return;
      sync.pending.delete(key);
      // Don't make the account wait for the chart, other dexes or Arbitrum RPCs.
      if (!sync.frame && document.body.dataset.view === 'perps') {
        sync.frame = requestAnimationFrame(() => {
          sync.frame = null;
          if (pp.sync !== sync || document.body.dataset.view !== 'perps') return;
          renderPositions2();
          if (isHl(selRow())) renderTicket();
        });
      }
    });
  sync.pending.set(key, task);
  return task;
}

async function loadUser(force = true) {
  if (!terminalState.account) return;
  const user = terminalState.account.toLowerCase(),
    dex = curDex();
  const sync = (pp.sync ??= { pending: new Map(), failed: new Set(), orders: {} });
  sync.checked ??= new Map();
  const due = (key, interval) => {
    if (!force && Date.now() - (sync.checked.get(key) ?? -Infinity) < interval) return false;
    sync.checked.set(key, Date.now());
    return true;
  };
  const info = (type, d) => HL.info({ type, user, ...(d ? { dex: d } : {}) }, AbortSignal.timeout(6000));
  const tasks = [];
  if (pp.userFor !== user && due('settings', 15000)) {
    tasks.push(
      refreshHl(
        sync,
        'settings',
        () =>
          Promise.all([
            info('userFees'),
            info('extraAgents'),
            HL.info({ type: 'maxBuilderFee', user, builder: BUILDER }, AbortSignal.timeout(6000)),
            info('userAbstraction'),
          ]),
        ([fee, agents, approved, mode]) => {
          if (fee?.userCrossRate) pp.fee = +fee.userCrossRate;
          const key = agentKey();
          pp.agentOk =
            !!key && agents.some((a) => a.address.toLowerCase() === new ethers.Wallet(key).address.toLowerCase());
          pp.approved = +approved || 0;
          pp.unified = /unified|portfolio/i.test(String(mode || ''));
          pp.userFor = user;
        },
      ),
    );
  }

  for (const d of hlDexes()) {
    if (!force && Date.now() - (sync.streamAt?.get(d) || 0) < 12000) continue;
    if (!force && d && !pp.dst[d]?.assetPositions?.length && !aggRows().some((row) => row.dex === d) && d !== dex)
      continue;
    const previous = pp.dst[d];
    if (d && d !== dex && previous && !previous.assetPositions.length && !due('idle:' + d, 30000)) continue;
    const snapshot = async () => {
      const state = await info('clearinghouseState', d);
      if (
        !Array.isArray(state?.assetPositions) ||
        state.marginSummary?.accountValue == null ||
        !state.assetPositions.every(
          (x) => x?.position?.coin && typeof x.position.szi === 'string' && x.position.leverage,
        ) ||
        state.time < previous?.time
      )
        throw Error('Incomplete or outdated Hyperliquid state');
      return state;
    };
    tasks.push(
      refreshHl(
        sync,
        'positions:' + d,
        async () => {
          const next = await snapshot();
          // Confirm a disappearing position once. A temporary empty snapshot must
          // not flash "No positions open" or clear the other dexes.
          if (
            previous?.assetPositions.some(
              (p) => !next.assetPositions.some((n) => n.position.coin === p.position.coin),
            )
          ) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            if (pp.sync === sync) return snapshot();
          }
          return next;
        },
        (state) => {
          if (state.time < pp.dst[d]?.time) return;
          pp.dst[d] = state;
          if (!d) pp.st = state;
        },
        force,
      ),
    );
  }
  for (const d of new Set(['', dex, ...Object.keys(sync.orders).filter((d) => sync.orders[d].length)])) {
    if (!due('orders:' + d, 30000)) continue;
    tasks.push(
      refreshHl(
        sync,
        'orders:' + d,
        () => info('frontendOpenOrders', d),
        (orders) => {
          if (!Array.isArray(orders)) throw Error('Incomplete orders');
          sync.orders[d] = orders;
          pp.orders = Object.values(sync.orders).flat();
        },
        force,
      ),
    );
  }
  await Promise.all(tasks);
  if (pp.sync === sync && pp.unified) {
    await refreshHl(
      sync,
      'spot',
      () => info('spotClearinghouseState'),
      (spot) => {
        const u = spot.balances.find((b) => b.coin === 'USDC');
        pp.spotUsdc = u ? +u.total - +u.hold : 0;
      },
      force,
    );
  }
}
const hlAvail = (dex = curDex()) => (pp.unified ? pp.spotUsdc : +(pp.dst[dex]?.withdrawable || 0));
const hlEquity = () =>
  Object.values(pp.dst).reduce((a, s) => a + +(s?.marginSummary?.accountValue || 0), 0) +
  (pp.unified ? pp.spotUsdc : 0);
const hlPositions = () => Object.values(pp.dst).flatMap((s) => (s?.assetPositions || []).map((x) => x.position));
async function loadPools(force) {
  if (!terminalState.account || (!force && Date.now() - pp.pool.at < 12e3)) return;
  const owner = terminalState.account;
  pp.pool.at = Date.now();
  pp.pool.loading = true;
  const read = (pp.pool.read = Symbol());
  const all = pp.agg?.gmxAll || {},
    priceOf = (s) =>
      aggRows().find((r) => r.s === s && r.v === 'gmx')?.px || aggRows().find((r) => r.s === s)?.px || 0;
  const pool = pp.pool;
  const results = await Promise.allSettled([
    gmxPositions(owner, all, priceOf),
    gnsPositions(owner, pp.gnsPairs || {}, (s, p) => p.px),
    arbUsdc(owner),
  ]);
  if (terminalState.account !== owner || pp.pool !== pool || pool.read !== read) return;
  const errors = [];
  const retained = (i, venue) => {
    const result = results[i];
    if (result.status === 'fulfilled' && Array.isArray(result.value?.pos) && Array.isArray(result.value.pending))
      return result.value;
    errors.push(venue === 'gmx' ? 'GMX' : 'gTrade');
    return { pos: pool.pos.filter((p) => p.v === venue), pending: pool.pending.filter((p) => p.v === venue) };
  };
  const g = retained(0, 'gmx'),
    t = retained(1, 'gtrade');
  if (results[2].status === 'rejected') errors.push('Arbitrum balance');
  pp.pool = {
    at: Date.now(),
    errors,
    pos: [...g.pos, ...t.pos],
    pending: [...g.pending, ...t.pending],
    usdc: results[2].value ?? pool.usdc,
  };
}
function refreshFailed(error) {
  log('Position refresh delayed. Retrying. ' + userError(error), 'warn');
}
// Orders carry the builder code only once the builder address qualifies (≥100 USDC) and the user approved its fee;
// until then trading still works, Vess just earns nothing on it.
async function checkBuilder() {
  if (pp.builderOk !== null) return;
  try {
    pp.builderOk =
      +(await HL.info({ type: 'clearinghouseState', user: BUILDER })).marginSummary.accountValue >= 100;
  } catch {
    pp.builderOk = false;
  }
  if (!pp.builderOk)
    console.warn(
      '[Vess] builder',
      BUILDER,
      'has < 100 USDC on Hyperliquid: orders go out without the builder code',
    );
}
const useBuilder = () => pp.builderOk && pp.approved >= BUILDER_F;
const ready = () =>
  !!terminalState.account && pp.agentOk && !!agentKey() && (!pp.builderOk || pp.approved >= BUILDER_F);

async function tick() {
  if (document.body.dataset.view !== 'perps' || document.visibilityState !== 'visible') return;
  try {
    const m = market();
    await Promise.all([
      Date.now() - pp.aggAt > 15e3 ? loadAgg() : null,
      pp.sel.v === 'hl' && (!m?.updated || Date.now() - m.updated >= 15000) ? loadMarkets() : null,
      loadUser(false),
      checkBuilder(),
      loadPools(),
      pp.tab === 'hist' && terminalState.account ? loadFills() : null,
    ]);
    renderPerps(true);
  } catch (e) {
    console.warn('[perps]', e.message);
  }
}

// ---------- Hyperliquid actions ----------
async function l1(action) {
  // sign with the agent key, post
  const nonce = (pp.nonce = Math.max(Date.now(), pp.nonce + 1));
  return HL.exchange(action, nonce, await HL.signL1(new ethers.Wallet(agentKey()), action, nonce));
}
// HL's errors, in plain words. "API Wallet … does not exist" = our trading key was revoked or expired (named agents last up to 180 days).
const hlError = (m) =>
  /Must deposit/i.test(m)
    ? 'Your wallet has no Hyperliquid account yet. Deposit USDC first (below).'
    : /API Wallet .* does not exist/i.test(m)
      ? ((pp.agentOk = false),
        'Your Vess trading key is no longer approved. Click "Enable trading" to set it up again.')
      : /Insufficient margin/i.test(m) && curDex()
        ? `Not enough USDC on the ${curDex()} dex. Move USDC there first (below).`
        : m;

async function enableTrading() {
  if (!terminalState.account) return connect();
  terminalState.busy = true;
  renderPerps();
  try {
    if (pp.builderOk && pp.approved < BUILDER_F) {
      log(`Approve Vess's ${BUILDER_MAX} trading fee in your wallet (one time)…`);
      const a = { type: 'approveBuilderFee', maxFeeRate: BUILDER_MAX, builder: BUILDER, nonce: Date.now() };
      await HL.exchange(a, a.nonce, await HL.signUser(walletProvider(), terminalState.account, a));
      pp.approved = BUILDER_F;
    }
    if (!pp.agentOk || !agentKey()) {
      const owner = terminalState.account,
        exp = Math.floor(Date.now() / 1000) + keyLifetime;
      log(
        'Approve a seven-day Vess key. Reloading or disconnecting removes it locally. It can place orders but never withdraw…',
      );
      const w = ethers.Wallet.createRandom(),
        a = {
          type: 'approveAgent',
          agentAddress: w.address.toLowerCase(),
          agentName: 'Vess valid_until ' + exp * 1000,
          nonce: Date.now(),
        };
      await HL.exchange(a, a.nonce, await HL.signUser(walletProvider(), terminalState.account, a));
      saveKey('hl', owner, w, exp);
      pp.agentOk = true;
    }
    log('Trading enabled. Orders now go through without wallet pop-ups.', 'ok');
  } catch (e) {
    log(hlError(userError(e)), 'bad');
  }
  terminalState.busy = false;
  renderPerps();
}

async function placeOrder() {
  const m = market(),
    isBuy = pp.side === 'long',
    usd = +$('ppSz').value || 0,
    mid = midOf(m);
  const px = pp.type === 'market' ? mid * (isBuy ? 1 + MKT_SLIP : 1 - MKT_SLIP) : +$('ppPx').value;
  if (usd < 10) return log("Hyperliquid's minimum order is $10.", 'bad');
  if (!(px > 0)) return log('Enter a limit price.', 'bad');
  const s = HL.szWire(usd / (pp.type === 'market' ? mid : px), m.szDecimals);
  if (!(+s > 0)) return log(`Too small: ${m.name} trades in steps of ${10 ** -m.szDecimals}.`, 'bad');
  terminalState.busy = true;
  renderPerps();
  try {
    if (pp.levSet[m.name] !== pp.lev) {
      await l1({ type: 'updateLeverage', asset: m.i, isCross: !m.onlyIsolated, leverage: pp.lev });
      pp.levSet[m.name] = pp.lev;
    }
    const a = {
      type: 'order',
      orders: [
        {
          a: m.i,
          b: isBuy,
          p: HL.pxWire(px, m.szDecimals),
          s,
          r: $('ppReduce').checked,
          t: { limit: { tif: pp.type === 'market' ? 'Ioc' : 'Gtc' } },
        },
      ],
      grouping: 'na',
    };
    if (useBuilder()) a.builder = { b: BUILDER, f: BUILDER_F };
    log(`${isBuy ? 'Long' : 'Short'} ${s} ${m.name} (${pp.type}, ${pp.lev}×)…`);
    const st = (await l1(a)).data.statuses[0];
    log(
      st.filled
        ? `Filled ${st.filled.totalSz} ${m.name} at $${fmtPx(+st.filled.avgPx)}.`
        : st.resting
          ? `Limit order placed (#${st.resting.oid}).`
          : st.error
            ? hlError(st.error)
            : JSON.stringify(st),
      st.error ? 'bad' : 'ok',
    );
  } catch (e) {
    log(hlError(e.message), 'bad');
  }
  terminalState.busy = false;
  await loadUser().catch(refreshFailed);
  renderPerps();
}

async function closePerp(p) {
  const m = market(p.coin);
  terminalState.busy = true;
  renderPerps();
  try {
    if (!m) await loadMarkets(p.coin.includes(':') ? p.coin.split(':')[0] : '');
    const mk = market(p.coin),
      long = +p.szi > 0,
      mid = midOf(mk);
    const a = {
      type: 'order',
      orders: [
        {
          a: mk.i,
          b: !long,
          p: HL.pxWire(mid * (long ? 1 - MKT_SLIP : 1 + MKT_SLIP), mk.szDecimals),
          s: p.szi.replace('-', ''),
          r: true,
          t: { limit: { tif: 'Ioc' } },
        },
      ],
      grouping: 'na',
    };
    if (useBuilder()) a.builder = { b: BUILDER, f: BUILDER_F };
    const st = (await l1(a)).data.statuses[0];
    log(st.filled ? `Closed ${st.filled.totalSz} ${p.coin} at $${fmtPx(+st.filled.avgPx)}.` : 'Close sent.', 'ok');
  } catch (e) {
    log(hlError(e.message), 'bad');
  }
  terminalState.busy = false;
  await loadUser().catch(refreshFailed);
  renderPerps();
}
async function cancelOrder(o) {
  try {
    await l1({ type: 'cancel', cancels: [{ a: market(o.coin).i, o: o.oid }] });
    log(`Cancelled ${o.coin} order #${o.oid}.`, 'ok');
  } catch (e) {
    log(e.message, 'bad');
  }
  await loadUser().catch(refreshFailed);
  renderPerps();
}
// HIP-3 dexes have their own margin. sendAsset moves USDC between the main perp account and a dex (wallet signature, no gas).
async function moveUsdc(toDex) {
  const dex = curDex(),
    amt = +$('ppMvAmt').value || 0;
  if (!(amt > 0)) return log('Enter an amount to move.', 'bad');
  const from = toDex ? '' : dex,
    to = toDex ? dex : '',
    have = +(pp.dst[from]?.withdrawable || 0);
  if (amt > have + 1e-9) return log(`Only ${money(have)} USDC is free on ${from || 'your main account'}.`, 'bad');
  terminalState.busy = true;
  renderPerps();
  try {
    log(`Sign in your wallet to move ${amt} USDC ${toDex ? `to the ${dex} dex` : 'back to your main account'}…`);
    const a = {
      type: 'sendAsset',
      destination: terminalState.account.toLowerCase(),
      sourceDex: from,
      destinationDex: to,
      token: HL_USDC,
      amount: String(amt),
      fromSubAccount: '',
      nonce: Date.now(),
    };
    await HL.exchange(a, a.nonce, await HL.signUser(walletProvider(), terminalState.account, a));
    log(`Moved ${amt} USDC.`, 'ok');
  } catch (e) {
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  await loadUser().catch(refreshFailed);
  renderPerps();
}

// Deposit: native USDC on Arbitrum sent to Hyperliquid's bridge is credited to the sender in about a minute.
// Below 5 USDC it is lost forever (Hyperliquid docs), so smaller amounts are refused here.
async function depositHL() {
  const amt = +$('ppDepAmt').value || 0;
  if (amt < HL_MIN_DEPOSIT)
    return log(
      `Minimum deposit is ${HL_MIN_DEPOSIT} USDC. Smaller amounts are lost by Hyperliquid's bridge.`,
      'bad',
    );
  terminalState.busy = true;
  renderPerps();
  try {
    await switchChain(42161);
    const s = await signer(),
      me = await s.getAddress(),
      t = new ethers.Contract(ARB_USDC, [...ERC20, 'function transfer(address,uint256) returns (bool)'], s),
      v = ethers.parseUnits(String(amt), 6);
    const have = await t.balanceOf(me);
    if (have < v) throw new Error(`You have ${ethers.formatUnits(have, 6)} USDC on Arbitrum, not ${amt}.`);
    await send(`Deposit ${amt} USDC to Hyperliquid`, t, 'transfer', [HL_BRIDGE, v]);
    log('Deposit sent. It shows up on Hyperliquid in about a minute.', 'ok');
  } catch (e) {
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderPerps();
}

async function loadFills() {
  const owner = terminalState.account,
    sync = pp.sync;
  if (!owner || !sync || Date.now() - (sync.fillsAt ?? -Infinity) < 60000) return;
  sync.fillsAt = Date.now();
  await refreshHl(
    sync,
    'fills',
    () => HL.info({ type: 'userFills', user: owner.toLowerCase() }),
    (fills) => {
      pp.fills = fills.slice(0, 50);
    },
  );
}

// ---------- pool venue actions (GMX, gTrade on Arbitrum) ----------
async function poolOrder() {
  const r = selRow(),
    long = pp.side === 'long',
    usd = +$('ppSz').value || 0,
    lev = pp.lev;
  terminalState.busy = true;
  renderPerps();
  try {
    await (r.v === 'gmx' ? gmxOpen : gnsOpen)(r, { long, usd, lev, slip: pp.pslip });
    log(`Order sent. ${VENUES[r.v].name}'s keeper fills it at the oracle price in a few seconds.`, 'ok');
    setTimeout(
      () =>
        loadPools(true)
          .then(() => renderPerps())
          .catch(refreshFailed),
      6000,
    );
  } catch (e) {
    terminalState.batch = null;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  await loadPools(true).catch(refreshFailed);
  renderPerps();
}
async function poolClose(p) {
  terminalState.busy = true;
  renderPerps();
  try {
    await (p.v === 'gmx' ? gmxClose(p, { slip: pp.pslip }) : gnsClose(p));
    log(`Close sent. The keeper settles it in a few seconds; USDC comes back to your wallet.`, 'ok');
    setTimeout(
      () =>
        loadPools(true)
          .then(() => renderPerps())
          .catch(refreshFailed),
      6000,
    );
  } catch (e) {
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  await loadPools(true).catch(refreshFailed);
  renderPerps();
}

// ---------- live data: Hyperliquid streams with bounded REST fallback ----------
let ws = null,
  wsSubs = [],
  wsPing = null,
  wsRetry = null,
  wsFailures = 0,
  wsStart = 0;
const subsFor = () => {
  const row = selRow(),
    coin = row && chartSrc(row)?.hl;
  const subs = terminalState.account
    ? [{ type: 'allDexsClearinghouseState', user: terminalState.account.toLowerCase() }]
    : [];
  if (terminalState.account) {
    const user = terminalState.account.toLowerCase();
    for (const dex of new Set(['', curDex()])) subs.push({ type: 'openOrders', user, dex });
    if (pp.tab === 'hist') subs.push({ type: 'userFills', user });
  }
  if (coin) subs.push({ type: 'candle', coin, interval: pp.tf });
  if (isHl(row))
    subs.push(
      { type: 'trades', coin: row.id },
      { type: 'l2Book', coin: row.id },
      { type: 'activeAssetCtx', coin: row.id },
    );
  return subs;
};
let bookTimer = null,
  bookBusy = false,
  bookN = 0;
async function pollBook() {
  const r = selRow();
  if (bookBusy || document.visibilityState !== 'visible' || !r || isPool(r)) return;
  if (isHl(r) && pp.streamCoin === r.id && Date.now() - pp.bookAt < 8000) return;
  if (bookN++ % 4) return;
  bookBusy = true;
  const key = r.v + r.id;
  try {
    const b = isHl(r) ? (await HL.info({ type: 'l2Book', coin: r.id }))?.levels : await extBook(r);
    if (
      b &&
      key === pp.sel.v + pp.sel.id &&
      !(isHl(r) && pp.streamCoin === r.id && Date.now() - pp.bookAt < 8000)
    ) {
      pp.book = b;
      if (!bookRaf)
        bookRaf = requestAnimationFrame(() => {
          bookRaf = 0;
          renderBook();
          renderTicket();
        });
    }
  } catch (error) {
    console.warn('Order book delayed', userError(error));
  } finally {
    bookBusy = false;
  }
}
function wsSync() {
  const want = document.body.dataset.view === 'perps' && document.visibilityState === 'visible' ? subsFor() : [],
    k = (s) => JSON.stringify(s);
  if (!want.length) {
    if (ws) {
      ws.onclose = null;
      ws.close();
      ws = null;
      clearInterval(wsPing);
      wsSubs = [];
    }
    return;
  }
  if (wsRetry) return;
  if (!ws) {
    const wait = wsStart + 3000 - Date.now();
    if (wait > 0) {
      wsRetry = setTimeout(() => {
        wsRetry = null;
        wsSync();
      }, wait);
      return;
    }
    wsStart = Date.now();
    ws = new WebSocket('wss://api.hyperliquid.xyz/ws');
    wsSubs = [];
    ws.onopen = () => wsSync();
    ws.onmessage = (e) => {
      if (e.target !== ws) return;
      try {
        onWs(JSON.parse(e.data));
      } catch (error) {
        console.warn('Invalid market update', error);
      }
    };
    ws.onclose = () => {
      ws = null;
      clearInterval(wsPing);
      wsRetry = setTimeout(
        () => {
          wsRetry = null;
          wsSync();
        },
        Math.min(60000, 2000 * 2 ** wsFailures++) + Math.random() * 1000,
      );
    };
    wsPing = setInterval(() => ws?.readyState === 1 && ws.send('{"method":"ping"}'), 45e3);
    return;
  }
  if (ws.readyState !== 1) return; // onopen will call again
  for (const s of wsSubs)
    if (!want.some((w) => k(w) === k(s))) ws.send(JSON.stringify({ method: 'unsubscribe', subscription: s }));
  for (const s of want)
    if (!wsSubs.some((w) => k(w) === k(s))) ws.send(JSON.stringify({ method: 'subscribe', subscription: s }));
  wsSubs = want;
}
document.addEventListener('visibilitychange', wsSync);
let bookRaf = 0;
function onWs(msg) {
  const d = msg.data,
    r = selRow(),
    src = r && chartSrc(r);
  if (msg.channel === 'activeAssetCtx' && isHl(r) && d.coin === r.id && +d.ctx?.markPx > 0) {
    const m = market(d.coin);
    if (!m) return;
    wsFailures = 0;
    // Update only live fields. Never overwrite asset IDs or precision from a price stream.
    for (const field of ['markPx', 'midPx', 'oraclePx', 'funding', 'openInterest', 'dayNtlVlm', 'prevDayPx']) {
      if (d.ctx[field] != null && Number.isFinite(+d.ctx[field])) m[field] = d.ctx[field];
    }
    m.updated = Date.now();
    pp.mids[m.name] = d.ctx.midPx || m.markPx;
  } else if (
    msg.channel === 'openOrders' &&
    terminalState.account &&
    pp.sync &&
    d.user?.toLowerCase() === terminalState.account.toLowerCase()
  ) {
    const dex = d.dex,
      sync = pp.sync;
    if (
      !hlDexes().includes(dex) ||
      !Array.isArray(d.orders) ||
      !d.orders.every((o) => o?.coin && o.oid != null && o.sz && o.limitPx)
    )
      return;
    sync.pending.delete('orders:' + dex);
    sync.failed.delete('orders:' + dex);
    sync.checked.set('orders:' + dex, Date.now());
    sync.orders[dex] = d.orders;
    pp.orders = Object.values(sync.orders).flat();
    if (document.body.dataset.view === 'perps') renderPositions2();
  } else if (
    msg.channel === 'userFills' &&
    terminalState.account &&
    pp.sync &&
    d.user?.toLowerCase() === terminalState.account.toLowerCase() &&
    Array.isArray(d.fills)
  ) {
    const sync = pp.sync;
    sync.pending.delete('fills');
    sync.failed.delete('fills');
    sync.fillsAt = Date.now();
    const fills = new Map((d.isSnapshot ? [] : pp.fills).map((f) => [f.tid, f]));
    for (const f of d.fills) if (f?.tid != null && f.coin && f.time) fills.set(f.tid, f);
    pp.fills = [...fills.values()].sort((a, b) => b.time - a.time).slice(0, 50);
    if (document.body.dataset.view === 'perps') renderPositions2();
  } else if (msg.channel === 'l2Book' && isHl(r) && d.coin === r.id && d.levels?.length === 2) {
    pp.book = d.levels;
    pp.streamCoin = d.coin;
    pp.bookAt = Date.now();
    if (!bookRaf)
      bookRaf = requestAnimationFrame(() => {
        bookRaf = 0;
        renderBook();
        renderTicket();
      });
  } else if (
    msg.channel === 'allDexsClearinghouseState' &&
    terminalState.account &&
    d.user?.toLowerCase() === terminalState.account.toLowerCase() &&
    pp.sync
  ) {
    const sync = pp.sync;
    sync.streamAt ??= new Map();
    sync.missing ??= new Map();
    for (const [dex, state] of d.clearinghouseStates) {
      const previous = pp.dst[dex];
      if (
        !Array.isArray(state?.assetPositions) ||
        !Number.isFinite(state.time) ||
        state.time < previous?.time ||
        state.marginSummary?.accountValue == null ||
        !state.assetPositions.every(
          (x) => x?.position?.coin && typeof x.position.szi === 'string' && x.position.leverage,
        )
      )
        continue;
      // Require another snapshot to confirm a removal, just as in the REST path.
      const missing = previous?.assetPositions
        .filter((x) => !state.assetPositions.some((y) => y.position.coin === x.position.coin))
        .map((x) => x.position.coin)
        .join(',');
      if (missing && sync.missing.get(dex) !== missing) {
        sync.missing.set(dex, missing);
        continue;
      }
      sync.missing.delete(dex);
      sync.pending.delete('positions:' + dex);
      sync.failed.delete('positions:' + dex);
      sync.streamAt.set(dex, Date.now());
      pp.dst[dex] = state;
      if (!dex) pp.st = state;
    }
    if (document.body.dataset.view === 'perps') {
      renderPositions2();
      if (isHl(r)) renderTicket();
    }
  } else if (msg.channel === 'trades' && isHl(r) && d[0]?.coin === r.id) {
    pp.trades = [...d.slice().reverse(), ...pp.trades].slice(0, 60);
    pp.last = +d.at(-1).px;
    $('ppPrice').textContent = '$' + fmtPx(pp.last);
    if (pp.bookTab === 'trades') renderBook();
  } else if (msg.channel === 'candle' && src?.hl === d.s && d.i === pp.tf && tvC) {
    tvC.update(bar(d));
    tvV.update(vbar(d));
    legend(bar(d), true);
  }
}

// ---------- chart: candles + volume (TradingView lightweight-charts) ----------
let tv = null,
  tvC,
  tvV;
const TF_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const bar = (k) => ({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c });
const vbar = (k) => ({
  time: Math.floor(k.t / 1000),
  value: +k.v,
  color: +k.c >= +k.o ? 'rgba(75,210,156,.35)' : 'rgba(255,129,141,.35)',
});
const decOf = (px) => Math.max(0, Math.min(6, 4 - Math.floor(Math.log10(px || 1)))); // 5 significant figures
const dec = (m) =>
  m.szDecimals != null
    ? Math.max(0, Math.min(6 - m.szDecimals, 4 - Math.floor(Math.log10(+m.markPx || 1))))
    : decOf(m.px);
const localT = (t) => new Date(t * 1000);
let chartLoading = false,
  LightweightCharts;
function ensureChart() {
  if (tv || chartLoading) return;
  if (!LightweightCharts) {
    chartLoading = true;
    import('lightweight-charts')
      .then((charts) => {
        LightweightCharts = charts;
        chartLoading = false;
        renderPerps();
      })
      .catch(() => {
        chartLoading = false;
        log('Chart library unavailable.', 'warn');
      });
    return;
  }
  const theme = getComputedStyle($('ppTv'));
  const buy = theme.getPropertyValue('--buy').trim();
  const sell = theme.getPropertyValue('--sell').trim();
  tv = LightweightCharts.createChart($('ppTv'), {
    autoSize: true,
    layout: {
      background: { type: 'solid', color: 'transparent' },
      textColor: theme.getPropertyValue('--mute').trim(),
      fontFamily: 'JetBrains Mono, monospace',
      fontSize: 11,
    },
    grid: { vertLines: { color: 'rgba(255,255,255,.035)' }, horzLines: { color: 'rgba(255,255,255,.035)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,.08)' },
    crosshair: { mode: 0 },
    timeScale: {
      borderColor: 'rgba(255,255,255,.08)',
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (t, type) =>
        localT(t).toLocaleString(
          undefined,
          type < 3 ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hour12: false },
        ),
    },
    localization: {
      timeFormatter: (t) =>
        localT(t).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }),
    },
  });
  tvC = tv.addCandlestickSeries({
    upColor: buy,
    downColor: sell,
    borderVisible: false,
    wickUpColor: buy,
    wickDownColor: sell,
  });
  tvC.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.24 } });
  tvV = tv.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    lastValueVisible: false,
    priceLineVisible: false,
  });
  tvV.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  tv.subscribeCrosshairMove((e) => legend(e.seriesData?.get(tvC)));
}
let lastBar = null,
  chartDec = 2,
  chartName = '';
// live = the newest candle (kept for when the crosshair leaves the chart); otherwise the hovered candle
function legend(b, live) {
  if (live) lastBar = b;
  b = b || lastBar;
  if (!b) return;
  const f = (x) => x.toFixed(chartDec),
    ch = b.close - b.open,
    cls = ch >= 0 ? 'up' : 'dn';
  $('ppOhlc').innerHTML =
    `${esc(chartName)} · ${pp.tf} &nbsp; O <b class="${cls}">${f(b.open)}</b> H <b class="${cls}">${f(b.high)}</b> L <b class="${cls}">${f(b.low)}</b> C <b class="${cls}">${f(b.close)}</b> <b class="${cls}">${ch >= 0 ? '+' : ''}${f(ch)} (${((ch / b.open) * 100).toFixed(2)}%)</b>`;
}
const chartKey = (src) => (src ? (src.hl ? 'hl:' + src.hl : 'gmx:' + src.gmx) + ':' + pp.tf : 'none');
async function loadChart(r) {
  ensureChart();
  if (!tv) return;
  const src = chartSrc(r),
    key = chartKey(src);
  pp.chartFor = key;
  pp.chartAt = Date.now();
  $('ppChartNote').textContent = src?.via ? `Price chart from ${src.via} (same asset)` : '';
  if (!src) {
    tvC.setData([]);
    tvV.setData([]);
    $('ppOhlc').textContent = 'No price chart for this market.';
    return;
  }
  let c;
  if (src.hl)
    c = (
      await HL.info({
        type: 'candleSnapshot',
        req: { coin: src.hl, interval: pp.tf, startTime: Date.now() - TF_MS[pp.tf] * 300 },
      })
    ).map((k) => ({ ...bar(k), v: +k.v }));
  else
    c = (
      await (
        await venueFetch(
          `https://arbitrum-api.gmxinfra.io/prices/candles?tokenSymbol=${encodeURIComponent(src.gmx)}&period=${pp.tf}&limit=300`,
        )
      ).json()
    ).candles
      .reverse()
      .map(([t, o, h, l, cl]) => ({ time: t, open: o, high: h, low: l, close: cl }));
  if (pp.chartFor !== key || !c.length) return; // switched again while loading
  chartDec = decOf(c.at(-1).close);
  chartName = src.hl ? src.hl : src.gmx;
  tvC.applyOptions({ priceFormat: { type: 'price', precision: chartDec, minMove: 10 ** -chartDec } });
  tvC.setData(c);
  tvV.setData(
    src.hl
      ? c.map((k) => ({
          time: k.time,
          value: k.v,
          color: k.close >= k.open ? 'rgba(75,210,156,.35)' : 'rgba(255,129,141,.35)',
        }))
      : [],
  );
  legend(c.at(-1), true);
  tv.timeScale().setVisibleLogicalRange({ from: c.length - 120, to: c.length + 4 });
}

// ---------- render ----------
function renderPerps(fromTick) {
  $('poolPayout').hidden = !terminalState.account || !isPool(selRow());
  if (document.body.dataset.view !== 'perps') {
    clearInterval(pp.timer);
    pp.timer = null;
    clearInterval(bookTimer);
    bookTimer = null;
    wsSync();
    return;
  }
  if (!pp.timer) {
    pp.timer = setInterval(tick, timing.account);
    tick();
  }
  if (!bookTimer) {
    bookTimer = setInterval(pollBook, timing.book);
    pollBook();
  }
  renderPositions2();
  const r = selRow();
  if (!r) {
    $('ppStats').innerHTML = '<dd class="muted">Loading markets…</dd>';
    return;
  }
  if (isHl(r) && !market(r.id)) {
    loadMarkets(r.dex || '')
      .then(() => {
        if (!market(r.id)) {
          pp.sel = { v: 'hl', id: 'ETH' };
          pp.coin = 'ETH';
        }
        renderPerps();
      })
      .catch((e) => log(e.message, 'bad'));
    return;
  }
  const kind = VENUES[r.v].kind,
    view = $('perpsView');
  view.dataset.kind = kind;
  view.dataset.ext = canTrade(r) ? '' : '1';
  if (!isHl(r)) pp.bookTab = 'book';
  const ck = chartKey(chartSrc(r));
  // Hyperliquid candles stream over the websocket; GMX's don't, so those reload once a minute
  if (pp.chartFor !== ck || (fromTick && chartSrc(r)?.gmx && Date.now() - pp.chartAt > 60e3))
    loadChart(r).catch((e) => log('Chart: ' + e.message, 'bad'));
  wsSync();
  renderBar(r);
  if (!$('ppPick').hidden && !fromTick) renderPicker();
  if (isPool(r)) renderPool(r);
  else renderBook();
  renderTicket();
}

function renderBar(r) {
  const m = isHl(r) && market(r.id),
    V = VENUES[r.v];
  $('ppCoinIc').innerHTML = img(coinIcon(isHl(r) ? r.id : r.s), '', r.s);
  $('ppCoin').textContent = r.n + (r.v === 'gtrade' && r.s.includes('/') ? '' : '-USD');
  $('ppLevMax').textContent = r.lev ? r.lev + '×' : '';
  $('ppVenue').innerHTML =
    `<span class="vtag ${V.kind}">${esc(venueName(r))} · ${V.kind === 'pool' ? 'POOL' : 'ORDER BOOK'}</span>`;
  const mark = m ? +m.markPx : r.px,
    chg = m ? mark / +m.prevDayPx - 1 : r.ch;
  if (!pp.last || !isHl(r)) $('ppPrice').textContent = '$' + fmtPx(m ? +m.midPx || mark : r.px);
  const st = [];
  if (m) st.push(['Mark', fmtPx(mark)], ['Oracle', fmtPx(+m.oraclePx)]);
  if (chg != null) st.push(['24h change', sgn(chg, pct), chg >= 0 ? 'up' : 'dn']);
  if (r.vol != null || m) st.push(['24h volume', fmtUsd(m ? +m.dayNtlVlm : r.vol), '', 'hide-xs']);
  if (isPool(r)) st.push(['Open interest L / S', `${fmtUsd(r.pool.oiL)} / ${fmtUsd(r.pool.oiS)}`, '', 'hide-xs']);
  else if (r.oi != null || m) st.push(['Open interest', fmtUsd(m ? +m.openInterest * mark : r.oi), '', 'hide-xs']);
  if (m)
    st.push([
      'Funding / 1h',
      (+m.funding * 100).toFixed(4) + '%',
      +m.funding >= 0 ? 'up' : 'dn',
      '',
      'Paid every hour; positive means longs pay shorts',
    ]);
  st.push([
    'Long / short per year',
    `${yr(r.fl)} / ${yr(r.fs)}`,
    '',
    '',
    isPool(r)
      ? 'Funding + borrow fee, yearly. Negative = that side earns.'
      : 'Funding, yearly. Negative = that side earns.',
  ]);
  $('ppStats').innerHTML = st
    .map(
      ([k, v, cls = '', hide = '', t = '']) =>
        `<div class="${hide}"${t ? ` title="${esc(t)}"` : ''}><dt>${k}</dt><dd class="${cls}">${v}</dd></div>`,
    )
    .join('');
  renderVenueCosts(r);
}

function venueFees() {
  return { hl: pp.fee, builder: useBuilder() ? BUILDER_F / 1e5 : 0 };
}
function costLabel(usd) {
  if (usd == null) return '—';
  if (usd && Math.abs(usd) < 0.01) return (usd < 0 ? '−' : '') + '<$0.01';
  return (
    (usd < 0 ? '−' : '') +
    '$' +
    Math.abs(usd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}
function renderVenueCosts(r) {
  const size = +$('ppSz').value || 0,
    long = pp.side === 'long';
  const ranked = rankVenues(sibs(r), long, size, venueFees());
  const first = ranked[0],
    best = first && !first.reason ? first : null;
  const heading = (long ? 'Long ' : 'Short ') + r.s + ' · ' + money(size);
  $('ppVenues').innerHTML =
    `<span class="muted">${esc(heading)}</span>` +
    ranked
      .map((item) => {
        const { row, fee, daily, depth, reason } = item;
        const liquidity = (row.v === 'gmx' ? 'Pool capacity ' : 'Open interest + 24h volume ') + fmtUsd(depth);
        const hint = [
          reason,
          liquidity,
          'Annual holding rate ' + yr(long ? row.fl : row.fs),
          canTrade(row) ? '' : 'External venue',
        ]
          .filter(Boolean)
          .join(' · ');
        return `<button type="button" class="vchip ${row === r ? 'on' : ''} ${canTrade(row) ? '' : 'ext'}" data-v="${row.v}" data-id="${esc(row.id)}" title="${esc(hint)}">
      ${item === best ? '★ ' : ''}${esc(venueName(row))}${canTrade(row) ? '' : ' ↗'}
      <small>${size > 0 ? esc(costLabel(fee)) + ' open · ' + esc(costLabel(daily)) + '/day' : 'Enter a size'}</small></button>`;
      })
      .join('') +
    `<span class="muted rec-why">${best ? '★ ' + esc(venueName(best.row)) + (canTrade(best.row) ? '' : ' (external)') : size > 0 ? 'No qualifying venue' : 'Enter a size to compare'} · Estimated opening fee, then daily funding and liquidity. Negative daily cost earns funding.</span>`;
}

function renderBook() {
  const r = selRow();
  if (!r) return;
  document.querySelectorAll('#ppBookTabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.t === pp.bookTab);
    b.hidden = b.dataset.t === 'trades' && !isHl(r);
  });
  const m = isHl(r) ? market(r.id) : null,
    name = r.n,
    d = m ? dec(m) : decOf(r.px),
    f = (x) => (+x).toFixed(d),
    sz = (x) => (+x).toLocaleString(undefined, { maximumFractionDigits: m ? m.szDecimals : 4 });
  if (pp.bookTab === 'trades') {
    $('ppObHead').innerHTML = `<span>Price</span><span>Size (${esc(name)})</span><span>Time</span>`;
    $('ppBook').innerHTML =
      `<div class="trades">${pp.trades.map((t) => `<div class="row ${t.side === 'B' ? 'bid' : 'ask'}" style="--w:0%"><span>${f(t.px)}</span><span>${sz(t.sz)}</span><span class="muted">${new Date(t.time).toLocaleTimeString(undefined, { hour12: false })}</span></div>`).join('') || '<p class="muted" style="padding:12px">Waiting for trades…</p>'}</div>`;
    return;
  }
  $('ppObHead').innerHTML = `<span>Price</span><span>Size (${esc(name)})</span><span>Total (${esc(name)})</span>`;
  if (!pp.book) {
    $('ppBook').innerHTML =
      `<p class="muted" style="padding:12px">Loading ${esc(VENUES[r.v].name)} order book…</p>`;
    return;
  }
  const N = 11,
    cum = (l) => {
      let t = 0;
      return l.slice(0, N).map((x) => ({ ...x, tot: (t += +x.sz) }));
    };
  const bids = cum(pp.book[0]),
    asks = cum(pp.book[1]),
    max = Math.max(bids.at(-1)?.tot || 0, asks.at(-1)?.tot || 0) || 1;
  const row = (x, cls) =>
    `<div class="row ${cls}" data-px="${x.px}" style="--w:${((x.tot / max) * 100).toFixed(1)}%"><span>${f(x.px)}</span><span>${sz(x.sz)}</span><span>${sz(x.tot)}</span></div>`;
  const bb = +bids[0]?.px,
    ba = +asks[0]?.px,
    spread = ba - bb;
  $('ppBook').innerHTML =
    asks
      .slice()
      .reverse()
      .map((x) => row(x, 'ask'))
      .join('') +
    `<div class="spread"><span>Mid ${f((ba + bb) / 2)}</span><span>Spread ${f(spread)} (${((spread / ba) * 100).toFixed(3)}%)</span></div>` +
    bids.map((x) => row(x, 'bid')).join('');
}

// pool panel: who's long vs short, what the pool can still take, and what holding costs on each side
function renderPool(r) {
  const p = r.pool,
    tot = p.oiL + p.oiS || 1,
    gmx = r.v === 'gmx';
  const line = (k, v, cls = '', t = '') =>
    `<div class="kv"${t ? ` title="${esc(t)}"` : ''}><span>${k}</span><b class="num ${cls}">${v}</b></div>`;
  $('ppPool').innerHTML = `
    <div class="pool-skew"><div class="lbl"><span class="up">Longs ${fmtUsd(p.oiL)}</span><span class="dn">Shorts ${fmtUsd(p.oiS)}</span></div>
      <div class="bar"><i style="width:${((p.oiL / tot) * 100).toFixed(1)}%"></i></div>
      <p class="muted">${p.oiL > p.oiS ? 'More longs than shorts: longs pay funding to shorts.' : p.oiS > p.oiL ? 'More shorts than longs: shorts pay funding to longs.' : 'Balanced.'}</p></div>
    <h4>Holding cost, per year</h4>
    ${line('Funding · long / short', `${yr(p.fundL)} / ${yr(p.fundS)}`, '', 'Negative = that side earns it')}
    ${line('Borrow fee · long / short', gmx ? `${yr(p.borL)} / ${yr(p.borS)}` : `${yr(p.bor)} / ${yr(p.bor)}`, '', 'Paid to liquidity providers for the pool capacity you use')}
    ${line('Net · long / short', `${yr(r.fl)} / ${yr(r.fs)}`)}
    <h4>Pool</h4>
    ${gmx ? line('Room for new longs', fmtUsd(p.liqL)) + line('Room for new shorts', fmtUsd(p.liqS)) + line('Pool', esc(p.name)) : line('Spread', (p.spread * 100).toFixed(3) + '%') + line('Min position', money(p.minPos))}
    ${line('Open / close fee', gmx ? '0.04–0.06% + price impact' : (p.fee * 100).toFixed(3) + '% each')}
    ${line('Max leverage', r.lev + '×')}
    <p class="fine">No order book: you trade against the ${esc(VENUES[r.v].name)} liquidity pool at the oracle price. Your transaction queues the order and a keeper fills it a few seconds later; if the price moves past your slippage it's cancelled and refunded.</p>`;
}

// slippage for a market order of `coins`, walking the book from the best price
function slip(coins, buy) {
  const lv = pp.book?.[buy ? 1 : 0];
  if (!lv?.length || !coins) return 0;
  let left = coins,
    cost = 0;
  for (const x of lv) {
    const q = Math.min(left, +x.sz);
    cost += q * +x.px;
    left -= q;
    if (left <= 0) break;
  }
  if (left > 0) return null; // deeper than the visible book
  const best = +lv[0].px,
    avg = cost / coins;
  return Math.abs(avg / best - 1);
}

function renderTicket() {
  const r = selRow();
  if (!r) return;
  if (!canTrade(r)) return renderExtTicket(r);
  if (isPool(r)) return renderPoolTicket(r);
  const m = market(r.id);
  if (!m) return;
  const dex = m.dex || '';
  const lev = $('ppLev');
  lev.min = 1;
  lev.max = m.maxLeverage;
  pp.lev = Math.max(1, Math.min(pp.lev, m.maxLeverage));
  lev.value = pp.lev;
  lev.style.setProperty('--p', ((pp.lev - 1) / Math.max(1, m.maxLeverage - 1)) * 100 + '%');
  $('ppLevX').textContent = $('ppLevChip').textContent = pp.lev + '×';
  $('ppMode').textContent = m.onlyIsolated ? 'Isolated' : 'Cross';
  $('ppLevLbl').textContent = `Leverage · ${m.onlyIsolated ? 'isolated' : 'cross'}`;
  document.querySelectorAll('#ppSide button').forEach((b) => b.classList.toggle('on', b.dataset.v === pp.side));
  document.querySelectorAll('#ppType button').forEach((b) => b.classList.toggle('on', b.dataset.v === pp.type));
  $('ppType').hidden = false;
  $('ppPxF').hidden = pp.type !== 'limit';
  $('ppReduceW').hidden = false;
  $('ppSlipF').hidden = true;
  const avail = hlAvail(dex),
    maxUsd = avail * pp.lev;
  const posi = hlPositions().find((p) => p.coin === m.name);
  $('ppAvailL').textContent = dex ? `Available on ${dex}` : 'Available to trade';
  $('ppAvail').textContent = money(avail).replace('$', '') + ' USDC';
  $('ppAddFunds').hidden = false;
  $('ppCurPos').innerHTML = posi
    ? `<span class="${+posi.szi > 0 ? 'up' : 'dn'}">${esc(posi.szi)} ${esc(r.n)}</span>`
    : `0 ${esc(r.n)}`;
  $('ppMaxSz').textContent = terminalState.account && pp.st ? `max ${money(maxUsd)}` : '';
  const usd = +$('ppSz').value || 0,
    mid = midOf(m),
    px = pp.type === 'limit' ? +$('ppPx').value || mid : mid,
    long = pp.side === 'long';
  const pr = $('ppPctR');
  pr.value = maxUsd ? Math.min(100, Math.round((usd / maxUsd) * 100)) : 0;
  pr.style.setProperty('--p', pr.value + '%');
  const mm = 1 / (2 * m.maxLeverage),
    liq = long ? px * (1 - 1 / pp.lev + mm) : px * (1 + 1 / pp.lev - mm);
  // HIP-3 fees: the deployer can scale them (×2 at scale 1); growth-mode markets charge 10% of that
  const rate = hlRate(m, pp.fee);
  const coins = px ? usd / px : 0,
    sl = pp.type === 'market' ? slip(coins, long) : 0,
    fee = usd * (rate + (useBuilder() ? BUILDER_F / 1e5 : 0));
  $('ppSum').innerHTML = `
    <div><dt title="Isolated estimate; cross margin uses your whole balance, so it sits further away">Liquidation price ≈</dt><dd>${usd ? fmtPx(liq) : '—'}</dd></div>
    <div><dt>Order value</dt><dd>${money(usd)} · ${coins.toFixed(Math.min(6, m.szDecimals))} ${esc(r.n)}</dd></div>
    <div><dt>Margin required</dt><dd>${money(usd / pp.lev)}</dd></div>
    <div><dt>Slippage</dt><dd class="${sl > 0.005 ? 'dn' : ''}">${pp.type !== 'market' ? '—' : sl == null ? 'deeper than book' : `Est ${(sl * 100).toFixed(3)}% / Max ${MKT_SLIP * 100}%`}</dd></div>
    <div><dt>Fees</dt><dd>${money(fee)}</dd></div>`;
  const go = $('ppGo'),
    noFunds = terminalState.account && pp.st && hlEquity() === 0,
    short = !$('ppReduce').checked && usd / pp.lev > avail + 1e-9;
  go.className = 'cta ' + (ready() && !noFunds ? pp.side : '');
  go.disabled = terminalState.busy || (ready() && !noFunds && (usd < 10 || (short && !dex)));
  go.textContent = terminalState.busy
    ? 'Waiting…'
    : !terminalState.account
      ? 'Connect wallet'
      : noFunds
        ? 'Deposit USDC to start trading'
        : !ready()
          ? 'Enable trading (one-time setup)'
          : usd < 10
            ? 'Minimum order is $10'
            : short
              ? dex
                ? `Move USDC to ${dex} first (below)`
                : 'Not enough margin'
              : `${long ? 'Buy / Long' : 'Sell / Short'} ${r.n}`;
  if (short && dex && ready()) go.disabled = true;
  go.onclick = !terminalState.account
    ? connect
    : noFunds
      ? () => openFunding(Funding.hyper())
      : !ready()
        ? enableTrading
        : placeOrder;
  $('ppFine').textContent =
    `Fees: Hyperliquid ${(rate * 100).toFixed(4)}%${useBuilder() || (pp.builderOk && !ready()) ? ` + Vess ${BUILDER_MAX}` : ''}${dex ? ` (the ${dex} dex sets its own fee scale)` : ''}. ` +
    'Your trading key can place orders but never withdraw.';
  $('ppDep').hidden = !terminalState.account;
  $('ppDepGo').disabled = terminalState.busy;
  // HIP-3: separate margin per dex (unless the account is in unified mode)
  const mv = $('ppMove');
  mv.hidden = !terminalState.account || !dex || pp.unified;
  if (!mv.hidden) {
    $('ppMvTxt').innerHTML =
      `<b style="color:var(--fg)">${esc(dex)} dex margin</b><br>HIP-3 markets keep their own USDC balance. Main account: <b class="num">${money(hlAvail(''))}</b> free · ${esc(dex)}: <b class="num">${money(avail)}</b> free. Moving is a free wallet signature.`;
    if (!$('ppMvAmt').value && short) $('ppMvAmt').value = Math.ceil(usd / pp.lev - avail + 1);
    $('ppMvTo').textContent = `Move to ${dex}`;
    $('ppMvTo').disabled = $('ppMvBack').disabled = terminalState.busy;
  }
}

function renderPoolTicket(r) {
  const p = r.pool,
    V = VENUES[r.v],
    minLev = p.minLev || 1,
    maxLev = r.lev,
    long = pp.side === 'long';
  const lev = $('ppLev');
  lev.min = Math.ceil(minLev);
  lev.max = maxLev;
  pp.lev = Math.max(Math.ceil(minLev), Math.min(pp.lev, maxLev));
  lev.value = pp.lev;
  lev.style.setProperty('--p', ((pp.lev - lev.min) / Math.max(1, maxLev - lev.min)) * 100 + '%');
  $('ppLevX').textContent = $('ppLevChip').textContent = pp.lev + '×';
  $('ppMode').textContent = 'Isolated';
  $('ppLevLbl').textContent = 'Leverage · isolated';
  document.querySelectorAll('#ppSide button').forEach((b) => b.classList.toggle('on', b.dataset.v === pp.side));
  $('ppType').hidden = true;
  $('ppPxF').hidden = true;
  $('ppReduceW').hidden = true;
  $('ppMove').hidden = true;
  $('ppDep').hidden = true;
  $('ppSlipF').hidden = false;
  document.querySelectorAll('#ppSlip button').forEach((b) => b.classList.toggle('on', +b.dataset.s === pp.pslip));
  const bal = pp.pool.usdc,
    usd = +$('ppSz').value || 0,
    col = usd / pp.lev,
    maxUsd = (bal || 0) * pp.lev;
  $('ppAvailL').textContent = 'Wallet on Arbitrum';
  $('ppAvail').textContent = terminalState.account
    ? bal == null
      ? '…'
      : money(bal).replace('$', '') + ' USDC'
    : '—';
  $('ppAddFunds').hidden = false;
  const mine = pp.pool.pos.filter((x) => x.v === r.v && x.n === r.n);
  $('ppCurPos').innerHTML = mine.length
    ? mine
        .map((x) => `<span class="${x.long ? 'up' : 'dn'}">${x.long ? 'Long' : 'Short'} ${money(x.size)}</span>`)
        .join(' · ')
    : `0 ${esc(r.n)}`;
  $('ppMaxSz').textContent = terminalState.account && bal != null ? `max ${money(maxUsd)}` : '';
  const pr = $('ppPctR');
  pr.value = maxUsd ? Math.min(100, Math.round((usd / maxUsd) * 100)) : 0;
  pr.style.setProperty('--p', pr.value + '%');
  const fee = usd * entryRate(r),
    liq = long ? r.px * (1 - 0.9 / pp.lev) : r.px * (1 + 0.9 / pp.lev);
  const day = (usd * ((long ? r.fl : r.fs) || 0)) / 365;
  $('ppSum').innerHTML = `
    <div><dt title="Rough: before fees and funding">Liquidation price ≈</dt><dd>${usd ? fmtPx(liq) : '—'}</dd></div>
    <div><dt>Position</dt><dd>${money(usd)} · ${(usd / r.px).toPrecision(4)} ${esc(r.n)}</dd></div>
    <div><dt>Collateral (USDC)</dt><dd>${money(col)}</dd></div>
    <div><dt>Open fee ≈</dt><dd>${money(fee)}</dd></div>
    ${r.v === 'gmx' ? '<div><dt title="Paid in ETH with the order; GMX refunds what the keeper doesn\'t use">Keeper fee (mostly refunded)</dt><dd>~0.0002 ETH</dd></div>' : ''}
    <div><dt title="Funding + borrow at today\'s rates">Holding cost / day</dt><dd class="${day > 0 ? 'dn' : 'up'}">${day > 0 ? '' : '+'}${money(Math.abs(day))}</dd></div>`;
  const go = $('ppGo'),
    tooSmall = r.v === 'gtrade' && usd < p.minPos,
    noBal = bal != null && col > bal + 1e-9,
    roomOut = r.v === 'gmx' && usd > (long ? p.liqL : p.liqS);
  go.className = 'cta ' + (terminalState.account ? pp.side : '');
  go.disabled = !!terminalState.account && (terminalState.busy || !usd || tooSmall || noBal || roomOut);
  go.textContent = terminalState.busy
    ? 'Waiting…'
    : !terminalState.account
      ? 'Connect wallet'
      : !usd
        ? 'Enter a size'
        : tooSmall
          ? `Minimum position is ${money(p.minPos)}`
          : noBal
            ? 'Not enough USDC on Arbitrum'
            : roomOut
              ? `Pool has room for ${fmtUsd(long ? p.liqL : p.liqS)}`
              : `${long ? 'Long' : 'Short'} ${r.n} on ${V.name}`;
  go.onclick = !terminalState.account ? connect : poolOrder;
  $('ppFine').textContent =
    `${V.name} on Arbitrum: one wallet confirmation (approve USDC + order${r.v === 'gmx' ? ' + keeper fee' : ''}), filled by a keeper at the oracle price within your ${(pp.pslip * 100).toFixed(1)}% slippage. No Vess fee.`;
}

function renderExtTicket(r) {
  const V = VENUES[r.v],
    long = pp.side === 'long',
    rec = recommend(sibs(r).filter(canTrade), long, +$('ppSz').value, venueFees());
  document.querySelectorAll('#ppSide button').forEach((b) => b.classList.toggle('on', b.dataset.v === pp.side));
  $('ppExt').innerHTML = `<b style="color:var(--fg)">${esc(V.name)} is view-only in Vess</b>
    <p class="muted">Live market data and order book from ${esc(V.name)}. Orders there need an account on their app.</p>
    <a class="cta" href="${esc(V.url(r))}" target="_blank" rel="noopener">Trade ${esc(r.n)} on ${esc(V.name)} ↗</a>
    ${rec ? `<button type="button" class="btn" id="ppExtRec">${long ? 'Long' : 'Short'} ${esc(r.s)} on ${esc(venueName(rec.row))}<br><small>${esc(costLabel(rec.fee))} estimated open fee</small></button>` : ''}`;
  if (rec) $('ppExtRec').onclick = () => pickRow(rec.row);
}

function renderPositions2() {
  const pos = hlPositions(),
    avail = hlAvail(''),
    pools = pp.pool.pos,
    pend = pp.pool.pending;
  const failed = pp.sync?.failed || new Set();
  const delayed = [...failed].filter((key) => key.startsWith('positions:')).map((key) => key.slice(10) || 'main');
  const ordersDelayed = pp.pool.errors?.length || [...failed].some((key) => key.startsWith('orders:'));
  const loading = pp.pool.loading || hlDexes().some((d) => !pp.dst[d]);
  const loadingOrders = !pp.sync?.orders[''] || !pp.sync?.orders[curDex()];
  const poolErrors = pp.pool.errors || [];
  const notices = [];
  if (poolErrors.length) notices.push(poolErrors.join(', ') + ' delayed. Showing last known values. Retrying…');
  if (delayed.length)
    notices.push(
      `Hyperliquid updates delayed (${delayed.join(', ')}). ${pos.length ? 'Showing last known positions. ' : ''}Retrying…`,
    );
  if (failed.has('spot')) notices.push('USDC balance delayed. Retrying…');
  if (failed.has('settings')) notices.push('Account settings delayed. Retrying…');
  if (failed.has('fills') && pp.tab === 'hist') notices.push('Trade history delayed. Retrying…');
  if (ordersDelayed && pp.tab === 'ord') notices.push('Open orders delayed. Retrying…');
  $('ppSync').hidden = !terminalState.account || !notices.length;
  $('ppSync').textContent = notices.join(' ');
  const names = { pos: 'Positions', ord: 'Open orders', hist: 'Trade history' };
  const counts = {
    pos: pos.length + pools.length || (loading || delayed.length || poolErrors.length ? null : 0),
    ord: pp.orders.length + pend.length || (loadingOrders || ordersDelayed ? null : 0),
    hist: null,
  };
  document.querySelectorAll('#ppTabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.t === pp.tab);
    b.textContent =
      names[b.dataset.t] +
      (counts[b.dataset.t] != null && terminalState.account ? ` (${counts[b.dataset.t]})` : '');
  });
  $('ppEq').textContent = pp.st
    ? `Hyperliquid equity ${money(hlEquity())} · Available ${money(avail)}${pp.pool.usdc != null ? ` · Arbitrum wallet ${money(pp.pool.usdc)} USDC` : ''}`
    : '';
  const empty = (t, cta) =>
    `<tr><td colspan="8" class="empty" style="text-align:center"><b style="color:var(--fg)">${t}</b>${cta ? `<br><span class="muted">${cta}</span>` : ''}</td></tr>`;
  const vt = (v, dex) =>
    `<span class="vtag sm">${esc(v === 'hl' ? (dex ? 'HL·' + dex : 'Hyperliquid') : VENUES[v].name)}</span>`;
  if (pp.tab === 'pos') {
    $('ppHead').innerHTML =
      `<tr><th>Market</th><th class="r">Size</th><th class="r hide-sm">Entry</th><th class="r hide-sm">Mark</th><th class="r">PnL (ROE)</th><th class="r hide-sm hide-md">Liq. price</th><th class="r hide-sm hide-md">Margin</th><th></th></tr>`;
    const hlRows = pos.map((p, i) => {
      const long = +p.szi > 0,
        mk = market(p.coin),
        pnl = +p.unrealizedPnl,
        dex = p.coin.includes(':') ? p.coin.split(':')[0] : '';
      return `<tr><td><b>${esc(dex ? p.coin.split(':')[1] : p.coin)}</b> <span class="side-tag ${long ? 'long' : 'short'}">${long ? 'LONG' : 'SHORT'} ${p.leverage.value}×</span> ${vt('hl', dex)}</td>
        <td class="r num">${esc(p.szi.replace('-', ''))}<br><small class="muted">${money(+p.positionValue)}</small></td>
        <td class="r num hide-sm">${fmtPx(+p.entryPx)}</td><td class="r num hide-sm">${fmtPx(mk ? +mk.markPx : NaN)}</td>
        <td class="r num ${pnl >= 0 ? 'up' : 'dn'}">${sgn(pnl, money)}<br><small>${sgn(+p.returnOnEquity, pct)}</small></td>
        <td class="r num hide-sm hide-md">${p.liquidationPx ? fmtPx(+p.liquidationPx) : '—'}</td><td class="r num hide-sm hide-md">${money(+p.marginUsed)}</td>
        <td class="r"><button class="btn btn-sm" data-cp="${i}" ${terminalState.busy || !ready() ? 'disabled' : ''}>Close</button></td></tr>`;
    });
    const poolRows = pools.map(
      (
        p,
        i,
      ) => `<tr><td><b>${esc(p.n)}</b> <span class="side-tag ${p.long ? 'long' : 'short'}">${p.long ? 'LONG' : 'SHORT'}${p.lev ? ' ' + p.lev.toFixed(1) + '×' : ''}</span> ${vt(p.v)}</td>
        <td class="r num">${money(p.size)}</td><td class="r num hide-sm">${fmtPx(p.entry)}</td><td class="r num hide-sm">${fmtPx(p.px)}</td>
        <td class="r num ${p.pnl >= 0 ? 'up' : 'dn'}">${sgn(p.pnl, money)}<br><small class="muted">before fees</small></td><td class="r num hide-sm hide-md">—</td>
        <td class="r num hide-sm hide-md">${p.col != null ? money(p.col) + (p.colSym && p.colSym !== 'USDC' ? ' ' + p.colSym : '') : '—'}</td>
        <td class="r"><button class="btn btn-sm" data-cl="${i}" ${terminalState.busy ? 'disabled' : ''}>Close</button></td></tr>`,
    );
    $('ppRows').innerHTML = !terminalState.account
      ? empty('Connect your wallet', 'to see your positions on Hyperliquid, GMX and gTrade.')
      : hlRows.length || poolRows.length
        ? [...hlRows, ...poolRows].join('')
        : delayed.length
          ? empty('Waiting for Hyperliquid…')
          : loading
            ? empty('Loading positions…')
            : poolErrors.length
              ? empty('Waiting for venue updates…')
              : empty('No positions open', 'Open a long or short to start trading.');
    document.querySelectorAll('button[data-cp]').forEach((b) => (b.onclick = () => closePerp(pos[+b.dataset.cp])));
    document
      .querySelectorAll('button[data-cl]')
      .forEach((b) => (b.onclick = () => poolClose(pools[+b.dataset.cl])));
  } else if (pp.tab === 'ord') {
    $('ppHead').innerHTML =
      `<tr><th>Market</th><th>Side</th><th class="r">Price</th><th class="r">Size</th><th class="r hide-sm">Value</th><th class="hide-sm">Type</th><th></th><th></th></tr>`;
    const rows = [
      ...pp.orders.map(
        (o, i) => `<tr>
        <td><b>${esc(o.coin)}</b> ${vt('hl')}</td><td><span class="side-tag ${o.side === 'B' ? 'long' : 'short'}">${o.side === 'B' ? 'BUY' : 'SELL'}</span></td>
        <td class="r num">${fmtPx(+o.limitPx)}</td><td class="r num">${esc(o.sz)}</td><td class="r num hide-sm">${money(+o.sz * +o.limitPx)}</td>
        <td class="hide-sm">${esc(o.orderType || 'Limit')}${o.reduceOnly ? ' · reduce' : ''}</td><td></td>
        <td class="r"><button class="btn btn-sm" data-co="${i}" ${terminalState.busy || !ready() ? 'disabled' : ''}>Cancel</button></td></tr>`,
      ),
      ...pend.map(
        (
          o,
        ) => `<tr><td><b>${esc(o.n)}</b> ${vt(o.v)}</td><td><span class="side-tag ${o.long ? 'long' : 'short'}">${o.open ? 'OPEN' : 'CLOSE'} ${o.long ? 'LONG' : 'SHORT'}</span></td>
        <td class="r num">market</td><td class="r num">${money(o.size)}</td><td class="r num hide-sm">${money(o.size)}</td><td class="hide-sm">Waiting for keeper</td><td></td><td></td></tr>`,
      ),
    ];
    $('ppRows').innerHTML = !terminalState.account
      ? empty('Connect your wallet', 'to see open orders.')
      : rows.join('') || empty(loadingOrders || ordersDelayed ? 'Loading open orders…' : 'No open orders');
    document
      .querySelectorAll('button[data-co]')
      .forEach((b) => (b.onclick = () => cancelOrder(pp.orders[+b.dataset.co])));
  } else {
    $('ppHead').innerHTML =
      `<tr><th>Time</th><th>Market</th><th>Side</th><th class="r">Price</th><th class="r">Size</th><th class="r hide-sm">Fee</th><th class="r hide-sm">Closed PnL</th><th></th></tr>`;
    $('ppRows').innerHTML = !terminalState.account
      ? empty('Connect your wallet', 'to see your trades.')
      : !pp.fills.length
        ? empty('No Hyperliquid trades yet')
        : pp.fills
            .map(
              (t) => `<tr>
        <td class="num">${new Date(t.time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</td><td><b>${esc(t.coin)}</b></td>
        <td><span class="side-tag ${t.side === 'B' ? 'long' : 'short'}">${esc(t.dir || (t.side === 'B' ? 'Buy' : 'Sell'))}</span></td>
        <td class="r num">${fmtPx(+t.px)}</td><td class="r num">${esc(t.sz)}</td><td class="r num hide-sm">${money(+t.fee)}</td>
        <td class="r num hide-sm ${+t.closedPnl >= 0 ? 'up' : 'dn'}">${+t.closedPnl ? sgn(+t.closedPnl, money) : '—'}</td><td></td></tr>`,
            )
            .join('');
  }
}

// ---------- market picker: every venue, grouped by asset, sortable ----------
const SUBS = { all: 'All', equities: 'Equities', commodities: 'Commodities', indices: 'Indices', fx: 'FX' };
function pickList() {
  const P = pp.pick,
    query = P.q.trim().toUpperCase(),
    long = pp.side === 'long';
  const q = ['SP500', 'S&P500', 'S&P 500'].includes(query) ? 'US500' : query;
  const size = +$('ppSz').value,
    fees = venueFees();
  let rows = aggRows();
  if (P.venue !== 'all') rows = rows.filter((r) => r.v === P.venue);
  if (P.tab === 'crypto') rows = rows.filter((r) => r.c === 'crypto');
  else if (P.tab === 'tradfi') rows = rows.filter((r) => r.c !== 'crypto');
  else if (P.tab === 'fav') rows = rows.filter((r) => pp.favs.has(r.s));
  if (P.tab !== 'crypto' && P.sub !== 'all') rows = rows.filter((r) => r.c === P.sub);
  if (q) rows = rows.filter((r) => r.s.includes(q) || r.n.toUpperCase().includes(q));
  let list;
  if (P.venue === 'all') {
    // one line per asset across venues
    const g = new Map();
    for (const r of rows) (g.get(r.s) || g.set(r.s, []).get(r.s)).push(r);
    list = [...g].map(([s, rs]) => {
      const deep = rs.reduce((a, b) => (depthOf(b, long) > depthOf(a, long) ? b : a)),
        rec = recommend(rs, long, size, fees);
      const pick = rec?.row || deep,
        sum = (k) => (rs.some((r) => r[k] != null) ? rs.reduce((a, r) => a + (r[k] || 0), 0) : null);
      return {
        s,
        n: deep.n,
        c: deep.c,
        rows: rs,
        row: pick,
        px: pick.px,
        ch: pick.ch,
        vol: sum('vol'),
        oi: sum('oi'),
        f: long ? pick.fl : pick.fs,
        lev: Math.max(...rs.map((r) => r.lev || 0)) || null,
        rec,
      };
    });
  } else
    list = rows.map((r) => ({
      s: r.s,
      n: r.n,
      c: r.c,
      rows: [r],
      row: r,
      px: r.px,
      ch: r.ch,
      vol: r.vol,
      oi: r.oi,
      f: long ? r.fl : r.fs,
      lev: r.lev,
    }));
  const k = P.sort,
    d = P.dir,
    val = (x) => (k === 'name' ? x.s : x[k]);
  return list.sort((a, b) => {
    const x = val(a),
      y = val(b);
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * d;
  });
}
function renderPicker() {
  const P = pp.pick,
    long = pp.side === 'long';
  document.querySelectorAll('#ppPkTabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === P.tab));
  $('ppPkSubs').hidden = P.tab === 'crypto' || P.tab === 'fav';
  $('ppPkSubs').innerHTML = Object.entries(SUBS)
    .map(([k, v]) => `<button type="button" data-sub="${k}" class="${P.sub === k ? 'on' : ''}">${v}</button>`)
    .join('');
  $('ppPkVen').innerHTML = [['all', 'All venues'], ...Object.entries(VENUES).map(([k, v]) => [k, v.name])]
    .map(([k, v]) => `<button type="button" data-ven="${k}" class="${P.venue === k ? 'on' : ''}">${v}</button>`)
    .join('');
  const col = (k, t, cls = '') =>
    `<button type="button" class="${cls} ${P.sort === k ? 'on' : ''}" data-sort="${k}">${t}${P.sort === k ? (P.dir < 0 ? ' ↓' : ' ↑') : ''}</button>`;
  $('ppPkHead').innerHTML =
    `<span></span>${col('name', 'Asset', 'l')}${col('px', 'Price')}${col('ch', '24h change', 'hide-sm')}${col('vol', '24h volume', 'hide-sm')}${col('oi', 'Open interest', 'hide-md')}${col('f', `Funding · ${long ? 'long' : 'short'} / yr`)}<span class="l hide-sm">${P.venue === 'all' ? 'Best venue' : 'Venue'}</span>`;
  if (!pp.agg) {
    $('ppPkRows').innerHTML = '<p class="muted" style="padding:16px">Loading markets from 6 venues…</p>';
    return;
  }
  const list = pickList();
  pp.pickList = list;
  P.i = Math.min(P.i, Math.max(0, list.length - 1));
  const shown = list.slice(0, 250),
    sel = selRow();
  $('ppPkRows').innerHTML =
    shown
      .map((x, i) => {
        const r = x.row,
          tags =
            P.venue === 'all'
              ? `<span class="pk-n">${x.rows.length} venue${x.rows.length > 1 ? 's' : ''}</span>`
              : '';
        return `<div class="pk-row ${i === P.i ? 'kb' : ''} ${sel && sel.s === x.s ? 'cur' : ''}" role="option" data-i="${i}">
      <button type="button" class="star ${pp.favs.has(x.s) ? 'on' : ''}" data-fav="${esc(x.s)}" aria-label="Favourite ${esc(x.s)}">★</button>
      <span class="l asset">${img(coinIcon(isHl(r) ? r.id : x.s), '', x.s)}<b>${esc(x.n)}</b><span class="tg">PERP</span>${x.lev ? `<span class="tg">${x.lev}×</span>` : ''}${x.c !== 'crypto' ? `<span class="tg tf">${esc(SUBS[x.c] || x.c)}</span>` : ''}${tags}</span>
      <span class="num">$${fmtPx(x.px)}</span>
      <span class="num hide-sm ${x.ch == null ? 'muted' : x.ch >= 0 ? 'up' : 'dn'}">${x.ch == null ? '—' : (x.ch >= 0 ? '↑ ' : '↓ ') + (Math.abs(x.ch) * 100).toFixed(2) + '%'}</span>
      <span class="num hide-sm">${x.vol == null ? '—' : fmtUsd(x.vol)}</span><span class="num hide-md">${x.oi == null ? '—' : fmtUsd(x.oi)}</span>
      <span class="num ${x.f == null ? 'muted' : x.f > 0 ? 'dn' : 'up'}">${yr(x.f)}</span>
      <span class="l hide-sm ven">${esc(venueName(r))}${canTrade(r) ? '' : ' ↗'}${x.rec && P.venue === 'all' ? ' <span class="star on">★</span>' : ''}</span></div>`;
      })
      .join('') || '<p class="muted" style="padding:16px">No market matches.</p>';
  $('ppPkCount').textContent =
    `${list.length} ${P.venue === 'all' ? 'assets' : 'markets'}${list.length > 250 ? ' · showing 250, search to narrow' : ''} · ${aggRows().length} markets · 3 in-app venues, 3 external`;
  if (pp.agg.errors && Object.keys(pp.agg.errors).length)
    $('ppPkCount').textContent += ` · unavailable now: ${Object.keys(pp.agg.errors)
      .map((v) => VENUES[v]?.name || v)
      .join(', ')}`;
  $('ppPkRows').querySelector('.kb')?.scrollIntoView({ block: 'nearest' });
}
function openPicker(open = $('ppPick').hidden) {
  $('ppPick').hidden = !open;
  $('ppDD').classList.toggle('open', open);
  $('ppPickBtn').setAttribute('aria-expanded', open);
  if (open) {
    pp.pick.i = 0;
    renderPicker();
    $('ppSearch').focus();
    if (!pp.agg)
      loadAgg()
        .then(renderPicker)
        .catch((e) => log('Markets: ' + e.message, 'bad'));
  }
}
function pickRow(r) {
  pp.sel = { v: r.v, id: r.id };
  if (isHl(r)) pp.coin = r.id;
  pp.last = null;
  pp.book = null;
  pp.trades = [];
  bookN = 0;
  openPicker(false);
  renderPerps();
  pollBook();
}
function pickAt(i) {
  const x = pp.pickList?.[i];
  if (x) pickRow(x.row);
}

// ---------- wiring ----------
$('ppPickBtn').onclick = () => openPicker();
$('ppPkClose').onclick = () => openPicker(false);
$('ppSearch').oninput = (e) => {
  pp.pick.q = e.target.value;
  pp.pick.i = 0;
  renderPicker();
};
$('ppPick').onclick = (e) => {
  const f = e.target.closest('[data-fav]');
  if (f) {
    const s = f.dataset.fav;
    pp.favs.has(s) ? pp.favs.delete(s) : pp.favs.add(s);
    try {
      localStorage.setItem('pp-favs', JSON.stringify([...pp.favs]));
    } catch {}
    return renderPicker();
  }
  const t = e.target.closest('[data-t]');
  if (t) {
    pp.pick.tab = t.dataset.t;
    pp.pick.sub = 'all';
    pp.pick.i = 0;
    return renderPicker();
  }
  const sb = e.target.closest('[data-sub]');
  if (sb) {
    pp.pick.sub = sb.dataset.sub;
    pp.pick.i = 0;
    return renderPicker();
  }
  const v = e.target.closest('[data-ven]');
  if (v) {
    pp.pick.venue = v.dataset.ven;
    pp.pick.i = 0;
    return renderPicker();
  }
  const so = e.target.closest('[data-sort]');
  if (so) {
    const k = so.dataset.sort;
    pp.pick.dir = pp.pick.sort === k ? -pp.pick.dir : k === 'name' ? 1 : -1;
    pp.pick.sort = k;
    return renderPicker();
  }
  const row = e.target.closest('[data-i]');
  if (row) pickAt(+row.dataset.i);
};
document.addEventListener('keydown', (e) => {
  if (document.body.dataset.view !== 'perps') return;
  const open = !$('ppPick').hidden,
    typing =
      /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && document.activeElement !== $('ppSearch');
  if (e.key === '/' && !open && !typing) {
    e.preventDefault();
    return openPicker(true);
  }
  if (!open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    openPicker(false);
    $('ppPickBtn').focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    pp.pick.i = Math.max(
      0,
      Math.min((pp.pickList?.length || 1) - 1, Math.min(249, pp.pick.i + (e.key === 'ArrowDown' ? 1 : -1))),
    );
    renderPicker();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pickAt(pp.pick.i);
  }
});
document.addEventListener('click', (e) => {
  if (!$('ppPick').hidden && !$('ppPick').contains(e.target) && !$('ppDD').contains(e.target)) openPicker(false);
});
$('ppVenues').onclick = (e) => {
  const b = e.target.closest('[data-v]');
  if (b) pickRow(rowOf(b.dataset.v, b.dataset.id));
};
document.querySelectorAll('#ppSide button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.side = b.dataset.v;
      const r = selRow();
      r && renderBar(r);
      renderTicket();
    }),
);
document.querySelectorAll('#ppType button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.type = b.dataset.v;
      if (pp.type === 'limit' && !$('ppPx').value) $('ppPx').value = (+midOf(market())).toFixed(dec(market()));
      renderTicket();
    }),
);
document.querySelectorAll('#ppSlip button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.pslip = +b.dataset.s;
      renderTicket();
    }),
);
document.querySelectorAll('#ppTf button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.tf = b.dataset.tf;
      document.querySelectorAll('#ppTf button').forEach((x) => x.classList.toggle('on', x === b));
      renderPerps();
    }),
);
document.querySelectorAll('#ppTabs button').forEach(
  (b) =>
    (b.onclick = async () => {
      pp.tab = b.dataset.t;
      wsSync();
      if (pp.tab === 'hist') await loadFills().catch(() => {});
      renderPositions2();
    }),
);
document.querySelectorAll('#ppBookTabs button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.bookTab = b.dataset.t;
      renderBook();
    }),
);
$('ppBook').onclick = (e) => {
  const r = e.target.closest('[data-px]');
  if (!r || !isHl(selRow())) return;
  pp.type = 'limit';
  $('ppPx').value = r.dataset.px;
  renderTicket();
}; // click a level → limit at that price
$('ppMid').onclick = () => {
  $('ppPx').value = (+midOf(market())).toFixed(dec(market()));
  renderTicket();
};
$('ppLev').oninput = (e) => {
  pp.lev = +e.target.value;
  renderTicket();
};
$('ppLevChip').onclick = () => $('ppLev').focus();
function sizeChanged() {
  const row = selRow();
  if (row) renderVenueCosts(row);
  renderTicket();
}
$('ppSz').oninput = sizeChanged;
$('ppPx').oninput = $('ppReduce').onchange = () => renderTicket();
const maxNow = () => (isPool(selRow()) ? pp.pool.usdc || 0 : hlAvail());
$('ppPctR').oninput = (e) => {
  $('ppSz').value = Math.floor((maxNow() * pp.lev * +e.target.value) / 100);
  sizeChanged();
};
document.querySelectorAll('#ppPct button').forEach(
  (b) =>
    (b.onclick = () => {
      $('ppSz').value = Math.floor((maxNow() * pp.lev * +b.dataset.p) / 100);
      sizeChanged();
    }),
);
$('ppAddFunds').onclick = () => {
  const r = selRow();
  if (isHl(r)) openFunding(Funding.hyper(), $('ppDepAmt').value);
  else if (isPool(r)) openFunding(Funding.wallet(VENUES[r.v].name + ' collateral', 42161, Funding.arb));
};
$('ppCross').onclick = () => openFunding(Funding.hyper(), $('ppDepAmt').value);
$('ppDepGo').onclick = depositHL;
$('ppMvTo').onclick = () => moveUsdc(true);
$('ppMvBack').onclick = () => moveUsdc(false);
document.querySelectorAll('.side-nav a').forEach((a) => (a.title = a.textContent.trim())); // tooltips for the icon rail

export { pp, renderPerps, loadUser, isPool, selRow, loadPools, loadAgg, fmtPx, tick, HL_BRIDGE };
