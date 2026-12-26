import { useEffect, useState } from 'react';
import { bookOf, marketNow, median } from '../../terminal/yieldStats.js';
import { Chart, Metrics, Updated, usd, date, venue } from './Shared.jsx';

const DAY = 86400000;
const pct = (n, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: d }) : '—';
const share = (n) => (n > 0 && n < 0.005 ? '<1%' : pct(n));
const short = (n) =>
  n >= 1e6
    ? '$' + (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + 'M'
    : n >= 1e4
      ? '$' + (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k'
      : usd(n, 0);
const size = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 3 });
const vaultName = (v) => v.name + ' vault';

const SYMBOLS = { SP500: 'SPX', US500: 'SPX', US100: 'NDX', XYZ100: 'NDX', XAUT: 'XAU', GOLD: 'XAU', CL: 'WTI' };
const symbol = (asset) => SYMBOLS[asset] || asset;
// Hyperliquid lists stocks, indices and commodities under a venue prefix
const ICONS = { SPX: 'xyz:SP500', NDX: 'xyz:XYZ100', XAU: 'xyz:GOLD', WTI: 'xyz:CL' };
for (const s of ['NVDA', 'GOOGL', 'TSLA', 'AAPL', 'SNDK']) ICONS[s] = 'xyz:' + s;
const COLORS = {
  BTC: '#f7931a',
  ETH: '#8b7ff8',
  SOL: '#14c8a0',
  HYPE: '#50d2c1',
  XAU: '#d4a72c',
  NVDA: '#76b900',
  SPX: '#ff7a85',
  NDX: '#4f9df0',
  WTI: '#a97f60',
  ANT: '#d9805a',
  GOOGL: '#4285f4',
  TSLA: '#e5484d',
};
const PALETTE = ['#8eddbb', '#f7931a', '#8b7ff8', '#4f9df0', '#ff7a85', '#d4a72c', '#76b900', '#e9abc6'];
const HOLDER = { 'lagoon-usdc': '#8eddbb', orchard: '#e9abc6', t3tris: '#92c4ee', 'self-derive': '#f4d194' };

