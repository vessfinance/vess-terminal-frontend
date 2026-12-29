import { acted, spoken } from './activity.js';
import { ethers } from 'ethers';
import { apiJson, userError, measure, timing, mapBounded } from './runtime.js';
import { chainLabel, FORK, same, ERC20, switchChain, approve, log } from './app.js';
import { HL } from './hl.js';
import { heldBy, readFunds } from './funds.js';
import { bring, needActions, needOf } from './need.js';
import { optionStore } from './stores.js';
import { terminalState } from './state.js';
import { openWithdrawal } from './withdraw.js';
import { Funding, openFunding } from './funding.js';
import { Rysk } from './rysk.js';
import { walletProvider, signer, connect } from './wallet.js';
import { tradingKey, keyLifetime, saveKey, revokeKey } from './sessions.js';
import { OPTV } from './optvenues.js';
import { coinOf, insight } from './optionChart.js';

// Rysk markets and Derive order books are independent. Warm both before the user switches tabs.
const op = {
  u: 'ETH',
  all: false,
  side: 'buy',
  amount: 100,
  up: {},
  down: {},
  chains: new Map(),
  past: new Map(),
  warm: new Set(),
};
const rysk = { rows: [], call: {}, put: {} };
const DAY = 86400;
const optRows = () => (op.chains.get(op.u)?.rows || []).filter((r) => r.exp * 1000 > Date.now());
const optIndexPx = () => optRows().find((r) => r.idx)?.idx;
// up and down buy on Derive, calls and puts earn on Rysk, chain is every Derive contract.
const MODES = {
  '#options': 'up',
  '#options/down': 'down',
  '#options/calls': 'call',
  '#options/puts': 'put',
  '#options/ladder': 'chain',
};
const optMode = () => MODES[location.hash] || 'up';
const optOpen = () => document.body.dataset.view === 'options';
const ryskOpen = () => optOpen() && ['call', 'put'].includes(optMode());
const deriveOpen = () => optOpen() && !ryskOpen();
const ryskType = () => (optMode() === 'put' ? 'put' : 'call');

async function marketJson(url) {
  return apiJson(url);
}

// ---------- get paid upfront: covered calls and cash-secured puts on Rysk ----------
const nearest = (list, target, of = (x) => x) =>
  list.reduce((a, b) => (Math.abs(of(b) - target) < Math.abs(of(a) - target) ? b : a));
const routeKey = (r) => [r.chainId, r.asset, r.currency].join(':');
const big = (n) => BigInt(n);
const lockToken = (m) => ({
  address: m.collateralAsset,
  decimals: m.decimals,
  symbol: m.type === 'put' ? m.currency : m.asset,
});
// What the smallest order locks, in whole units of the collateral.
const leastLock = (m) => (Number(m.minTradeSize) / 1e18) * (m.type === 'put' ? m.strike : 1);
function lockedQuantity(m, text) {
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return 0n;
  const amount = ethers.parseUnits((+text).toFixed(12), 18);
  const strike = ethers.parseUnits(String(m.strike), 18),
    wanted = m.type === 'put' ? (amount * 10n ** 18n) / strike : amount;
  return wanted - (wanted % big(m.minTradeSize));
}

const MAIN = ['ETH', 'BTC', 'HYPE', 'SOL'],
  rank = (u) => (MAIN.includes(u) ? MAIN.indexOf(u) : 9);
const indexUnders = () =>
  op.index?.underlyings.length ? op.index.underlyings.map((x) => x.u).sort((a, b) => rank(a) - rank(b)) : [op.u];
const indexPrices = () => Object.fromEntries((op.index?.underlyings || []).map((x) => [x.u, x.idx]));

