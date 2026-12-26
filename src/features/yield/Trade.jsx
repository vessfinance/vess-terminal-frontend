import { useEffect, useState } from 'react';
import { Bone, Facts, Fold, Go } from '../../components/ui.jsx';
import { Reveal } from '../../components/motion.jsx';
import { dollars, shortDate } from '../../terminal/format.js';
import { initialParams, useOpportunities, useStrategy } from '../../lockstep-host';
import { ExecutePanel } from '../../lockstep/components/ExecutePanel';
import { ParadexExecutePanel } from '../../lockstep/components/VenueExecutePanel';
import { beatShare } from '../../lockstep/lib/funding';
import { minDeposit, minLegs, venueMinimum } from '../../lockstep/lib/minimums';
import { profitAtFunding } from '../../lockstep/lib/perp';
import { assetName, percent, usd } from './common.js';
import { HedgeOrder } from './HedgeOrder.jsx';

const STALE_MS = 5 * 60000;
const REOPEN = 0.25;

// Daily funding, with the level this market has to beat.
function Funding({ points, level }) {
  const list = (points || []).filter((p) => Number.isFinite(p.apr)).slice(-180);
  if (list.length < 2) return null;
  // One wild day must not flatten the rest.
  const sorted = list.map((p) => p.apr).sort((a, b) => a - b),
    at = (q) => sorted[Math.round((sorted.length - 1) * q)];
  const low = Math.min(at(0.02), level, 0),
    high = Math.max(at(0.98), level, 0),
    pad = (high - low) * 0.1 || 0.01;
  const y = (v) => (150 * (high + pad - Math.max(low, Math.min(high, v)))) / (high - low + 2 * pad);
  const x = (i) => ((840 * i) / (list.length - 1)).toFixed(1);
  return (
    <>
      <div className="price">
        <svg viewBox="0 0 840 150" preserveAspectRatio="none" role="img" aria-label="Funding each day">
          <path className="base" d={'M0 ' + y(level) + 'H840'} />
          <path d={'M' + list.map((p, i) => x(i) + ' ' + y(p.apr).toFixed(1)).join('L')} />
        </svg>
        <span style={{ top: y(level) }}>Breaks even at {percent(level)}</span>
      </div>
      <div className="dates">
        <span>{shortDate(list[0].t)}</span>
        <span>Funding a year, last day {percent(list.at(-1).apr)}</span>
      </div>
    </>
  );
}

