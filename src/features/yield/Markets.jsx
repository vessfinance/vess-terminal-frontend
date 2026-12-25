import { useState } from 'react';
import { Amount, amountText, Examples, Facts, Head, Line, Result, Section } from '../../components/ui.jsx';
import { dollars, money, shortDate } from '../../terminal/format.js';
import Routes from '../credit/Routes.jsx';
import { assetKind, assetName, percent, usd, useRead, venue } from './common.js';
import TradingKey from '../../components/TradingKey.jsx';
import { HedgeOrder, tradeModule } from './HedgeOrder.jsx';

const COLUMNS = ['Market', 'Venue', 'Ends', 'If funding turns', 'APY'];
const KINDS = ['All', 'Crypto', 'Stocks', 'Loan hedges'];
const tradable = (r) => !r.strategy && r.venue === 'derive' && !!r.quote && !!r.future;
const kindOf = (r) => (r.strategy ? 'Loan hedges' : assetKind(r.asset) === 'crypto' ? 'Crypto' : 'Stocks');
const nameOf = (r) => (r.strategy ? r.collateralSymbol + ' loan' : assetName(r.asset));
const sideOf = (r) =>
  r.strategy === 'fixed'
    ? 'Hedged with options'
    : r.strategy
      ? 'Hedged with a perp'
      : r.perp === 'short'
        ? 'Long forward, short perp'
        : 'Short forward, long perp';

function why(r, picked, best) {
  if (picked && r !== best) {
    if (!tradable(r)) return 'Vess can show this one but cannot trade it yet.';
    if (!r.open) return 'It is closed for new positions right now.';
    if (r.apyStress < 0) return 'High APY, but it loses money if funding turns bad.';
    return 'You picked this market.';
  }
  return r.apyStress > 0
    ? 'The highest APY that still pays if funding turns bad.'
    : 'The highest APY. Every market loses money if funding turns bad right now.';
}

function details(r) {
  if (r.strategy)
    return {
      label: 'How this hedge works',
      content: (
        <>
          <p>
            You borrow {r.loanSymbol} against {r.collateralSymbol} at a fixed rate and{' '}
            {r.strategy === 'fixed'
              ? 'fix the price of the collateral with options'
              : 'short the same amount as a perp. Funding from the perp pays for the loan'}
            . The loan and the hedge can be liquidated separately.
          </p>
          <Facts
            items={[
              ['Loan rate', percent(r.borrowApr, 2)],
              ['Room', amountText(r.capacity, 0) + ' ' + r.loanSymbol],
              r.strategy === 'fixed'
                ? ['Fixed rate', percent(r.fixedApr, 2)]
                : ['Breaks even if funding is', 'above ' + percent(r.breakevenFundingApr, 2)],
              ['Loan is liquidated if it moves', percent(r.liqMove)],
            ]}
          />
        </>
      ),
    };
  if (!r.quote || !r.future) return null;
  const up = r.perp === 'short';
  const strike = amountText(r.quote.strike, 2);
  return {
    label: 'The three trades inside',
    content: (
      <>
        <p>
          Three trades open together, at one price. The first two fix a price for {shortDate(r.expiry)}, the third
          takes the other side today. You keep the funding between them. The APY in the table is the market feed’s
          own figure, so it will not match the dollars above.
        </p>
        <Facts
          items={[
            [(up ? 'Buy' : 'Sell') + ' call at ' + strike, usd(up ? r.quote.callAsk : r.quote.callBid)],
            [(up ? 'Sell' : 'Buy') + ' put at ' + strike, usd(up ? r.quote.putBid : r.quote.putAsk)],
            [(up ? 'Short' : 'Long') + ' perp', usd(up ? r.future.bid : r.future.ask)],
            ['Funding now', percent(r.funding?.currentApr, 2)],
            ['Breaks even if funding is', (up ? 'above ' : 'below ') + percent(r.breakevenFundingApr, 2)],
            ['30-day average', percent(r.funding?.trailing?.d30, 2)],
          ]}
        />
      </>
    ),
  };
}