// Rysk's list can be a snapshot from a while ago. The newest price known for the asset is shown, whoever it came from.
function newestPrice(u, listed) {
  const { rows, at } = op.chains.get(u) || {},
    here = rows?.find((r) => r.idx)?.idx,
    there = indexPrices()[u];
  const known = [
    [rysk.at, listed],
    [at, here],
    [op.index?.at, there],
  ].filter(([when, price]) => when && price > 0);
  return known.reduce((a, b) => (b[0] > a[0] ? b : a), [0, listed])[1];
}
function earnView() {
  const type = ryskType(),
    state = rysk[type],
    markets = rysk.rows.filter((r) => r.type === type && r.expiry * 1000 > Date.now());
  const base = {
    mode: type,
    error: rysk.error || '',
    loading: !rysk.at,
    result: rysk.result,
    ready: false,
    unders: [],
  };
  if (!markets.length) {
    closeRyskTicket();
    return base;
  }
  const unders = [...new Set(markets.map((r) => r.underlying))].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
  if (!unders.includes(state.under)) state.under = unders[0];
  const group = markets.filter((r) => r.underlying === state.under);
  const routes = [...new Map(group.map((r) => [routeKey(r), r])).values()].map((r) => {
    const token = lockToken(r),
      holds = heldBy([[r.chainId, token]]);
    return {
      key: routeKey(r),
      row: r,
      held: holds && (holds[r.chainId] || 0),
      label: `${token.symbol} on ${chainLabel(r.chainId)}` + (type === 'call' ? `, paid in ${r.currency}` : ''),
    };
  });
  routes.sort((a, b) => (b.held || 0) - (a.held || 0) || a.row.chainId - b.row.chainId);
  // The wallet's own collateral comes first until the person picks one.
  const route =
    routes.find((r) => r.key === state.route) ||
    routes.find((r) => r.held > 0) ||
    routes.find(
      (r) => ['WETH', 'WBTC', 'WHYPE'].includes(r.row.asset) && ['USDC', 'USDT'].includes(r.row.currency),
    ) ||
    routes[0];
  const series = group.filter((r) => routeKey(r) === route.key);
  const expiries = [...new Set(series.map((r) => r.expiry))].sort((a, b) => a - b);
  const expiry = expiries.includes(state.expiry) ? state.expiry : nearest(expiries, Date.now() / 1000 + 36 * DAY);
  const all = series.filter((r) => r.expiry === expiry && r.apr != null).sort((a, b) => a.strike - b.strike);
  const listed = all.length ? all : series.filter((r) => r.expiry === expiry);
  const spot = newestPrice(state.under, listed[0].spot);
  let strikes = listed.filter((r) => (type === 'put' ? r.strike < spot * 1.005 : r.strike > spot * 0.995));
  if (!strikes.length) strikes = listed;
  strikes = type === 'put' ? strikes.slice(-5) : strikes.slice(0, 5);
  const market = nearest(strikes, state.strike || spot * (type === 'put' ? 0.89 : 1.14), (r) => r.strike);

  const least = leastLock(market);
  // The example is the smallest order. Another market needs another example.
  const kind = [state.under, market.type].join();
  if (state.kind !== kind) {
    state.kind = kind;
    state.lock = String(type === 'put' ? Math.ceil(least / 100) * 100 : least);
    state.example = true;
  } else if (state.example && +state.lock < least) state.lock = String(Math.ceil(least / 100) * 100);

  const key = [route.key, market.strike, market.expiry, market.assetAddress, market.usd].join(':');
  if (rysk.ticket?.key !== key || rysk.ticket.owner !== terminalState.account) {
    closeRyskTicket();
    rysk.ticket = { key, market, owner: terminalState.account, symbol: lockToken(market).symbol };
  }
  const t = rysk.ticket;
  t.quantity = lockedQuantity(market, state.lock);
  let order = null,
    invalid = '';
  const most = (Number(market.maxTradeSize) / 1e18) * (type === 'put' ? market.strike : 1);
  if (t.quantity <= 0n) invalid = `The smallest amount is ${short(least)} ${t.symbol}.`;
  else if (t.quantity > big(market.maxTradeSize))
    invalid = `The most you can lock here is ${short(most)} ${t.symbol}.`;
  else
    try {
      order = ryskOrder(t);
    } catch (e) {
      invalid = userError(e);
    }
  const size = Number(t.quantity) / 1e18,
    days = (market.expiry - Date.now() / 1000) / DAY,
    value = size * (type === 'put' ? market.strike : spot);
  warmChain(state.under);
  const quote = t.quote && {
    net: Number(t.quote.net) / 1e6,
    fee: Number(t.quote.terms.gasFee) / 1e6,
    seconds: Math.max(0, Math.ceil((t.quote.terms.validUntil * 1000 - Date.now()) / 1000)),
  };
  let stage = 'quote';
  if (rysk.result?.unknown) stage = 'unknown';
  else if (!terminalState.account) stage = 'connect';
  else if (quote)
    stage = FORK
      ? 'fork'
      : t.preview === 'network'
        ? 'network'
        : t.preview
          ? 'quote'
          : t.fundingIssue
            ? 'fund'
            : t.approved
              ? 'accept'
              : 'approve';
  const locks = order ? Number(ethers.formatUnits(order.amount, market.decimals)) : 0;
  return {
    ...base,
    ready: true,
    unders,
    prices: Object.fromEntries(
      unders.map((u) => [
        u,
        u === state.under ? spot : newestPrice(u, markets.find((r) => r.underlying === u).spot),
      ]),
    ),
    under: state.under,
    spot,
    routes: routes.map(({ key: k, label }) => ({ key: k, label })),
    route: route.key,
    held: route.held,
    expiries,
    expiry,
    strikes: strikes.map((r) => ({ k: r.strike, apr: r.apr })),
    strike: market.strike,
    apr: market.apr,
    days,
    unit: t.symbol,
    currency: market.currency,
    network: chainLabel(market.chainId),
    lock: state.lock,
    least,
    locks,
    need: needOf({ chainId: market.chainId, token: lockToken(market), amount: locks, exact: true }),
    size,
    ...insight(op.chains.get(state.under)?.rows || [], market.expiry, spot),
    estimate: market.apr == null ? null : (value * market.apr * days) / 365,
    quote,
    stage,
    invalid,
    issue: t.fundingIssue || '',
    failed: t.error || '',
    working: rysk.working || '',
    history: pastOf(state.under),
  };
}
const short = (n) => Number(n.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 6 });

const ryskUnits = (value, decimals) => ethers.formatUnits(value, decimals).replace(/\.0$/, '');

function clearRyskQuote(t, error = '') {
  clearInterval(t.clock);
  t.socket?.close();
  t.socket = t.quote = t.order = null;
  t.preview = t.fundingIssue = '';
  t.approved = false;
  t.error = error;
}

function closeRyskTicket() {
  const t = rysk.ticket;
  if (t && !t.sent) clearRyskQuote(t);
  rysk.ticket = null;
}

function ryskOrder(t) {
  if (!(t.quantity > 0n)) throw Error('Enter an amount.');
  return Rysk.order(
    t.market,
    t.quantity,
    ethers.parseUnits(String(t.market.strike), 8),
    t.owner || ethers.ZeroAddress,
  );
}
const updateRyskTicket = () => ryskOpen() && publish();

