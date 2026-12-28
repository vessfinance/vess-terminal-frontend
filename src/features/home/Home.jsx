import { Reveal } from '../../components/motion.jsx';
import { useState, useSyncExternalStore } from 'react';
import { accountStore, doneStore, holdingsStore } from '../../terminal/stores.js';
import { dayOf, dollars, money, shortDate } from '../../terminal/format.js';
import { explorerLink } from '../../terminal/activity.js';
import { protocolLogo } from '../../terminal/logos.js';
import Coin from '../../components/Coin.jsx';
import { Bone, Go, Result } from '../../components/ui.jsx';
import { sample } from './sample.js';

const useStore = (s) => useSyncExternalStore(s.subscribe, s.get);
const PLACES = {
  Yield: ['#yield', 'Earn funding, price moves cancel out'],
  Credit: ['#credit', 'Lend, borrow or multiply'],
  Perps: ['#perps', 'Go long or short'],
  Options: ['#options', 'Up, down or get paid upfront'],
};
const signed = (n) =>
  (n < 0 ? '−' : '+') +
  '$' +
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const line = (values, width, y, x = (i) => i / (values.length - 1)) =>
  'M' + values.map((v, i) => (x(i) * width).toFixed(1) + ' ' + y(v).toFixed(1)).join('L');

// Cents matter while there is little.
const sum = (n) => (n && Math.abs(n) < 100 ? money(Math.abs(n)) : dollars(n));
function Profit({ value }) {
  return (
    <span className={value == null ? '' : value < 0 ? 'caution' : 'gain'}>
      {value == null ? '—' : signed(value)}
    </span>
  );
}
function Spark({ values, plain }) {
  if (!values || values.length < 2) return <span />;
  const low = Math.min(...values),
    range = Math.max(...values) - low;
  return (
    <span>
      <svg className={'spark' + (plain ? ' plain' : '')} viewBox="0 0 104 30" aria-hidden="true">
        <path d={line(values, 104, (v) => (range ? 27 - ((v - low) / range) * 24 : 15))} />
      </svg>
    </span>
  );
}

const HEIGHT = 220;
// dates: when each value was noted. Days without a visit have none, so the line passes over them.
function Chart({ values, dates }) {
  const [at, setAt] = useState(null);
  const low = Math.min(...values),
    high = Math.max(...values),
    pad = (high - low) * 0.1 || Math.max(1, high * 0.01),
    bottom = low - pad,
    top = high + pad * 1.6,
    y = (v) => ((top - v) / (top - bottom)) * HEIGHT;
  const raw = (top - bottom) / 4.2,
    power = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= raw) || raw;
  const ticks = [];
  for (let v = Math.ceil(bottom / step) * step; v < top - step * 0.1; v += step) ticks.push(v);
  const last = values.length - 1,
    x = (i) => (dates[i] - dates[0]) / (dates[last] - dates[0]),
    day = (i) => shortDate(dates[i]),
    place = at == null ? '' : x(at) < 0.12 ? 'first' : x(at) > 0.88 ? 'last' : '';
  return (
    <div className="worth">
      <div
        className="plot"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect(),
            here = (e.clientX - box.left) / box.width;
          setAt(dates.reduce((a, _, i) => (Math.abs(x(i) - here) < Math.abs(x(a) - here) ? i : a), 0));
        }}
        onPointerLeave={() => setAt(null)}
      >
        {ticks.map((v) => (
          <div className="rule" key={v} style={{ top: (y(v) / HEIGHT) * 100 + '%' }}>
            <span>{step < 1 ? money(v) : dollars(v)}</span>
          </div>
        ))}
        <svg
          viewBox={'0 0 776 ' + HEIGHT}
          preserveAspectRatio="none"
          role="img"
          aria-label="Net worth over the past month"
        >
          <path d={line(values, 776, y, x)} />
        </svg>
        {at != null && (
          <div className="cursor" style={{ left: x(at) * 100 + '%' }}>
            <span className={place}>
              {day(at)}, {dollars(values[at])}
            </span>
          </div>
        )}
      </div>
      <div className="dates">
        <span>{day(0)}</span>
        <span>{Date.now() - dates[last] < 864e5 ? 'Today' : day(last)}</span>
      </div>
    </div>
  );
}

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function Again({ busy, at, onClick }) {
  return (
    <button
      type="button"
      className="again"
      aria-label="Refresh"
      title="Refresh"
      aria-busy={busy}
      disabled={busy}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.6 8a5.6 5.6 0 1 1-1.7-4M13.6 1.6v3.2h-3.2" />
      </svg>
      {busy ? 'Updating' : at && 'Updated ' + clock(at)}
    </button>
  );
}

