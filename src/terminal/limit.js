import { acted, spoken } from './activity.js';
import { ethers } from 'ethers';
import { approve, ERC20, log, same, send, switchChain } from './app.js';
import { wethOn as knownWeth } from './leverage.js';
import { reviewAction, userError, venueFetch } from './runtime.js';
import { requireTerms } from './safety.js';
import { terminalState } from './state.js';
import { limitStore } from './stores.js';
import { chainOf, fmtAmt, isNative, renderSwap, sw, tokenBalance } from './swap.js';
import { flushBatch, openBatch } from './transactions.js';
import { signer } from './wallet.js';
import { $ } from './shared.js';
import { figure } from './assets.js';

// Limit orders rest at KyberSwap. The wallet signs a message, the tokens stay in the wallet, and whoever fills the order
// pays the gas. Placing and cancelling are free. Everything that is signed is checked here first.
const API = 'https://limit-order.kyberswap.com';
export const LIMIT_CONTRACT = '0xcab2FA2eeab7065B45CBcF6E3936dDE2506b4f6C';
// Turns the WETH an order brings in into ETH on its way to the wallet.
const UNWRAPPER = '0x37334Cd06DFEcd2e9b3937a6dA17853d637A5b94';
export const LIMIT_CHAINS = new Set([
  1, 10, 56, 130, 137, 143, 146, 999, 2020, 8453, 9745, 42161, 43114, 57073, 59144, 80094,
]);
const PAYS_ETH = new Set([1, 10, 130, 8453, 42161, 59144]);
const DAY = 86400;
const DOLLAR = /USD|DAI|GHO|FRAX/i;

let limit = { price: '', touched: false, days: 7, orders: [], owner: null, at: 0, key: '', loading: false };

async function ask(path, body) {
  const r = await venueFetch(API + path, {
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'x-client-id': 'vess', ...(body && { 'content-type': 'application/json' }) },
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.code !== 0) throw Error('KyberSwap: ' + (j.message || r.status));
  return j.data;
}
// Orders trade tokens, so ETH goes in and comes out as WETH.
const wethOn = (chainId) =>
  [...(sw.tokens[chainId] || [])].find((t) => t.symbol === 'WETH' && t.verificationStatus === 'verified') ||
  knownWeth(chainId);
const solid = (chainId, token) => (isNative(token) ? (token.symbol === 'ETH' ? wethOn(chainId) : null) : token);
// The price reads the way people say it: dollars for one of the other token.
const inverted = () => DOLLAR.test(sw.from.token?.symbol || '') && !DOLLAR.test(sw.to.token?.symbol || '');
function market() {
  const { from, to } = sw,
    q = sw.quote,
    amt = +$('swAmt').value || 0;
  const out =
    q && q.action.toChainId === from.chainId ? +ethers.formatUnits(q.estimate.toAmount, to.token.decimals) : 0;
  const rate = out > 0 && amt > 0 ? out / amt : +from.token.priceUSD / +to.token.priceUSD;
  return rate > 0 && isFinite(rate) ? rate : 0; // `to` for one `from`
}
const shownPrice = (rate) => (inverted() ? 1 / rate : rate);
const digits = (x) => (x ? String(+x.toPrecision(x >= 1000 ? 6 : 5)) : '');
export function limitRate() {
  const p = +limit.price;
  return p > 0 ? (inverted() ? 1 / p : p) : 0;
}

export function renderLimit() {
  const { from, to } = sw,
    at = market(),
    key = [from.chainId, from.token?.address, to.token?.address].join();
  if (key !== limit.key) Object.assign(limit, { key, touched: false, price: '' });
  if (!limit.touched && at) limit.price = digits(shownPrice(at));
  const rate = limitRate(),
    amt = +$('swAmt').value || 0,
    open = LIMIT_CHAINS.has(from.chainId);
  // Above zero: better than the market, so it waits.
  const better = rate && at ? (inverted() ? 1 - at / rate : rate / at - 1) : 0;
  // The box follows the market and the quick steps, but never while someone types in it.
  const box = $('swLimit');
  if (box && box.value !== limit.price && document.activeElement !== box) box.value = limit.price;
  limitStore.set({
    price: limit.price,
    unit: inverted() ? from.token.symbol : to.token.symbol,
    one: inverted() ? to.token.symbol : from.token.symbol,
    market: at ? shownPrice(at) : 0,
    better,
    buying: inverted(),
    days: limit.days,
    error: !open
      ? 'Limit orders are not available on ' + (chainOf(from.chainId)?.name || 'this network') + '.'
      : !solid(from.chainId, from.token)
        ? 'Wrap your ' + from.token.symbol + ' first. Orders trade tokens.'
        : !solid(from.chainId, to.token)
          ? 'Pick the wrapped token to receive.'
          : '',
    orders: limit.owner === terminalState.account ? limit.orders : [],
    loading: limit.loading,
    owner: terminalState.account,
    busy: terminalState.busy,
  });
  loadOrders();
  return { rate, amt, out: amt * rate, blocked: !!limitStore.get().error };
}
export const limitActions = {
  price(text) {
    Object.assign(limit, { price: text, touched: true });
    renderSwap();
  },
  // A step away from the market, in the direction that is better for you.
  step(part) {
    const at = market();
    if (!at) return;
    Object.assign(limit, {
      price: digits(shownPrice(inverted() ? at / (1 - part) : at * (1 + part))),
      touched: part > 0,
    });
    renderSwap();
  },
  days(days) {
    limit.days = days;
    renderSwap();
  },
  cancel: cancelOrder,
};