function checkRyskTicket(t) {
  if (rysk.ticket !== t || terminalState.account !== t.owner || !t.order || t.market.expiry * 1000 <= Date.now()) {
    throw Error('Something changed. Ask for a new quote.');
  }
  if (t.quote && t.quote.terms.validUntil * 1000 <= Date.now())
    throw Error('The quote ran out. Ask for a new one.');
  if (t.socket && t.socket.readyState !== WebSocket.OPEN)
    throw Error('Rysk went offline for a moment. Ask for a new quote.');
}

async function checkRyskWallet(t) {
  const [chain, wallets] = await Promise.all(
    ['eth_chainId', 'eth_accounts'].map((method) => walletProvider().request({ method })),
  );
  checkRyskTicket(t);
  if (Number(chain) !== t.market.chainId || !wallets.some((a) => same(a, t.owner)))
    throw Error('Check the account and network in your wallet.');
}

// Wallet reads must never hide a valid premium. Check again before any transaction.
async function checkRyskFunding(t) {
  const { request, amount, pool } = t.order;
  t.approved = false;
  try {
    await checkRyskWallet(t);
    t.signer = await signer();
    const token = (t.token = new ethers.Contract(
      request.collateralAsset,
      [...ERC20, 'function decimals() view returns (uint8)'],
      t.signer,
    ));
    const [balance, allowance, decimals] = await Promise.all([
      token.balanceOf(t.owner),
      token.allowance(t.owner, pool),
      token.decimals(),
    ]);
    await checkRyskWallet(t);
    if (Number(decimals) !== t.market.decimals) throw Error('Collateral decimals do not match this market.');
    t.fundingIssue =
      balance < amount
        ? `You have ${ryskUnits(balance, t.market.decimals)} ${t.symbol}. Add ${ryskUnits(amount - balance, t.market.decimals)} ${t.symbol} to trade.`
        : '';
    t.approved = !t.fundingIssue && allowance >= amount;
  } catch (e) {
    t.fundingIssue = userError(e) || 'Could not check your wallet balance.';
  }
  checkRyskTicket(t);
}

async function ryskQuote(t) {
  clearRyskQuote(t);
  t.order = ryskOrder(t);
  const { request } = t.order;
  t.isEIP1271 = false;
  if (t.owner && !FORK) {
    try {
      const chain = await walletProvider().request({ method: 'eth_chainId' });
      if (Number(chain) !== request.chainId) t.preview = 'network';
      else {
        const code = await walletProvider().request({ method: 'eth_getCode', params: [t.owner, 'latest'] });
        t.isEIP1271 = code !== '0x' && !code.startsWith('0xef0100');
      }
    } catch {
      t.preview = 'wallet';
    }
  } else t.preview = 'anonymous';
  checkRyskTicket(t);
  if (t.preview) request.taker = ethers.ZeroAddress;
  const started = globalThis.performance?.now();
  const socket = (t.socket = new WebSocket('wss://v12.rysk.finance/taker'));
  const quote = await Rysk.rpc(socket, 'request', { ...request, isEIP1271: t.isEIP1271 });
  checkRyskTicket(t);
  t.quote = await Rysk.review(t.order, quote);
  if (started != null) measure('vess.rysk-quote', started);
  checkRyskTicket(t);
  if (!t.preview) {
    rysk.working = 'Checking balance';
    updateRyskTicket();
    await checkRyskFunding(t);
  }
  t.clock = setInterval(() => {
    if (rysk.working) return;
    try {
      checkRyskTicket(t);
    } catch (e) {
      clearRyskQuote(t, e.message);
    }
    updateRyskTicket();
  }, 1000);
}

async function submitRysk(t) {
  const { quote, signer: wallet, socket, market: m } = t;
  if (t.preview || !t.approved || !same(quote.terms.taker, t.owner)) throw Error('Ask for a quote first.');
  const signed = await Rysk.sign(wallet, quote.terms, t.isEIP1271);
  await checkRyskWallet(t);
  clearInterval(t.clock);
  t.sent = true;
  rysk.working = 'Submitting to Rysk';
  updateRyskTicket();
  const label = `${ryskUnits(signed.quantity, 18)} ${m.asset} $${m.strike} ${m.type} on ${chainLabel(m.chainId)}`;
  let hash;
  try {
    hash = await Rysk.rpc(socket, 'confirm', signed);
  } catch (e) {
    if (!e.rejected) {
      rysk.result = {
        unknown: true,
        text: `${label}: the order may or may not have gone through. Check your wallet before you send another one.`,
      };
      return;
    }
    throw e;
  } finally {
    t.sent = false;
    clearRyskQuote(t);
  }
  rysk.result = { text: `${label} is on its way.` };
  rysk.working = 'Waiting for settlement';
  updateRyskTicket();
  const receipt = await wallet.provider.waitForTransaction(hash, 1, 60000).catch(() => null);
  const status = !receipt
    ? 'is not confirmed yet. Check your wallet before you send another one.'
    : receipt.status === 1
      ? 'is open. The premium is in your wallet.'
      : 'failed. Nothing was locked.';
  if (receipt?.status === 1)
    acted('Rysk', `Sold ${label.replace(/ on [^$]*$/, '')}`, { chainId: m.chainId, hash });
  rysk.result = { text: `${label} ${status}`, unknown: !receipt, good: receipt?.status === 1 };
}

