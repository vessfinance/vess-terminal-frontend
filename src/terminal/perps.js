import { acted, spoken } from './activity.js';
import { perpManageStore } from './stores.js';
import { ethers } from 'ethers';
import { tradingKey, keyLifetime, saveKey } from './sessions.js';
import { marketIcon } from './logos.js';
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
import { sourceStatus, log, money, esc, fmtUsd } from './app.js';
import { chartColors, themeStore } from './theme.js';
import { chartTools, INDICATORS } from './chartTools.js';
import { HL } from './hl.js';
import { wholeSteps } from './lev.js';
import { terminalState } from './state.js';
import { connect, walletProvider } from './wallet.js';
import { $, bone, showLoading } from './shared.js';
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
const HL_BRIDGE = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7';
const HL_USDC = 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054'; // spot token id, used by sendAsset between dexes
const MKT_SLIP = 0.03; // Hyperliquid market orders are IOC limits this far through the mid
function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private windows keep choices for this visit only */
  }
}
let pp = {
  coin: 'BTC',
  sel: { v: 'hl', id: 'BTC' },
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
  pick: { kind: 'all', sort: 'vol', dir: -1, q: '', i: 0 },
  ind: stored('pp-ind', { Volume: true }),
  unit: stored('pp-unit', 'coin'),
  favs: new Set(stored('pp-favs', [])),
};

const market = (c = pp.coin) => pp.markets.find((m) => m.name === c);
const midOf = (m) => +pp.mids[m.name] || +m.midPx || +m.markPx;
// The price that turns a size in the asset into dollars.
function sizePx() {
  const r = selRow(),
    m = isHl(r) && market(r.id);
  if (!m) return r?.px || 0;
  return (pp.type === 'limit' && +$('ppPx').value) || midOf(m) || 0;
}
// What is typed can be dollars or the asset itself. Everything else counts in dollars.
const sizeUsd = () => (+$('ppSz').value || 0) * (pp.unit === 'coin' ? sizePx() : 1);
// Dollars as an amount of the asset, in the steps the market trades in, never more than asked for.
function coinsFor(usd) {
  const r = selRow(),
    px = sizePx(),
    m = isHl(r) && market(r.id);
  if (!(px > 0) || !(usd > 0)) return 0;
  const digits = m ? m.szDecimals : Math.max(0, Math.min(8, 4 - Math.floor(Math.log10(usd / px)))),
    step = 10 ** digits;
  return Math.floor((usd / px) * step + 1e-9) / step;
}
const inUnit = (usd) => (pp.unit === 'coin' ? coinsFor(usd) || '' : usd);
// Markets of other Hyperliquid builders carry their dex in front: xyz:TSLA.
const bare = (coin) => coin.split(':').at(-1);
const agentKey = () => tradingKey('hl')?.key;
const fmtPx = (x) =>
  !isFinite(x) || x == null
    ? '—'
    : x >= 1000
      ? x.toLocaleString(undefined, { maximumFractionDigits: 1 })
      : x >= 1
        ? x.toLocaleString(undefined, { maximumFractionDigits: 3 })
        : x.toPrecision(4);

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

// Enough to close or cancel. The builder fee is only needed for new orders.
const canOrder = () => !!terminalState.account && pp.agentOk && !!agentKey();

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
      log('Approve trading in your wallet, once every 7 days. Vess can then place orders, never withdraw…');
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
    usd = sizeUsd(),
    mid = midOf(m);
  const px = pp.type === 'market' ? mid * (isBuy ? 1 + MKT_SLIP : 1 - MKT_SLIP) : +$('ppPx').value;
  if (usd < 10) return log("Hyperliquid's minimum order is $10.", 'bad');
  if (!(px > 0)) return log('Enter a limit price.', 'bad');
  // A size in the asset is sent as it was typed.
  const s = HL.szWire(
    pp.unit === 'coin' ? +$('ppSz').value : usd / (pp.type === 'market' ? mid : px),
    m.szDecimals,
  );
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
    const st = (await l1(a)).data.statuses[0],
      side = isBuy ? 'Bought' : 'Sold';
    if (st.filled) acted('Hyperliquid', `${side} ${spoken(st.filled.totalSz)} ${bare(m.name)}`);
    else if (st.resting) acted('Hyperliquid', `Limit order, ${isBuy ? 'buy' : 'sell'} ${s} ${bare(m.name)}`);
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

// Close and Cancel use the saved trading key. Only a missing, expired or revoked key needs the wallet again.
async function withTrading(run) {
  if (terminalState.busy) return;
  // Right after a reload the check with Hyperliquid may still be running. Wait for it before asking for anything.
  if (!canOrder() && agentKey()) {
    pp.userFor = null;
    await loadUser(true).catch(() => {});
  }
  if (!canOrder()) await enableTrading();
  if (canOrder()) await run();
}
// The market of an open position, also when its dex is not the one on screen.
async function marketOf(coin) {
  if (!market(coin)) await loadMarkets(coin.includes(':') ? coin.split(':')[0] : '');
  return market(coin);
}
// Take profit and stop loss that belong to the whole position.
const exitOrders = (coin) =>
  pp.orders.filter((o) => o.coin === coin && o.isTrigger && (o.isPositionTpsl || o.reduceOnly));
const isTakeProfit = (o) => /^Take Profit/i.test(o.orderType);
function exitsOf(coin) {
  const found = exitOrders(coin),
    at = (list) => +list[0]?.triggerPx || 0;
  return { tp: at(found.filter(isTakeProfit)), sl: at(found.filter((o) => !isTakeProfit(o))) };
}
// One Hyperliquid action on an open position: signs with the trading key, then reads the account again.
async function onPosition(run) {
  terminalState.busy = true;
  renderPerps();
  try {
    log(await run(), 'ok');
  } catch (e) {
    log(hlError(e.message), 'bad');
  }
  terminalState.busy = false;
  await loadUser().catch(refreshFailed);
  renderPerps();
}
const setExits = (p, tp, sl) =>
  onPosition(async () => {
    const m = await marketOf(p.coin),
      long = +p.szi > 0,
      old = exitOrders(p.coin);
    const order = (px, tpsl) => ({
      a: m.i,
      b: !long,
      // Sold at the market once triggered. This is the worst price it may take.
      p: HL.pxWire(px * (long ? 0.9 : 1.1), m.szDecimals),
      s: p.szi.replace('-', ''),
      r: true,
      t: { trigger: { isMarket: true, triggerPx: HL.pxWire(px, m.szDecimals), tpsl } },
    });
    const orders = [...(tp ? [order(tp, 'tp')] : []), ...(sl ? [order(sl, 'sl')] : [])];
    // The new ones go in before the old ones leave, so there is never a moment without.
    if (orders.length) await l1({ type: 'order', orders, grouping: 'positionTpsl' });
    if (old.length) await l1({ type: 'cancel', cancels: old.map((o) => ({ a: m.i, o: o.oid })) });
    acted('Hyperliquid', `${orders.length ? 'Set' : 'Removed'} take profit and stop loss on ${bare(p.coin)}`);
    return orders.length
      ? 'Set. It stays on Hyperliquid when you close Vess.'
      : 'Take profit and stop loss removed.';
  });
