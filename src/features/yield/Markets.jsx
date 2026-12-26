import { beatShare } from '../../lockstep/lib/funding';
import { lazy, Suspense, useEffect, useState, useRef } from 'react';
import { Chart, Pair, Metrics, Updated, Tabs, rate, usd, date, venue, useRead, errorText } from './Shared.jsx';

const days = (r) => Math.max(0, Math.ceil((r.expiry - Date.now()) / 86400000));
const trade = () => import('../../terminal/yieldTrade.js');
const OpenTicket = lazy(() => import('./Trade.jsx').then((m) => ({ default: m.OpenTicket })));
function Filters({ label, values, value, change, format = (x) => x }) {
  return (
    <Tabs
      label={label}
      value={value}
      onChange={change}
      items={[['', label], ...[...new Set(values)].map((x) => [x, format(x)])]}
    />
  );
}
// How often funding beat this market's breakeven over past stretches as long as its term.
const beat = (feed, r) =>
  beatShare(
    feed.history?.[r.historyKey] || [],
    (r.expiry - Date.now()) / 86400000,
    r.breakevenFundingApr,
    r.perp === 'short',
  );
function Beat({ feed, row }) {
  const b = beat(feed, row);
  return b ? (
    <small>
      Beat breakeven in {Math.round(b.share * 100)}% of past {b.termDays}-day stretches
    </small>
  ) : null;
}
function History({ feed, row, period = 180 }) {
  const points = feed.history?.[row.historyKey]?.slice(-period);
  return (
    <div>
      <Chart
        points={points}
        field="apr"
        format={rate}
        threshold={row.breakevenFundingApr}
        title={row.asset + ' · Daily funding APR'}
      />
      {row.funding?.proxyUntil && points?.[0]?.t < row.funding.proxyUntil ? (
        <small>
          Includes {row.funding.proxySource} proxy data before {date(row.funding.proxyUntil, true)}.
        </small>
      ) : null}
    </div>
  );
}
export function Explore({ feed }) {
  const [asset, setAsset] = useState(''),
    [market, setMarket] = useState(''),
    [expiry, setExpiry] = useState(''),
    [positive, setPositive] = useState(false);
  if (!feed) return <p role="status">Market data is unavailable.</p>;
  const { rows } = feed;
  const results = rows.filter(
    (r) =>
      (!asset || asset === r.asset) &&
      (!market || market === r.venue) &&
      (!expiry || expiry === date(r.expiry)) &&
      (!positive || r.apyStress > 0),
  );
  const example = results.find((r) => r.open && beat(feed, r)) || results.find((r) => r.open) || results[0];
  return (
    <>
      <div className="y-title">
        <h1>Explore</h1>
        <Updated feed={feed} />
      </div>
      <p>
        Compare funding strategies by market, venue and expiry. Annualized estimates can change before you trade.
      </p>
      <section className="y-box y-intro">
        <div>
          <h2>Trade the funding spread</h2>
          <p>
            A call and put create a forward. A perpetual of the same size takes the other side. The funding rate
            determines how much of the spread you keep.
          </p>
          <div className="y-scenarios">
            <div>
              Potential gain<p>Income exceeds carry and fees.</p>
            </div>
            <div>
              Potential loss<p>Costs rise or margin runs out.</p>
            </div>
          </div>
        </div>
        {example && <History feed={feed} row={example} />}
      </section>
      <Filters
        label="All venues"
        values={rows.map((r) => r.venue)}
        value={market}
        change={setMarket}
        format={venue}
      />
      <Filters label="All assets" values={rows.map((r) => r.asset)} value={asset} change={setAsset} />
      <Filters
        label="All maturities"
        values={rows
          .map((r) => r.expiry)
          .sort((a, b) => a - b)
          .map((n) => date(n))}
        value={expiry}
        change={setExpiry}
      />
      <div className="y-title">
        <small>{results.length} markets · highest estimated APY first</small>
        <label>
          <input type="checkbox" checked={positive} onChange={(e) => setPositive(e.target.checked)} /> Positive
          stress APY
        </label>
      </div>
      <div className="y-markets">
        {results.map((r) => (
          <a className="y-card" href={'#yield/explore/' + r.slug} key={r.slug}>
            <h2>
              {r.asset}
              <span>{date(r.expiry)}</span>
            </h2>
            <p>
              Options + perp
              <br />
              {days(r)} days · {venue(r.venue)}
            </p>
            <strong className={r.apy < 0 ? 'lv-over' : ''}>{rate(Math.max(-1, r.apy))}</strong>
            <small>
              Historical APY · {r.perp} perp{r.leverage ? ' at ' + +r.leverage.toFixed(1) + '×' : ''}
            </small>
            {r.open ? (
              <Beat feed={feed} row={r} />
            ) : (
              <small className="y-warn">
                Paused: 7-day funding {r.perp === 'long' ? 'above' : 'below'} breakeven
              </small>
            )}
            <div className="y-caption">
              Stress APY {rate(r.apyStress)} <span>→</span>
            </div>
          </a>
        ))}
      </div>
      {!results.length && <p>{rows.length ? 'No markets match these filters.' : 'No active markets.'}</p>}
    </>
  );
}