async function runRysk(t) {
  if (rysk.working || rysk.result?.unknown || t !== rysk.ticket) return;
  if (t.quote && !terminalState.account) return connect();
  try {
    if (!t.quote || t.preview) {
      if (t.quote && FORK) return;
      rysk.working = 'Getting quote';
      updateRyskTicket();
      if (t.preview === 'network') {
        clearRyskQuote(t);
        await switchChain(t.market.chainId);
        if (t !== rysk.ticket) return;
      }
      return await ryskQuote(t);
    }
    if (terminalState.busy || terminalState.batch) throw Error('Finish the other wallet action first.');
    const checking = !!t.fundingIssue,
      wasApproved = t.approved;
    rysk.working = checking ? 'Checking balance' : wasApproved ? 'Sign in wallet' : 'Approving collateral';
    updateRyskTicket();
    await checkRyskFunding(t);
    // Never convert a balance check or an approval click into a signature prompt.
    if (checking || t.fundingIssue || wasApproved !== t.approved) return;
    if (!t.approved) {
      const { amount, pool } = t.order;
      clearInterval(t.clock);
      t.socket.close();
      t.socket = t.quote = null;
      await approve(t.token, pool, amount, t.symbol);
      await checkRyskWallet(t);
      rysk.working = 'Refreshing quote';
      updateRyskTicket();
    }
    if (t.quote) await submitRysk(t);
    else await ryskQuote(t);
  } catch (e) {
    const message = e.code === 'ACTION_REJECTED' || e.code === 4001 ? 'Wallet request cancelled.' : userError(e);
    if (/custom strikes/i.test(message)) {
      clearRyskQuote(t, 'Rysk no longer lists this strike. Choose another strike to get a quote.');
      loadRysk();
    } else clearRyskQuote(t, message);
    if (rysk.ticket !== t) log(message, 'bad');
  } finally {
    rysk.working = '';
    updateRyskTicket();
  }
}

function walletNetworkChanged() {
  const t = rysk.ticket;
  if (t?.socket && !t.sent) {
    clearRyskQuote(t, 'Network changed. Request a new quote.');
    updateRyskTicket();
  }
}

async function loadRysk() {
  if (rysk.loading) return;
  rysk.loading = true;
  try {
    const result = await marketJson('/api/options/rysk');
    if (!result.pending) {
      rysk.rows = result.rows;
      rysk.at = result.at;
      rysk.error = '';
    }
  } catch {
    rysk.error = 'Rysk could not be reached. Trying again.';
  } finally {
    rysk.loading = false;
  }
  if (ryskOpen()) publish();
}

async function loadLadder() {
  const u = op.u;
  if (op.loading === u) return;
  op.loading = u;
  try {
    const [index, chain] = await Promise.allSettled([
      op.index && !op.partial && Date.now() - op.indexAt < 300000 ? op.index : marketJson('/api/options'),
      marketJson('/api/options?u=' + encodeURIComponent(u)),
    ]);
    if (op.u !== u) return;
    if (index.status === 'fulfilled' && op.index !== index.value) {
      op.index = index.value;
      op.indexAt = Date.now();
    }
    if (chain.status === 'fulfilled' && chain.value.rows?.length) {
      op.chains.set(u, chain.value);
      syncDerive();
    }
    const assets = op.index?.underlyings || [];
    op.partial = op.index?.errors?.derive === 'still loading';
    if (assets.length && !assets.some((a) => a.u === u) && (!op.partial || !op.chains.size)) {
      op.u = assets[0].u;
      op.sel = null;
      return loadLadder();
    }
    op.error =
      chain.status === 'rejected' || index.status === 'rejected' || (!op.partial && !!chain.value.errors?.derive);
  } finally {
    if (op.loading === u) op.loading = null;
  }
  if (deriveOpen()) publish();
}

function renderOptions() {
  clearTimeout(op.timer);
  syncDerive();
  if (!ryskOpen()) closeRyskTicket();
  if (!optOpen()) return;
  publish();
  readFunds(publish);
  if (deriveOpen()) {
    if (!op.chains.has(op.u) || Date.now() - op.chains.get(op.u).at > 30000) loadLadder();
  } else if (!rysk.at || Date.now() - rysk.at > 30000) loadRysk();
  loadDerive();
  scheduleOptions();
}
function publish() {
  if (!optOpen()) return;
  const mode = optMode();
  const view = mode === 'chain' ? chainView() : ryskOpen() ? earnView() : buyView(mode);
  optionStore.set({
    ...view,
    owner: terminalState.account,
    busy: !!terminalState.busy,
    derive: op.derive?.owner === terminalState.account ? op.derive : null,
    deriveError: !!op.deriveError,
    setUp: !!deriveReady(),
  });
}

function scheduleOptions() {
  if (!optOpen()) return;
  const ladder = deriveOpen();
  const waiting = ladder ? !op.chains.has(op.u) : Date.now() - (rysk.at || 0) > 60000;
  op.retries = waiting ? Math.min((op.retries || 0) + 1, 5) : 0;
  const delay = waiting
    ? Math.min(8000, 500 * 2 ** (op.retries - 1))
    : ladder && op.partial
      ? 3000
      : timing.ladder;
  op.timer = setTimeout(() => {
    if (document.visibilityState === 'visible') {
      if (ladder) {
        if (op.partial || !deriveLive() || Date.now() - (op.lastContracts || 0) > 90000) {
          op.lastContracts = Date.now();
          loadLadder();
        }
        if (op.sel && !deriveLive()) refreshTicker();
      } else if (!rysk.at || Date.now() - rysk.at > 30000) loadRysk();
      loadDerive();
    }
    scheduleOptions();
  }, delay);
}

