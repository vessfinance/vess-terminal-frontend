import { useEffect, useRef, useState } from 'react';
import { TF_MS, createPerpChart, drawCandles, decOf, bookDepth } from '../terminal/perpChart.js';
import { fmtUsd, pct } from '../terminal/format.js';
import { candles, orderBook } from './perps.js';

const price = (x) => (Number.isFinite(+x) ? (+x).toLocaleString('en-US', { maximumFractionDigits: 8 }) : '—');
const quote = (x) =>
  x == null || x === ''
    ? '—'
    : (+x).toLocaleString('en-US', { maximumFractionDigits: +x >= 1000 ? 2 : +x >= 1 ? 4 : 8 });
const change = (x) =>
  !Number.isFinite(+x) ? (
    '—'
  ) : (
    <span className={x >= 0 ? 'up' : 'dn'}>
      {x >= 0 ? '+' : ''}
      {pct(+x)}
    </span>
  );

export function MarketBar({ spot, options, m, rows, locked, select, load, busy, name, stamp, children }) {
  const dialog = useRef(null);
  const [query, setQuery] = useState('');
  const [expiry, setExpiry] = useState(0);
  const [kind, setKind] = useState('CALL');
  const list = rows.filter(
    (x) =>
      (!options || (x.expiry === expiry && x.rules.option_type === kind)) &&
      x.symbol.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pick = (x) => {
    dialog.current.close();
    select(x.symbol);
  };
  return (
    <section className="panel pp-bar">
      <div className="dd pp-pick">
        <button
          className="dd-btn"
          aria-label="Select market"
          aria-haspopup="dialog"
          disabled={locked || !m}
          onClick={() => {
            setQuery('');
            if (options) {
              setExpiry(m.expiry);
              setKind(m.rules.option_type);
            }
            dialog.current.showModal();
          }}
        >
          <b>
            {options
              ? m
                ? m.coin + ' · ' + m.symbol.split('-')[2] + ' · $' + m.rules.strike_price
                : 'Select contract'
              : (m?.coin ?? (spot ? 'ETH' : 'BTC')) + '-USD'}
          </b>
          <span className="pp-max">{options ? (m?.rules.option_type ?? 'OPTION') : spot ? 'SPOT' : 'PERP'}</span>
          <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
            <path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
      </div>
      <dialog
        className="pp-pk panel"
        aria-label="Select market"
        ref={dialog}
        onClick={(e) => {
          if (e.target === dialog.current) e.currentTarget.close();
        }}
      >
        <div className="pk-top">
          <input
            className="pp-search"
            placeholder="Search markets"
            aria-label="Search markets"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && list.length) pick(list[0]);
            }}
          />
          <button className="btn btn-sm" onClick={() => dialog.current.close()}>
            Close
          </button>
        </div>
        {options && (
          <div className="po-filters">
            <select aria-label="Expiration" value={expiry} onChange={(e) => setExpiry(Number(e.target.value))}>
              {[...new Set(rows.map((x) => x.expiry))].map((t) => (
                <option key={t} value={t}>
                  {new Date(t).toUTCString()}
                </option>
              ))}
            </select>
            {['CALL', 'PUT'].map((t) => (
              <button
                key={t}
                className={'vchip' + (kind === t ? ' on' : '')}
                aria-pressed={kind === t}
                onClick={() => setKind(t)}
              >
                {t}
              </button>
            ))}
          </div>
        )}
        <div className="pk-head">
          <span>{options ? 'Strike' : 'Market'}</span>
          <span>Mark</span>
          <span>{options ? 'Bid / Ask' : '24h change'}</span>
        </div>
        <div className="pk-rows">
          {list.map((x) => (
            <button key={x.symbol} onClick={() => pick(x)} className={'pk-row' + (x === m ? ' cur' : '')}>
              <b>{options ? x.rules.strike_price + ' ' + x.rules.option_type : x.coin + '-USD'}</b>
              <span className="num">{quote(x.mark)}</span>
              <span>{options ? quote(x.bid) + ' / ' + quote(x.ask) : change(x.change)}</span>
            </button>
          ))}
          {!list.length && <p className="muted">No markets found</p>}
        </div>
      </dialog>
      <div className="pp-pv">
        <div className="pp-price num">{m ? '$' + quote(m.mark) : '—'}</div>
        <span className="vtag">{name ? name + ' · MARK' : 'MARK'}</span>
      </div>
      <dl className="pp-stats">
        <div>
          <dt>Oracle</dt>
          <dd>{quote(m?.oracle)}</dd>
        </div>
        <div>
          <dt>24h change</dt>
          <dd>{change(m?.change)}</dd>
        </div>
        <div className="hide-xs">
          <dt>24h volume</dt>
          <dd>{m?.volume != null ? fmtUsd(+m.volume) : '—'}</dd>
        </div>
        {!spot && (
          <div className="hide-xs">
            <dt>Open interest</dt>
            <dd>{m?.interest != null ? fmtUsd(m.interest * m.mark) : '—'}</dd>
          </div>
        )}
        <div>
          {spot ? (
            <>
              <dt>Settlement</dt>
              <dd>USDC</dd>
            </>
          ) : options ? (
            <>
              <dt>Mark IV</dt>
              <dd>{m?.iv ? pct(+m.iv) : '—'}</dd>
            </>
          ) : (
            <>
              <dt>Funding{m ? ' / ' + m.hours + 'h' : ''}</dt>
              <dd className={m ? (m.rate >= 0 ? 'up' : 'dn') : ''}>{m ? (m.rate * 100).toFixed(4) + '%' : '—'}</dd>
            </>
          )}
        </div>
      </dl>
      <div className="pp-chips">
        {m && (
          <>
            <span className="muted">Snapshot · {stamp}</span>
            <button className="chip-btn" disabled={locked} onClick={load}>
              {busy ? '…' : 'Refresh prices'}
            </button>
          </>
        )}
      </div>
      <div className="pp-venues">{children}</div>
    </section>
  );
}

