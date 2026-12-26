import { ethers } from 'ethers';
import { RPCS, venueFetch } from './runtime.js';
import { ERC20, switchChain, money, approve, send } from './app.js';
import { signer } from './wallet.js';
import { openBatch, flushBatch } from './transactions.js';

// Perp venues beyond Hyperliquid: metadata for all six, GMX v2 + gTrade trading on Arbitrum (pool-based: you trade
// against a liquidity pool at the oracle price, a keeper fills your order a few seconds after your tx), read-only order
// books for the venues Vess links out to (Lighter, Aster, dYdX), and the "which venue for this asset" recommendation.
const VENUES = {
  hl: {
    name: 'Hyperliquid',
    kind: 'book',
    trade: true,
    url: (r) => `https://app.hyperliquid.xyz/trade/${encodeURIComponent(r.id)}`,
  },
  gmx: { name: 'GMX', kind: 'pool', trade: true, chain: 'Arbitrum', url: () => 'https://app.gmx.io/#/trade' },
  gtrade: {
    name: 'gTrade',
    kind: 'pool',
    trade: true,
    chain: 'Arbitrum',
    url: (r) => `https://gains.trade/trading#${encodeURIComponent(r.n)}-USD`,
  },
  lighter: {
    name: 'Lighter',
    kind: 'book',
    url: (r) => `https://app.lighter.xyz/trade/${encodeURIComponent(r.n)}`,
  },
  aster: {
    name: 'Aster',
    kind: 'book',
    url: (r) => `https://www.asterdex.com/en/futures/v1/${encodeURIComponent(r.id)}`,
  },
  dydx: { name: 'dYdX', kind: 'book', url: (r) => `https://dydx.trade/trade/${encodeURIComponent(r.id)}` },
};
const venueName = (r) => (r.v === 'hl' && r.dex ? `Hyperliquid · ${r.dex}` : VENUES[r.v].name);

// ---------- recommendation ----------
// OI and volume are an activity proxy, not executable order-book quotes.
// GMX publishes actual available capacity by side.
function depthOf(r, long) {
  if (r.v === 'gmx') return (long ? r.pool?.liqL : r.pool?.liqS) ?? 0;
  return (r.oi || 0) + (r.vol || 0);
}
function hlRate(m, base) {
  const scale = Number(m.deployerFeeScale ?? 0);
  return m.dex ? base * (scale < 1 ? scale + 1 : scale * 2) * (m.growthMode === 'enabled' ? 0.1 : 1) : base;
}
function entryRate(row, fees = {}) {
  if (row.v === 'hl') return hlRate(row, fees.hl ?? 0.00045) + (fees.builder || 0);
  if (row.v === 'gmx') return 0.0006; // upper estimate, as in the order ticket
  if (row.v === 'gtrade') return row.pool?.fee + row.pool?.spread;
  return row.takerFee;
}
function rankVenues(rows, long, size, fees) {
  return rows
    .map((row) => {
      const rate = entryRate(row, fees),
        funding = long ? row.fl : row.fs,
        depth = depthOf(row, long);
      const fee = Number.isFinite(rate) && rate >= 0 ? rate * size : null;
      const daily = Number.isFinite(funding) ? (funding * size) / 365 : null;
      const minimum = row.pool?.minPos ?? row.minQuote ?? (row.v === 'hl' ? 10 : 0);
      // For books and gTrade, only shortlist sizes up to 1% of OI + daily volume.
      const limit = row.v === 'gmx' ? depth : depth * 0.01;
      const reason = !(size > 0)
        ? 'Enter a size'
        : size < minimum
          ? 'Below minimum'
          : size > limit
            ? row.v === 'gmx'
              ? 'Insufficient pool capacity'
              : 'Low market activity for size'
            : fee == null
              ? 'Fee unavailable'
              : daily == null
                ? 'Funding unavailable'
                : '';
      return { row, fee, daily, depth, reason };
    })
    .sort(
      (a, b) =>
        Number(!!a.reason) - Number(!!b.reason) ||
        (a.fee ?? Infinity) - (b.fee ?? Infinity) ||
        (a.daily ?? Infinity) - (b.daily ?? Infinity) ||
        b.depth - a.depth,
    );
}
function recommend(rows, long, size, fees) {
  const first = rankVenues(rows, long, size, fees)[0];
  return first && !first.reason ? first : null;
}

// ---------- shared Arbitrum plumbing ----------
const ARB = 42161,
  ARB_USDC_V = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