function Foot({ owner, info, terminal }) {
  if (!owner)
    return (
      <div className="foot">
        <p>Connect your wallet to see your portfolio performance across categories.</p>
        <Go id="homeConnect" disabled={!terminal} onClick={() => terminal.connect()}>
          Connect wallet
        </Go>
      </div>
    );
  if (info?.vaultClaim)
    return (
      <div className="foot">
        <p>
          {money(info.vaultClaim.claim)} from {info.vaultClaim.name} is ready to claim.
        </p>
        <a className="go" href={'#yield/vaults/' + info.vaultClaim.slug}>
          Claim {money(info.vaultClaim.claim)}
        </a>
      </div>
    );
  if (info?.rewards)
    return (
      <div className="foot" id="hRewards">
        <p>
          {info.rewards.usd == null
            ? 'Rewards in ' + info.rewards.symbols.join(', ') + ' are'
            : money(info.rewards.usd) + ' of rewards is'}{' '}
          ready to claim.
        </p>
        <a
          className="go"
          target="_blank"
          rel="noopener noreferrer"
          href={'https://app.merkl.xyz/users/' + encodeURIComponent(owner)}
        >
          Claim on Merkl
        </a>
      </div>
    );
  return null;
}

function Group({ group: g, open, toggle, owner, ideas, review }) {
  const [small, setSmall] = useState(false);
  const [href, hint] = PLACES[g.key] || [];
  if (!g.items.length && href)
    return (
      <a className="holding" href={href}>
        <span>
          <b>{g.key}</b>
          <small>{hint}</small>
        </span>
        <span>$0</span>
        <span />
        <span>—</span>
        <span />
      </a>
    );
  const hidden = g.items.filter((x) => x.small).length;
  return (
    <div className="held" data-group={g.key}>
      <button type="button" className="holding" aria-expanded={open} onClick={toggle}>
        <span>
          <b>{g.key}</b>
          <small>{g.summary || 'Nothing here yet'}</small>
        </span>
        <span>{sum(g.value)}</span>
        <Spark values={g.trend} plain={g.key === 'Wallet'} />
        <Profit value={g.profit} />
        <svg viewBox="0 0 14 9" aria-hidden="true">
          <path d="M1 1.5l6 6 6-6" />
        </svg>
      </button>
      <Reveal open={open}>
        <div className="inside">
          {g.items
            .filter((x) => small || !x.small)
            .map((x, i) => (
              <div className="holding" key={i} title={x.address}>
                <span className="with-icon">
                  {x.icon && <Coin symbol={x.icon} src={x.logo} />}
                  <span>
                    {x.name}
                    {[x.detail].flat().map((line) => (
                      <small key={line}>{line}</small>
                    ))}
                  </span>
                </span>
                <span>
                  {x.value === undefined
                    ? ''
                    : x.value === null
                      ? 'No price'
                      : (x.value < 0 ? '−' : '') + sum(x.value)}
                </span>
                <span />
                <Profit value={x.profit} />
                <span />
              </div>
            ))}
          {g.key === 'Credit' &&
            ideas?.slice(0, 2).map((idea) => (
              <div className="offer" key={idea.target.market + idea.loan}>
                <p>
                  {idea.target.protocol} {idea.loan ? 'charges' : 'pays'} {(idea.target.apy * 100).toFixed(2)}% on{' '}
                  {idea.target.chain}. Moving {idea.loan ? 'saves' : 'earns'} about {money(idea.saving)}{' '}
                  {idea.loan ? '' : 'more '}a year.
                </p>
                <button type="button" className="text" onClick={() => review(idea)}>
                  See it
                </button>
              </div>
            ))}
          {hidden > 0 && (
            <button type="button" className="text" onClick={() => setSmall(!small)}>
              {small ? 'Hide' : 'Show'} {hidden} small {hidden === 1 ? 'balance' : 'balances'}
            </button>
          )}
          {href && (
            <a className="text" href={href}>
              {owner ? 'Manage in ' : 'Open '}
              {g.key}
            </a>
          )}
        </div>
      </Reveal>
    </div>
  );
}

