import { useEffect, useState } from 'react';
import { initialParams, OpenPositionModal, useOpportunities, useStrategy } from '../../lockstep-host';
import { GateNotice } from '../../lockstep/components/GateNotice';
import { minDeposit, minLegs, venueMinimum } from '../../lockstep/lib/minimums';
import { profitAtFunding } from '../../lockstep/lib/perp';
import { Pair, Tabs, date, usd } from './Shared.jsx';

const pct = (n, d = 1) => n.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: d });
const STALE_MS = 5 * 60000;

// Lockstep's calculation sizes the position, picks the strike, side and leverage, and its panel opens it.
export function OpenTicket({ slug }) {
  const { data, error } = useOpportunities();
  const live = data?.opportunities.find((o) => o.slug === slug);
  // a refresh that misses the market must never tear down an order in progress
  const [kept, setKept] = useState(null);
  if (live && live !== kept) setKept(live);
  const market = live || kept;
  const [params, setParams] = useState(initialParams);
  const [text, setText] = useState(String(initialParams.capital));
  const [opening, setOpening] = useState(false);
  const set = (key, value) => setParams((p) => ({ ...p, [key]: value }));
  const calc = useStrategy(market || undefined, params, data?.fundingDaily);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  const legs = calc && minLegs(calc, market.underlying);
  const legKey = legs && [legs.long, legs.short, legs.perp].join();
  const [minimum, setMinimum] = useState(null);
  useEffect(() => {
    if (!legs) return;
    let current = true;
    setMinimum(null);
    venueMinimum(calc.basisVenue, legs)
      .then((m) => current && setMinimum(m))
      .catch(() => {}); // the panel checks again before any wallet step
    return () => {
      current = false;
    };
  }, [legKey]);

  if (!market || calc?.kind !== 'optionsPerp')
    return (
      <section className="y-box y-ticket">
        <h2>Open position</h2>
        <p role="status">
          {error
            ? 'Live prices are unavailable. Retrying…'
            : data
              ? 'This market cannot open right now.'
              : 'Loading live prices…'}
        </p>
      </section>
    );

  const { r } = calc;
  const amount = Number(text);
  const valid = amount > 0 && amount === params.capital;
  const least = minimum && r.units < minimum.units ? minDeposit(minimum.units, r.units, params.capital) : null;
  const stale = !live || now - data.updatedAt > STALE_MS;
  const paused = calc.gate?.open === false;
  const weaker = r.paysFunding ? calc.funding.window.p75 : calc.funding.window.p25;
  return (
    <section className="y-box y-ticket">
      <h2>Open position</h2>
      <label htmlFor="y-deposit">Deposit</label>
      <div className="y-input">
        <input
          id="y-deposit"
          inputMode="numeric"
          value={text}
          onChange={(e) => {
            const next = e.target.value.replace(/[^\d]/g, '').slice(0, 9);
            setText(next);
            if (+next > 0) set('capital', +next);
          }}
        />
        USDC
      </div>
      <small>Side</small>
      <Tabs
        label="Direction"
        value={params.direction}
        onChange={(v) => set('direction', v)}
        items={[
          ['auto', 'Best side'],
          ['buyFwd', 'Short perp'],
          ['sellFwd', 'Long perp'],
        ]}
      />
      <small>Leverage</small>
      <Tabs
        label="Leverage"
        value={String(params.leverage)}
        onChange={(v) => set('leverage', v === 'auto' ? v : +v)}
        items={[
          ['auto', 'Auto'],
          ['2', '2×'],
          ['5', '5×'],
          ['10', '10×'],
        ]}
      />
      <Pair label="Estimated APY">{pct(r.apy)}</Pair>
      <Pair label={'Profit by ' + date(market.chain.expiry * 1000)}>{usd(r.profit, 0)}</Pair>
      <Pair label={'If funding averages ' + pct(weaker)}>{usd(profitAtFunding(r, weaker), 0)}</Pair>
      <Pair label={'If funding averages ' + pct(calc.stressApr)}>
        {usd(profitAtFunding(r, calc.stressApr), 0)}
      </Pair>
      <Pair label="Breakeven funding">{pct(r.breakevenFundingApr)}</Pair>
      <Pair label="Size per leg">
        {r.units.toLocaleString('en-US', { maximumFractionDigits: 4 })} {market.underlying} ·{' '}
        {r.leverage.toFixed(1)}×
      </Pair>
      <Pair label={calc.option.callName.slice(0, -2)}>
        {calc.direction === 'buyFwd' ? 'Buy call, sell put' : 'Sell call, buy put'}
      </Pair>
      <Pair label={calc.perp.name}>{calc.direction === 'buyFwd' ? 'Short' : 'Long'}</Pair>
      {r.warnings.map((w) => (
        <p className="y-warn" key={w}>
          {w}
        </p>
      ))}
      {paused && (
        <div className="ls">
          <GateNotice gate={calc.gate} pays={r.paysFunding} />
        </div>
      )}
      {stale && <p className="y-warn">Waiting for fresh prices before new positions.</p>}
      {least && valid && (
        <p className="y-warn">
          {minimum.why}. Deposit at least {usd(least, 0)}.
        </p>
      )}
      <button
        type="button"
        className="y-primary"
        disabled={!valid || !!least || stale || paused || !r.ok}
        onClick={() => setOpening(true)}
      >
        Open position
      </button>
      <p>
        Orders fill in slices, never below a protected price. Positions open in your own venue account. Estimates
        use past funding and can be wrong.
      </p>
      {opening && (
        <OpenPositionModal opp={market} calc={calc} p={params} set={set} onClose={() => setOpening(false)} />
      )}
    </section>
  );
}