const addMargin = (p, usd) =>
  onPosition(async () => {
    const m = await marketOf(p.coin);
    await l1({ type: 'updateIsolatedMargin', asset: m.i, isBuy: true, ntli: Math.round(usd * 1e6) });
    acted('Hyperliquid', `Added ${spoken(usd)} USDC to the ${bare(p.coin)} position`);
    return `Added ${usd} USDC of margin.`;
  });
// part: the share to close, 1 for all of it.
async function closePerp(p, part = 1) {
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
          s: part < 1 ? HL.szWire(Math.abs(+p.szi) * part, mk.szDecimals) : p.szi.replace('-', ''),
          r: true,
          t: { limit: { tif: 'Ioc' } },
        },
      ],
      grouping: 'na',
    };
    if (useBuilder()) a.builder = { b: BUILDER, f: BUILDER_F };
    const st = (await l1(a)).data.statuses[0];
    acted('Hyperliquid', `Closed ${part < 1 ? 'part of ' : ''}the ${bare(p.coin)} ${long ? 'long' : 'short'}`);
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
    acted('Hyperliquid', `Cancelled an order on ${bare(o.coin)}`);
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
    usd = sizeUsd(),
    lev = pp.lev;
  terminalState.busy = true;
  renderPerps();
  try {
    await (r.v === 'gmx' ? gmxOpen : gnsOpen)(r, { long, usd, lev, slip: pp.pslip });
    acted(VENUES[r.v].name, `${long ? 'Bought' : 'Sold'} ${money(usd)} of ${r.n} at ${lev}×`, { chainId: 42161 });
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
    acted(VENUES[p.v].name, `Closed the ${p.n} ${p.long ? 'long' : 'short'}`, { chainId: 42161 });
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
    tools.update(bar(d));
    legend(bar(d), true);
  }
}

// ---------- chart: candles + volume (TradingView lightweight-charts) ----------
let tv = null,
  tvC,
  tvV,
  tools;
