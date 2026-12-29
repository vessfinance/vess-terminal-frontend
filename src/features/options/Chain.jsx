import { useEffect, useState } from 'react';
import Picker from '../../components/Picker.jsx';
import { Bone, Go } from '../../components/ui.jsx';
import { amount, cents, day, OPTION, price } from './common.js';
import Chart from './Chart.jsx';

const quote = (x) =>
  x > 0 ? x.toLocaleString('en-US', { maximumFractionDigits: x >= 100 ? 1 : x >= 1 ? 2 : 6 }) : '—';
const vol = (row) => (row?.iv ? Math.round(row.iv * 100) + '%' : '—');
const delta = (row) => (row?.delta == null ? '—' : row.delta.toFixed(2).replace('-', '−'));

const ChainHead = () => (
  <>
    <div className="c-row sides" aria-hidden="true">
      <span>Calls</span>
      <span />
      <span>Puts</span>
    </div>
    <div className="c-row head">
      <span className="c more">IV</span>
      <span className="c">Delta</span>
      <span className="c">Bid</span>
      <span className="c">Ask</span>
      <span>Strike</span>
      <span className="p">Bid</span>
      <span className="p">Ask</span>
      <span className="p">Delta</span>
      <span className="p more">IV</span>
    </div>
  </>
);

