import { ethers } from 'ethers';
import { TF_MS, bar } from '../terminal/perpChart.js';
import { read } from './routes.js';

const pd = 'https://api.prod.paradex.trade';
const hl = 'https://api.hyperliquid.xyz';
const positive = (x) => Number.isFinite(+x) && +x > 0;
const dated = /^[A-Za-z0-9._-]+-USD-\d{1,2}[A-Z]{3}\d{2}-\d+(?:_\d+)?-[CP]$/;
function validOption(r, base) {
  if (
    r.base_currency !== base ||
    r.settlement_currency !== 'USDC' ||
    r.quote_currency !== 'USD' ||
    !Number.isSafeInteger(r.expiry_at) ||
    r.expiry_at <= Date.now() ||
    !Number.isSafeInteger(r.open_at) ||
    r.open_at > Date.now() ||
    !['CALL', 'PUT'].includes(r.option_type) ||
    !positive(r.strike_price) ||
    !dated.test(r.symbol) ||
    r.symbol.length > 31
  )
    return false;
  const expiry = new Date(r.expiry_at);
  const date =
    expiry.getUTCDate() +
    expiry.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase() +
    String(expiry.getUTCFullYear()).slice(-2);
  return r.symbol === [base, 'USD', date, String(r.strike_price).replace('.', '_'), r.option_type[0]].join('-');
}
export async function markets(paradex, product, base) {
  const spot = product === 'spot';
  let rows;
  if (paradex) {
    if (base != null && !/^[A-Z0-9]{1,16}$/.test(base)) throw Error();
    const filter = base ? 'asset_kind=OPTION&base_asset=' + base : spot ? 'asset_kind=SPOT' : 'asset_kind=PERP';
    const [rules, prices] = await Promise.all([
      read(pd + '/v1/markets?' + filter),
      read(pd + '/v1/markets/summary?market=ALL&' + filter),
    ]);
    const pricesBySymbol = new Map(prices.results.map((r) => [r.symbol, r]));
    rows = rules.results
      .filter(
        (r) =>
          r.asset_kind === (base ? 'OPTION' : spot ? 'SPOT' : 'PERP') &&
          r.market_kind === 'cross' &&
          r.trading_mode === 'STANDARD' &&
          (base
            ? validOption(r, base)
            : spot
              ? r.symbol === r.base_currency + '-USD' &&
                r.quote_currency === 'USD' &&
                r.settlement_currency === 'USDC' &&
                r.open_at <= Date.now()
              : r.symbol === r.base_currency + '-USD-PERP') &&
          positive(r.price_tick_size) &&
          positive(r.order_size_increment) &&
          positive(r.min_notional) &&
          positive(r.max_order_size),
      )
      .map((r) => {
        const p = pricesBySymbol.get(r.symbol);
        return {
          symbol: r.symbol,
          coin: r.base_currency,
          mark: p?.mark_price,
          expiry: base ? r.expiry_at : undefined,
          iv: p?.mark_iv,
          bid: p?.bid,
          ask: p?.ask,
          change: p?.price_change_rate_24h,
          volume: p?.volume_24h,
          interest: p?.open_interest,
          oracle: p?.underlying_price,
          rate: p?.funding_rate,
          hours: p?.funding_interval_minutes / 60,
          rules: r,
        };
      });
  } else {
    const [{ universe }, prices] = await read(hl + '/info', { type: 'metaAndAssetCtxs' });
    if (universe.length !== prices.length) throw Error();
    rows = universe
      .map((r, asset) => ({
        symbol: r.name,
        coin: r.name,
        asset,
        mark: prices[asset]?.markPx,
        change: prices[asset]?.markPx / prices[asset]?.prevDayPx - 1,
        volume: prices[asset]?.dayNtlVlm,
        interest: prices[asset]?.openInterest,
        oracle: prices[asset]?.oraclePx,
        rate: prices[asset]?.funding,
        hours: 1,
        rules: r,
      }))
      .filter(
        ({ rules: r }) =>
          !r.isDelisted && Number.isInteger(r.szDecimals) && r.szDecimals >= 0 && r.szDecimals <= 6,
      );
  }
  rows = rows.filter(
    (r) =>
      /^[A-Za-z0-9._-]{1,24}$/.test(r.coin) &&
      positive(r.mark) &&
      (spot || r.expiry || (r.rate != null && Number.isFinite(+r.rate) && positive(r.hours))),
  );
  if (!rows.length) throw Error();
  if (base) return rows.sort((a, b) => a.expiry - b.expiry || a.rules.strike_price - b.rules.strike_price);
  return rows.sort((a, b) => a.coin.localeCompare(b.coin));
}