let arbP = null;
const arbRead = () =>
  (arbP ||= new ethers.JsonRpcProvider(window.ARB_RPC || RPCS[42161][0], ARB, { staticNetwork: true }));
async function arbUsdc(addr) {
  return +ethers.formatUnits(await new ethers.Contract(ARB_USDC_V, ERC20, arbRead()).balanceOf(addr), 6);
}
const e30 = (usd) => ethers.parseUnits(usd.toFixed(6), 30);
// GMX prices are USD per smallest token unit × 1e30, i.e. price × 10^(30 − token decimals)
const gmxPx = (px, dec) => ethers.parseUnits(px.toFixed(30 - dec), 30 - dec);
// the price an order is bounded by is read right before sending (the market list is up to 15 s old)
async function freshPx(v, { idx, dec, pair }) {
  if (v === 'gmx') {
    const t = await (await venueFetch('https://arbitrum-api.gmxinfra.io/prices/tickers')).json(),
      x = t.find((x) => x.tokenAddress.toLowerCase() === idx.toLowerCase());
    if (x) return (+x.minPrice + +x.maxPrice) / 2 / 10 ** (30 - dec);
  }
  if (v === 'gtrade') {
    const c = await (await venueFetch('https://backend-pricing.eu.gains.trade/charts')).json();
    if (c.closes[pair] > 0) return c.closes[pair];
  }
  throw new Error('Could not read a fresh price. Try again.');
}

// ---------- GMX v2 (synthetics) ----------
// addresses GMX's own app uses (gmx-interface sdk/src/configs/contracts.ts); the gmx-synthetics repo also lists a newer router the protocol doesn't authorize yet
const GMXC = {
  er: '0x6776c2b52179BC737193DE3bc75262681006AA27',
  router: '0x7452c558d45f8afC8c83dAe62C3f8A5BE19c71f6',
  vault: '0x31eF83a530Fde1B38EE9A18093A333D8Bbbc40D5',
  ds: '0xFD70de6b91282D8017aA4E741e9Ae325CAb992d8',
  reader: '0xAda708aFf0f1D784D28cd8Ff4d6D977fF9599e5D',
};
// signatures checked against the live contracts' bytecode
const GMX_ER = [
  'function multicall(bytes[] data) payable returns (bytes[] results)',
  'function sendWnt(address receiver, uint256 amount) payable',
  'function sendTokens(address token, address receiver, uint256 amount) payable',
  'function createOrder(((address receiver, address cancellationReceiver, address callbackContract, address uiFeeReceiver, address market, address initialCollateralToken, address[] swapPath) addresses, (uint256 sizeDeltaUsd, uint256 initialCollateralDeltaAmount, uint256 triggerPrice, uint256 acceptablePrice, uint256 executionFee, uint256 callbackGasLimit, uint256 minOutputAmount, uint256 validFromTime) numbers, uint8 orderType, uint8 decreasePositionSwapType, bool isLong, bool shouldUnwrapNativeToken, bool autoCancel, bytes32 referralCode, bytes32[] dataList) params) payable returns (bytes32)',
];
const GMX_READER = [
  'function getAccountPositions(address dataStore, address account, uint256 start, uint256 end) view returns (((address account, address market, address collateralToken) addresses, (uint256 sizeInUsd, uint256 sizeInTokens, uint256 collateralAmount, int256 pendingImpactAmount, uint256 borrowingFactor, uint256 fundingFeeAmountPerSize, uint256 longTokenClaimableFundingAmountPerSize, uint256 shortTokenClaimableFundingAmountPerSize, uint256 increasedAtTime, uint256 decreasedAtTime) numbers, (bool isLong) flags)[])',
  'function getAccountOrders(address dataStore, address account, uint256 start, uint256 end) view returns ((bytes32 orderKey, ((address account, address receiver, address cancellationReceiver, address callbackContract, address uiFeeReceiver, address market, address initialCollateralToken, address[] swapPath) addresses, (uint8 orderType, uint8 decreasePositionSwapType, uint256 sizeDeltaUsd, uint256 initialCollateralDeltaAmount, uint256 triggerPrice, uint256 acceptablePrice, uint256 executionFee, uint256 callbackGasLimit, uint256 minOutputAmount, uint256 uiFeeFactor, uint256 updatedAtTime, uint256 validFromTime, uint256 srcChainId) numbers, (bool isLong, bool shouldUnwrapNativeToken, bool isFrozen, bool autoCancel) flags, bytes32[] _dataList) order)[])',
];
const GMX_OT = { MarketIncrease: 2, MarketDecrease: 4 };
// Keeper fee, paid in ETH up front; GMX refunds what the keeper doesn't use. Must cover GMX's gas estimate × the tx's gas
// price, so size it from the live gas price with lots of room. ponytail: fixed 8M gas budget; read GMX's DataStore gas keys if keepers start rejecting.
async function gmxExecFee() {
  const g = (await arbRead().getFeeData()).gasPrice || 10n ** 8n;
  const f = g * 2n * 8_000_000n;
  return f > 2n * 10n ** 14n ? f : 2n * 10n ** 14n;
}