function Token({ asset }) {
  const [failed, setFailed] = useState(false);
  const s = symbol(asset);
  return (
    <span className="y-token" aria-hidden="true">
      {failed ? (
        s[0]
      ) : (
        <img
          src={'https://app.hyperliquid.xyz/coins/' + encodeURIComponent(ICONS[s] || s) + '.svg'}
          alt=""
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

function Hero({ book, volume, hasStats }) {
  const color = (h, i) => HOLDER[h.key] || PALETTE[i % PALETTE.length];
  return (
    <section className="y-box y-intro y-under">
      <div>
        <small>Under management</small>
        <strong>{usd(book.total, 0)}</strong>
        <p>
          {hasStats
            ? 'Vault value now, plus the deposits behind open self-custody positions.'
            : 'Vault value now. Self-custody totals are unavailable.'}
        </p>
        <dl>
          {[
            ['Open notional', short(book.notional)],
            ['Open positions', book.rows.length],
            ['Volume on Derive', volume ? short(volume.total) : '—'],
            ['Avg. days to expiry', book.daysLeft == null ? '—' : Math.round(book.daysLeft)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <div className="y-share" aria-hidden="true">
          {book.holders.map((h, i) => (
            <i key={h.key} style={{ flexGrow: h.value, background: color(h, i) }} />
          ))}
        </div>
        <ul className="y-legend">
          {book.holders.map((h, i) => (
            <li key={h.key}>
              <i style={{ background: color(h, i) }} />
              {h.vault ? (
                <a href={'#yield/vaults/' + h.vault.slug}>{vaultName(h.vault)}</a>
              ) : (
                <span>Self-custody{h.venue ? ' on ' + venue(h.venue) : ''}</span>
              )}
              <b>{usd(h.value, 0)}</b>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Donut({ title, note, slices, unit, children }) {
  const [active, setActive] = useState(null);
  const radius = 84,
    length = 2 * Math.PI * radius;
  // slivers stay visible, the rest shrink to make room
  const raw = slices.map((s) => Math.max(s.share, 0.015));
  const scale = length / raw.reduce((a, b) => a + b, 0);
  const on = slices.find((s) => s.key === active);
  let start = 0;
  return (
    <section className="y-box">
      <h2>{title}</h2>
      <p>{note}</p>
      <div className="y-donut" onPointerLeave={() => setActive(null)}>
        <div>
          <svg viewBox="0 0 200 200" aria-hidden="true">
            {slices.map((s, i) => {
              const arc = raw[i] * scale,
                offset = start;
              start += arc;
              return (
                <circle
                  key={s.key}
                  cx="100"
                  cy="100"
                  r={radius}
                  stroke={s.color}
                  strokeWidth={s.key === active ? 32 : 24}
                  strokeDasharray={Math.max(0.5, arc - (slices.length > 1 ? 2 : 0)) + ' ' + length}
                  strokeDashoffset={-offset}
                  opacity={active != null && s.key !== active ? 0.35 : 1}
                  onPointerEnter={() => setActive(s.key)}
                />
              );
            })}
          </svg>
          <div>
            <b>{short(on ? on.notional : slices.reduce((n, s) => n + s.notional, 0))}</b>
            <small>{on ? on.label + ', ' + share(on.share) : slices.length + ' ' + unit}</small>
          </div>
        </div>
        <ul className="y-legend">
          {slices.map((s) => (
            <li
              key={s.key}
              style={{ opacity: active != null && s.key !== active ? 0.45 : 1 }}
              onPointerEnter={() => setActive(s.key)}
            >
              <i style={{ background: s.color }} />
              {s.icon && <Token asset={s.icon} />}
              <span>
                {s.label} {s.note && <small>{s.note}</small>}
              </span>
              <b>{short(s.notional)}</b>
              <small>{share(s.share)}</small>
            </li>
          ))}
        </ul>
      </div>
      <p>{children}</p>
    </section>
  );
}

function Split({ book }) {
  const sides = book.long + book.short;
  return (
    <div className="y-columns">
      <Donut
        title="By asset"
        note="Open notional, vaults and self-custody together."
        unit={book.assets.length === 1 ? 'asset' : 'assets'}
        slices={book.assets.map((s, i) => ({
          ...s,
          label: symbol(s.key),
          icon: s.key,
          color: COLORS[symbol(s.key)] || PALETTE[i % PALETTE.length],
        }))}
      >
        {sides > 0 &&
          pct(book.long / sides) +
            ' long forward against a short perp, ' +
            pct(book.short / sides) +
            ' short forward against a long perp.'}
      </Donut>
      <Donut
        title="By expiry"
        note="When the forwards settle."
        unit={book.expiries.length === 1 ? 'expiry' : 'expiries'}
        slices={book.expiries.map((s, i) => {
          const left = Math.ceil((s.key - Date.now()) / DAY);
          return {
            ...s,
            label: date(s.key),
            note: left > 0 ? left + 'd' : 'settling',
            color: PALETTE[i % PALETTE.length],
          };
        })}
      >
        {book.venues.map((v) => venue(v.key) + ' ' + share(v.share)).join(' · ')}
      </Donut>
    </div>
  );
}

const COLUMNS = [
  ['Asset', (r) => symbol(r.asset)],
  ['Held by', (r) => (r.vault ? vaultName(r.vault) : 'Self-custody')],
  ['Side', (r) => r.side || ''],
  ['Expiry', (r) => r.expiry],
  ['Size', (r) => r.units],
  ['Notional', (r) => r.notional],
  ['Opened', (r) => r.opened || 0],
  ['Auto-close', (r) => +r.auto],
];
function Positions({ book }) {
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState({ column: 3, desc: false });
  const value = COLUMNS[sort.column][1];
  const rows = [...book.rows].sort((a, b) => {
    const x = value(a),
      y = value(b);
    const order = typeof x === 'number' ? x - y : x.localeCompare(y);
    return (sort.desc ? -order : order) || b.notional - a.notional;
  });
  return (
    <section className="y-box">
      <h2>Open positions</h2>
      <p>
        Each is an options forward against the opposite perp. Self-custody positions show no wallet or account.
      </p>
      <div className="y-table" tabIndex={0} role="region" aria-label="Open positions">
        <table>
          <thead>
            <tr>
              {COLUMNS.map(([label], i) => (
                <th key={label} aria-sort={i !== sort.column ? undefined : sort.desc ? 'descending' : 'ascending'}>
                  <button
                    type="button"
                    // numbers start with the biggest, names and expiries from the top
                    onClick={() => setSort({ column: i, desc: i === sort.column ? !sort.desc : i > 3 })}
                  >
                    {label}
                    <span aria-hidden="true">{i === sort.column ? (sort.desc ? ' ↓' : ' ↑') : ''}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(all ? rows : rows.slice(0, 12)).map((r, i) => (
              <tr key={i}>
                <td>
                  <Token key={r.asset} asset={r.asset} />
                  {symbol(r.asset)}
                </td>
                <td>
                  {r.vault ? (
                    <a href={'#yield/vaults/' + r.vault.slug}>{vaultName(r.vault)}</a>
                  ) : (
                    'Self-custody · ' + venue(r.venue)
                  )}
                </td>
                <td>
                  {r.side === 'long' ? 'Long fwd, short perp' : r.side === 'short' ? 'Short fwd, long perp' : '—'}
                </td>
                <td>{date(r.expiry)}</td>
                <td>{size(r.units)}</td>
                <td>{short(r.notional)}</td>
                <td>{r.opened ? date(r.opened) : '—'}</td>
                <td>{r.auto ? 'On' : 'Alerts'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 12 && (
        <button type="button" className="btn" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : 'Show all ' + rows.length}
        </button>
      )}
      {book.unlisted > 0 && (
        <p>
          {book.unlisted} more self-custody positions are open without a recorded size. They are not in this table
          or the notional.
        </p>
      )}
    </section>
  );
}

const out = { target: '_blank', rel: 'noopener noreferrer' };
const deriveUrl = (method, query) =>
  'https://api.derive.xyz/v3/public/' + method + '?' + new URLSearchParams(query);

function Volume({ volume }) {
  return (
    <section className="y-box">
      <h2>Volume through Lockstep</h2>
      {!volume ? (
        <p>Derive volume is unavailable.</p>
      ) : (
        <>
          <p>
            Derive&apos;s own count of trades sent with Lockstep&apos;s code
            {volume.periods[0] ? ', since ' + date(volume.periods[0].start) : ''}.
          </p>
          <dl>
            {[
              ['All volume', short(volume.total)],
              ['Last 28 days', short(volume.last28)],
              [
                'Options / perps',
                volume.total ? pct(volume.options / volume.total) + ' / ' + pct(volume.perps / volume.total) : '—',
              ],
              ['Trading accounts', volume.traders + '+'],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <ul className="y-bars">
            {volume.assets.slice(0, 8).map((a) => (
              <li key={a.asset}>
                <Token asset={a.asset} />
                <span>{symbol(a.asset)}</span>
                <div>
                  <i style={{ width: (100 * a.volume) / volume.assets[0].volume + '%' }} />
                </div>
                <b>{short(a.volume)}</b>
              </li>
            ))}
          </ul>
          <p>See it on Derive, which answers 28 days at a time:</p>
          <div className="y-links">
            {volume.periods.map((p) => (
              <a
                key={p.start}
                {...out}
                href={deriveUrl('get_referral_performance', {
                  referral_code: 'lockstep',
                  start_ms: p.start,
                  end_ms: p.end,
                })}
              >
                {date(p.start)} – {date(p.end)} ↗
              </a>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Verify({ vaults }) {
  return (
    <section className="y-box">
      <h2>Check it yourself</h2>
      <p>Vault money sits in Safes on-chain. Anyone can look up the positions on their Derive accounts.</p>
      {!vaults?.length && <p>Vault data is unavailable.</p>}
      {vaults?.map((v) => {
        const chain = v.chain.toLowerCase();
        const safe = v.contracts?.find(
          (c) => c.label.startsWith('Vault Safe') && (c.chain || 'ethereum') === chain,
        );
        return (
          <div className="y-check" key={v.slug}>
            <div>
              <a href={'#yield/vaults/' + v.slug}>{vaultName(v)}</a>
              <small>
                {usd(v.nav, 0)} · share price {usd(v.price, 4)}
              </small>
            </div>
            <div className="y-links">
              {safe && (
                <a
                  {...out}
                  href={
                    (chain === 'arbitrum' ? 'https://arbiscan.io' : 'https://etherscan.io') +
                    '/address/' +
                    safe.address
                  }
                >
                  Safe on {v.chain} ↗
                </a>
              )}
              {v.margin?.map((m) => (
                <a key={m.account} {...out} href={deriveUrl('margin_watch', { subaccount_id: m.account })}>
                  Derive account {m.account} ↗
                </a>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Market({ markets, stats }) {
  const now = marketNow(markets?.rows);
  const top = now.open[0];
  const history = (stats?.apyHistory || []).flatMap(({ t, apy }) => {
    const values = Object.values(apy);
    return values.length
      ? [{ t, best: Math.max(...values), median: median(values.filter((x) => x > 0)) ?? 0 }]
      : [];
  });
  return (
    <>
      <div className="y-title">
        <h2>The market now</h2>
        <Updated feed={markets} />
      </div>
      <p>The best market for each asset and venue, and whether recent funding covers its cost.</p>
      {!markets ? (
        <p role="status">Market data is unavailable.</p>
      ) : (
        <>
          <Metrics
            items={[
              [
                'Best APY open now',
                top ? pct(top.apy, 1) : '—',
                top ? symbol(top.asset) + ' ' + date(top.expiry) + ' on ' + venue(top.venue) : 'No open markets',
              ],
              ['Median APY', pct(now.median, 1), 'Open markets above zero'],
              ['Markets open', now.open.length + ' of ' + now.all.length, 'One per asset and venue'],
              ['Funding covers cost', now.covered + ' of ' + now.open.length, '7-day average vs breakeven'],
            ]}
          />
          {history.length >= 7 && (
            <div className="y-columns">
              <section className="y-box">
                <Chart points={history} field="best" format={(n) => pct(n, 1)} title="Best APY, daily" />
              </section>
              <section className="y-box">
                <Chart points={history} field="median" format={(n) => pct(n, 1)} title="Median APY, daily" />
              </section>
            </div>
          )}
          <div className="y-tiles">
            {now.assets.slice(0, 6).map((r) => (
              <a className="y-box" href={'#yield/explore/' + r.slug} key={r.slug}>
                <span>
                  <Token asset={r.asset} />
                  {symbol(r.asset)}
                </span>
                <strong className={r.apy < 0 ? 'lv-over' : ''}>{pct(r.apy, 1)}</strong>
                <small>
                  {date(r.expiry)} on {venue(r.venue)}
                </small>
              </a>
            ))}
          </div>
          <p className="y-muted">
            APYs are annualized estimates from past funding. Short-dated markets can show very high figures.
          </p>
        </>
      )}
    </>
  );
}

export function Stats({ feed, feedLoading, refresh }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      try {
        const res = await fetch('/api/yield/stats', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        });
        if (!res.ok) throw Error();
        const body = await res.json();
        if (!controller.signal.aborted) setData(body);
      } catch {
        if (!controller.signal.aborted) setData(null);
      }
      if (controller.signal.aborted) return;
      setLoading(false);
      timer = setTimeout(load, 60000);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);

  const { stats, volume } = data || {};
  const vaults = feed?.vaults;
  const book = bookOf(stats, vaults?.rows);
  const waiting = loading || (feedLoading && !feed);
  return (
    <>
      <div className="y-title">
        <h1>Lockstep in numbers</h1>
        <Updated feed={stats || vaults} />
      </div>
      <p>What Lockstep runs right now, read from its vaults, its position keeper and Derive.</p>
      {waiting ? (
        <p className="y-box" role="status">
          Loading stats…
        </p>
      ) : (
        <>
          {(!vaults || vaults.partial || !stats) && (
            <p role="status" className="y-warn">
              {!vaults || vaults.partial ? 'Some vaults are missing from these totals. ' : ''}
              {!stats ? 'Self-custody positions are missing from these totals.' : ''}
            </p>
          )}
          {(vaults || stats) && <Hero book={book} volume={volume} hasStats={!!stats} />}
          {book.rows.length > 0 && (
            <>
              <Split book={book} />
              <Positions book={book} />
            </>
          )}
          <div className="y-columns">
            <Volume volume={volume} />
            <Verify vaults={vaults?.rows} />
          </div>
          <Market markets={feed?.markets} stats={stats} />
          {stats?.positions.total > 0 && (
            <p className="y-box">
              Self-custody through Lockstep{stats.since ? ' since ' + date(stats.since) : ''}:{' '}
              {stats.positions.total} positions and {usd(stats.deposits.total, 0)} deposited.{' '}
              {stats.positions.open} are open now with {usd(stats.deposits.open, 0)}.
            </p>
          )}
        </>
      )}
    </>
  );
}