export async function candles(m, interval) {
  const endTime = Date.now(),
    startTime = endTime - TF_MS[interval] * 300;
  let bars;
  if (m.asset == null) {
    const params = new URLSearchParams({
      symbol: m.symbol,
      resolution: TF_MS[interval] / 60000,
      start_at: startTime,
      end_at: endTime,
    });
    const { results } = await read(pd + '/v1/markets/klines?' + params);
    bars = results.map(([t, o, h, l, c, v]) => ({ ...bar({ t, o, h, l, c }), v: +v }));
  } else {
    const data = await read(hl + '/info', {
      type: 'candleSnapshot',
      req: { coin: m.coin, interval, startTime, endTime },
    });
    bars = data.map((k) => ({ ...bar(k), v: +k.v }));
  }
  const ordered = new Map(
    bars
      .filter(
        (b) =>
          Number.isSafeInteger(b.time) &&
          b.time > 0 &&
          [b.open, b.high, b.low, b.close].every(positive) &&
          Number.isFinite(b.v),
      )
      .map((b) => [b.time, b]),
  );
  if (!ordered.size) throw Error();
  return [...ordered.values()].sort((a, b) => a.time - b.time);
}

export async function orderBook(m) {
  let levels;
  if (m.asset == null) {
    const { bids, asks } = await read(pd + '/v1/orderbook/' + encodeURIComponent(m.symbol));
    levels = [bids, asks].map((side) => side.map(([px, sz]) => ({ px, sz })));
  } else {
    ({ levels } = await read(hl + '/info', { type: 'l2Book', coin: m.coin }));
  }
  if (
    levels.length !== 2 ||
    !levels.every(
      (side) =>
        (m.expiry || m.rules.asset_kind === 'SPOT' || side.length) &&
        side.every(({ px, sz }) => positive(px) && positive(sz)),
    )
  )
    throw Error();
  return levels;
}

const units = (x) => ethers.parseUnits(x, 8);
const decimal = (x) => ethers.formatUnits(units(x), 8).replace(/\.0$/, '');
export function review(m, side, size, price, reduceOnly) {
  if (![size, price].every((x) => /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/.test(x) && positive(x)))
    throw Error('Enter a positive size and price with up to eight decimal places.');
  if (!['BUY', 'SELL'].includes(side)) throw Error('Choose a side.');
  const r = m.rules,
    cost = units(size) * (m.expiry ? units(String(m.mark)) : units(price));
  if (m.expiry && m.expiry <= Date.now()) throw Error('This option expired. Refresh markets.');
  if (m.asset == null) {
    if (units(size) % units(r.order_size_increment) || units(price) % units(r.price_tick_size))
      throw Error(
        'Use size steps of ' + r.order_size_increment + ' and price steps of $' + r.price_tick_size + '.',
      );
    if (units(size) > units(r.max_order_size))
      throw Error('Maximum order size is ' + r.max_order_size + ' ' + m.coin + '.');
  } else {
    const [whole, fraction = ''] = decimal(price).split('.');
    if (units(size) % 10n ** BigInt(8 - r.szDecimals))
      throw Error('Use up to ' + r.szDecimals + ' decimals for size.');
    if (fraction && (fraction.length > 6 - r.szDecimals || (whole + fraction).replace(/^0+/, '').length > 5))
      throw Error(
        'Use an integer price or up to five significant figures and ' + (6 - r.szDecimals) + ' decimals.',
      );
  }
  if (r.asset_kind === 'SPOT' && reduceOnly) throw Error('Spot orders cannot be reduce-only.');
  const min = r.min_notional ?? '10';
  if (!reduceOnly && cost < units(min) * 100000000n) throw Error('Minimum notional is $' + min + '.');
  return {
    market: m.symbol,
    side,
    size: decimal(size),
    price: decimal(price),
    reduceOnly,
    type: 'LIMIT',
    instruction: 'GTC',
    clientId: crypto.randomUUID().replaceAll('-', ''),
  };
}

export async function assertOwner({ provider, owner }) {
  const [current] = await provider.request({ method: 'eth_accounts' });
  if (current?.toLowerCase() !== owner.toLowerCase()) throw Error('Wallet changed');
}

export async function paradexSession(wallet, signal, onDropped) {
  const { Session, SessionAccounts, SessionConnector } = await import('@paradex/sdk');
  await assertOwner(wallet);
  signal.throwIfAborted();
  const info = await read(pd + '/v1/onboarding?account_signer_type=eip191&eth_address=' + wallet.owner);
  if (info.exists !== true || info.account_signer_type !== 'eip191' || !/^0x[\da-f]{1,64}$/i.test(info.address))
    return null;
  async function transport({ url, ...options }) {
    const res = await fetch(url, {
      ...options,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]),
    });
    const text = await res.text();
    return { status: res.status, body: text && options.method !== 'DELETE' ? JSON.parse(text) : null };
  }
  const connector = new SessionConnector({
    environment: 'mainnet',
    paradexChain: 'PRIVATE_SN_PARACLEAR_MAINNET',
    transport,
    owner: Session.ownerSignerFromEip1193({ provider: wallet.provider, address: wallet.owner }),
    storage: Session.memoryStorage(),
  });
  signal.throwIfAborted();
  await assertOwner(wallet);
  signal.throwIfAborted();
  const session = await connector.open({
    account: info.address,
    scopes: ['trade'],
    expiresAt: Math.floor(Date.now() / 1000) + 900,
  });
  signal.throwIfAborted();
  const client = new SessionAccounts({ session, transport, onDropped });
  const account = session.grant.account;
  signal.addEventListener('abort', () => client.close(), { once: true });
  return { client, account, until: session.grant.expiresAt * 1000 };
}