export default function Chain({ s, act, back }) {
  const [phone, setPhone] = useState('C');
  const { spot, sel, side } = s;
  const strikes = s.strikes || [];
  const cell = (row, way) => (
    <button
      type="button"
      className={sel && row?.id === sel.id && side === way ? way : ''}
      disabled={!row}
      onClick={() => act.select(row.id, way)}
      aria-label={
        row &&
        `${way === 'buy' ? 'Buy' : 'Sell'} the ${price(row.k)} ${row.t === 'C' ? 'call' : 'put'} at ${quote(way === 'buy' ? row.ask : row.bid)}`
      }
    >
      {quote(way === 'buy' ? row?.ask : row?.bid)}
    </button>
  );
  const loading = s.loading && !s.error && !strikes.length;
  const middle = strikes.findIndex((x) => x.k >= spot);
  return (
    <div className="trade" id="chainPage">
      <div className="t-top">
        <a className="t-back" href={back} aria-label="Back to options">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M19 12H5m7-7-7 7 7 7" />
          </svg>
        </a>
        <Picker
          id="chainAsset"
          label="Asset"
          value={s.under}
          options={s.unders.map((u) => ({ value: u, figure: s.prices?.[u] ? price(s.prices[u]) : '' }))}
          onChange={act.under}
        />
        <p className="t-price">{loading ? <Bone w="4em" /> : price(spot)}</p>
      </div>
      {spot > 0 && strikes.length > 0 && <Look s={s} strikes={strikes} />}
      {loading && (
        <div className="graphs" aria-hidden="true">
          <div className="graphs-top">
            <span className="text">
              <Bone w="11em" />
            </span>
          </div>
          <div className="candles">
            <Bone kind="bars" />
          </div>
        </div>
      )}
      <div className="c-desk">
        <section aria-label="Options">
          <div className="words" role="group" aria-label="Expiry">
            {loading &&
              Array.from({ length: 14 }, (_, i) => (
                <button type="button" key={i} disabled>
                  <Bone w={i % 2 ? '3.4em' : '3em'} />
                </button>
              ))}
            {(s.days || []).map((d) => (
              <button type="button" key={d} aria-pressed={d === s.exp} onClick={() => act.date(d)}>
                {day(d)}
              </button>
            ))}
          </div>
          <div className="words c-phone" role="group" aria-label="Calls or puts">
            {[
              ['C', 'Calls'],
              ['P', 'Puts'],
            ].map(([t, name]) => (
              <button type="button" key={t} aria-pressed={phone === t} onClick={() => setPhone(t)}>
                {name}
              </button>
            ))}
          </div>
          {loading ? (
            <div className={'chain show-' + phone}>
              <span className="sr-only" role="status">
                Loading contracts.
              </span>
              <ChainHead />
              {Array.from({ length: 10 }, (_, i) => (
                <div className="c-row high" key={i} aria-hidden="true">
                  {['c more', 'c', 'c', 'c', '', 'p', 'p', 'p', 'p more'].map((name, n) => (
                    <span className={name} key={n}>
                      <Bone w={n === 4 ? '3.2em' : '2.4em'} />
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ) : !strikes.length ? (
            <p role="status">{s.error || 'No contracts for this date.'}</p>
          ) : (
            <div className={'chain show-' + phone} id="opChain">
              <ChainHead />
              {strikes.map((x, i) => (
                <div key={x.k}>
                  {i === middle && <div className="c-spot">{price(spot)}</div>}
                  <div className={'c-row' + (x.k < spot ? ' low' : ' high')}>
                    <span className="c more">{vol(x.C)}</span>
                    <span className="c">{delta(x.C)}</span>
                    <span className="c">{cell(x.C, 'sell')}</span>
                    <span className="c">{cell(x.C, 'buy')}</span>
                    <b>{price(x.k).slice(1)}</b>
                    <span className="p">{cell(x.P, 'sell')}</span>
                    <span className="p">{cell(x.P, 'buy')}</span>
                    <span className="p">{delta(x.P)}</span>
                    <span className="p more">{vol(x.P)}</span>
                  </div>
                </div>
              ))}
              {(s.more || s.all) && (
                <button type="button" className="text" onClick={act.all}>
                  {s.all ? 'Nearby strikes only' : 'Show all strikes'}
                </button>
              )}
            </div>
          )}
        </section>
        <section className="t-ticket" id="opTicket" aria-label="Order">
          <Ticket key={sel ? sel.id + side : 'none'} s={s} act={act} />
        </section>
      </div>
      <Held s={s} act={act} />
    </div>
  );
}

// The same chart as on the simple pages, for the contract picked below or the one closest to the price.
function Look({ s, strikes }) {
  const { spot, sel, side } = s;
  const near = strikes.reduce((a, b) => (Math.abs(b.k - spot) < Math.abs(a.k - spot) ? b : a));
  const row = sel || near.C || near.P;
  const each = (side === 'buy' ? row.ask : row.bid) || row.mark || 0,
    call = row.t === 'C',
    even = row.k + (call ? each : -each);
  const left = Math.max(0, row.exp - Date.now() / 1000) / 86400;
  return (
    <Chart
      s={s}
      spot={spot}
      swing={(row.iv || 0.6) * Math.sqrt(left / 365)}
      trade={{ call, bought: side !== 'sell', k: row.k, exp: row.exp, size: 0, paid: 0, each, iv: row.iv }}
      lines={
        sel
          ? [
              { price: row.k, title: 'Strike', plain: true },
              { price: even, title: 'Breakeven' },
            ]
          : []
      }
    />
  );
}

function Ticket({ s, act }) {
  const { sel: row, side } = s,
    buy = side === 'buy';
  const best = row && (buy ? row.ask : row.bid);
  const [size, setSize] = useState('');
  const [limit, setLimit] = useState(null); // follows the best price until it is edited
  const [now, setNow] = useState(true);
  const [notice, setNotice] = useState(null);
  useEffect(() => setNotice(null), [size, limit]);
  if (!row)
    return s.loading ? (
      <div className="c-wait" aria-hidden="true">
        {['100%', '9em', '100%', '100%', '100%'].map((w, i) => (
          <Bone key={i} w={w} />
        ))}
      </div>
    ) : null;
  const at = limit ?? best ?? '',
    n = +size,
    p = +at,
    call = row.t === 'C',
    premium = n * p,
    even = row.k + (call ? p : -p);
  const free = s.derive?.free?.[row.x.mgr];
  const least = n > 0 && n < +row.x.min;
  const uneven = n > 0 && Math.abs(n / row.x.step - Math.round(n / row.x.step)) > 1e-6;
  const poor = buy && free != null && premium > free;
  const name = (buy ? 'Buy ' : 'Sell ') + (call ? 'call' : 'put');
  const run = async (task) => {
    setNotice(null);
    const r = await task();
    if (r) setNotice(r);
  };
  const note = notice?.error
    ? notice.error
    : notice?.text
      ? 'Order ' + notice.text + '.'
      : least
        ? `The smallest order is ${row.x.min} ${row.u}.`
        : uneven
          ? `Use steps of ${row.x.step} ${row.u}.`
          : s.owner && poor
            ? 'Not enough USDC on Derive.'
            : s.owner && !s.setUp
              ? 'One signature first, so Vess can place your option orders for 7 days. It can never withdraw.'
              : !best && limit == null
                ? 'Nobody is quoting this side. Set your own price.'
                : s.quoteError
                  ? 'The live price is unavailable. This is the last one we saw.'
                  : '';
  return (
    <>
      <div className="t-side" role="group" aria-label="Direction">
        {[
          ['buy', 'Buy'],
          ['sell', 'Sell'],
        ].map(([v, t]) => (
          <button
            type="button"
            key={v}
            data-v={v === 'sell' ? 'short' : 'long'}
            aria-pressed={side === v}
            onClick={() => act.select(row.id, v)}
          >
            {t}
          </button>
        ))}
      </div>
      <p className="c-name">
        {row.u} {price(row.k)} {call ? 'call' : 'put'}, {day(row.exp)}
      </p>
      <div className="t-pair">
        <span>Available</span>
        <b>{amount(free || 0)} USDC</b>
      </div>
      <div className="t-field">
        <label htmlFor="opSize">Size</label>
        <input
          id="opSize"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={size}
          onChange={(e) => setSize(e.target.value.replace(/[^0-9.]/g, ''))}
        />
        <span>{row.u}</span>
      </div>
      <div className="t-field">
        <label htmlFor="opPx">Price</label>
        <input
          id="opPx"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={at}
          onChange={(e) => setLimit(e.target.value.replace(/[^0-9.]/g, ''))}
        />
        <button type="button" title="Use the best price" onClick={() => setLimit(null)}>
          USD
        </button>
      </div>
      <label className="t-check">
        <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />
        Fill now or cancel
      </label>
      <Go
        id="opGo"
        busy={false}
        disabled={s.busy || (s.owner && s.setUp && !poor && (!(n > 0) || !(p > 0) || least || uneven))}
        onClick={() =>
          !s.owner
            ? act.connect()
            : !s.setUp
              ? run(act.setUp)
              : poor
                ? act.deposit(premium - free)
                : run(() => act.send({ isBuy: buy, size: n, price: p, ioc: now }))
        }
      >
        {s.busy ? 'Working' : !s.owner ? 'Connect wallet' : !s.setUp ? 'Set up Derive' : poor ? 'Add USDC' : name}
      </Go>
      <dl className="t-sum">
        {[
          [buy ? 'You pay' : 'You get', premium ? cents(premium) : '—'],
          ['Breakeven', p ? price(even) : '—'],
          [
            'Max loss',
            !premium ? '—' : buy ? cents(premium) : call ? 'Unlimited' : cents(Math.max(0, even * n)),
            !buy,
          ],
          ['Delta', row.delta == null || !n ? '—' : (row.delta * n * (buy ? 1 : -1)).toFixed(2).replace('-', '−')],
        ].map(([k, v, bad]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={bad ? 'dn' : ''}>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="t-note" role="status">
        {note}
      </p>
    </>
  );
}

function Held({ s, act }) {
  const [error, setError] = useState('');
  const rows = s.derive?.positions || [];
  const cash = Object.values(s.derive?.free || {}).reduce((a, b) => a + b, 0);
  return (
    <section className="t-mine">
      <div className="t-head">
        <h2>Your positions</h2>
        {s.owner && (
          <p>
            {s.derive && <span>{amount(cash)} USDC on Derive</span>}
            <button type="button" className="text" onClick={act.deposit}>
              Deposit
            </button>
            <button type="button" className="text" id="deriveWithdraw" onClick={act.withdraw}>
              Withdraw
            </button>
          </p>
        )}
      </div>
      {error && <p className="dn">{error}</p>}
      {!rows.length ? (
        <p>
          {!s.owner
            ? 'Connect your wallet to see your positions.'
            : s.derive
              ? 'No open options on Derive.'
              : s.deriveError
                ? 'Derive could not be reached. Trying again.'
                : 'Checking your Derive account.'}
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              {['Contract', 'Size', 'Entry', 'Mark', 'Expiry', 'Profit', ''].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const m = OPTION.exec(p.id);
              if (!m) return null;
              return (
                <tr key={p.subaccount + p.id}>
                  <td>
                    <b>
                      {m[1]} {price(+m[5])} {m[6] === 'C' ? 'call' : 'put'}
                    </b>
                    <small>{p.amt > 0 ? 'Bought' : 'Sold'}, Derive</small>
                  </td>
                  <td data-h="Size">
                    {amount(Math.abs(p.amt))} {m[1]}
                  </td>
                  <td data-h="Entry">{price(p.entry)}</td>
                  <td data-h="Mark">{price(p.mark)}</td>
                  <td data-h="Expiry">{day(Date.UTC(m[2], m[3] - 1, m[4]) / 1000)}</td>
                  <td data-h="Profit" className={p.pnl < 0 ? 'dn' : 'up'}>
                    {p.pnl == null ? '—' : (p.pnl < 0 ? '−' : '+') + cents(Math.abs(p.pnl))}
                  </td>
                  <td data-h="">
                    <button
                      type="button"
                      className="text"
                      disabled={s.busy}
                      onClick={async () => {
                        setError('');
                        const r = await (s.setUp ? act.close(p, p.mark) : act.setUp());
                        if (r?.error) setError(r.error);
                      }}
                    >
                      {s.setUp ? 'Close' : 'Set up to close'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
