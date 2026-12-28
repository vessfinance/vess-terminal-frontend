import { useEffect, useRef, useState } from 'react';
import { getAddress } from 'ethers';
import { MarketBar, MarketChart, Depth } from './MarketPanels.jsx';
import WalletPicker from './WalletPicker.jsx';
import { assertOwner, markets, paradexSession, positions, review, trade } from './perps.js';

function Venue({ name, selection, choose, fund, product }) {
  const options = product === 'options',
    spot = product === 'spot';
  const paradex = name === 'Paradex';
  const selected = selection === name;
  const hidden = (selection ?? 'Paradex') !== name;
  const [base, setBase] = useState('BTC');
  const [rows, setRows] = useState([]),
    [symbol, setSymbol] = useState('');
  const [wallet, setWallet] = useState(null),
    [session, setSession] = useState(null),
    [book, setBook] = useState(null);
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null),
    [stamp, setStamp] = useState('');
  const [side, setSide] = useState('BUY'),
    [price, setPrice] = useState(''),
    [orders, setOrders] = useState(false);
  const items = orders ? book?.orders : book?.positions;
  const sync = () => run(refresh, 'Account unavailable. No orders were submitted.');
  const active = useRef(null);
  const m = rows.find((x) => x.symbol === symbol);
  function reset(reason) {
    active.current?.abort();
    active.current = null;
    setWallet(null);
    setPrice('');
    setSide('BUY');
    setOrders(false);
    setSession(null);
    setBook(null);
    setDraft(null);
    setBusy(false);
    setMessage(reason);
  }
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!wallet) return;
    const change = () => reset('Wallet changed. Reconnect to check any outstanding orders.');
    const events = ['accountsChanged', 'disconnect', 'chainChanged'];
    for (const event of events) wallet.provider.on?.(event, change);
    window.addEventListener('pagehide', change);
    return () => {
      for (const event of events) wallet.provider.removeListener?.(event, change);
      window.removeEventListener('pagehide', change);
    };
  }, [wallet]);
  async function run(fn, failure) {
    if (busy) return;
    const task = (active.current ??= new AbortController());
    setBusy(true);
    setMessage('');
    try {
      await fn(task.signal);
    } catch (e) {
      if (task.signal.aborted) return;
      if (e?.message === 'Wallet changed') reset('Wallet changed. Reconnect before continuing.');
      else setMessage(e?.code === 4001 ? 'Cancelled in wallet.' : failure);
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }
  function load() {
    run(async (signal) => {
      const list = await markets(paradex, product, options ? base : undefined);
      signal.throwIfAborted();
      if (!list.some((x) => x.symbol === symbol)) setPrice('');
      setRows(list);
      const quoted = (x) => +x.bid > 0 && +x.ask > 0;
      const preferred = options
        ? list.reduce((a, b) =>
            (quoted(a) === quoted(b) ? (+b.volume || 0) > (+a.volume || 0) : quoted(b)) ? b : a,
          )
        : list.find((x) => x.coin === (spot ? 'ETH' : 'BTC'));
      setSymbol((list.find((x) => x.symbol === symbol) ?? preferred ?? list[0]).symbol);
      setStamp(new Date().toLocaleTimeString());
    }, 'Markets unavailable. Any displayed prices are from the last successful request.');
  }
  useEffect(() => {
    if (selected) load();
  }, [selected, base]);

  function connect(provider) {
    run(async (signal) => {
      const [address] = await provider.request({ method: 'eth_requestAccounts' });
      signal.throwIfAborted();
      setWallet({ provider, owner: getAddress(address) });
    }, 'Wallet connection failed.');
  }
  async function refresh(signal, current = session) {
    setBook(null);
    setDraft(null);
    await assertOwner(wallet);
    signal.throwIfAborted();
    if (paradex && !current) throw Error();
    const snapshot = await positions(wallet, current, product);
    signal.throwIfAborted();
    setBook(snapshot);
  }
  function authorize() {
    run(async (signal) => {
      const current = await paradexSession(wallet, signal, () => {
        if (!signal.aborted) reset('Paradex session ended. Orders remain active.');
      });
      signal.throwIfAborted();
      if (!current) {
        setMessage('Requires an existing EVM-owned Paradex account. No account was created.');
        return;
      }
      setSession(current);
      await refresh(signal, current);
    }, 'Could not start trading. Check Paradex session eligibility, wallet support and regional availability.');
  }
  function preview(event) {
    event.preventDefault();
    if (!book || !m || busy) return;
    const fields = new FormData(event.currentTarget);
    setMessage('');
    try {
      setDraft(review(m, side, fields.get('size'), fields.get('price'), fields.has('reduce')));
    } catch (e) {
      setMessage(e.message);
    }
  }
  function send(order) {
    if (paradex && !session) return;
    const market =
      order.id != null && paradex
        ? { symbol: order.symbol }
        : rows.find((x) => x.symbol === (order.market ?? order.symbol));
    if (!market) return;
    run(async (signal) => {
      setDraft(null);
      setBook(null);
      setPrice('');
      const result = await trade(wallet, session, market, order, signal);
      signal.throwIfAborted();
      setMessage(result);
      try {
        await refresh(signal);
      } catch {
        if (!signal.aborted) setMessage(result + ' Refresh the account to check current status.');
      }
    }, 'Order status unconfirmed. Refresh positions and orders before retrying. Your wallet may have refused the signature.');
  }
  const locked = busy || !!draft;
  const position = book?.positions.find((x) => x.symbol === (spot ? m?.coin : symbol));
  const coin = m?.coin ?? (spot ? 'ETH' : base);
  const direction = side === 'BUY' ? 'long' : 'short';
  return (
    <section className="perps private-perps" aria-label={name} hidden={hidden}>
      <MarketBar
        spot={spot}
        options={options}
        m={m}
        rows={rows}
        name={selected ? name : null}
        stamp={stamp}
        busy={busy}
        locked={locked}
        load={load}
        select={(next) => {
          if (next !== symbol) {
            setPrice('');
            setSymbol(next);
            setMessage('');
          }
        }}
      >
        <span className="muted">Venue</span>
        <button
          className={'vchip' + (selection === 'Paradex' ? ' on' : '')}
          aria-pressed={selection === 'Paradex'}
          disabled={locked}
          onClick={() => choose('Paradex')}
        >
          Paradex<small>{options ? 'Dated options' : spot ? 'Spot trading' : 'Private order data'}</small>
        </button>
        {options ? (
          <form
            className="po-base"
            onSubmit={(event) => {
              event.preventDefault();
              if (locked) return;
              const next = new FormData(event.currentTarget).get('asset').trim().toUpperCase();
              if (!/^[A-Z0-9]{1,16}$/.test(next)) return;
              if (next !== base) {
                setRows([]);
                setSymbol('');
                setPrice('');
                setBase(next);
              } else if (selected) load();
              choose('Paradex');
            }}
          >
            <input
              name="asset"
              defaultValue="BTC"
              aria-label="Option underlying"
              required
              pattern="[A-Za-z0-9]{1,16}"
              disabled={locked}
              list="option-assets"
            />
            <datalist id="option-assets">
              {['BTC', 'ETH', 'SOL', 'HYPE', 'XAU', 'AAPL', 'TSLA', 'NVDA'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </datalist>
            <button className="btn btn-sm" disabled={locked}>
              Load options
            </button>
          </form>
        ) : (
          !spot && (
            <button
              className={'vchip' + (selection === 'Hyperliquid' ? ' on' : '')}
              aria-pressed={selection === 'Hyperliquid'}
              disabled={locked}
              onClick={() => choose('Hyperliquid')}
            >
              NEAR Intents + Hyperliquid<small>Public positions</small>
            </button>
          )
        )}
      </MarketBar>
      <div className="pp-grid">
        <MarketChart spot={spot} options={options} m={m} name={selected ? name : null} busy={busy} load={load} />
        <Depth m={m} fill={setPrice} locked={locked} />
        <aside className="panel pp-ticket">
          <div className="ticket-body">
            <div className="kv">
              <b>Limit order</b>
              <span className="muted">Good till cancelled</span>
            </div>
            {m?.expiry && (
              <div className="po-contract">
                <b>
                  {m.rules.option_type} · ${m.rules.strike_price} · {m.coin}
                </b>
                <span>Expires {new Date(m.expiry).toUTCString()}</span>
                <span>European · USDC settlement</span>
              </div>
            )}
            {draft ? (
              <fieldset disabled={busy}>
                <h3>Review limit order</h3>
                <p>
                  {name} · {draft.side} {draft.size} {coin} at ${draft.price} ·{' '}
                  {spot ? 'Spot · USDC settlement' : draft.reduceOnly ? 'Reduce only' : 'May increase exposure'}
                </p>
                <p>
                  {options ? 'Limit premium' : 'Limit value'} ${(+draft.price * +draft.size).toFixed(2)} before
                  fees. {!spot && 'Uses current margin settings.'} May fill immediately or stay open until
                  cancelled.
                </p>
                {options && (
                  <p>
                    {draft.market} ·{' '}
                    {draft.reduceOnly
                      ? 'This order can only reduce a position.'
                      : draft.side === 'SELL'
                        ? 'An uncovered short can be liquidated. Short calls have unlimited loss potential.'
                        : 'A purchased option can expire worthless.'}
                  </p>
                )}
                <button className={'cta ' + direction} onClick={() => send(draft)}>
                  Confirm {draft.side.toLowerCase()} on {name}
                </button>
                <button className="link" onClick={() => setDraft(null)}>
                  Discard
                </button>
              </fieldset>
            ) : (
              <form key={symbol} onSubmit={preview}>
                <fieldset disabled={busy}>
                  <div className="pp-side" role="group" aria-label="Limit order side">
                    <button
                      type="button"
                      data-v="long"
                      aria-pressed={side === 'BUY'}
                      className={direction === 'long' ? 'on' : ''}
                      onClick={() => setSide('BUY')}
                    >
                      {spot ? 'Buy' : 'Buy / Long'}
                    </button>
                    <button
                      type="button"
                      data-v="short"
                      aria-pressed={side === 'SELL'}
                      className={direction === 'short' ? 'on' : ''}
                      onClick={() => setSide('SELL')}
                    >
                      {spot ? 'Sell' : 'Sell / Short'}
                    </button>
                  </div>
                  <div className="kv">
                    <span>{spot ? coin + ' balance' : 'Current position'}</span>
                    <b className="num">
                      {book
                        ? position
                          ? spot
                            ? position.size
                            : position.side + ' ' + position.size
                          : '0'
                        : '—'}
                    </b>
                  </div>
                  <div className="field">
                    <label htmlFor={name + 'Price'}>Limit price</label>
                    <div className="box">
                      <input
                        id={name + 'Price'}
                        name="price"
                        inputMode="decimal"
                        required
                        autoComplete="off"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        placeholder="0.00"
                        disabled={!m}
                      />
                      <span className="unit">USD</span>
                    </div>
                  </div>
                  <div className="field pp-size">
                    <label htmlFor={name + 'Size'}>Size ({coin})</label>
                    <div className="box">
                      <input
                        id={name + 'Size'}
                        name="size"
                        inputMode="decimal"
                        required
                        autoComplete="off"
                        placeholder="0.00"
                        disabled={!m}
                      />
                      <span className="unit">{coin}</span>
                    </div>
                  </div>
                  {!spot && (
                    <label className="sw">
                      <input type="checkbox" name="reduce" disabled={!m} />
                      <i />
                      Reduce only
                    </label>
                  )}
                  {book && <button className={'cta ' + direction}>Review limit order</button>}
                </fieldset>
              </form>
            )}
            <fieldset disabled={busy} className="pp-access">
              {!m ? (
                <p className="fine">Trading requires a connected wallet.</p>
              ) : !wallet ? (
                <WalletPicker connect={connect} />
              ) : (
                <>
                  <div className="pv-note">
                    Selected wallet
                    <br />
                    {wallet.owner}
                  </div>
                  {paradex && !session ? (
                    <>
                      <p>
                        Paradex will receive your wallet address. One signature allows trading for 15 minutes
                        without more wallet prompts. The in-memory key cannot withdraw funds. The session does not
                        cap trading losses. Orders survive expiry.
                      </p>
                      <button className="cta" onClick={authorize}>
                        Authorize Paradex · 15 min
                      </button>
                    </>
                  ) : (
                    <>
                      {!paradex && !book && (
                        <p>
                          Loading positions shares this address with Hyperliquid. Orders require a wallet that
                          supports Hyperliquid’s chain 1337 signature.
                        </p>
                      )}
                      {session && (
                        <div className="pv-note">
                          Session ends at {new Date(session.until).toLocaleTimeString()}. Leaving this screen
                          clears the local key. Orders remain active.
                        </div>
                      )}
                      {!book && (
                        <button className="cta" onClick={sync}>
                          Load positions and orders
                        </button>
                      )}
                    </>
                  )}
                  <button
                    className="link"
                    onClick={() =>
                      session
                        ? run(
                            () => session.client.revoke({ cancelOrders: false }),
                            'Revocation unconfirmed. Retry or wait for expiry.',
                          )
                        : reset('')
                    }
                  >
                    {session ? 'Revoke session and keep orders' : 'Disconnect'}
                  </button>
                </>
              )}
            </fieldset>
            <div role="status" className="pv-note">
              {busy ? 'Waiting for ' + name + ' or your wallet…' : message}
            </div>
            {selected && (
              <p className="fine">
                {paradex
                  ? 'Paradex sees your wallet and orders. Use a funded EVM account with sessions enabled.'
                  : 'NEAR offers confidential funding. Use a separate wallet you control. Hyperliquid orders are public. Existing near.com accounts cannot be imported.'}
              </p>
            )}
            {!paradex && (
              <button className="link fund-link" onClick={fund}>
                Add funds with NEAR Intents
              </button>
            )}
          </div>
        </aside>
        <section className="panel pp-pos">
          <div className="panel-h">
            <div className="tabs">
              <button aria-pressed={!orders} className={!orders ? 'on' : ''} onClick={() => setOrders(false)}>
                {spot ? 'Balances' : 'Positions'}
              </button>
              <button aria-pressed={orders} className={orders ? 'on' : ''} onClick={() => setOrders(true)}>
                Open orders
              </button>
            </div>
            {book && (
              <button className="link" disabled={locked} onClick={sync}>
                {spot ? 'Refresh balances and orders' : 'Refresh positions and orders'}
              </button>
            )}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{spot && !orders ? 'Asset' : 'Market'}</th>
                  {(!spot || orders) && <th>Side</th>}
                  <th>Size</th>
                  <th>{orders ? 'Limit price' : 'Entry price'}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items?.length ? (
                  items.map((x) => (
                    <tr key={x.id ?? x.symbol}>
                      <td>{x.symbol}</td>
                      {(!spot || orders) && (
                        <td className={['BUY', 'LONG'].includes(x.side) ? 'up' : 'dn'}>{x.side}</td>
                      )}
                      <td className="num">{x.size}</td>
                      <td className="num">{x.price ? '$' + x.price : '—'}</td>
                      <td>
                        {orders && x.id != null && (paradex || rows.some((r) => r.symbol === x.symbol)) && (
                          <button
                            className="link"
                            disabled={locked}
                            onClick={() => {
                              if (confirm('Cancel ' + x.symbol + ' ' + x.side + ' order ' + x.id + '?')) send(x);
                            }}
                          >
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="empty">
                      {!book
                        ? selected
                          ? 'Connect to ' + name + ' to view your account.'
                          : 'Select a venue to get started.'
                        : orders
                          ? 'No open limit orders'
                          : spot
                            ? 'No balances'
                            : 'No open positions'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </section>
  );
}

export default function PrivatePerps({ fund, product }) {
  const [selection, choose] = useState(null);
  return (
    <>
      <Venue name="Paradex" selection={selection} choose={choose} product={product} />
      {product === 'perps' && (
        <Venue product={product} name="Hyperliquid" selection={selection} choose={choose} fund={fund} />
      )}
    </>
  );
}