function gmxParams(me, market, col, { usd, px, dec, long, increase, slip, fee, colAmt = 0n }) {
  const Z = ethers.ZeroAddress,
    up = increase === long; // buying the index token (open long / close short) → accept a higher price
  return {
    addresses: {
      receiver: me,
      cancellationReceiver: Z,
      callbackContract: Z,
      uiFeeReceiver: Z,
      market,
      initialCollateralToken: col,
      swapPath: [],
    },
    numbers: {
      sizeDeltaUsd: e30(usd),
      initialCollateralDeltaAmount: colAmt,
      triggerPrice: 0n,
      acceptablePrice: gmxPx(px * (up ? 1 + slip : 1 - slip), dec),
      executionFee: fee,
      callbackGasLimit: 0n,
      minOutputAmount: 0n,
      validFromTime: 0n,
    },
    orderType: increase ? GMX_OT.MarketIncrease : GMX_OT.MarketDecrease,
    decreasePositionSwapType: 0,
    isLong: long,
    shouldUnwrapNativeToken: false,
    autoCancel: false,
    referralCode: ethers.ZeroHash,
    dataList: [],
  };
}
async function gmxOpen(r, { long, usd, lev, slip }) {
  await switchChain(ARB);
  const s = await signer(),
    me = await s.getAddress(),
    colAmt = ethers.parseUnits((usd / lev).toFixed(6), 6),
    fee = await gmxExecFee();
  const usdc = new ethers.Contract(ARB_USDC_V, ERC20, s),
    er = new ethers.Contract(GMXC.er, GMX_ER, s);
  const have = await usdc.balanceOf(me);
  if (have < colAmt)
    throw new Error(
      `You have ${ethers.formatUnits(have, 6)} USDC on Arbitrum; this needs ${ethers.formatUnits(colAmt, 6)}.`,
    );
  const p = gmxParams(me, r.id, ARB_USDC_V, {
    usd,
    px: await freshPx('gmx', r.pool),
    dec: r.pool.dec,
    long,
    increase: true,
    slip,
    fee,
  });
  const what = `${long ? 'Long' : 'Short'} ${r.n} ${money(usd)} at ${lev}× on GMX`;
  await openBatch(ARB, s);
  await approve(usdc, GMXC.router, colAmt, 'USDC');
  await send(
    what,
    er,
    'multicall',
    [
      [
        er.interface.encodeFunctionData('sendWnt', [GMXC.vault, fee]),
        er.interface.encodeFunctionData('sendTokens', [ARB_USDC_V, GMXC.vault, colAmt]),
        er.interface.encodeFunctionData('createOrder', [p]),
      ],
    ],
    fee,
  );
  await flushBatch(what);
}
async function gmxClose(pos, { slip }) {
  await switchChain(ARB);
  const s = await signer(),
    me = await s.getAddress(),
    fee = await gmxExecFee(),
    er = new ethers.Contract(GMXC.er, GMX_ER, s);
  const p = gmxParams(me, pos.market, pos.colToken, {
    usd: pos.size,
    px: await freshPx('gmx', pos),
    dec: pos.dec,
    long: pos.long,
    increase: false,
    slip,
    fee,
  });
  p.numbers.sizeDeltaUsd = pos.sizeRaw; // exactly the position: closes it fully, collateral + PnL come back to the wallet
  await send(
    `Close ${pos.n} on GMX`,
    er,
    'multicall',
    [
      [
        er.interface.encodeFunctionData('sendWnt', [GMXC.vault, fee]),
        er.interface.encodeFunctionData('createOrder', [p]),
      ],
    ],
    fee,
  );
}
async function gmxPositions(me, all, priceOf) {
  const rd = new ethers.Contract(GMXC.reader, GMX_READER, arbRead());
  const [raw, os] = await Promise.all([
    arbRead().call({
      to: GMXC.reader,
      data: rd.interface.encodeFunctionData('getAccountPositions', [GMXC.ds, me, 0, 100]),
    }),
    rd.getAccountOrders(GMXC.ds, me, 0, 100),
  ]);
  // Positions are decoded by layout: the live Reader returns more number fields than any published ABI (15 vs 10), so an ABI
  // decode misreads isLong. Each position is a static tuple: [account, market, collateralToken, sizeInUsd, sizeInTokens, collateralAmount, …, isLong]
  const w = raw.slice(2).match(/.{64}/g) || [],
    n = Number(BigInt('0x' + (w[1] || '0'))),
    per = n ? (w.length - 2) / n : 0;
  if (w.length < 2 || !Number.isInteger(per) || (n && per < 7)) throw Error('GMX sent an incomplete answer');
  const pos = Array.from({ length: n }, (_, i) => w.slice(2 + i * per, 2 + (i + 1) * per))
    .map((x) => {
      const addr = (k) => ethers.getAddress('0x' + x[k].slice(24)),
        num = (k) => BigInt('0x' + x[k]),
        market = addr(1),
        colToken = addr(2),
        m = all[market.toLowerCase()];
      if (!m) throw Error('GMX market metadata unavailable');
      const sizeRaw = num(3),
        size = +ethers.formatUnits(sizeRaw, 30),
        toks = +ethers.formatUnits(num(4), m.dec),
        px = priceOf(m.s),
        long = num(per - 1) === 1n;
      const col = colToken.toLowerCase() === ARB_USDC_V.toLowerCase() ? +ethers.formatUnits(num(5), 6) : null;
      return {
        v: 'gmx',
        n: m.s,
        long,
        size,
        sizeRaw,
        entry: toks ? size / toks : 0,
        px,
        pnl: px ? (long ? toks * px - size : size - toks * px) : 0,
        col,
        lev: col ? size / col : null,
        market,
        colToken,
        dec: m.dec,
        idx: m.idx,
      };
    })
    .filter(Boolean);
  const pending = os
    .filter((o) => [2, 4].includes(Number(o.order.numbers.orderType)))
    .map((o) => ({
      v: 'gmx',
      n: all[o.order.addresses.market.toLowerCase()]?.s || '?',
      long: o.order.flags.isLong,
      open: Number(o.order.numbers.orderType) === 2,
      size: +ethers.formatUnits(o.order.numbers.sizeDeltaUsd, 30),
    }));
  return { pos, pending };
}