// ---------- open orders ----------
async function loadOrders(force) {
  const owner = terminalState.account;
  if (!owner) return;
  if (!force && (limit.loading || (limit.owner === owner && Date.now() - limit.at < 30000))) return;
  limit.loading = true;
  // The first read asks every network. After that only the one on screen and those with an order.
  const known = limit.owner === owner && limit.at && !force,
    ids = known ? [...new Set([sw.from.chainId, ...limit.orders.map((o) => o.chainId)])] : [...LIMIT_CHAINS];
  const read = await Promise.all(
    ids
      .filter((id) => LIMIT_CHAINS.has(id))
      .map((id) =>
        ask(`/read-ks/api/v1/orders?chainId=${id}&maker=${owner}&status=active`)
          .then((d) => d.orders.map(orderOf))
          // Keep what was known when one network does not answer.
          .catch(() => limit.orders.filter((o) => o.chainId === id && limit.owner === owner)),
      ),
  );
  if (owner !== terminalState.account) return void (limit.loading = false);
  Object.assign(limit, { owner, at: Date.now(), loading: false, orders: read.flat().sort((a, b) => b.at - a.at) });
  if (sw.mode === 'limit') renderSwap();
}
function orderOf(o) {
  const give = +ethers.formatUnits(o.makingAmount, o.makerAssetDecimals),
    get = +ethers.formatUnits(o.takingAmount, o.takerAssetDecimals),
    flip = DOLLAR.test(o.makerAssetSymbol) && !DOLLAR.test(o.takerAssetSymbol);
  return {
    id: o.id,
    chainId: +o.chainId,
    chain: chainOf(o.chainId)?.name || '',
    from: o.makerAssetSymbol,
    to: o.nativeOutput ? 'ETH' : o.takerAssetSymbol,
    give,
    get,
    price: flip ? give / get : get / give,
    unit: flip ? o.makerAssetSymbol : o.takerAssetSymbol,
    one: flip ? o.takerAssetSymbol : o.makerAssetSymbol,
    filled: Number((BigInt(o.filledMakingAmount) * 1000n) / BigInt(o.makingAmount)) / 1000,
    cancelling: o.status === 'cancelling',
    at: o.createdAt * 1000,
    until: o.expiredAt * 1000,
  };
}

