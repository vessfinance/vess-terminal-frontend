import { quantity } from '../terminal/format.js';
import { useState, useSyncExternalStore } from 'react';
import { accountStore, holdingsStore, activityStore } from '../terminal/stores.js';

const useStore = (store) => useSyncExternalStore(store.subscribe, store.get);
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const labels = { w: '', x: '', s: 'Supplied · ', d: 'Borrowed · ' };
const head = 'panel-h tw:flex tw:items-center tw:justify-between tw:gap-3 tw:px-5 tw:py-4';
const shimmer = <span className="pf-shimmer" aria-hidden="true" />;
export function Summary() {
  const owner = useStore(accountStore),
    info = useStore(holdingsStore);
  const parts = [
    ['w', 'Wallet', info?.wallet ?? 0],
    ['x', 'Exchanges', info?.exchange ?? 0],
    ['s', 'Supplied', info?.supplied ?? 0],
    ['d', 'Borrowed', info?.borrowed ?? 0],
  ];
  const total = parts.reduce((a, p) => a + Math.abs(p[2]), 0) || 1;
  return (
    <section className="panel pf-summary" aria-label="Portfolio summary">
      <div className="pf pf-welcome" id="hWelcome" hidden={!!owner}>
        <div>
          <span className="eyebrow">Your portfolio</span>
          <strong>See your DeFi positions in one place</strong>
          <p>
            Connect to see tokens, loans and exchange balances together. Compare your rates with similar credit
            markets.
          </p>
        </div>
        <button className="btn" data-action="connect">
          Connect wallet
        </button>
      </div>
      <div className="pf" id="hPortfolio" hidden={!owner} aria-busy={!!owner && !info}>
        <div className="tw:text-muted tw:text-[13px]">
          Net worth · {!info ? 'updating' : info.notes.length ? 'partial' : 'estimated'}
        </div>
        <div className="pf-net num">{info ? usd.format(info.net) : shimmer}</div>
        <div className="pf-split">
          {parts.map(([k, label, value]) => (
            <span key={k} className={k}>
              {label}
              <b>{info ? usd.format(value) : shimmer}</b>
            </span>
          ))}
        </div>
        <div className="stack" aria-hidden="true">
          {!info
            ? shimmer
            : parts.map(([k, , value]) => (
                <i key={k} className={k} style={{ width: (Math.abs(value) / total) * 100 + '%' }} />
              ))}
        </div>
      </div>
      <p className="hnote" id="hNote" hidden={!info?.notes.length}>
        {info?.notes.join(' ')}
      </p>
    </section>
  );
}
function Balance({ token: t }) {
  const amount = t.exact
    ? quantity(t.exact)
    : t.amt == null
      ? '—'
      : Math.abs(t.amt) >= 1e12 || (t.amt && Math.abs(t.amt) < 1e-8)
        ? t.amt.toExponential(4)
        : t.amt.toLocaleString('en-US', { maximumSignificantDigits: 10 });
  const value =
    t.usd == null
      ? 'Unpriced'
      : t.usd && Math.abs(t.usd) < 0.01
        ? (t.usd < 0 ? '−' : '') + '<$0.01'
        : usd.format(t.usd);
  const contract =
    t.address && !/^0x0{40}$/i.test(t.address) && t.usd == null
      ? ' · ' + t.address.slice(0, 6) + '…' + t.address.slice(-4)
      : '';
  return (
    <li className={'pf-line ' + t.kind}>
      <span className="pf-asset" title={t.address || t.symbol}>
        <span className="coin" data-symbol={t.symbol.slice(0, 2).toUpperCase()} aria-hidden="true">
          {t.icon && (
            <img
              key={t.icon}
              src={t.icon}
              width="34"
              height="34"
              loading="lazy"
              referrerPolicy="no-referrer"
              alt=""
              onError={(e) => {
                e.currentTarget.hidden = true;
              }}
            />
          )}
        </span>
        <bdi>{t.symbol}</bdi>
        <small>{labels[t.kind] + t.source + contract}</small>
      </span>
      <span className="num pf-qty">{amount}</span>
      <span className={'num pf-value' + (t.usd < 0 ? ' neg' : '')}>{value}</span>
    </li>
  );
}
export function BalancePanel() {
  const owner = useStore(accountStore);
  return <Balances owner={owner} key={owner} />;
}
function Balances({ owner }) {
  const info = useStore(holdingsStore);
  const [search, setSearch] = useState('');
  const [hideSmall, setHideSmall] = useState(false);
  const [choice, setChoice] = useState('wallet');
  const exchanges = info?.want === 'exchanges',
    scope = exchanges ? 'all' : choice;
  const query = search.trim().toLowerCase();
  const rows = info?.balances ?? [];
  const matches = rows.filter(
    (t) =>
      (scope === 'all' || t.kind === 'w') &&
      (!query || [t.symbol, t.source, t.address].some((s) => s?.toLowerCase().includes(query))),
  );
  const shown = hideSmall
    ? matches.filter((t) => t.kind === 'd' || t.usd == null || t.usd < 0 || t.usd >= 1)
    : matches;
  const subtotal = shown.reduce((sum, t) => sum + (t.usd ?? 0), 0);
  const empty = !owner
    ? 'Connect a wallet to view your tokens.'
    : !info
      ? 'Checking token balances…'
      : matches.length && !shown.length
        ? 'All matching balances are under $1. Turn off the filter to see them.'
        : query
          ? 'No matches. Try another symbol or network.'
          : scope === 'wallet' && rows.length
            ? 'No wallet tokens found. Select All holdings to see your other balances.'
            : info.issues
              ? 'No balances returned. Some sources were unavailable. Refresh to retry.'
              : 'No balances found for this selection.';
  const reset = () => {
    document.getElementById('hBalances').scrollTop = 0;
  };
  return (
    <section className="panel" id="hBreakdown" aria-labelledby="hBreakdownTitle">
      <div className={head}>
        <h2 id="hBreakdownTitle">Token breakdown</h2>
        <div className="tabs" id="hBalanceTabs" aria-label="Balances" hidden={exchanges}>
          {['wallet', 'all'].map((k) => (
            <button
              type="button"
              key={k}
              data-scope={k}
              aria-pressed={scope === k}
              className={scope === k ? 'on' : ''}
              onClick={() => {
                setChoice(k);
                reset();
              }}
            >
              {k === 'wallet' ? 'Wallet' : 'All holdings'}
            </button>
          ))}
        </div>
      </div>
      <div className="pf-tools">
        <input
          id="hSearch"
          type="search"
          placeholder="Search token or network"
          aria-label="Search tokens, networks or addresses"
          autoComplete="off"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            reset();
          }}
        />
        <label className="pf-hide-small">
          <input
            id="hHideSmall"
            type="checkbox"
            checked={hideSmall}
            onChange={(e) => {
              setHideSmall(e.target.checked);
              reset();
            }}
          />
          Hide under $1
        </label>
        <span id="hTokTotal" className="num">
          {shown.length
            ? shown.length + (shown.length === 1 ? ' balance' : ' balances') + ' · ' + usd.format(subtotal)
            : ''}
        </span>
      </div>
      <div className="pf-line pf-labels">
        <span>Token / Network</span>
        <span>Balance</span>
        <span>Value (USD)</span>
      </div>
      <ul id="hBalances" aria-label="Token balances">
        {owner &&
          !info &&
          [0, 1, 2].map((i) => (
            <li className="pf-line" aria-hidden="true" key={i}>
              <span className="pf-asset">
                {shimmer}
                {shimmer}
              </span>
              <span className="pf-qty">{shimmer}</span>
              <span className="pf-value">{shimmer}</span>
            </li>
          ))}
        {shown.map((t, i) => (
          <Balance token={t} key={[t.source, t.address, t.symbol, i].join('-')} />
        ))}
      </ul>
      <p id="hBalanceState" className="muted" role="status" hidden={!!shown.length}>
        {empty}
      </p>
    </section>
  );
}
export function Exchanges() {
  const info = useStore(holdingsStore);
  return (
    <aside id="hExchangePanel" className="panel" hidden={!info?.showExchanges}>
      <div className={head}>
        <h2>Exchanges</h2>
        <span className="muted" id="hExchangeTotal">
          {usd.format(info?.exchange || 0)}
        </span>
      </div>
      <ul className="toks" id="hExchanges">
        {info?.venues.length ? (
          info.venues.map((t, i) => (
            <li key={i}>
              <span>
                <b>{t.name}</b>
                <small>{t.detail}</small>
              </span>
              <span className="num">{t.usd == null ? 'Unpriced' : usd.format(t.usd)}</span>
            </li>
          ))
        ) : (
          <li className="muted">{info?.loading ? 'Reading accounts…' : 'No exchange balances found.'}</li>
        )}
      </ul>
    </aside>
  );
}
export function Activity() {
  const log = useStore(activityStore);
  return (
    <section className="panel" id="activity" hidden={!log.length}>
      <div className={head}>
        <h2>Activity</h2>
        <span className="muted">Confirmed wallet transactions this session</span>
      </div>
      <ol id="log">
        {log.map(({ time, label, hash }, i) => (
          <li key={i}>
            <time>{time}</time>
            <span>
              {label}
              {hash ? ' · ' + hash : ''}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