// ---------- gTrade (Gains Network) ----------
const GNS = '0xFF162c694eAA571f685030649814282eA457f169',
  GNS_USDC = 3,
  GNS_COLL = { 1: ['DAI', 18], 2: ['WETH', 18], 3: ['USDC', 6], 4: ['GNS', 18] };
const GNS_TRADE =
  '(address user, uint32 index, uint16 pairIndex, uint24 leverage, bool long, bool isOpen, uint8 collateralIndex, uint8 tradeType, uint120 collateralAmount, uint64 openPrice, uint64 tp, uint64 sl, bool isCounterTrade, uint160 positionSizeToken, uint24 __placeholder)';
const GNS_ABI = [
  `function openTrade(${GNS_TRADE} _trade, uint16 _maxSlippageP, address _referrer)`,
  'function closeTradeMarket(uint32 _index, uint64 _expectedPrice)',
  `function getTrades(address _trader) view returns (${GNS_TRADE}[])`,
  `function getPendingOrders(address _user) view returns ((${GNS_TRADE} trade, address user, uint32 index, bool isOpen, uint8 orderType, uint32 createdBlock, uint16 maxSlippageP)[])`,
];
// units: leverage ×1e3, prices ×1e10, slippage % ×1e3 (1% = 1000), collateral in token decimals
const gnsTrade = (me, pairIndex, { long, lev, col, px }) => ({
  user: me,
  index: 0,
  pairIndex,
  leverage: Math.round(lev * 1e3),
  long,
  isOpen: true,
  collateralIndex: GNS_USDC,
  tradeType: 0,
  collateralAmount: col,
  openPrice: BigInt(Math.round(px * 1e10)),
  tp: 0n,
  sl: 0n,
  isCounterTrade: false,
  positionSizeToken: 0n,
  __placeholder: 0,
});
async function gnsOpen(r, { long, usd, lev, slip }) {
  await switchChain(ARB);
  const s = await signer(),
    me = await s.getAddress(),
    col = ethers.parseUnits((usd / lev).toFixed(6), 6);
  const usdc = new ethers.Contract(ARB_USDC_V, ERC20, s),
    d = new ethers.Contract(GNS, GNS_ABI, s);
  const have = await usdc.balanceOf(me);
  if (have < col)
    throw new Error(
      `You have ${ethers.formatUnits(have, 6)} USDC on Arbitrum; this needs ${ethers.formatUnits(col, 6)}.`,
    );
  const what = `${long ? 'Long' : 'Short'} ${r.n} ${money(usd)} at ${lev}× on gTrade`;
  await openBatch(ARB, s);
  await approve(usdc, GNS, col, 'USDC');
  await send(what, d, 'openTrade', [
    gnsTrade(me, r.id, { long, lev, col, px: await freshPx('gtrade', { pair: r.id }) }),
    Math.round(slip * 1e5),
    ethers.ZeroAddress,
  ]);
  await flushBatch(what);
}
async function gnsClose(pos) {
  await switchChain(ARB);
  const d = new ethers.Contract(GNS, GNS_ABI, await signer());
  await send(`Close ${pos.n} on gTrade`, d, 'closeTradeMarket', [
    pos.index,
    BigInt(Math.round((await freshPx('gtrade', { pair: pos.pair })) * 1e10)),
  ]);
}
async function gnsPositions(me, pairs, priceOf) {
  const d = new ethers.Contract(GNS, GNS_ABI, arbRead()),
    [ts, po] = await Promise.all([d.getTrades(me), d.getPendingOrders(me)]);
  const pos = ts
    .filter((t) => t.isOpen)
    .map((t) => {
      const [sym, dc] = GNS_COLL[Number(t.collateralIndex)] || ['?', 18],
        p = pairs[Number(t.pairIndex)],
        px = p ? priceOf(p.s, p) : 0,
        open = Number(t.openPrice) / 1e10,
        lev = Number(t.leverage) / 1e3;
      const col = +ethers.formatUnits(t.collateralAmount, dc),
        move = px && open ? (px / open - 1) * (t.long ? 1 : -1) : 0;
      return {
        v: 'gtrade',
        n: p?.n || '#' + t.pairIndex,
        pair: Number(t.pairIndex),
        long: t.long,
        index: Number(t.index),
        entry: open,
        px,
        lev,
        col,
        colSym: sym,
        size: col * lev,
        pnl: col * lev * move,
      };
    });
  const pending = po
    .filter((o) => o.isOpen !== false)
    .map((o) => ({
      v: 'gtrade',
      n: pairs[Number(o.trade.pairIndex)]?.n || '?',
      long: o.trade.long,
      open: Number(o.orderType) === 0 /* MARKET_OPEN; 1 = MARKET_CLOSE */,
      size: (+ethers.formatUnits(o.trade.collateralAmount, 6) * Number(o.trade.leverage)) / 1e3,
    }));
  return { pos, pending };
}