async function deriveSession() {
  const s = tradingKey('derive');
  if (!s?.key || s.exp < Date.now() / 1000 + 3600) return null;
  return { ...s, w: new ethers.Wallet(s.key) };
}
async function deriveSubaccount(mgr) {
  const s = await deriveSession(),
    h = await OPTV.deriveHeaders(terminalState.account, s.w);
  const { subaccount_ids: ids = [] } = await OPTV.deriveCall(
    'private/get_subaccounts',
    { wallet: terminalState.account },
    h,
  );
  const matches = await mapBounded(ids, 3, async (id) => {
    const sa = await OPTV.deriveCall(
      'private/get_subaccount',
      { subaccount_id: id },
      await OPTV.deriveHeaders(terminalState.account, s.w),
    );
    return sa.manager_id === mgr || sa.margin_manager_id === mgr ? { id, sa } : null;
  });
  if (matches.some(Boolean)) return matches.find(Boolean);
  return null;
}

async function authorizeDerive(owner, address, keyExp) {
  await switchChain(1);
  const s = await signer(),
    expiry = Math.floor(Date.now() / 1000) + 600,
    nonce = OPTV.deriveNonce();
  if (terminalState.account !== owner || !same(await s.getAddress(), owner)) throw Error('Wallet changed.');
  const data = OPTV.deriveSessionData(address, keyExp, [OPTV.DERIVE.SCOPE_TRADE_OPTION], []);
  const signature = await OPTV.deriveSignAction(s, {
    subaccountId: 0,
    nonce,
    module: OPTV.DERIVE.SESSION,
    data,
    expiry,
    owner,
    signer: owner,
  });
  if (terminalState.account !== owner) throw Error('Wallet changed.');
  await OPTV.deriveCall(
    'private/set_session_key',
    {
      wallet: owner,
      public_session_key: address,
      expiry_sec: keyExp,
      subaccount_ids: [],
      protocol_scopes: ['trade:orderbook:option'],
      offchain_scopes: ['account_info'],
      label: 'Vess',
      nonce,
      signer: owner,
      signature,
      signature_expiry_sec: expiry,
      module: OPTV.DERIVE.SESSION,
    },
    await OPTV.deriveHeaders(owner, s),
  );
}
async function setupDerive() {
  const owner = terminalState.account,
    sk = ethers.Wallet.createRandom(),
    exp = Math.floor(Date.now() / 1000) + keyLifetime;
  await authorizeDerive(owner, sk.address, exp);
  saveKey('derive', owner, sk, exp);
}

async function optSend(r, { isBuy, size, price, ioc, reduce, subaccount }) {
  if (!r || r.v !== 'derive' || r.exp * 1000 <= Date.now()) throw new Error('Select an active Derive contract.');
  const s = await deriveSession(),
    sub = subaccount ? { id: subaccount } : await deriveSubaccount(r.x.mgr);
  if (!sub) throw new Error(`Derive: no ${r.x.cur} account yet. Add USDC first.`);
  const fee = Math.max(+r.x.takerFee * (r.idx || r.k) + +r.x.baseFee / size, price * 0.125) * 2; // max fee per contract; actual is lower
  const expiry = Math.floor(Date.now() / 1000) + 600,
    nonce = OPTV.deriveNonce(),
    tick = +r.x.tick,
    px = Math.round(price / tick) * tick;
  const data = OPTV.deriveOrderData(r.x, {
    price: px,
    amount: size,
    maxFee: fee,
    subaccountId: sub.id,
    isBid: isBuy,
  });
  const signature = await OPTV.deriveSignAction(s.w, {
    subaccountId: sub.id,
    nonce,
    module: OPTV.DERIVE.TRADE,
    data,
    expiry,
    owner: terminalState.account,
    signer: s.w.address,
  });
  const res = await OPTV.deriveCall(
    'private/order',
    {
      instrument_name: r.id,
      direction: isBuy ? 'buy' : 'sell',
      order_type: 'limit',
      time_in_force: ioc ? 'ioc' : 'gtc',
      reduce_only: !!reduce,
      limit_price: String(+px.toFixed(12)),
      amount: String(size),
      max_fee: String(+fee.toFixed(6)),
      nonce,
      signature,
      signature_expiry_sec: expiry,
      signer: s.w.address,
      subaccount_id: sub.id,
      label: 'vess',
    },
    await OPTV.deriveHeaders(terminalState.account, s.w),
  );
  const filled = (res.trades || []).reduce((a, t) => a + +t.trade_amount, 0),
    name = `${r.id.split('-')[0]} $${r.k.toLocaleString('en-US')} ${r.t === 'C' ? 'call' : 'put'}`;
  if (filled) acted('Derive', `${isBuy ? 'Bought' : 'Sold'} ${spoken(filled)} ${name}`);
  else if (!ioc) acted('Derive', `Order to ${isBuy ? 'buy' : 'sell'} ${spoken(size)} ${name}`);
  return `${res.order?.order_status || 'sent'}${res.trades?.length ? `, filled ${res.trades.reduce((a, t) => a + +t.trade_amount, 0)}` : ''}`;
}