export async function positions(wallet, session, product) {
  if (session) {
    const spot = product === 'spot';
    const matches = (market) =>
      spot ? market.endsWith('-USD') : product === 'options' ? dated.test(market) : market.endsWith('-USD-PERP');
    const get = (path) => session.client.request(session.account, { method: 'GET', path });
    const [p, o] = await Promise.all([get(spot ? '/v1/balance' : '/v1/positions'), get('/v1/orders')]);
    return {
      positions: spot
        ? p.results.map((x) => ({ symbol: x.token, size: x.size, price: x.average_entry_price_usd }))
        : p.results
            .filter((x) => x.status === 'OPEN' && matches(x.market))
            .map((x) => ({ symbol: x.market, side: x.side, size: x.size, price: x.average_entry_price })),
      orders: o.results
        .filter((x) => x.type === 'LIMIT' && matches(x.market))
        .map((x) => ({
          symbol: x.market,
          side: x.side,
          size: x.remaining_size ?? x.size,
          price: x.price,
          id: x.id,
        })),
    };
  }
  const get = (type) => read(hl + '/info', { type, user: wallet.owner });
  const [p, o] = await Promise.all([get('clearinghouseState'), get('frontendOpenOrders')]);
  return {
    positions: p.assetPositions.map(({ position: x }) => ({
      symbol: x.coin,
      side: +x.szi > 0 ? 'LONG' : 'SHORT',
      size: Math.abs(+x.szi),
      price: x.entryPx,
    })),
    orders: o
      .filter((x) => x.orderType === 'Limit' && !x.isTrigger && !x.coin.startsWith('@'))
      .map((x) => ({
        symbol: x.coin,
        side: x.side === 'B' ? 'BUY' : 'SELL',
        size: x.sz,
        price: x.limitPx,
        id: x.oid,
      })),
  };
}

export async function trade(wallet, session, m, order, signal) {
  await assertOwner(wallet);
  signal.throwIfAborted();
  const cancel = order.id != null;
  if (Boolean(session) !== (m.asset == null)) throw Error('Wrong venue');
  if (session) {
    const { client, account } = session;
    if (Date.now() >= session.until || (order.market ?? order.symbol) !== m.symbol) throw Error();
    if (cancel) {
      if (!/^[a-zA-Z0-9_-]+$/.test(order.id)) throw Error();
      await client.cancelOrder(account, order.id);
      return 'Cancellation requested.';
    }
    if (m.expiry && (Date.now() >= m.expiry || !validOption(m.rules, m.coin))) throw Error();
    const result = await client.placeOrder(account, order);
    if (!result?.id) throw Error();
    return (
      'Paradex order ' +
      result.id +
      ' · ' +
      result.status +
      (result.cancel_reason ? ' · ' + result.cancel_reason : '')
    );
  }
  const { HL } = await import('../terminal/hl.js');
  if (!Number.isSafeInteger(m.asset) || (cancel && !Number.isSafeInteger(order.id))) throw Error();
  const action = cancel
    ? { type: 'cancel', cancels: [{ a: m.asset, o: order.id }] }
    : {
        type: 'order',
        orders: [
          {
            a: m.asset,
            b: order.side === 'BUY',
            p: order.price,
            s: order.size,
            r: order.reduceOnly,
            t: { limit: { tif: 'Gtc' } },
            c: '0x' + order.clientId,
          },
        ],
        grouping: 'na',
      };
  const nonce = Date.now();
  const signer = {
    async signTypedData(domain, types, value) {
      signal.throwIfAborted();
      const typed = ethers.TypedDataEncoder.getPayload(domain, types, value);
      const sig = await wallet.provider.request({
        method: 'eth_signTypedData_v4',
        params: [wallet.owner, JSON.stringify(typed)],
      });
      if (ethers.verifyTypedData(domain, types, value, sig) !== wallet.owner) throw Error();
      return sig;
    },
  };
  const signature = await HL.signL1(signer, action, nonce);
  await assertOwner(wallet);
  signal.throwIfAborted();
  const result = await read(hl + '/exchange', { action, nonce, signature, vaultAddress: null });
  if (result.status === 'err') return 'Hyperliquid rejected the request.';
  const status = result.response?.data?.statuses?.[0];
  if (status?.error) return 'Rejected · ' + status.error;
  if (status === 'success' && cancel) return 'Order cancelled.';
  if (status?.resting) return 'Resting order ' + status.resting.oid;
  if (status?.filled) return 'Filled ' + status.filled.totalSz + ' at $' + status.filled.avgPx;
  throw Error();
}