// ---------- order books of the venues Vess links out to, in Hyperliquid's level shape ----------
async function extBook(r) {
  const j = async (u) => (await venueFetch(u)).json(),
    lv = (a, p, q) => a.slice(0, 20).map((x) => ({ px: String(x[p]), sz: String(x[q]) }));
  if (r.v === 'dydx') {
    const b = await j(`https://indexer.dydx.trade/v4/orderbooks/perpetualMarket/${encodeURIComponent(r.id)}`);
    return [lv(b.bids, 'price', 'size'), lv(b.asks, 'price', 'size')];
  }
  if (r.v === 'aster') {
    const b = await j(`https://fapi.asterdex.com/fapi/v1/depth?symbol=${encodeURIComponent(r.id)}&limit=20`);
    return [lv(b.bids, 0, 1), lv(b.asks, 0, 1)];
  }
  if (r.v === 'lighter') {
    // individual orders: merge same-price ones into levels
    const b = await j(`https://mainnet.zklighter.elliot.ai/api/v1/orderBookOrders?market_id=${r.id}&limit=60`);
    const merge = (a, desc) => {
      const m = new Map();
      for (const o of a) m.set(o.price, (m.get(o.price) || 0) + +o.remaining_base_amount);
      return [...m]
        .sort((x, y) => (desc ? y[0] - x[0] : x[0] - y[0]))
        .slice(0, 20)
        .map(([px, sz]) => ({ px, sz: String(sz) }));
    };
    return [merge(b.bids, true), merge(b.asks, false)];
  }
  return null;
}

export {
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
};