// ---------- buy a call or a put on Derive ----------
function pastOf(u) {
  const known = op.past.get(u);
  if (!known) {
    op.past.set(u, []);
    HL.info({
      type: 'candleSnapshot',
      req: {
        coin: coinOf(u),
        interval: '8h',
        startTime: Date.now() - 60 * DAY * 1000,
      },
    })
      .then((rows) => {
        op.past.set(
          u,
          rows.map((k) => [k.t, +k.c]),
        );
        publish();
      })
      .catch(() => {});
  }
  return known || [];
}
// What a dollar amount buys, with Derive's fee inside it.
export function optionOrder(row, amount) {
  const fee = Math.min(+row.x.takerFee * (row.idx || row.k), row.ask * 0.125),
    base = +row.x.baseFee,
    step = +row.x.step,
    digits = Math.max(0, Math.ceil(-Math.log10(step)));
  const size = +(Math.floor((amount - base) / (row.ask + fee) / step + 1e-9) * step).toFixed(digits);
  const cost = (n) => n * (row.ask + fee) + base;
  return { size: Math.max(0, size), cost: size > 0 ? cost(size) : 0, least: cost(+row.x.min) };
}
function buyView(mode) {
  const state = op[mode],
    type = mode === 'up' ? 'C' : 'P',
    rows = optRows(),
    spot = optIndexPx(),
    now = Date.now() / 1000;
  const unders = indexUnders();
  const open = rows.filter(
    (r) => r.t === type && r.ask > 0 && (type === 'C' ? r.k > spot * 0.995 : r.k < spot * 1.005),
  );
  const base = {
    mode,
    unders,
    prices: indexPrices(),
    under: op.u,
    spot,
    error: op.error ? 'Derive could not be reached. Trying again.' : '',
    loading: !op.chains.has(op.u),
    amount: op.amount,
  };
  if (!spot || !open.length) return { ...base, ready: false };
  const days = [...new Set(open.map((r) => r.exp))].filter((e) => e > now + DAY / 2).sort((a, b) => a - b);
  if (!days.length) return { ...base, ready: false };
  const shown = [...new Set([8, 36, 64, 92, 185].map((d) => nearest(days, now + d * DAY)))].sort((a, b) => a - b);
  if (!shown.includes(state.exp)) state.exp = nearest(shown, now + 36 * DAY);
  const series = open.filter((r) => r.exp === state.exp);
  const left = (state.exp - now) / DAY,
    iv = nearest(series, spot, (r) => r.k).iv || 0.6,
    swing = iv * Math.sqrt(left / 365),
    side = type === 'C' ? 1 : -1;
  // Five strikes from close to far, each used once.
  const strikes = [];
  for (const x of [0.1, 0.25, 0.4, 0.55, 0.7]) {
    const unused = series.filter((r) => !strikes.includes(r));
    if (unused.length) strikes.push(nearest(unused, spot * (1 + side * x * swing), (r) => r.k));
  }
  strikes.sort((a, b) => side * (a.k - b.k));
  const row = nearest(strikes, state.k || spot * (1 + side * 0.4 * swing), (r) => r.k);
  const { size, cost, least } = optionOrder(row, op.amount);
  op.buy = { row, size };
  return {
    ...base,
    ready: true,
    days: shown.map((exp) => ({ exp, left: Math.round((exp - now) / DAY) })),
    exp: state.exp,
    left,
    swing,
    iv: row.iv || iv,
    strikes: strikes.map((r) => r.k),
    strike: row.k,
    size,
    cost,
    least,
    enough: row.askSz == null || row.askSz >= size,
    offered: row.askSz,
    breakeven: size > 0 ? row.k + (side * cost) / size : row.k + side * row.ask,
    ...insight(rows, state.exp, spot),
    row: { ...row },
    history: pastOf(op.u),
  };
}

// ---------- every contract ----------
// Volatility and open interest come from Derive's contracts, also on the pages that trade with Rysk.
function warmChain(u) {
  if (op.chains.has(u) || op.warm.has(u)) return;
  op.warm.add(u);
  marketJson('/api/options?u=' + encodeURIComponent(u))
    .then((chain) => {
      if (!chain.rows?.length || chain.u !== u) return;
      op.chains.set(u, chain);
      publish();
    })
    .catch(() => {});
}
function chainView() {
  const rows = optRows(),
    spot = optIndexPx();
  const days = [...new Set(rows.map((r) => r.exp))].sort((a, b) => a - b);
  if (!days.includes(op.exp)) {
    const quoted = days.filter((d) => rows.some((r) => r.exp === d && (r.bid || r.ask)));
    op.exp = quoted.length ? nearest(quoted, Date.now() / 1000 + 30 * DAY) : days[0];
    op.sel = null;
  }
  const byStrike = new Map();
  for (const r of rows)
    if (r.exp === op.exp) (byStrike.get(r.k) || byStrike.set(r.k, { k: r.k }).get(r.k))[r.t] = { ...r };
  let strikes = [...byStrike.values()].sort((a, b) => a.k - b.k);
  const near = spot ? strikes.filter((x) => Math.abs(x.k / spot - 1) <= 0.25) : [];
  const partial = near.length >= 6 && near.length < strikes.length;
  if (!op.all && partial) strikes = near;
  // The order beside the table is never empty: another date keeps the strike, else the call closest to the price.
  if (!op.sel || op.sel.exp !== op.exp || !rows.some((r) => r.id === op.sel.id)) {
    const calls = strikes.filter((x) => x.C),
      middle = spot || calls[calls.length >> 1]?.k;
    const row =
      (op.sel && byStrike.get(op.sel.k)?.[op.sel.t]) || (calls.length && nearest(calls, middle, (x) => x.k).C);
    if (!op.sel) op.side = 'buy';
    op.sel = rows.find((r) => r.id === row?.id) || null;
    op.quoteError = false;
  }
  return {
    mode: 'chain',
    prices: indexPrices(),
    unders: indexUnders(),
    under: op.u,
    spot,
    days,
    exp: op.exp,
    strikes,
    more: partial,
    all: op.all,
    ...insight(rows, op.exp, spot),
    sel: op.sel ? { ...op.sel } : null,
    side: op.side,
    quoteError: !!op.quoteError,
    error: op.error ? 'Derive could not be reached. Trying again.' : '',
    loading: !op.chains.has(op.u),
  };
}