// A live market may roll to another strike while a user's hedge is still open.
function OpenHedges({ owner, account }) {
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const combos = account.positions.flatMap((call) => {
    const match = /^([A-Z0-9]+)-(\d{8})-([0-9.]+)-C$/.exec(call.instrument_name);
    if (!match || !Number(call.amount)) return [];
    const put = account.positions.find((p) => p.instrument_name === call.instrument_name.slice(0, -1) + 'P');
    const perp = account.positions.find((p) => p.instrument_name === match[1] + '-PERP');
    if (!put || !perp || Number(put.amount) !== -Number(call.amount) || Number(perp.amount) !== Number(put.amount))
      return [];
    return [{ call, put, perp }];
  });
  async function manage(combo) {
    setError('');
    try {
      setSelected(await (await trade()).holdingMarket(combo));
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <>
      {combos.map((combo) => (
        <button key={combo.call.instrument_name} className="btn" onClick={() => manage(combo)}>
          Manage {combo.call.instrument_name.slice(0, -2)}
        </button>
      ))}
      {error && <p role="alert">{error}</p>}
      {selected && (
        <DeriveTicket key={selected.slug} row={selected} owner={owner} closingAccount={account.subaccount_id} />
      )}
    </>
  );
}

export function DerivePositions({ owner }) {
  const { value, error, reload } = useRead(async () => (await trade()).accounts(owner), [owner]);
  return (
    <section className="y-box">
      <div className="y-title">
        <h2>Derive accounts</h2>
        <button className="btn" onClick={reload}>
          Refresh
        </button>
      </div>
      {error ? (
        <p>{error}</p>
      ) : !value ? (
        <p>Reading positions…</p>
      ) : !value.length ? (
        <p>No Derive accounts found.</p>
      ) : (
        value.map((sa) => (
          <div key={sa.subaccount_id}>
            <Pair label={'Account ' + sa.subaccount_id + ' · ' + sa.margin_type}>{usd(+sa.subaccount_value)}</Pair>
            {sa.positions.map((p) => (
              <Pair key={p.instrument_name} label={p.instrument_name}>
                {p.amount} · P&L {usd(+p.unrealized_pnl)}
              </Pair>
            ))}
            {sa.margin_type?.startsWith('PM') && <OpenHedges owner={owner} account={sa} />}
          </div>
        ))
      )}
      <p>
        All Derive positions are shown, including trades outside Vess. A hedge can be closed together when all
        three legs have matching sizes in one portfolio margin account.
      </p>
      {value?.length > 0 && (
        <button
          className="btn"
          onClick={async () => {
            const t = await trade();
            await t.withdraw();
          }}
        >
          Withdraw from Derive
        </button>
      )}
    </section>
  );
}

function DeriveTicket({ owner, row, stale, terminal, closingAccount }) {
  const [amount, setAmount] = useState('');
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState(null);
  const [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState(false);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  const { value, error, reload } = useRead(async () => {
    if (!owner) return null;
    const t = await trade();
    const mgr = await t.manager(row.asset);
    const accounts = (await t.accounts(owner)).filter(
      (a) =>
        a.margin_type === mgr.margin_type &&
        a.risk_universe_id === mgr.universe &&
        (!closingAccount || a.subaccount_id === closingAccount),
    );
    return { mgr, accounts };
  }, [owner, row.asset]);
  const selectedId = request?.subaccount_id || id;
  const account = selectedId
    ? value?.accounts.find((a) => a.subaccount_id === Number(selectedId))
    : value?.accounts[0];
  const { quote: q, future: f } = row;
  const legs = request?.legs.map((l) => l.instrument_name) || [q.callName, q.putName, f.name];
  const sizes = legs.map((name) => account?.positions.find((p) => p.instrument_name === name)?.amount);
  const closing =
    sizes.every(Boolean) && +sizes[0] === -Number(sizes[1]) && +sizes[1] === +sizes[2] && +sizes[0] !== 0;
  const conflict = !closing && sizes.some((n) => +n !== 0 && n != null);
  if (closingAccount && value && !closing && !request && !notice)
    return <p>The matching hedge is no longer open.</p>;
  const positive = request ? request.legs[0].direction === 'buy' : closing ? +sizes[0] < 0 : row.perp === 'short';
  const size = request?.legs[0].amount || (closing ? sizes[0].replace('-', '') : amount);
  async function run(action) {
    if (busy || (action === 'request' && closingAccount && !closing)) return;
    setBusy(true);
    setNotice('');
    try {
      const t = await trade();
      if (action === 'fund') await t.fund(row.asset, value.mgr);
      if (action === 'request') {
        active.current = new AbortController();
        const r = await t.requestQuote(
          owner,
          { ...row, perp: (closing ? +sizes[0] > 0 : positive) ? 'short' : 'long' },
          account.subaccount_id,
          size,
          closing,
          active.current.signal,
        );
        setRequest(r);
        setNotice('Request sent. Check for a maker quote to review the exact prices and fees.');
      }
      if (action === 'check' && (await t.executeQuote(request))) {
        setNotice('All three legs filled. Check your Derive positions.');
        setRequest(null);
        setAmount('');
        reload();
      }
      if (action === 'cancel') {
        await t.cancelQuote(request);
        setRequest(null);
        setNotice('Quote request cancelled.');
      }
    } catch (e) {
      setNotice(errorText(e));
      if (e.unknown) setUnknown(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="y-box y-ticket">
      <h2>{(request?.closing ?? closing) ? 'Close position' : 'Open position'}</h2>
      {account && (
        <>
          <label>
            Portfolio margin
            <select
              value={account.subaccount_id}
              disabled={busy || !!request}
              onChange={(e) => setId(e.target.value)}
            >
              {[...value.accounts]
                .sort((a, b) => Number(b.subaccount_value) - Number(a.subaccount_value))
                .map((a) => (
                  <option key={a.subaccount_id} value={a.subaccount_id}>
                    #{a.subaccount_id} · {usd(+a.subaccount_value)}
                  </option>
                ))}
            </select>
          </label>
        </>
      )}
      <label htmlFor="y-size">Size per leg</label>
      <div className="y-input">
        <input
          id="y-size"
          inputMode="decimal"
          placeholder="0.00"
          value={size}
          onChange={(e) => setAmount(e.target.value)}
          disabled={busy || !!request || closing}
        />
        {row.asset}
      </div>
      <Pair label="Estimated notional">{+size > 0 ? usd(+size * f.index) : '—'}</Pair>
      {legs.map((name, k) => (
        <Pair key={name} label={name}>
          {(k === 0) === positive ? 'Buy' : 'Sell'} {+size > 0 ? size : '—'}
        </Pair>
      ))}
      <p>
        Request one quote for all legs. Authentication and trade signatures are separate. No automatic close is
        active. Manage the perpetual before expiry.
      </p>
      {!owner ? (
        <button className="y-primary" disabled={!terminal} onClick={terminal?.connect}>
          Connect wallet
        </button>
      ) : error ? (
        <p>
          {error} <button onClick={reload}>Retry</button>
        </p>
      ) : !value ? (
        <p>Checking portfolio margin…</p>
      ) : request ? (
        <>
          <button className="y-primary" disabled={busy || unknown} onClick={() => run('check')}>
            Review best quote
          </button>
          <button className="btn" disabled={busy || unknown} onClick={() => run('cancel')}>
            Cancel request
          </button>
        </>
      ) : (
        <>
          {conflict ? (
            <p className="y-warn">
              This account already has overlapping positions. Use a separate portfolio margin account.
            </p>
          ) : !account ? (
            <p>Fund a Derive portfolio margin account to request a quote.</p>
          ) : !closing && (stale || !row.open) ? (
            <p className="y-warn">Entry unavailable until the feed is fresh and the entry condition is met.</p>
          ) : (
            <button
              className="y-primary"
              onClick={() => run('request')}
              disabled={busy || !(+size > 0) || (!!closingAccount && !closing)}
            >
              Request {closing ? 'closing ' : ''}quote
            </button>
          )}
          <div className="y-actions">
            <button className="btn" hidden={!!closingAccount} disabled={busy} onClick={() => run('fund')}>
              Fund Derive
            </button>
            <button disabled={busy} onClick={reload}>
              Refresh account
            </button>
          </div>
        </>
      )}
      {busy && <p role="status">Checking with Derive and your wallet…</p>}
      {notice && <p role="status">{notice}</p>}
      <a href="#positions">Your positions →</a>
    </section>
  );
}

export function MarketDetail({ feed, row, owner, terminal }) {
  const [period, setPeriod] = useState(90);
  const [amount, setAmount] = useState('10000');
  const sign = row.perp === 'short' ? 1 : -1;
  const estimate = (apr) =>
    Number.isFinite(apr) && +amount > 0
      ? usd((((apr - row.breakevenFundingApr) * sign * (row.expiry - Date.now())) / 31536000000) * Number(amount))
      : '—';
  return (
    <>
      <a href="#yield/explore">← Explore</a>
      <div className="y-title">
        <h1>
          {row.asset} · {date(row.expiry, true)}
        </h1>
        <Updated feed={feed} />
      </div>
      <p>
        {venue(row.venue)} · Options + perp · {days(row)} days
      </p>
      <Metrics
        items={[
          ['Historical APY', rate(Math.max(-1, row.apy)), row.leverage && 'At ' + +row.leverage.toFixed(1) + '×'],
          ['Stress APY', rate(row.apyStress)],
          ['Breakeven funding', rate(row.breakevenFundingApr)],
          ['Current funding', rate(row.funding?.currentApr)],
        ]}
      />
      <div className="y-detail">
        <div>
          <>
            <section className="y-box">
              <div className="y-title">
                <h2>Funding history</h2>
                <Tabs
                  label="Period"
                  value={period}
                  onChange={setPeriod}
                  items={[30, 90, 180, 365].map((n) => [n, n + 'd'])}
                />
              </div>
              <History feed={feed} row={row} period={period} />
              <p>
                The {row.perp} perpetual needs average funding {sign === 1 ? 'above' : 'below'}{' '}
                {rate(row.breakevenFundingApr)} to break even at the preview prices.
              </p>
              <Beat feed={feed} row={row} />
            </section>
            <section className="y-box">
              <h2>Funding scenarios</h2>
              <label htmlFor="y-notional">Illustrative notional · USD</label>
              <div className="y-input">
                <input
                  id="y-notional"
                  value={amount}
                  inputMode="decimal"
                  onChange={(e) => setAmount(e.target.value)}
                />
                USD
              </div>
              {[7, 30, 90].map((n) => (
                <Pair key={n} label={n + 'd average · ' + rate(row.funding?.trailing?.['d' + n])}>
                  {estimate(row.funding?.trailing?.['d' + n])}
                </Pair>
              ))}
              <p>
                Approximate spread to expiry on a constant notional at each funding rate. Actual fills, fees and
                margin can change the outcome.
              </p>
            </section>
            {row.quote && (
              <section className="y-box">
                <h2>Indicative legs</h2>
                <Pair label={row.quote.callName}>
                  {sign === 1 ? 'Buy ' : 'Sell '}
                  {usd(sign === 1 ? row.quote.callAsk : row.quote.callBid)}
                </Pair>
                <Pair label={row.quote.putName}>
                  {sign === 1 ? 'Sell ' : 'Buy '}
                  {usd(sign === 1 ? row.quote.putBid : row.quote.putAsk)}
                </Pair>
                <Pair label={row.future?.name}>
                  {row.perp} {usd(sign === 1 ? row.future?.bid : row.future?.ask)}
                </Pair>
              </section>
            )}
          </>
        </div>
        <div>
          <Suspense fallback={<p className="y-box">Loading live prices…</p>}>
            <OpenTicket slug={row.slug} />
          </Suspense>
          {row.venue === 'derive' && row.quote && row.future && (
            <details className="y-box">
              <summary>Trade one quote with your wallet</summary>
              <p>No trading key, price protection or auto-close. All three legs fill together or not at all.</p>
              <DeriveTicket key={owner + row.slug} {...{ row, owner, terminal, stale: feed.stale }} />
            </details>
          )}
        </div>
      </div>
    </>
  );
}