// ---------- placing ----------
// What KyberSwap returns is signed only if it is exactly the order on screen, paid out to the same wallet.
export function checkOrder(data, want) {
  const check = (ok) => requireTerms(ok, 'KyberSwap'),
    { domain, types, message: m } = data;
  check(
    data.primaryType === 'Order' &&
      types.Order?.length === 15 &&
      domain.name === 'Kyber DSLO Protocol' &&
      Number(domain.chainId) === want.chainId &&
      same(domain.verifyingContract, LIMIT_CONTRACT),
  );
  check(
    same(m.maker, want.maker) &&
      same(m.makerAsset, want.makerAsset) &&
      same(m.takerAsset, want.takerAsset) &&
      same(m.allowedSender, ethers.ZeroAddress) &&
      BigInt(m.makingAmount) === want.making &&
      BigInt(m.takingAmount) === want.taking &&
      m.makerAssetData === '0x' &&
      m.takerAssetData === '0x',
  );
  const amounts = ethers.AbiCoder.defaultAbiCoder()
    .encode(['uint256', 'uint256'], [want.making, want.taking])
    .slice(2);
  check(m.getMakerAmount === '0xf4a215c3' + amounts && m.getTakerAmount === '0x296637bf' + amounts);
  check(
    want.native
      ? same(m.receiver, UNWRAPPER) &&
          m.interaction.toLowerCase() === (UNWRAPPER + want.maker.slice(2)).toLowerCase()
      : same(m.receiver, want.maker) && m.interaction === '0x',
  );
  // The low 160 bits say who gets the fee, the 32 above them how much, in hundredths of a percent.
  const fee = Number((BigInt(m.feeConfig) >> 160n) & 0xffffffffn) / 1e4;
  check(fee <= 0.01);
  return fee;
}
export async function placeOrder() {
  const { from, to } = sw,
    owner = terminalState.account,
    { chainId } = from,
    text = $('swAmt').value,
    rate = limitRate();
  if (terminalState.busy || terminalState.batch || !(rate > 0) || !(+text > 0)) return;
  const give = solid(chainId, from.token),
    get = solid(chainId, to.token);
  if (!give || !get) return;
  terminalState.busy = true;
  renderSwap();
  try {
    const making = ethers.parseUnits(text, give.decimals),
      taking = ethers.parseUnits((+text * rate).toFixed(Math.min(get.decimals, 12)), get.decimals);
    if (taking <= 0n) throw Error('That price is too small.');
    const at = market();
    if (at && rate < at * 0.995) {
      const less = ((1 - rate / at) * 100).toFixed(1);
      if (
        !(await reviewAction(
          'This price is worse than the market',
          `It fills at once, for ${less}% less than a swap now would give you.`,
          'Place it anyway',
        ))
      )
        return;
    }
    const native = isNative(to.token) && PAYS_ETH.has(chainId);
    await switchChain(chainId);
    const s = await signer(),
      token = new ethers.Contract(give.address, ERC20, s);
    const [held, active] = await Promise.all([
      token.balanceOf(owner),
      ask(
        `/read-ks/api/v1/orders/active-making-amount?chainId=${chainId}&makerAsset=${give.address}&maker=${owner}`,
      ),
    ]);
    // Every open order of this token shares one approval, and has to be covered by it.
    const promised = BigInt(active.activeMakingAmount || 0);
    if (held < making && !isNative(from.token)) throw Error(`You have ${figure(held, give)}.`);
    const allowed = await token.allowance(owner, LIMIT_CONTRACT);
    if (held < making || allowed < promised + making) {
      await openBatch(chainId, s);
      if (held < making)
        await send(`Wrap ${ethers.formatEther(making - held)} ETH`, token, 'deposit', [], making - held);
      await approve(token, LIMIT_CONTRACT, promised + making, give.symbol);
      await flushBatch('Prepare ' + give.symbol);
    }
    const order = {
      chainId: String(chainId),
      makerAsset: give.address,
      takerAsset: get.address,
      maker: owner,
      makingAmount: String(making),
      takingAmount: String(taking),
      expiredAt: Math.floor(Date.now() / 1000) + limit.days * DAY,
      ...(native && { nativeOutput: true }),
    };
    log('Preparing your order…');
    const data = await ask('/write/api/v1/orders/sign-message', order);
    checkOrder(data, {
      chainId,
      maker: owner,
      makerAsset: give.address,
      takerAsset: get.address,
      making,
      taking,
      native,
    });
    if (owner !== terminalState.account) throw Error('Wallet changed. Place the order again.');
    log('Sign the order in your wallet. It costs nothing…');
    const signature = await s.signTypedData(data.domain, { Order: data.types.Order }, data.message);
    await ask('/write/api/v1/orders', { ...order, salt: data.message.salt, signature });
    terminalState.busy = false;
    sw.bal = {};
    acted('KyberSwap', `Limit order to sell ${spoken(text)} ${give.symbol} for ${get.symbol}`);
    log(`Order placed. ${fmtAmt(+text)} ${give.symbol} stays in your wallet until it fills.`, 'ok');
    limit.touched = false;
    limit.at = 0;
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  } finally {
    terminalState.busy = false;
    renderSwap();
  }
}
async function cancelOrder(o) {
  if (terminalState.busy || terminalState.batch) return;
  const owner = terminalState.account;
  terminalState.busy = true;
  renderSwap();
  try {
    const body = { chainId: String(o.chainId), maker: owner, orderIds: [o.id] },
      data = await ask('/write/api/v1/orders/cancel-sign', body),
      { domain, message: m } = data;
    requireTerms(
      data.primaryType === 'CancelOrder' &&
        domain.name === 'Kyber Limit Order Protocol' &&
        same(m.maker, owner) &&
        Number(m.chainId) === o.chainId &&
        m.orderIds.length === 1 &&
        Number(m.orderIds[0]) === o.id,
      'KyberSwap',
    );
    await switchChain(o.chainId);
    const s = await signer();
    log('Sign the cancellation in your wallet. It costs nothing…');
    const signature = await s.signTypedData(domain, { CancelOrder: data.types.CancelOrder }, m);
    const done = await ask('/write/api/v1/orders/cancel', { ...body, signature });
    terminalState.busy = false;
    // A fill that KyberSwap already agreed to can still land for a few minutes.
    const wait = Math.max(
      0,
      ...(done.orders || []).map((x) => (x.operatorSignatureExpiredAt || 0) * 1000 - Date.now()),
    );
    acted('KyberSwap', 'Cancelled a limit order');
    log(wait > 0 ? `Cancelling. It is final in ${Math.ceil(wait / 60000)} min.` : 'Order cancelled.', 'ok');
    limit.orders = limit.orders.filter((x) => x !== o);
    limit.at = 0;
  } catch (e) {
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  renderSwap();
}
// Used by the button: what the wallet can still promise.
export const limitBalance = () => tokenBalance(sw.from.chainId, sw.from.token);