export default function Markets({ feed, owner, terminal, loading, refresh, slug }) {
  const [amount, setValue] = useState(10000);
  const [kind, setKind] = useState('All');
  const [place, setPlace] = useState('');
  const all = [...(feed?.rows || []), ...(feed?.hedges || [])].sort((a, b) => b.apy - a.apy);
  const live = all.filter((r) => tradable(r) && r.open);
  const best = live.find((r) => r.apyStress > 0) || live[0] || all[0];
  const picked = all.find((r) => r.slug === slug);
  const r = picked || best;
  const row = (m) => ({
    rowKey: m.slug,
    icon: m.strategy ? m.collateralSymbol : m.asset,
    name: nameOf(m),
    detail: tradable(m) ? sideOf(m) : 'View only in Vess',
    phone: venue(m.venue) + ', ends ' + shortDate(m.expiry),
    cells: [venue(m.venue), shortDate(m.expiry), percent(m.apyStress), percent(m.apy)],
    onClick: () => (location.hash = '#yield/explore/' + m.slug),
    'aria-label': 'Select ' + nameOf(m) + ' on ' + venue(m.venue) + ', ends ' + shortDate(m.expiry),
  });
  const others = all.filter(
    (m) => m !== r && (kind === 'All' || kindOf(m) === kind) && (!place || m.venue === place),
  );
  const average = r?.funding?.trailing?.d30;
  const earn =
    r && !r.strategy && Number.isFinite(average) && Number.isFinite(r.breakevenFundingApr)
      ? (amount * (average - r.breakevenFundingApr) * (r.perp === 'short' ? 1 : -1) * (r.expiry - Date.now())) /
        31536e6
      : null;
  return (
    <>
      <div className="pair">
        <div>
          <span className="caption">Position size</span>
          <Amount
            id="hedgeAmt"
            label="Position size in US dollars"
            initial="10000"
            onInput={(e) => setValue(+e.target.value)}
            unit={<span className="unit-text">USD</span>}
          />
          <div className="under">
            <span>Examples</span>
            <Examples id="hedgeAmt" values={[1000, 10000, 50000]} />
          </div>
        </div>
        {earn == null ? (
          <div>
            <span className="caption">APY</span>
            <Result bad={r?.apy < 0}>{percent(r?.apy)}</Result>
            <div className="under">
              <span>{r ? percent(r.apyStress) + ' if funding turns bad' : ' '}</span>
            </div>
          </div>
        ) : (
          <div>
            <span className="caption">{earn < 0 ? 'You can lose' : 'You can make'}</span>
            <Result bad={earn < 0} unit={<span className="unit-text">by {shortDate(r.expiry)}</span>}>
              {dollars(earn)}
            </Result>
            <div className="under">
              <span>If funding stays at {percent(average, 2)}, its 30-day average</span>
            </div>
          </div>
        )}
      </div>
      {!r ? (
        <Section
          title="Markets"
          action={
            !loading && (
              <button type="button" className="text" onClick={refresh}>
                Try again
              </button>
            )
          }
        >
          <p className="why" role="status">
            {loading
              ? 'Loading markets.'
              : feed
                ? 'No market is open right now.'
                : 'Market data is unavailable right now.'}
          </p>
        </Section>
      ) : (
        <>
          <Routes
            id="hedgeRoute"
            title={picked && picked !== best ? 'Your pick' : 'Best market'}
            compare="Compare markets"
            columns={COLUMNS}
            why={
              slug && !picked && !loading
                ? 'That market is no longer listed, so we picked one for you.'
                : why(r, picked, best)
            }
            best={{ ...row(r), onClick: undefined, 'aria-label': undefined }}
            details={details(r)}
            alternative={
              picked && picked !== best
                ? {
                    text: 'Prefer our suggestion?',
                    label: 'Back to best market',
                    go: () => (location.hash = '#yield/explore'),
                  }
                : null
            }
            groups={[{ title: 'Other markets', rows: others.map(row) }]}
            empty="No other market matches these filters."
            tools={
              <>
                <div className="choices filters">
                  {KINDS.map((k) => (
                    <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                      {k}
                    </button>
                  ))}
                </div>
                <select
                  className="chooser"
                  aria-label="Venue"
                  value={place}
                  onChange={(e) => setPlace(e.target.value)}
                >
                  <option value="">All venues</option>
                  {[...new Set(all.map((m) => m.venue))].map((v) => (
                    <option key={v} value={v}>
                      {venue(v)}
                    </option>
                  ))}
                </select>
              </>
            }
          />
          {tradable(r) ? (
            <HedgeOrder key={owner + r.slug} {...{ row: r, owner, terminal, usd: amount, stale: feed.stale }} />
          ) : (
            <div className="foot">
              <p>
                {r.strategy
                  ? 'Vess cannot open this loan and its hedge together yet.'
                  : 'Open it on ' + venue(r.venue) + ' directly.'}
              </p>
              <button type="button" className="go" disabled>
                View only
              </button>
            </div>
          )}
        </>
      )}
      <Hedges key={owner} owner={owner} terminal={terminal} />
    </>
  );
}