export function MarketChart({ spot, options, m, name, load, busy }) {
  const ref = useRef(null);
  const [tf, setTf] = useState('1h'),
    [legend, setLegend] = useState(null),
    [status, setStatus] = useState('');
  useEffect(() => {
    if (!m) return;
    let disposed = false,
      chart;
    setStatus('Loading candles…');
    setLegend(null);
    Promise.all([import('lightweight-charts'), candles(m, tf)])
      .then(([library, data]) => {
        if (disposed) return;
        const last = data.at(-1);
        chart = createPerpChart(library, ref.current, (x) => setLegend(x ?? last));
        drawCandles(chart, data, decOf(last.close));
        setLegend(last);
        setStatus('');
      })
      .catch(() => {
        if (!disposed) setStatus('Candles unavailable. Refresh prices to retry.');
      });
    return () => {
      disposed = true;
      chart?.tv.remove();
    };
  }, [m, tf]);
  return (
    <section className="panel pp-chart">
      <div className="pp-ch-h">
        <div className="tabs">
          {Object.keys(TF_MS).map((t) => (
            <button
              key={t}
              className={t === tf ? 'on' : ''}
              aria-pressed={t === tf}
              disabled={!m}
              onClick={() => setTf(t)}
            >
              {t === '1d' ? '1D' : t}
            </button>
          ))}
        </div>
        {legend && (
          <div className="pp-ohlc num">
            {m.coin} · {tf}{' '}
            <b className={legend.close >= legend.open ? 'up' : 'dn'}>
              O {price(legend.open)} H {price(legend.high)} L {price(legend.low)} C {price(legend.close)}
            </b>
          </div>
        )}
      </div>
      <div className="tv" aria-label={name ? name + ' price chart' : 'Price chart'}>
        <div className="pp-canvas" ref={ref} />
        {!m ? (
          <div className="pp-private-empty">
            {!name ? (
              <>
                <strong>{options ? 'Dated options' : spot ? 'Spot trading' : 'Choose a venue'}</strong>
                <span>
                  {options
                    ? 'Select Paradex or enter a ticker to load calls and puts. Paradex receives your IP. No wallet required.'
                    : spot
                      ? 'Select Paradex to load spot markets. Paradex receives your IP. No wallet required.'
                      : 'Select Paradex or NEAR Intents + Hyperliquid to load prices, candles and depth. Only the selected venue receives your IP. No wallet required.'}
                </span>
              </>
            ) : busy ? (
              <strong>Loading {name} markets…</strong>
            ) : (
              <>
                <strong>{name} markets unavailable</strong>
                <button className="btn" onClick={load}>
                  Retry
                </button>
              </>
            )}
          </div>
        ) : (
          status && <div className="pp-private-empty">{status}</div>
        )}
      </div>
    </section>
  );
}

export function Depth({ m, fill, locked }) {
  const [depth, setDepth] = useState(null);
  useEffect(() => {
    if (!m) return;
    let disposed = false;
    setDepth(null);
    orderBook(m)
      .then((levels) => {
        if (!disposed) setDepth(bookDepth(levels));
      })
      .catch(() => {
        if (!disposed) setDepth(false);
      });
    return () => {
      disposed = true;
    };
  }, [m]);
  const bestAsk = +depth?.asks?.[0]?.px,
    bestBid = +depth?.bids?.[0]?.px;
  const row = (x, side) => (
    <button
      className={'row ' + side}
      key={side + x.px}
      style={{ '--w': (100 * x.tot) / depth.max + '%' }}
      disabled={locked}
      onClick={() => fill(String(x.px))}
      title="Set limit price"
    >
      <span>{price(x.px)}</span>
      <span>{price(x.sz)}</span>
      <span>{price(x.tot)}</span>
    </button>
  );
  return (
    <section className="panel pp-book">
      <div className="pp-bh">
        <b>Order book</b>
      </div>
      <div className="ob-head">
        <span>Price</span>
        <span>Size {m ? '(' + m.coin + ')' : ''}</span>
        <span>Total</span>
      </div>
      <div className="ob">
        {m && depth && !depth.asks.length && !depth.bids.length ? (
          <div className="pp-private-empty">No resting orders</div>
        ) : m && depth ? (
          <>
            {depth.asks
              .slice()
              .reverse()
              .map((x) => row(x, 'ask'))}
            <div className="spread">
              <span>Mid {price((bestAsk + bestBid) / 2)}</span>
              <span>Spread {price(bestAsk - bestBid)}</span>
            </div>
            {depth.bids.map((x) => row(x, 'bid'))}
          </>
        ) : (
          <div className="pp-private-empty">
            {!m ? 'Waiting for market data' : depth === false ? 'Order book unavailable' : 'Loading order book…'}
          </div>
        )}
      </div>
    </section>
  );
}