const TF_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const bar = (k) => ({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c });
const vbar = (k) => ({
  time: Math.floor(k.t / 1000),
  value: +k.v,
  color: +k.c >= +k.o ? chartColors().upSoft : chartColors().downSoft,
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
  const { up: buy, down: sell } = chartColors();
  tv = LightweightCharts.createChart($('ppTv'), {
    autoSize: true,
    layout: {
      background: { type: 'solid', color: 'transparent' },
      textColor: chartColors().text,
      fontFamily: theme.fontFamily,
      fontSize: 12,
    },
    grid: { vertLines: { visible: false }, horzLines: { color: chartColors().grid } },
    rightPriceScale: { borderVisible: false, entireTextOnly: true },
    crosshair: { mode: 0 },
    timeScale: {
      borderVisible: false,
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (t, type) =>
        localT(t).toLocaleString(
          undefined,
          type < 3 ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hour12: false },
        ),
    },
    localization: {
      // Zooming out can reach below zero, where there are no prices.
      priceFormatter: (x) =>
        x < 0
          ? ''
          : x.toLocaleString('en-US', { minimumFractionDigits: chartDec, maximumFractionDigits: chartDec }),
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
  tvV = tv.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    lastValueVisible: false,
    priceLineVisible: false,
  });
  tools = chartTools(tv, tvC, tvV, $('ppTv'));
  tools.show(pp.ind);
  tv.subscribeCrosshairMove((e) => legend(e.seriesData?.get(tvC)));
  tv.subscribeClick((e) => {
    if (tools.click(e)) renderTools();
  });
}
let lastBar = null,
  chartDec = 2;
// live = the newest candle (kept for when the crosshair leaves the chart); otherwise the hovered candle
function legend(b, live) {
  if (live) lastBar = b;
  b = b || lastBar;
  if (!b) return;
  const f = (x) => x.toLocaleString('en-US', { minimumFractionDigits: chartDec, maximumFractionDigits: chartDec });
  $('ppOhlc').className = 't-ohlc ' + (b.close >= b.open ? 'up' : 'dn');
  $('ppOhlc').textContent = `O ${f(b.open)}  H ${f(b.high)}  L ${f(b.low)}  C ${f(b.close)}`;
}
// The buttons above the chart.
function renderTools() {
  const drawing = tools?.drawing,
    label = drawing ? 'Click two points on the chart' : tools?.drawn ? 'Clear lines' : 'Draw a line';
  $('ppDraw').setAttribute('aria-pressed', !!drawing);
  $('ppDraw').title = label;
  $('ppDraw').setAttribute('aria-label', label);
  $('ppInd').innerHTML = INDICATORS.map(
    (x) =>
      `<label class="t-check"><input type="checkbox" data-ind="${x}" ${pp.ind[x] ? 'checked' : ''}/>${x}</label>`,
  ).join('');
}
// Your entry, limit price and liquidation price on the chart.
function renderLines(order = []) {
  const r = selRow();
  if (!tools || !r) return;
  const held = isHl(r) && hlPositions().find((p) => p.coin === r.id);
  // An example size must not squeeze the candles. Once someone sets a size or leverage, its lines belong in view.
  const keep = !!held || sizeTouched || levTouched;
  const line = (x) => {
    if (x.title !== 'Liquidation') return { ...x, keep };
    const off = x.price / (sizePx() || x.price) - 1;
    return {
      ...x,
      keep,
      away: `Liquidation $${fmtPx(x.price)}, ${Math.round(Math.abs(off) * 100)}% ${off < 0 ? 'lower' : 'higher'}`,
    };
  };
  const lines = held
    ? [
        {
          price: +held.entryPx,
          title: `${+held.szi > 0 ? 'Long' : 'Short'} ${held.szi.replace('-', '')} ${r.n}`,
          bad: +held.szi < 0,
        },
        ...(held.liquidationPx ? [{ price: +held.liquidationPx, title: 'Liquidation', bad: true }] : []),
      ]
    : [];
  tools.setLines(
    [...lines, ...order.filter((x) => x.price > 0 && !(held && x.title === 'Liquidation'))].map(line),
  );
}
// The chart is made again in the other colours.
themeStore.subscribe(() => {
  if (!tv) return;
  tools?.stop();
  tv.remove();
  tv = tvC = tvV = tools = null;
  pp.chartFor = null;
  renderPerps();
});
const chartKey = (src) => (src ? (src.hl ? 'hl:' + src.hl : 'gmx:' + src.gmx) + ':' + pp.tf : 'none');
async function loadChart(r) {
  ensureChart();
  if (!tv) return;
  const src = chartSrc(r),
    key = chartKey(src);
  pp.chartFor = key;
  pp.chartAt = Date.now();
  $('ppChartWait').hidden = !src;
  if (!src) {
    tvC.setData([]);
    tvV.setData([]);
    tools.setBars([]);
    lastBar = null;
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
  if (pp.chartFor !== key) return; // switched again while loading
  $('ppChartWait').hidden = true;
  if (!c.length) return;
  chartDec = decOf(c.at(-1).close);
  tvC.applyOptions({ priceFormat: { type: 'price', precision: chartDec, minMove: 10 ** -chartDec } });
  tvC.setData(c);
  tvV.setData(
    src.hl
      ? c.map((k) => ({
          time: k.time,
          value: k.v,
          color: k.close >= k.open ? chartColors().upSoft : chartColors().downSoft,
        }))
      : [],
  );
  tools.setBars(c.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
  renderTools();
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
  // Bitcoin is where the page starts. Should it ever be missing, the first market there is.
  if (pp.sel.id === 'BTC' && pp.markets.length && !selRow()) {
    pp.coin = pp.markets[0].name;
    pp.sel = { v: 'hl', id: pp.coin };
  }
  const r = selRow();
  // Until the prices are there the page shows its shapes, and a connected wallet has nothing to press yet.
  if ((!r || (isHl(r) && !market(r.id))) && terminalState.account && $('ppMargin').querySelector('.bone')) {
    showLoading($('ppAvail'), bone('4em'));
    $('ppGo').textContent = 'Open position';
    $('ppGo').disabled = true;
  }
  if (!r) return;
  if (isHl(r) && !market(r.id)) {
    loadMarkets(r.dex || '')
      .then(() => {
        if (!market(r.id)) {
          pp.coin = (market('BTC') || pp.markets[0]).name;
          pp.sel = { v: 'hl', id: pp.coin };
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
    loadChart(r).catch((e) => {
      if (pp.chartFor === ck) $('ppChartWait').hidden = true;
      log('Chart: ' + e.message, 'bad');
    });
  wsSync();
  renderBar(r);
  if (!$('ppPick').hidden && !fromTick) renderPicker();
  renderBook();
  renderTicket();
}

// yearly funding as the hourly figure traders know
const hourly = (year) => (year == null ? '—' : (year < 0 ? '−' : '') + (Math.abs(year) / 87.6).toFixed(4) + '%');
function renderBar(r) {
  const m = isHl(r) && market(r.id);
  $('ppCoin').textContent = r.n;
  if ($('ppIcon').dataset.s !== r.s) {
    $('ppIcon').dataset.s = r.s;
    $('ppIcon').innerHTML = marketIcon(esc(r.s), sibs(r));
  }
  $('ppVenue').textContent = r.v === 'hl' && r.dex ? 'Hyperliquid, ' + r.dex : VENUES[r.v].name;
  const mark = m ? +m.markPx : r.px,
    chg = m ? mark / +m.prevDayPx - 1 : r.ch;
  if (!pp.last || !isHl(r)) $('ppPrice').textContent = '$' + fmtPx(m ? +m.midPx || mark : r.px);
  $('ppChange').textContent = Number.isFinite(chg)
    ? (chg < 0 ? '−' : '+') + (Math.abs(chg) * 100).toFixed(2) + '%'
    : '';
  $('ppChange').className = chg < 0 ? 'dn' : 'up';
  const oi = isPool(r) ? (r.pool.oiL || 0) + (r.pool.oiS || 0) : m ? +m.openInterest * mark : r.oi;
  $('ppStats').innerHTML = [
    ['24h volume', fmtUsd(m ? +m.dayNtlVlm : r.vol)],
    ['Open interest', fmtUsd(oi)],
    [
      'Funding 1h',
      m
        ? (+m.funding < 0 ? '−' : '') + (Math.abs(+m.funding) * 100).toFixed(4) + '%'
        : hourly(pp.side === 'long' ? r.fl : r.fs),
    ],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join('');
  renderVenueCosts(r);
}

function venueFees() {
  return { hl: pp.fee, builder: useBuilder() ? BUILDER_F / 1e5 : 0 };
}
const WHY = {
  'Enter a size': '',
  'Insufficient pool capacity': 'No room',
  'Low market activity for size': 'Too small',
  'Funding unavailable': 'No funding data',
  'Fee unavailable': 'No fee data',
};
// Every venue with this asset, cheapest first for the chosen side and size.
function renderVenueCosts(r) {
  // Fees are a share of the size, so an example size shows them before one is entered.
  const size = sizeUsd() || 1000,
    long = pp.side === 'long';
  const ranked = rankVenues(sibs(r), long, size, venueFees());
  const mine = ranked.filter((x) => canTrade(x.row)),
    best = mine.find((x) => !x.reason);
  $('ppVenues').innerHTML = [...mine, ...ranked.filter((x) => !canTrade(x.row))]
    .map((item) => {
      const { row, fee, reason } = item;
      const tag = item === best ? 'Best' : !canTrade(row) ? 'View only' : (WHY[reason] ?? reason);
      return `<button type="button" class="t-row" aria-pressed="${row === r}" data-v="${row.v}" data-id="${esc(row.id)}"><span><b>${esc(row.v === 'hl' && row.dex ? 'Hyperliquid, ' + row.dex : VENUES[row.v].name)}</b><em class="${item === best ? 'up' : ''}">${esc(tag)}</em></span><span>${fee != null ? ((fee / size) * 100).toFixed(3) + '%' : '—'}</span><span>${hourly(long ? row.fl : row.fs)}</span></button>`;
    })
    .join('');
}

const press = (group, on) =>
  document.querySelectorAll(group + ' button').forEach((b) => b.setAttribute('aria-pressed', on(b)));
function renderBook() {
  const r = selRow();
  if (!r) return;
  if (isPool(r)) return renderPool(r);
  document.querySelector('#ppBookTabs [data-t=book]').textContent = 'Order book';
  document.querySelector('#ppBookTabs [data-t=trades]').hidden = !isHl(r);
  press('#ppBookTabs', (b) => b.dataset.t === pp.bookTab);
  const m = isHl(r) ? market(r.id) : null,
    name = esc(r.n),
    d = m ? dec(m) : decOf(r.px),
    f = (x) => (+x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
    sz = (x) => (+x >= 1000 ? Math.round(x).toLocaleString('en-US') : +(+x).toPrecision(4)),
    head = $('ppObHead');
  head.hidden = false;
  if (pp.bookTab === 'trades') {
    head.innerHTML = `<span>Price</span><span>${name}</span><span>Time</span>`;
    $('ppBook').innerHTML =
      pp.trades
        .slice(0, 20)
        .map(
          (t) =>
            `<div class="t-level ${t.side === 'B' ? 'bid' : 'ask'}"><span>${f(t.px)}</span><span>${sz(t.sz)}</span><span>${new Date(t.time).toLocaleTimeString('en-GB')}</span></div>`,
        )
        .join('') || LEVELS;
    return;
  }
  head.innerHTML = `<span>Price</span><span>${name}</span><span>Total</span>`;
  if (!pp.book) {
    showLoading($('ppBook'), LEVELS);
    return;
  }
  // As many levels as fit beside the chart.
  const N = Math.max(5, Math.min(9, Math.floor(($('ppBook').clientHeight - 36) / 48))),
    cum = (l) => {
      let t = 0;
      return l.slice(0, N).map((x) => ({ ...x, tot: (t += +x.sz) }));
    };
  const bids = cum(pp.book[0]),
    asks = cum(pp.book[1]),
    max = Math.max(bids.at(-1)?.tot || 0, asks.at(-1)?.tot || 0) || 1;
  const row = (x, cls) =>
    `<button type="button" tabindex="-1" class="t-level ${cls}" data-px="${x.px}"><i style="width:${((x.tot / max) * 100).toFixed(1)}%"></i><span>${f(x.px)}</span><span>${sz(x.sz)}</span><span>${sz(x.tot)}</span></button>`;
  const bb = +bids[0]?.px,
    ba = +asks[0]?.px;
  $('ppBook').innerHTML =
    asks
      .slice()
      .reverse()
      .map((x) => row(x, 'ask'))
      .join('') +
    `<p class="t-spread"><b>$${f((ba + bb) / 2)}</b><span>Spread ${f(ba - bb)}</span></p>` +
    bids.map((x) => row(x, 'bid')).join('');
}

// Pool venues have no order book. Show what the pool holds and what each side pays.
function renderPool(r) {
  const p = r.pool,
    gmx = r.v === 'gmx';
  document.querySelector('#ppBookTabs [data-t=book]').textContent = 'Pool';
  document.querySelector('#ppBookTabs [data-t=trades]').hidden = true;
  press('#ppBookTabs', (b) => b.dataset.t === 'book');
  $('ppObHead').hidden = true;
  $('ppBook').innerHTML =
    '<dl class="t-sum">' +
    [
      ['Longs', fmtUsd(p.oiL)],
      ['Shorts', fmtUsd(p.oiS)],
      ['Long cost 1h', hourly(r.fl)],
      ['Short cost 1h', hourly(r.fs)],
      ...(gmx
        ? [
            ['Room for longs', fmtUsd(p.liqL)],
            ['Room for shorts', fmtUsd(p.liqS)],
          ]
        : [
            ['Spread', (p.spread * 100).toFixed(3) + '%'],
            ['Minimum', money(p.minPos)],
          ]),
      ['Max leverage', r.lev + '×'],
    ]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join('') +
    '</dl>';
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

const sum = (rows) =>
  ($('ppSum').innerHTML = rows
    .filter(Boolean)
    .map(([k, v, bad]) => `<div><dt>${k}</dt><dd class="${bad ? 'dn' : ''}">${v}</dd></div>`)
    .join(''));
function putIn(usd) {
  const text = usd && usd < 100 ? cents(usd) : '$' + Math.round(usd).toLocaleString('en-US');
  $('ppMargin').textContent = text;
  $('ppIn').classList.toggle('long', text.length > 8);
}
const cents = (n) =>
  n > 0 && n < 0.005
    ? 'Under $0.01'
    : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// A connected account can trade without a wallet prompt, so an example size must never be left in the box.
let levTouched = false,
  sizeTouched = false,
  sizeOwner; // whose size is in the box: an address, null without a wallet, undefined before the first look
// The big figure is drawn by React, so it has to hear about every change made here.
function writeSize(value, touched) {
  $('ppSz').value = value;
  $('ppSz').dispatchEvent(new Event('input', { bubbles: true }));
  sizeTouched = touched;
}
// The size someone without a wallet starts from: 0.1 BTC, and in other markets a round amount worth about $5,000.
function exampleSize(r) {
  if (pp.unit !== 'coin') return 5000;
  return r.s === 'BTC' ? 0.1 : +coinsFor(5000).toPrecision(1) || '';
}
// The market the size was last read for.
let sized = null;
const sameCoin = (was, r) => was.n === r.n && Math.abs(sizePx() / was.px - 1) < 0.05;
function sizeUnit(r) {
  const coin = pp.unit === 'coin',
    usd = sizeUsd(),
    name = $('ppUnit').lastElementChild;
  if (name.textContent !== r.n) name.textContent = r.n;
  press('#ppUnit', (b) => b.dataset.v === pp.unit);
  $('ppSz').setAttribute('aria-label', 'Position size in ' + (coin ? r.n : 'US dollars'));
  const other = coin
    ? usd && cents(usd)
    : coinsFor(usd) && coinsFor(usd).toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + r.n;
  $('ppEqv').textContent = other || '';
}
// The slider, and the figure under it. Hyperliquid only takes whole numbers, so there the slider says it all. GMX and
// gTrade take anything in between, and there it can be typed.
let levRange = { min: 1, max: 25 };
function showLeverage(min, max, whole) {
  levRange = { min, max };
  Object.assign($('ppLev'), wholeSteps(min, max));
  $('ppLev').value = pp.lev;
  const typed = $('ppLevX');
  $('ppLevN').hidden = !whole;
  typed.parentNode.hidden = whole;
  $('ppLevN').textContent = pp.lev + '×';
  if (document.activeElement !== typed) typed.value = String(+pp.lev.toFixed(2));
  $('ppLevMax').textContent = 'Max ' + (max >= 2 ? Math.floor(max) : max) + '×';
}
function renderTicket() {
  const r = selRow();
  if (!r) return;
  if (!sizeTouched && sizeOwner !== terminalState.account && sizePx() > 0) {
    sizeOwner = terminalState.account;
    return writeSize(sizeOwner ? '' : exampleSize(r), false);
  }
  // Another market: the same dollars, not the same number of another coin.
  const here = r.v + ':' + r.id;
  if (sized && sized.at !== here && pp.unit === 'coin' && sizePx() > 0 && !sameCoin(sized, r)) {
    const { usd } = sized;
    sized = null;
    if (usd > 0) return writeSize(sizeTouched ? inUnit(usd) : exampleSize(r), sizeTouched);
  }
  if (sizePx() > 0) sized = { at: here, n: r.n, px: sizePx(), usd: sizeUsd() };
  sizeUnit(r);
  const trade = canTrade(r);
  $('ppExt').hidden = trade;
  $('ppTicket').hidden = !trade;
  if (!trade) return renderExtTicket(r);
  press('#ppSide', (b) => b.dataset.v === pp.side);
  $('ppQuick').innerHTML = (
    terminalState.account
      ? [
          ['25%', 0.25],
          ['50%', 0.5],
          ['75%', 0.75],
          ['Max', 1],
        ].map(([t, v]) => [t, 'p', v])
      : [1000, 5000, 10000].map((v) => [(pp.unit === 'coin' ? '$' : '') + v.toLocaleString('en-US'), 'usd', v])
  )
    .map(([t, k, v]) => `<button type="button" class="text" data-${k}="${v}">${t}</button>`)
    .join('');
  if (isPool(r)) return renderPoolTicket(r);
  const m = market(r.id);
  if (!m) return;
  const dex = m.dex || '';
  // Hyperliquid only knows whole numbers.
  pp.lev = Math.max(1, Math.min(Math.round(pp.lev), m.maxLeverage));
  showLeverage(1, m.maxLeverage, true);
  press('#ppType', (b) => b.dataset.v === pp.type);
  $('ppType').hidden = false;
  $('ppPxF').hidden = pp.type !== 'limit';
  // Only useful with a position here to reduce.
  $('ppReduceW').hidden = !hlPositions().some((p) => p.coin === m.name);
  if ($('ppReduceW').hidden) $('ppReduce').checked = false;
  $('ppSlipF').hidden = true;
  const avail = hlAvail(dex),
    main = hlAvail(''),
    separate = !!dex && !pp.unified; // HIP-3 markets keep their own USDC
  $('ppAvailL').textContent = 'You have';
  $('ppAvail').textContent = amount(terminalState.account ? avail : 0) + ' USDC';
  $('ppAddFunds').hidden = !terminalState.account;
  const usd = sizeUsd(),
    mid = midOf(m),
    px = pp.type === 'limit' ? +$('ppPx').value || mid : mid,
    long = pp.side === 'long';
  const mm = 1 / (2 * m.maxLeverage),
    liq = long ? px * (1 - 1 / pp.lev + mm) : px * (1 + 1 / pp.lev - mm);
  // HIP-3 fees: the deployer can scale them (×2 at scale 1); growth-mode markets charge 10% of that
  const rate = hlRate(m, pp.fee);
  const coins = px ? usd / px : 0,
    sl = pp.type === 'market' ? slip(coins, long) : 0,
    fee = usd * (rate + (useBuilder() ? BUILDER_F / 1e5 : 0));
  putIn(usd / pp.lev);
  sum([
    ['Liquidation price', usd && pp.lev > 1 ? '$' + fmtPx(liq) : '—', usd && Math.abs(liq / px - 1) < 0.08],
    ['Fee', usd ? cents(fee) : '—'],
    pp.type === 'market' && usd > 0 && (sl == null || sl > 0.001)
      ? ['Price impact', sl == null ? 'High' : (sl * 100).toFixed(2) + '%', true]
      : null,
  ]);
  renderLines(
    [
      pp.type === 'limit' && { price: px, title: long ? 'Buy limit' : 'Sell limit', bad: !long },
      usd > 0 && pp.lev > 1 && { price: liq, title: 'Liquidation', bad: true },
    ].filter(Boolean),
  );
  const go = $('ppGo'),
    owner = terminalState.account,
    noFunds = owner && pp.st && hlEquity() === 0,
    short = owner && !$('ppReduce').checked && usd / pp.lev > avail + 1e-9,
    need = Math.ceil(usd / pp.lev - avail + 1),
    move = short && separate && main >= need,
    small = usd > 0 && usd < 10,
    // Money comes first, before anything has to be signed.
    lacks = short && !move && !small && pp.st;
  const crosses = pp.type === 'limit' && usd > 0 && (long ? px > mid * 1.001 : px < mid * 0.999);
  if (move) $('ppMvAmt').value = need;
  go.disabled = terminalState.busy || (!!owner && !noFunds && !lacks && (usd > 0 || ready() ? usd < 10 : false));
  go.textContent = terminalState.busy
    ? 'Working'
    : !owner
      ? 'Connect wallet'
      : noFunds || lacks
        ? 'Add USDC'
        : small
          ? 'The minimum is $10'
          : !ready()
            ? 'Enable trading'
            : move
              ? `Move ${need} USDC to ${dex}`
              : `${long ? 'Buy / Long' : 'Sell / Short'} ${r.n}`;
  go.onclick = !owner
    ? connect
    : noFunds || lacks
      ? () => addFunds(need)
      : !ready()
        ? enableTrading
        : move
          ? () => moveUsdc(true)
          : placeOrder;
  $('ppFine').textContent = !owner
    ? ''
    : noFunds
      ? 'Trades use USDC in your Hyperliquid account.'
      : lacks
        ? `This needs ${money(usd / pp.lev)} in your Hyperliquid account. You have ${money(Math.max(0, avail))}.`
        : small
          ? ''
          : !ready()
            ? 'First trade needs one extra signature. Vess can then place orders, never withdraw.'
            : move
              ? `${dex} markets keep their own USDC. Moving it is free.`
              : crosses
                ? 'This would fill right away.'
                : '';
  $('ppMvBack').hidden = !owner || !separate || !(avail >= 1) || move;
  $('ppMvBack').textContent = `Move ${amount(avail)} USDC back to your main account`;
  $('ppMvBack').disabled = terminalState.busy;
}
const amount = (n) => (n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

function renderPoolTicket(r) {
  const p = r.pool,
    minLev = p.minLev || 1,
    maxLev = Math.floor(r.lev),
    long = pp.side === 'long',
    owner = terminalState.account;
  const least = Math.ceil(minLev * 10) / 10;
  pp.lev = Math.max(least, Math.min(pp.lev, maxLev));
  showLeverage(least, maxLev, false);
  $('ppType').hidden = $('ppPxF').hidden = $('ppReduceW').hidden = $('ppMvBack').hidden = true;
  $('ppSlipF').hidden = false;
  // Writing to an open menu closes it.
  if ($('ppSlip').value !== String(pp.pslip)) $('ppSlip').value = String(pp.pslip);
  const bal = pp.pool.usdc,
    usd = sizeUsd(),
    col = usd / pp.lev;
  $('ppAvailL').textContent = 'On Arbitrum you have';
  if (owner && bal == null) showLoading($('ppAvail'), bone('4em'));
  else $('ppAvail').textContent = amount(owner ? bal : 0) + ' USDC';
  $('ppAddFunds').hidden = !owner;
  const fee = usd * entryRate(r),
    liq = long ? r.px * (1 - 0.9 / pp.lev) : r.px * (1 + 0.9 / pp.lev);
  const day = (usd * ((long ? r.fl : r.fs) || 0)) / 365;
  putIn(col);
  sum([
    ['Liquidation price', usd ? '$' + fmtPx(liq) : '—', usd && 0.9 / pp.lev < 0.08],
    ['Fee', usd ? cents(fee) : '—'],
    ['Holding cost a day', usd ? (day < 0 ? '−' : '') + cents(Math.abs(day)) : '—'],
  ]);
  renderLines(usd > 0 ? [{ price: liq, title: 'Liquidation', bad: true }] : []);
  const go = $('ppGo'),
    tooSmall = usd > 0 && r.v === 'gtrade' && usd < p.minPos,
    noBal = bal != null && col > bal + 1e-9,
    roomOut = r.v === 'gmx' && usd > (long ? p.liqL : p.liqS);
  go.disabled = !!owner && (terminalState.busy || !usd || tooSmall || roomOut);
  go.textContent = terminalState.busy
    ? 'Confirm in your wallet'
    : !owner
      ? 'Connect wallet'
      : tooSmall
        ? `The minimum is ${money(p.minPos)}`
        : noBal && !roomOut
          ? 'Bridge USDC'
          : `${long ? 'Buy / Long' : 'Sell / Short'} ${r.n}`;
  go.onclick = !owner ? connect : noBal ? () => addFunds(col - bal) : poolOrder;
  $('ppFine').textContent = tooSmall
    ? owner
      ? ''
      : `The minimum is ${money(p.minPos)}.`
    : roomOut
      ? `The pool has room for ${fmtUsd(long ? p.liqL : p.liqS)}.`
      : owner && noBal
        ? `This needs ${money(col)} on Arbitrum. You have ${money(bal)}.`
        : r.v === 'gmx'
          ? 'Fills in a few seconds. GMX also takes about 0.0002 ETH for gas and refunds what is left.'
          : 'Fills in a few seconds.';
}

function renderExtTicket(r) {
  const V = VENUES[r.v],
    long = pp.side === 'long',
    rec = recommend(sibs(r).filter(canTrade), long, sizeUsd(), venueFees());
  $('ppExt').innerHTML = `<p>${esc(V.name)} is view only in Vess.</p>
    ${rec ? `<button type="button" class="go" id="ppExtRec">Trade on ${esc(venueName(rec.row))}</button>` : ''}
    <a class="text" href="${esc(V.url(r))}" target="_blank" rel="noopener">Open ${esc(r.n)} on ${esc(V.name)}</a>`;
  if (rec) $('ppExtRec').onclick = () => pickRow(rec.row);
  renderLines();
}

// Prices tick every second, so cells are updated in place. The open form has a row of its own and is never redrawn.
const manageRow = document.createElement('tr'),
  manageHost = document.createElement('td');
manageHost.colSpan = 7;
manageRow.className = 'manage-row';
manageRow.append(manageHost);
// What a list shows until it is there.
const WAIT = 'Loading';
const LEVELS = Array.from(
  { length: 14 },
  () =>
    `<div class="t-level"><span>${bone('4.4em')}</span><span>${bone('3em')}</span><span>${bone('3.4em')}</span></div>`,
).join('');
const PICKS = Array.from(
  { length: 7 },
  () =>
    `<div class="t-row"><span class="with-icon">${bone('26px', 'round')}${bone('4em')}</span><span>${bone('4.4em')}</span><span>${bone('3em')}</span><span>${bone('3.4em')}</span></div>`,
).join('');
function drawRows(body, rows, head, managed) {
  const current = [...body.children].filter((tr) => tr !== manageRow);
  while (current.length > rows.length) current.pop().remove();
  rows.forEach((cells, i) => {
    let tr = current[i];
    if (!tr) {
      tr = document.createElement('tr');
      current.push(tr);
      body.append(tr);
    }
    if (tr.children.length !== cells.length) tr.replaceChildren(...cells.map(() => document.createElement('td')));
    cells.forEach((html, n) => {
      const td = tr.children[n];
      td.dataset.h = head[n];
      if (td.html !== String(html)) td.innerHTML = td.html = String(html);
    });
  });
  if (managed < 0) manageRow.remove();
  else if (current[managed].nextSibling !== manageRow) current[managed].after(manageRow);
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
  const names = { pos: 'Your positions', ord: 'Open orders', hist: 'Trade history' };
  const counts = { pos: pos.length + pools.length, ord: pp.orders.length + pend.length, hist: 0 };
  press('#ppTabs', (b) => b.dataset.t === pp.tab);
  document.querySelectorAll('#ppTabs button').forEach((b) => {
    const n = terminalState.account ? counts[b.dataset.t] : 0;
    b.textContent = names[b.dataset.t] + (n ? ` (${n})` : '');
  });
  $('ppEq').hidden = !terminalState.account || !pp.st;
  $('ppEqT').textContent = amount(hlAvail('')) + ' USDC free on Hyperliquid';
  const on = (v, dex) => (v === 'hl' ? 'Hyperliquid' + (dex ? ', ' + dex : '') : VENUES[v].name);
  const price = (x) => (x > 0 ? '$' + fmtPx(x) : '—');
  const gain = (usd, part) =>
    `<span class="${usd < 0 ? 'dn' : 'up'}">${usd < 0 ? '−' : '+'}${cents(Math.abs(usd))}${part == null ? '' : ` (${part < 0 ? '−' : '+'}${(Math.abs(part) * 100).toFixed(1)}%)`}</span>`;
  const exitsText = ({ tp, sl }) =>
    tp || sl
      ? `<small>${[tp && 'Profit at ' + price(tp), sl && 'Stop at ' + price(sl)].filter(Boolean).join('<br>')}</small>`
      : '';
  const coin = (c) => (c.includes(':') ? [c.split(':')[1], c.split(':')[0]] : [c, '']);
  // The name opens that market above, where its price and chart are.
  const name = (n, small, id, v = 'hl') => {
    const seen = id ? rowOf(v, id) : aggRows().find((x) => x.v === v && x.n === n),
      text = `${marketIcon(esc(n), id ? [{ v: 'hl', id }] : aggRows().filter((x) => x.n === n))}<span><b>${esc(n)}</b><small>${esc(small)}</small></span>`;
    return seen
      ? `<button type="button" class="with-icon t-see" data-see="${esc(seen.v)}" data-id="${esc(String(seen.id))}">${text}</button>`
      : `<span class="with-icon">${text}</span>`;
  };
  const off = (locked) => (terminalState.busy || locked ? 'disabled' : '');
  let head,
    rows = [],
    none;
  if (pp.tab === 'pos') {
    head = ['Market', 'Size', 'Entry', 'Liq. price', 'Margin', 'Profit', ''];
    rows = [
      ...pos.map((p, i) => {
        const [n, dex] = coin(p.coin);
        return [
          name(n, `${+p.szi > 0 ? 'Long' : 'Short'} ${p.leverage.value}×, ${on('hl', dex)}`, p.coin),
          esc(p.szi.replace('-', '')) + ' ' + esc(n),
          price(+p.entryPx),
          price(+p.liquidationPx) + exitsText(exitsOf(p.coin)),
          money(+p.marginUsed),
          gain(+p.unrealizedPnl, +p.returnOnEquity),
          `<button class="text" data-add="${i}">Add</button><button class="text" data-ed="${i}" aria-expanded="${pp.managing === p.coin}">Edit</button><button class="text" data-cp="${i}" ${off()}>Close</button>`,
        ];
      }),
      ...pools.map((p, i) => [
        name(
          p.n,
          `${p.long ? 'Long' : 'Short'}${p.lev ? ' ' + p.lev.toFixed(1) + '×' : ''}, ${on(p.v)}`,
          null,
          p.v,
        ),
        money(p.size),
        price(p.entry),
        '—',
        p.col != null ? money(p.col) + (p.colSym && p.colSym !== 'USDC' ? ' ' + esc(p.colSym) : '') : '—',
        gain(p.pnl),
        `<button class="text" data-cl="${i}" ${off()}>Close</button>`,
      ]),
    ];
    none = delayed.length || poolErrors.length ? '' : loading ? WAIT : 'No open positions.';
  } else if (pp.tab === 'ord') {
    head = ['Market', 'Size', 'Price', 'Mark', 'Type', 'Value', ''];
    rows = [
      ...pp.orders.map((o, i) => {
        const [n, dex] = coin(o.coin);
        return [
          name(n, `${o.side === 'B' ? 'Buy' : 'Sell'}, ${on('hl', dex)}`, o.coin),
          esc(o.sz) + ' ' + esc(n),
          price(+o.limitPx),
          price(+(market(o.coin)?.markPx || 0)),
          esc(o.orderType || 'Limit') + (o.reduceOnly ? ', reduce only' : ''),
          money(+o.sz * +o.limitPx),
          `<button class="text" data-co="${i}" ${off()}>Cancel</button>`,
        ];
      }),
      ...pend.map((o) => [
        name(o.n, `${o.open ? 'Open' : 'Close'} ${o.long ? 'long' : 'short'}, ${on(o.v)}`, null, o.v),
        money(o.size),
        'Market',
        '—',
        'Filling',
        money(o.size),
        '',
      ]),
    ];
    none = loadingOrders || ordersDelayed ? WAIT : 'No open orders.';
  } else {
    head = ['Market', 'Size', 'Price', 'Time', 'Fee', 'Profit'];
    rows = pp.fills.map((t) => {
      const [n] = coin(t.coin);
      return [
        name(n, t.dir || (t.side === 'B' ? 'Buy' : 'Sell'), t.coin),
        esc(t.sz) + ' ' + esc(n),
        price(+t.px),
        new Date(t.time).toLocaleString('en-GB', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }),
        cents(+t.fee),
        +t.closedPnl ? gain(+t.closedPnl) : '—',
      ];
    });
    none = 'No Hyperliquid trades yet.';
  }
  const empty = !terminalState.account || !rows.length;
  const waiting = empty && !!terminalState.account && none === WAIT;
  $('ppWait').hidden = !waiting;
  $('ppNone').hidden = !empty || waiting;
  $('ppNone').textContent = terminalState.account ? none : 'Connect your wallet to see your positions.';
  $('ppTable').hidden = empty;
  $('ppTable').dataset.tab = pp.tab;
  $('ppHead').innerHTML = `<tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>`;
  const managed = pp.tab === 'pos' ? pos.findIndex((p) => p.coin === pp.managing) : -1;
  drawRows($('ppRows'), empty ? [] : rows, head, managed);
  if (managed < 0) {
    if (pp.tab === 'pos' && !loading) pp.managing = null;
    perpManageStore.set(null);
  } else {
    const p = pos[managed];
    perpManageStore.set({
      host: manageHost,
      coin: p.coin,
      name: coin(p.coin)[0],
      long: +p.szi > 0,
      size: Math.abs(+p.szi),
      mark: +(market(p.coin)?.markPx || 0) || +p.positionValue / Math.abs(+p.szi),
      entry: +p.entryPx,
      liquidation: +p.liquidationPx || 0,
      exits: exitsOf(p.coin),
      isolated: p.leverage.type === 'isolated',
      free: hlAvail(p.coin.includes(':') ? p.coin.split(':')[0] : ''),
      busy: terminalState.busy,
      act: {
        exits: (tp, sl) => withTrading(() => setExits(p, tp, sl)),
        part: (share) => withTrading(() => closePerp(p, share)),
        margin: (usd) => withTrading(() => addMargin(p, usd)),
      },
    });
  }
  const bind = (key, act) =>
    document.querySelectorAll(`#ppRows [data-${key}]`).forEach((b) => (b.onclick = () => act(+b.dataset[key])));
  bind('cp', (i) => withTrading(() => closePerp(pos[i])));
  bind('ed', (i) => {
    pp.managing = pp.managing === pos[i].coin ? null : pos[i].coin;
    renderPositions2();
  });
  document.querySelectorAll('#ppRows [data-see]').forEach((b) => {
    b.onclick = () => {
      const row = rowOf(b.dataset.see, b.dataset.id);
      if (!row) return;
      pickRow(row);
      scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
  });
  bind('cl', (i) => poolClose(pools[i]));
  bind('co', (i) => {
    const order = pp.orders[i];
    withTrading(() => cancelOrder(order));
  });
  // "Add" opens the ticket on the same market, side and leverage.
  bind('add', (i) => {
    const p = pos[i],
      row = rowOf('hl', p.coin) || { v: 'hl', id: p.coin };
    pp.side = +p.szi > 0 ? 'long' : 'short';
    pp.lev = p.leverage.value;
    pickRow(row);
    $('ppSz').focus();
  });
}

// ---------- market picker: every venue, grouped by asset, sortable ----------
function pickList() {
  const P = pp.pick,
    query = P.q.trim().toUpperCase(),
    long = pp.side === 'long';
  const q = ['SP500', 'S&P500', 'S&P 500'].includes(query) ? 'US500' : query;
  const size = sizeUsd(),
    fees = venueFees();
  let rows = aggRows();
  if (P.kind === 'fav') rows = rows.filter((r) => pp.favs.has(r.s));
  else if (P.kind !== 'all') rows = rows.filter((r) => r.c === P.kind);
  if (q) rows = rows.filter((r) => r.s.includes(q) || r.n.toUpperCase().includes(q));
  // one line per asset across venues
  const g = new Map();
  for (const r of rows) (g.get(r.s) || g.set(r.s, []).get(r.s)).push(r);
  const list = [...g].map(([s, rs]) => {
    // A market opens where it can be traded. A venue that is view only comes up when there is no other.
    const mine = rs.filter(canTrade),
      open = mine.length ? mine : rs;
    const deep = open.reduce((a, b) => (depthOf(b, long) > depthOf(a, long) ? b : a)),
      rec = recommend(open, long, size, fees);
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
  const P = pp.pick;
  press('#ppPkTabs', (b) => b.dataset.f === P.kind);
  const col = (k, t) =>
    `<button type="button" data-sort="${k}" aria-pressed="${P.sort === k}">${t}${P.sort === k ? (P.dir < 0 ? ' ↓' : ' ↑') : ''}</button>`;
  $('ppPkHead').innerHTML = col('name', 'Market') + col('px', 'Price') + col('ch', '24h') + col('vol', 'Volume');
  if (!pp.agg) {
    showLoading($('ppPkRows'), PICKS);
    return;
  }
  const list = pickList();
  // Hyperliquid prices stream here, so they are fresher than the list from the server.
  for (const x of list) {
    const live = isHl(x.row) && market(x.row.id);
    if (live) Object.assign(x, { px: midOf(live), ch: +live.markPx / +live.prevDayPx - 1 });
  }
  pp.pickList = list;
  P.i = Math.min(P.i, Math.max(0, list.length - 1));
  const sel = selRow();
  $('ppPkRows').innerHTML =
    list
      .slice(0, 250)
      .map(
        (
          x,
          i,
        ) => `<div class="t-row ${P.keys && i === P.i ? 'kb' : ''}" role="option" aria-selected="${sel?.s === x.s}" data-i="${i}"><span><button type="button" class="t-star" data-fav="${esc(x.s)}" aria-pressed="${pp.favs.has(x.s)}" aria-label="Favourite ${esc(x.s)}">★</button>${marketIcon(esc(x.s), x.rows)}<b>${esc(x.n)}</b></span>
      <span>$${fmtPx(x.px)}</span><span class="${x.ch < 0 ? 'dn' : 'up'}">${x.ch == null ? '—' : (x.ch < 0 ? '−' : '+') + (Math.abs(x.ch) * 100).toFixed(2) + '%'}</span><span>${fmtUsd(x.vol)}</span></div>`,
      )
      .join('') || '<p>No market matches.</p>';
  $('ppPkRows').querySelector('.kb')?.scrollIntoView({ block: 'nearest' });
}
// One dropdown at a time. They float over the page and close on Escape or a click elsewhere.
const DROPS = [
  ['ppDD', 'ppPickBtn', 'ppPick'],
  ['ppVenueDD', 'ppVenueBtn', 'ppVenuePop'],
  ['ppIndDD', 'ppIndBtn', 'ppInd'],
];
function openDrop(panel) {
  for (const [, button, id] of DROPS) {
    $(id).hidden = id !== panel;
    $(button).setAttribute('aria-expanded', id === panel);
  }
}
function openPicker(open = $('ppPick').hidden) {
  openDrop(open ? 'ppPick' : null);
  if (open) {
    pp.pick.i = 0;
    pp.pick.keys = false;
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
$('ppVenueBtn').onclick = () => openDrop($('ppVenuePop').hidden ? 'ppVenuePop' : null);
$('ppIndBtn').onclick = () => {
  renderTools();
  openDrop($('ppInd').hidden ? 'ppInd' : null);
};
$('ppInd').onchange = (e) => {
  pp.ind = { ...pp.ind, [e.target.dataset.ind]: e.target.checked };
  store('pp-ind', pp.ind);
  tools?.show(pp.ind);
};
$('ppDraw').onclick = () => {
  if (!tools) return;
  if (tools.drawing) tools.stopDrawing();
  else if (tools.drawn) tools.clear();
  else tools.startDrawing();
  renderTools();
};
$('ppWide').onclick = () => {
  const wide = $('perpsView').classList.toggle('wide'),
    label = wide ? 'Show order book' : 'Bigger chart';
  $('ppWide').setAttribute('aria-pressed', wide);
  $('ppWide').title = label;
  $('ppWide').setAttribute('aria-label', label);
};
$('ppSearch').oninput = (e) => {
  pp.pick.q = e.target.value;
  pp.pick.i = 0;
  pp.pick.keys = !!pp.pick.q;
  renderPicker();
};
$('ppPick').onclick = (e) => {
  const f = e.target.closest('[data-fav]');
  if (f) {
    const s = f.dataset.fav;
    pp.favs.has(s) ? pp.favs.delete(s) : pp.favs.add(s);
    store('pp-favs', [...pp.favs]);
    return renderPicker();
  }
  const kind = e.target.closest('[data-f]');
  if (kind) {
    pp.pick.kind = kind.dataset.f;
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
  if (e.key === 'Escape' && !open) return openDrop(null);
  if (!open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    openPicker(false);
    $('ppPickBtn').focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    // The first arrow starts from the market that is open now.
    if (!pp.pick.keys) pp.pick.i = pp.pickList?.findIndex((x) => x.s === selRow()?.s) ?? 0;
    pp.pick.keys = true;
    pp.pick.i = Math.max(
      0,
      Math.min((pp.pickList?.length || 1) - 1, Math.min(249, pp.pick.i + (e.key === 'ArrowDown' ? 1 : -1))),
    );
    renderPicker();
  } else if (e.key === 'Enter' && pp.pick.keys) {
    e.preventDefault();
    pickAt(pp.pick.i);
  }
});
document.addEventListener('click', (e) => {
  // A click that redrew its own list is no longer in the page, so ask for the path it took.
  for (const [box, , id] of DROPS) if (!$(id).hidden && !e.composedPath().includes($(box))) openDrop(null);
});
$('ppVenues').onclick = (e) => {
  const b = e.target.closest('[data-v]');
  if (b) {
    openDrop(null);
    pickRow(rowOf(b.dataset.v, b.dataset.id));
  }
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
$('ppSlip').onchange = (e) => {
  pp.pslip = +e.target.value;
  renderTicket();
};
press('#ppTf', (b) => b.dataset.tf === pp.tf);
document.querySelectorAll('#ppTf button').forEach(
  (b) =>
    (b.onclick = () => {
      pp.tf = b.dataset.tf;
      press('#ppTf', (x) => x === b);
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
  pp.lev = Math.max(levRange.min, Math.min(+e.target.value, levRange.max));
  levTouched = true;
  renderTicket();
};
$('ppLevX').oninput = (e) => {
  const text = e.target.value.replace(',', '.').replace(/[^\d.]/g, ''),
    { min, max } = levRange;
  if (text !== e.target.value) e.target.value = text;
  const wanted = Math.round(+text * 100) / 100;
  $('ppLevNote').textContent = +text > max ? `${max}× is the most here` : '';
  if (!(wanted >= min)) return;
  pp.lev = Math.min(wanted, max);
  levTouched = true;
  renderTicket();
};
// Braces matter: a handler that answers false swallows the key.
$('ppLevX').onkeydown = (e) => {
  if (e.key === 'Enter') e.target.blur();
};
$('ppLevX').onblur = () => {
  $('ppLevNote').textContent = '';
  renderTicket();
};
function sizeChanged() {
  const row = selRow();
  if (row) renderVenueCosts(row);
  renderTicket();
}
// Dollars or the asset. What is typed keeps its worth, and going back without an edit gives the same figure again.
let turned = null;
$('ppUnit').onclick = (e) => {
  const unit = e.target.closest('button')?.dataset.v;
  if (!unit || unit === pp.unit) return;
  const typed = $('ppSz').value,
    usd = sizeUsd(),
    back = turned && turned.to === typed && turned.at === sized?.at ? turned.from : null;
  pp.unit = unit;
  store('pp-unit', pp.unit);
  const next = !typed ? '' : (back ?? (pp.unit === 'coin' ? coinsFor(usd) || '' : Math.round(usd * 100) / 100));
  turned = { from: typed, to: String(next), at: sized?.at };
  writeSize(next, sizeTouched);
  sizeChanged();
};
$('ppSz').oninput = () => {
  sizeTouched = $('ppSz').value !== '';
  sizeChanged();
};
$('ppPx').oninput = $('ppReduce').onchange = () => renderTicket();
const maxNow = () => (isPool(selRow()) ? pp.pool.usdc || 0 : hlAvail(curDex()));
$('ppQuick').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const usd = +b.dataset.usd || maxNow() * pp.lev * +b.dataset.p;
  // In the asset, a little less than everything, so the next small price move still leaves it affordable.
  writeSize(pp.unit === 'coin' ? inUnit(+b.dataset.p === 1 ? usd * 0.995 : usd) : Math.floor(usd), true);
  sizeChanged();
};
// wantUsd: how much is missing. The window starts from it.
function addFunds(wantUsd) {
  const r = selRow();
  if (isHl(r)) openFunding({ ...Funding.hyper(), wantUsd });
  else if (isPool(r)) openFunding({ ...Funding.wallet('USDC on Arbitrum', 42161, Funding.arb), wantUsd });
}
$('ppAddFunds').onclick = () => addFunds();
$('ppMvBack').onclick = () => {
  $('ppMvAmt').value = Math.floor(hlAvail(curDex()) * 100) / 100;
  moveUsdc(false);
};

export { pp, renderPerps, loadUser, isPool, selRow, loadPools, loadAgg, fmtPx, tick, HL_BRIDGE };