async function optQuote(row) {
  const started = performance.now();
  const t = await OPTV.deriveCall('public/get_ticker', { instrument_name: row.id });
  measure('vess.derive-quote', started);
  const price = (value) => (+value > 0 ? +value : null);
  return {
    ...row,
    bid: price(t.b ?? t.best_bid_price),
    ask: price(t.a ?? t.best_ask_price),
    bidSz: price(t.B ?? t.best_bid_amount),
    askSz: price(t.A ?? t.best_ask_amount),
    mark: +(t.M ?? t.mark_price) || row.mark,
  };
}
async function refreshTicker() {
  const row = op.sel;
  if (!row) return;
  try {
    const updated = await optQuote(row);
    if (op.sel !== row) return;
    op.sel = updated;
    op.quoteError = false;
  } catch {
    if (op.sel !== row) return;
    op.quoteError = true;
  }
  if (deriveOpen()) publish();
}

function selectContract(row, side) {
  op.sel = row;
  op.side = side;
  op.quoteError = false;
  publish();
  if (row) refreshTicker();
}

function deriveReady() {
  const session = terminalState.account && tradingKey('derive');
  return session?.key && session.exp > Date.now() / 1000 + 3600;
}

async function deriveAction(action, done) {
  if (terminalState.busy) return;
  terminalState.busy = true;
  publish();
  let result;
  try {
    result = await action();
    log(done || result || 'Derive is ready.', 'ok');
    op.derive = null;
    await loadDerive();
    return { ok: true, text: result };
  } catch (e) {
    return { error: userError(e) };
  } finally {
    terminalState.busy = false;
    publish();
  }
}

// Balances and positions come from Derive's public account view, so they show before any setup.
async function loadDerive() {
  const owner = terminalState.account;
  if (!owner || op.reading === owner) return;
  if (op.derive?.owner === owner && Date.now() - op.derive.at < timing.positions) return;
  op.reading = owner;
  try {
    const [{ subaccount_ids: ids = [] }, universes] = await Promise.all([
      OPTV.deriveCall('public/get_subaccounts', { wallet: owner }),
      op.universes || OPTV.deriveCall('public/get_risk_universes', {}).catch(() => []),
    ]);
    op.universes = universes.length ? universes : null;
    const accounts = await mapBounded(ids, 3, (id) =>
      OPTV.deriveCall('public/margin_watch', { subaccount_id: id }),
    );
    const managers = universes.flatMap((u) => u.managers.map((m) => ({ ...m, universe: u.risk_universe_id })));
    // Options you buy here are paid from the first account of the right kind, the same one optSend uses.
    const free = {};
    for (const a of accounts) {
      const m = managers.find((x) => x.margin_type === a.margin_type && x.universe === a.risk_universe_id);
      if (!m || free[m.manager_id] != null) continue;
      const usdc = +(a.collaterals.find((c) => c.asset_name === 'USDC')?.amount || 0);
      free[m.manager_id] = Math.max(0, Math.min(usdc, +a.initial_margin || 0));
    }
    const positions = accounts.flatMap((a) =>
      a.positions
        .filter((p) => p.instrument_type === 'option' && +p.amount)
        .map((p) => ({
          id: p.instrument_name,
          subaccount: a.subaccount_id,
          amt: +p.amount,
          entry: +p.average_price,
          mark: +p.mark_price,
          pnl: p.unrealized_pnl == null ? null : +p.unrealized_pnl,
        })),
    );
    if (terminalState.account !== owner) return;
    op.derive = { owner, at: Date.now(), free, known: managers.length > 0, positions };
    op.deriveError = false;
  } catch {
    op.deriveError = true;
  } finally {
    if (op.reading === owner) op.reading = null;
  }
  publish();
}

// `shown` is the price the person saw. A worse one stops here instead of filling.
async function optClose(p, shown) {
  const u = p.id.split('-')[0];
  const rows = op.chains.get(u)?.rows || (await marketJson('/api/options?u=' + encodeURIComponent(u))).rows;
  const row = rows.find((r) => r.id === p.id);
  if (!row) throw new Error('Derive does not list this contract any more.');
  const quote = await optQuote(row);
  const isBuy = p.amt < 0,
    price = isBuy ? quote.ask : quote.bid;
  if (!price) throw new Error('Nobody is quoting this contract right now. Try again later.');
  if (isBuy ? price > shown * 1.03 : price < shown * 0.97)
    throw new Error(`The price moved to $${price}. Check it and try again.`);
  return optSend(row, { isBuy, size: Math.abs(p.amt), price, ioc: true, reduce: true, subaccount: p.subaccount });
}
async function buyNow(row, size) {
  // Take a fresh price, and never pay more than 3% above the one on screen.
  const live = await optQuote(row);
  if (!live.ask) throw new Error('Nobody is selling this contract right now.');
  if (live.ask > row.ask * 1.03) throw new Error('The price just went up. Check the new amount and try again.');
  return optSend(live, { isBuy: true, size, price: live.ask, ioc: true });
}