// A call and a put on one strike with the opposite perpetual, all the same size, count as one position.
function combosOf(account) {
  return account.positions.flatMap((call) => {
    const match = /^([A-Z0-9]+)-(\d{8})-([0-9.]+)-C$/.exec(call.instrument_name);
    if (!match || !Number(call.amount)) return [];
    const find = (name) => account.positions.find((p) => p.instrument_name === name);
    const put = find(call.instrument_name.slice(0, -1) + 'P');
    const perp = find(match[1] + '-PERP');
    if (!put || !perp || Number(put.amount) !== -Number(call.amount) || Number(perp.amount) !== Number(put.amount))
      return [];
    const [, asset, day] = match;
    return [{ account, asset, call, put, perp, ends: Date.parse(day.replace(/(....)(..)(..)/, '$1-$2-$3')) }];
  });
}

function Hedges({ owner, terminal }) {
  const { value, error, reload } = useRead(
    async () => (owner ? (await tradeModule()).accounts(owner) : null),
    [owner],
  );
  const margin = (value || []).filter((a) => a.margin_type?.startsWith('PM'));
  const combos = margin.flatMap(combosOf);
  return (
    <Section
      title="Your positions"
      action={
        value?.length > 0 && (
          <button type="button" className="text" onClick={async () => (await tradeModule()).withdraw()}>
            Withdraw margin
          </button>
        )
      }
    >
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : error && !value ? (
        <div className="offer">
          <p>Your Derive account could not be read.</p>
          <button type="button" className="text" onClick={reload}>
            Try again
          </button>
        </div>
      ) : !value ? (
        <p className="why">Checking your Derive account.</p>
      ) : !combos.length ? (
        <p className="why">You have no open markets yet.</p>
      ) : (
        <>
          <Head columns={['Market', 'Venue', 'Ends', 'Size', 'Profit']} />
          {combos.map((c) => (
            <Combo key={c.account.subaccount_id + c.call.instrument_name} c={c} owner={owner} reload={reload} />
          ))}
        </>
      )}
      <TradingKey venue="derive" terminal={terminal} />
    </Section>
  );
}

function Combo({ c, owner, reload }) {
  const [market, setMarket] = useState(null);
  const [error, setError] = useState('');
  const profit = [c.call, c.put, c.perp].reduce((n, p) => n + +p.unrealized_pnl, 0);
  const size = Math.abs(+c.call.amount);
  async function open() {
    if (market) return setMarket(null);
    setError('');
    try {
      setMarket(await (await tradeModule()).holdingMarket(c));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <div>
      <Line
        icon={c.asset}
        name={assetName(c.asset)}
        detail={+c.call.amount > 0 ? 'Long forward, short perp' : 'Short forward, long perp'}
        phone={'Derive, ends ' + shortDate(c.ends)}
        cells={[
          'Derive',
          shortDate(c.ends),
          amountText(size) + ' ' + c.asset,
          <span key="p" className={profit < 0 ? 'caution' : 'gain'}>
            {(profit < 0 ? '−' : '+') + money(Math.abs(profit))}
          </span>,
        ]}
        note={
          <button type="button" className="text" aria-expanded={!!market} onClick={open}>
            {market ? 'Keep it open' : 'Close position'}
          </button>
        }
      />
      {error && (
        <p className="caution" role="alert">
          {error}
        </p>
      )}
      {market ? (
        <div className="manage">
          <HedgeOrder row={market} owner={owner} closing={c.account.subaccount_id} onDone={reload} />
        </div>
      ) : (
        <p className="why">This does not close by itself. Close it before {shortDate(c.ends)}.</p>
      )}
    </div>
  );
}