// Lockstep's calculation picks the strike, the side and the leverage. Its order panel, under the button, opens all three
// trades. Nothing here trades by itself.
export default function Trade({ row, history, stale: delayed, owner, terminal, amount, onFigures, onBusy }) {
  const { data, error } = useOpportunities();
  const live = data?.opportunities.find((o) => o.slug === row.slug);
  // A refresh that misses the market must never tear down an order in progress.
  const [kept, setKept] = useState(null);
  if (live && live !== kept) setKept(live);
  const market = live || kept;
  const [end, setEnd] = useState('close');
  const [more, setMore] = useState(false);
  const [panel, setPanel] = useState('');
  const [busy, setBusy] = useState(false);
  const params = {
    ...initialParams,
    capital: amount > 0 ? amount : initialParams.capital,
    autoClose: end !== 'self',
    rollMinApy: end === 'reopen' ? REOPEN : null,
  };
  const calc = useStrategy(market || undefined, useSame(params), data?.fundingDaily);
  const ready = calc?.kind === 'optionsPerp' && calc.r.options && calc.option;
  const r = ready ? calc.r : null;

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (r && amount > 0)
      onFigures({ slug: row.slug, amount, profit: r.profit, apy: r.apy, funding: calc.fundingApr });
  }, [r?.profit, r?.apy, amount, row.slug]);
  useEffect(() => {
    onBusy(busy);
    return () => busy && onBusy(false);
  }, [busy]);

  // The smallest order the venue takes, checked before any wallet step.
  const legs = ready ? minLegs(calc, market.underlying) : null;
  const legKey = legs && [legs.long, legs.short, legs.perp].join();
  const [minimum, setMinimum] = useState(null);
  useEffect(() => {
    if (!legs) return;
    let current = true;
    setMinimum(null);
    venueMinimum(calc.basisVenue, legs)
      .then((m) => current && setMinimum(m))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [legKey]);

  const ends = shortDate(row.expiry);
  const least =
    r && minimum && r.units < minimum.units ? minDeposit(minimum.units, r.units, params.capital) : null;
  const stale = delayed || (!!market && (!live || now - data.updatedAt > STALE_MS));
  const paused = ready && calc.gate?.open === false;
  const derive = row.venue === 'derive';

  // Everything but the figures is known before the live prices are.
  const waiting = !ready && !error && !data;
  let note,
    off = true;
  if (!ready)
    note = error
      ? 'Live prices are unavailable. Trying again.'
      : waiting
        ? ''
        : 'This market cannot open right now.';
  else if (paused || !row.open)
    note = 'Funding this week does not cover the cost, so it is closed for new positions. Pick another market.';
  else if (stale) note = 'Prices are delayed. Trading opens again when they update.';
  else if (!(amount > 0)) note = 'Enter how much you want to deposit.';
  else if (least) note = minimum.why + '. Deposit at least ' + dollars(least) + '.';
  else if (!r.ok) note = r.warnings[0] || 'This size does not work here. Try another amount.';
  else {
    off = false;
    note =
      end === 'self'
        ? 'Close the perp yourself on ' + ends + ', or it stays open on its own.'
        : 'Lockstep’s order engine keeps a key that can trade this position but cannot withdraw.';
  }

  const beat = ready
    ? beatShare(history || [], (row.expiry - now) / 86400000, r.breakevenFundingApr, !r.paysFunding)
    : null;
  const up = calc?.direction === 'buyFwd';
  const Panel = derive ? ExecutePanel : ParadexExecutePanel;
  return (
    <>
      {waiting && (
        <span className="text after">
          <Bone w="15em" />
        </span>
      )}
      {ready && (
        <>
          <button type="button" className="text after" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Hide details' : 'What you open and how it earns'}
          </button>
          <Fold open={more}>
            <div className="detail">
              <p>
                Three trades open together. Two options fix a price for {ends}, and the perp takes the other side
                today, so price moves cancel out. What is left is funding, the fee traders pay each other every
                hour.
                {beat &&
                  ` It covered the cost in ${Math.round(beat.share * 100)}% of past ${beat.termDays}-day stretches.`}
              </p>
              <Funding points={history} level={r.breakevenFundingApr} />
              <Facts
                items={[
                  [
                    (up ? 'Buy' : 'Sell') + ' call at ' + calc.option.strike.toLocaleString('en-US'),
                    usd(r.options.callPrice),
                  ],
                  [
                    (up ? 'Sell' : 'Buy') + ' put at ' + calc.option.strike.toLocaleString('en-US'),
                    usd(r.options.putPrice),
                  ],
                  [(up ? 'Short' : 'Long') + ' perp', usd(calc.perp.mark)],
                  [
                    'Size of each trade',
                    r.units.toLocaleString('en-US', { maximumFractionDigits: 4 }) +
                      ' ' +
                      assetName(market.underlying),
                  ],
                  ['Leverage', r.leverage.toFixed(1) + '×'],
                  ['Funding, past 30 days', percent(row.funding?.trailing?.d30)],
                  [
                    'If funding averages ' + percent(calc.stressApr),
                    (profitAtFunding(r, calc.stressApr) < 0 ? '−' : '') +
                      dollars(profitAtFunding(r, calc.stressApr)),
                  ],
                  ['Trading costs', usd(r.tradingCosts)],
                ]}
              />
            </div>
          </Fold>
        </>
      )}
      {(ready || waiting) && (
        <div className="term">
          <span className="caption">On {ends}</span>
          <div className="terms" role="group" aria-label={'On ' + ends}>
            {[
              ['close', 'Close it for me', 'Back to USDC'],
              ['reopen', 'Close and reopen', 'When APY is above ' + REOPEN * 100 + '%'],
              ['self', 'I close it myself', 'You get an alert'],
            ].map(([key, title, small]) => (
              <button
                type="button"
                key={key}
                aria-pressed={end === key}
                disabled={busy || waiting}
                onClick={() => setEnd(key)}
              >
                {title}
                <small>{small}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="foot">
        <div className="say">
          <p role="status">
            {waiting ? (
              <>
                <Bone w="88%" />
                <span className="sr-only">Loading live prices.</span>
              </>
            ) : (
              note
            )}
          </p>
          {derive && owner && row.open && !delayed && row.quote && row.future && (
            <button
              type="button"
              className="text"
              disabled={busy}
              onClick={() => setPanel(panel === 'wallet' ? '' : 'wallet')}
            >
              {panel === 'wallet' ? 'Use the order engine' : 'Sign one quote with your wallet instead'}
            </button>
          )}
        </div>
        {!owner ? (
          <Go id="hedgeGo" disabled={!terminal} onClick={terminal?.connect}>
            Connect wallet
          </Go>
        ) : (
          <Go id="hedgeGo" disabled={(off && !panel) || busy} onClick={() => setPanel(panel ? '' : 'open')}>
            {panel ? 'Not now' : 'Open position'}
          </Go>
        )}
      </div>
      <Reveal open={!!ready && !!owner && panel === 'open'}>
        {ready && (
          <div className="ls order">
            <Panel
              opp={market}
              calc={calc}
              p={params}
              onBusy={setBusy}
              blocked={paused || stale}
              onBack={() => setPanel('')}
            />
          </div>
        )}
      </Reveal>
      <Reveal open={!!owner && panel === 'wallet'}>
        <div className="manage">
          <HedgeOrder
            {...{ row, owner, terminal, stale: delayed }}
            usd={r ? r.units * calc.spot : amount * (row.leverage || 1)}
          />
        </div>
      </Reveal>
    </>
  );
}

// The same settings keep the same object, so the calculation only runs again when one of them changes.
function useSame(value) {
  const [held, setHeld] = useState(value);
  const same = Object.keys(value).every((k) => value[k] === held[k]);
  if (!same) setHeld(value);
  return same ? held : value;
}