export const optionActions = {
  connect,
  revokeKey: (venue) => revokeKey(venue),
  under(u) {
    if (ryskOpen()) {
      Object.assign(rysk[ryskType()], { under: u, route: null, strike: null });
      return publish();
    }
    op.u = u;
    op.sel = null;
    op.up.k = op.down.k = null;
    publish();
    syncDerive();
    loadLadder();
  },
  amount(text) {
    op.amount = +text || 0;
    publish();
  },
  strike(k) {
    if (ryskOpen()) rysk[ryskType()].strike = k;
    else op[optMode()].k = k;
    publish();
  },
  date(exp) {
    if (ryskOpen()) rysk[ryskType()].expiry = exp;
    else if (optMode() === 'chain') op.exp = exp;
    else op[optMode()].exp = exp;
    publish();
  },
  setUp: () => deriveAction(setupDerive, 'Derive is ready.'),
  deposit: (wantUsd) => optRows()[0] && openFunding({ ...Funding.derive(optRows()[0]), wantUsd }),
  withdraw: () => openWithdrawal('derive'),
  buy: () => deriveAction(() => buyNow(op.buy.row, op.buy.size), 'Option bought.'),
  close: (p, shown) => deriveAction(() => optClose(p, shown), 'Position closed.'),
  // chain
  all() {
    op.all = !op.all;
    publish();
  },
  select(id, side) {
    const row = optRows().find((r) => r.id === id);
    if (row) selectContract(row, side);
  },
  send: (order) => deriveAction(() => optSend(op.sel, order)),
  // earn
  gas: (need) => needActions.gas(need),
  route(key) {
    rysk[ryskType()].route = key;
    publish();
  },
  lock(text) {
    Object.assign(rysk[ryskType()], { lock: text, example: false });
    if (rysk.ticket) clearRyskQuote(rysk.ticket);
    publish();
  },
  act: () => rysk.ticket && runRysk(rysk.ticket),
  discard() {
    clearRyskQuote(rysk.ticket);
    publish();
  },
  checked() {
    rysk.result = null;
    publish();
  },
  fund() {
    const { market } = rysk.ticket,
      { need } = optionStore.get(),
      token = lockToken(market);
    clearRyskQuote(rysk.ticket);
    publish();
    if (need) bring(need);
    else openFunding(Funding.wallet(token.symbol + ' on ' + chainLabel(market.chainId), market.chainId, token));
  },
};

// One public feed, scoped to the visible underlying. The REST path stays available
// during startup, connection loss, and on browsers without WebSockets.
let deriveStream = null,
  deriveReconnect = null,
  deriveFailures = 0;
function deriveLive() {
  return deriveStream?.u === op.u && Date.now() - deriveStream.last < 7000;
}
function syncDerive() {
  const rows = deriveOpen() && document.visibilityState === 'visible' ? optRows() : [];
  if (
    deriveStream &&
    rows.length &&
    deriveStream.u === op.u &&
    deriveStream.rows.size === rows.length &&
    rows.every((row) => deriveStream.rows.has(row.id))
  ) {
    // REST refreshes replace objects. Retain recent streamed prices when rebinding them.
    for (const r of rows) {
      const previous = deriveStream.rows.get(r.id);
      if (previous !== r && previous.liveAt > Date.now() - 7000) Object.assign(r, previous);
      deriveStream.rows.set(r.id, r);
    }
    return;
  }
  if (deriveStream) {
    const old = deriveStream;
    deriveStream = null;
    clearTimeout(old.paint);
    old.ws.close();
  }
  if (!rows.length || !globalThis.WebSocket || deriveReconnect) return;
  const ws = new WebSocket('wss://api.derive.xyz/v3/ws');
  const stream = (deriveStream = { ws, u: op.u, rows: new Map(rows.map((r) => [r.id, r])), last: 0 });
  ws.onopen = () => {
    if (deriveStream !== stream) return;
    const channels = rows.map((r) => 'ticker_slim.' + r.id + '.1000');
    ws.send(JSON.stringify({ id: 1, method: 'subscribe', params: { channels } }));
  };
  ws.onclose = () => {
    if (deriveStream !== stream) return;
    deriveStream = null;
    clearTimeout(stream.paint);
    deriveReconnect = setTimeout(
      () => {
        deriveReconnect = null;
        syncDerive();
      },
      Math.min(60000, 3000 * 2 ** deriveFailures++) + Math.random() * 1000,
    );
  };
  ws.onmessage = (event) => {
    if (deriveStream !== stream) return;
    let params;
    try {
      params = JSON.parse(event.data).params;
    } catch {
      return;
    }
    const ticker = params?.data?.instrument_ticker;
    const row = stream.rows.get(params?.channel?.slice(12, -5));
    if (!row || !ticker || !(Number(ticker.t) > 0) || ticker.t < row.liveAt) return;
    const num = (x) => (x != null && Number.isFinite(+x) ? +x : null);
    const price = (x) => (num(x) > 0 ? +x : null);
    const o = ticker.option_pricing;
    Object.assign(row, {
      liveAt: +ticker.t,
      bid: price(ticker.b),
      ask: price(ticker.a),
      bidSz: price(ticker.B),
      askSz: price(ticker.A),
      mark: num(ticker.M),
      idx: num(ticker.I),
      iv: num(o?.i),
      delta: num(o?.d),
      gamma: num(o?.g),
      theta: num(o?.t),
      vega: num(o?.v),
      oi: num(ticker.stats?.oi),
    });
    stream.last = Date.now();
    deriveFailures = 0;
    stream.paint ??= setTimeout(() => {
      stream.paint = null;
      if (deriveStream !== stream || !deriveOpen()) return;
      publish();
    }, 500);
  };
}
document.addEventListener?.('visibilitychange', syncDerive);

export { op, renderOptions, walletNetworkChanged, deriveSession, marketJson, authorizeDerive, deriveReady };