export default function Home({ view, terminal }) {
  const owner = useStore(accountStore),
    info = useStore(holdingsStore),
    done = useStore(doneStore);
  const [open, setOpen] = useState(null);
  if (view !== 'home') return null;
  const loading = !!owner && (!info || info.loading || info.owner !== owner),
    shown = owner ? info : sample;
  return (
    <div id="homeView" aria-busy={loading}>
      <div className="pair">
        <div>
          <span className="caption">
            Net worth
            {owner && !loading && (
              <Again busy={!!info.refreshing} at={info.at} onClick={() => terminal.home.refresh()} />
            )}
          </span>
          <div className="figure" id="hNet">
            <strong>{loading ? <Bone /> : sum(shown.net)}</strong>
          </div>
          <div className="under">
            <span>
              {loading
                ? 'Reading your balances'
                : shown.change == null
                  ? 'Your history starts today'
                  : signed(shown.change) + (owner ? ' since ' + shortDate(shown.since) : ' in the past month')}
            </span>
          </div>
        </div>
        <div>
          <span className="caption">Profit</span>
          <div className={!loading && shown.profit == null ? 'dim' : ''}>
            <Result loading={loading} bad={!loading && shown.profit < 0}>
              {loading ? '' : shown.profit == null ? '$0' : signed(shown.profit)}
            </Result>
          </div>
          <div className="under">
            <span>
              {loading ? (
                <Bone w="7em" />
              ) : (
                shown.profitNote || (shown.profit == null ? 'No open trades' : 'On open trades')
              )}
            </span>
          </div>
        </div>
      </div>
      {loading && info?.days > 1 && (
        <div className="worth" aria-hidden="true">
          <div className="plot">
            <Bone kind="curve" />
          </div>
          <div className="dates">
            <Bone w="3em" />
            <Bone w="3em" />
          </div>
        </div>
      )}
      {!loading && shown.history.length > 1 && <Chart values={shown.history} dates={shown.dates} />}
      {!loading && <Foot owner={owner} info={info} terminal={terminal} />}
      {!loading &&
        info?.notes?.map((note) => (
          <p className="why notice" key={note}>
            {note}{' '}
            <button type="button" className="text" onClick={() => terminal.home.refresh()}>
              Refresh
            </button>
          </p>
        ))}
      <section className="part" id="holdings">
        <div className="part-head">
          <h2>Where your money is</h2>
        </div>
        <div className="holding head" aria-hidden="true">
          <span />
          <span>Value</span>
          <span>Past month</span>
          <span>Profit</span>
          <span />
        </div>
        {loading
          ? // What each place is called is known. Only the money is not.
            [...Object.entries(PLACES), ['Wallet', [, 'Everything not in use']]].map(([name, [, hint]], i) => (
              <div className="holding" key={name}>
                <span>
                  <b>{name}</b>
                  <small>{hint}</small>
                </span>
                <span>
                  <Bone w={['4em', '3.4em', '4em', '3em', '4.4em'][i]} />
                </span>
                <span>
                  <Bone w="100%" />
                </span>
                <span>
                  <Bone w="3.4em" />
                </span>
                <span />
              </div>
            ))
          : shown.groups.map((g) => (
              <Group
                key={g.key}
                group={g}
                owner={owner}
                open={open === g.key}
                toggle={() => setOpen(open === g.key ? null : g.key)}
                ideas={info?.ideas}
                review={terminal?.home.review}
              />
            ))}
      </section>
      {owner && done.length > 0 && <Activity rows={done} />}
    </div>
  );
}

const DAY = 86400000;
// Bridges and exchanges a route went through come with their own logo.
const TOOL_LOGO = /^https:\/\/raw\.githubusercontent\.com\/lifinance\//;
function when(at) {
  const date = new Date(at),
    days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  if (days < 1) return clock(at);
  return days === 1 ? 'Yesterday' : dayOf(at);
}
// Which protocols this wallet used through Vess, and what it did there. A line opens its transaction, if it has one.
function Activity({ rows }) {
  const [all, setAll] = useState(false);
  return (
    <section className="part" id="activity">
      <div className="part-head">
        <h2>Recent activity</h2>
      </div>
      {(all ? rows : rows.slice(0, 5)).map((x) => {
        const link = explorerLink(x),
          Row = link ? 'a' : 'div';
        return (
          <Row
            className="did"
            key={x.at + x.what}
            {...(link && {
              href: link,
              target: '_blank',
              rel: 'noopener noreferrer',
              title: 'Open the transaction',
            })}
          >
            <Coin symbol={x.who} src={protocolLogo(x.who) ?? (TOOL_LOGO.test(x.logo) ? x.logo : null)} />
            <span>
              <b>{x.who}</b>
              <small>{x.what}</small>
            </span>
            <time dateTime={new Date(x.at).toISOString()}>{when(x.at)}</time>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              {link && <path d="M3 9l6-6M4 3h5v5" />}
            </svg>
          </Row>
        );
      })}
      {rows.length > 5 && (
        <button type="button" className="text" onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show all ' + rows.length}
        </button>
      )}
    </section>
  );
}
