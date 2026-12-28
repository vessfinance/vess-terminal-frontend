import { useEffect, useState, useSyncExternalStore } from 'react';
import { candles, impliedPast, rankOf, realized, worthOf } from '../../terminal/optionChart.js';
import { shortDate } from '../../terminal/format.js';
import { amount, cents, day, price } from './common.js';
import { themeStore } from '../../terminal/theme.js';
import { Bone } from '../../components/ui.jsx';
import Plot from './Plot.jsx';
import PriceChart, { INDICATORS } from './PriceChart.jsx';

const Words = ({ label, items, value, onPick }) => (
  <div className="words" role="group" aria-label={label}>
    {items.map(([key, text]) => (
      <button type="button" key={key} aria-pressed={key === value} onClick={() => onPick(key)}>
        {text}
      </button>
    ))}
  </div>
);
const percent = (v) => Math.round(v * 100) + '%';
const TABS = [
  ['price', 'Price'],
  ['vol', 'Volatility'],
  ['payoff', 'Payoff'],
  ['oi', 'Open interest'],
];
const SPAN = [
  ['1h', '1h'],
  ['4h', '4h'],
  ['1d', '1D'],
];

// Everything about one option in one place. `trade` is { call, bought, k, exp, size, paid, iv, held }.
// what: the example on the graph, see PriceChart.
export default function Chart({ s, trade, spot, swing, lines, what, step }) {
  const theme = useSyncExternalStore(themeStore.subscribe, themeStore.get);
  const [tab, setTab] = useState('price');
  const left = (trade.exp * 1000 - Date.now()) / 864e5;
  const [picked, setSpan] = useState(null);
  const span = picked || (left < 12 ? '1h' : left < 75 ? '4h' : '1d');
  const [on, setOn] = useState({ Volume: true });
  const [open, setOpen] = useState(false);
  return (
    <section className="graphs" aria-label="Chart">
      <div className="graphs-top">
        <Words label="Chart" items={TABS} value={tab} onPick={setTab} />
        {tab === 'price' && (
          <div className="graphs-tools">
            <Words label="Candle size" items={SPAN} value={span} onPick={setSpan} />
            <div className="drop" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
              <button type="button" className="t-tool" aria-expanded={open} onClick={() => setOpen(!open)}>
                Indicators
              </button>
              {open && (
                <div className="pop" role="group" aria-label="Indicators">
                  {INDICATORS.map((name) => (
                    <label className="t-check" key={name}>
                      <input
                        type="checkbox"
                        checked={!!on[name]}
                        onChange={(e) => setOn({ ...on, [name]: e.target.checked })}
                      />
                      {name}
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {tab === 'price' && (
        <PriceChart
          key={theme}
          {...{ asset: s.under, spot, exp: trade.exp, swing, lines, step, span, on }}
          {...what}
        />
      )}
      {tab === 'vol' && <Volatility key={s.under} s={s} trade={trade} spot={spot} />}
      {tab === 'payoff' && (
        <Payoff trade={trade} spot={spot} swing={swing} asset={s.under} target={what?.target} />
      )}
      {tab === 'oi' && <Interest s={s} trade={trade} spot={spot} />}
    </section>
  );
}

function Volatility({ s, trade, spot }) {
  const [view, setView] = useState('time');
  const [past, setPast] = useState(null);
  useEffect(() => {
    let dead = false;
    Promise.allSettled([impliedPast(s.under), candles(s.under, '1d')]).then(([iv, bars]) => {
      if (!dead) setPast({ iv: iv.value || [], moved: realized(bars.value || []) });
    });
    return () => (dead = true);
  }, [s.under]);
  const { smile = [], term = [] } = s;
  const from = Date.now() - 180 * 864e5,
    recent = (list) => list.filter((p) => p[0] >= from);
  const iv = recent(past?.iv || []),
    moved = recent(past?.moved || []);
  const now = trade.iv || term[0]?.[1],
    pace = moved.at(-1)?.[1],
    rank = rankOf(past?.iv || []);
  const say = [
    now &&
      pace &&
      `This option is priced for ${percent(now)} a year. ${s.under} moved at ${percent(pace)} over the past month.`,
    rank != null && `Volatility was lower on ${percent(rank)} of days in the past year.`,
  ].filter(Boolean);
  const views = [
    ['time', 'Over time', moved.length > 1 || iv.length > 1],
    ['strike', 'By strike', smile.length > 2],
    ['date', 'By date', term.length > 2],
  ];
  const has = views.find(([k]) => k === view)[2];
  return (
    <>
      <div className="graphs-say">
        <p>{say.join(' ') || ' '}</p>
        <Words label="Volatility" items={views} value={view} onPick={setView} />
      </div>
      {!has && !past ? (
        <div className="plot-none">
          <Bone kind="curve" />
          <span className="sr-only" role="status">
            Loading volatility.
          </span>
        </div>
      ) : !has ? (
        <p className="plot-none" role="status">
          Not enough prices to draw this yet.
        </p>
      ) : view === 'time' ? (
        <Plot
          label={s.under + ' implied volatility and how much the price really moved, past 180 days'}
          lines={[
            ...(iv.length > 1 ? [{ name: 'Options price in', tone: 'main', points: iv }] : []),
            { name: 'The price moved', tone: iv.length > 1 ? 'soft' : 'main', points: moved },
          ].filter((l) => l.points.length > 1)}
          x={(t) => shortDate(t)}
          y={(v, exact) => (exact ? (v * 100).toFixed(1) + '%' : percent(v))}
        />
      ) : view === 'strike' ? (
        <Plot
          label={'Implied volatility by strike for ' + day(trade.exp)}
          lines={[{ name: 'Implied volatility', tone: 'main', points: smile }]}
          marks={[
            { x: spot, name: 'Now ' + price(spot) },
            { x: trade.k, name: 'Strike ' + price(trade.k) },
          ]}
          x={(v) => price(v)}
          y={(v, exact) => (exact ? (v * 100).toFixed(1) + '%' : percent(v))}
        />
      ) : (
        <Plot
          label="Implied volatility by date"
          lines={[{ name: 'Implied volatility', tone: 'main', points: term }]}
          marks={[{ x: trade.exp * 1000, name: day(trade.exp) }]}
          x={(t) => shortDate(t)}
          y={(v, exact) => (exact ? (v * 100).toFixed(1) + '%' : percent(v))}
        />
      )}
    </>
  );
}

// `held`: the coins of a covered call count too.
function Payoff({ trade, spot, swing, asset, target }) {
  const { call, bought, k, size, paid, iv, held, exp } = trade;
  const n = size > 0 ? size : 1,
    cash = size > 0 ? paid : trade.each,
    years = Math.max(0, exp - Date.now() / 1000) / (365 * 86400);
  const profit = (value, x) => (bought ? value * n - cash : cash - value * n) + (held ? (x - spot) * n : 0);
  const wide = Math.max(2.2 * swing, Math.abs(Math.log(k / spot)) * 1.5, 0.08),
    low = spot * Math.exp(-wide),
    high = spot * Math.exp(wide);
  const xs = [...Array.from({ length: 81 }, (_, i) => low + ((high - low) * i) / 80), k].sort((a, b) => a - b);
  const end = xs.map((x) => [x, profit(worthOf(call, x, k, 0, 0), x)]);
  const today = iv > 0 && xs.map((x) => [x, profit(worthOf(call, x, k, iv, years), x)]);
  return (
    <>
      <div className="graphs-say">
        <p>
          {size > 0
            ? `Profit for ${amount(size)} ${asset}, at each price.`
            : `Profit for one ${asset} option, at each price.`}
        </p>
      </div>
      <Plot
        label="Profit at each price"
        lines={[
          { name: 'On ' + day(exp), tone: 'main', points: end },
          ...(today ? [{ name: 'Today', tone: 'soft', points: today }] : []),
        ]}
        marks={[
          { x: spot, name: 'Now ' + price(spot) },
          { x: k, name: 'Strike ' + price(k) },
          ...(target > 0 ? [{ x: target, name: 'Example ' + price(target) }] : []),
        ]}
        zero
        area
        x={(v) => price(v)}
        y={(v, exact) => (exact ? (v > 0 ? '+' : '') + cents(v) : price(v, Math.abs(v) < 10 ? 1 : 0))}
      />
    </>
  );
}

function Interest({ s, trade, spot }) {
  const rows = s.interest || [];
  if (!rows.length)
    return (
      <p className="plot-none" role="status">
        No open contracts for {day(trade.exp)} on Derive.
      </p>
    );
  const sum = (t) => rows.reduce((a, r) => a + r[t], 0),
    most = (t) => rows.reduce((a, r) => (r[t] > a[t] ? r : a));
  const near = rows.filter((r) => Math.abs(Math.log(r.k / spot)) < 0.8);
  return (
    <>
      <div className="graphs-say">
        <p>
          {[
            sum('C') > 0 && `${amount(Math.round(sum('C')))} ${s.under} in calls, most at ${price(most('C').k)}.`,
            sum('P') > 0 && `${amount(Math.round(sum('P')))} in puts, most at ${price(most('P').k)}.`,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      </div>
      <Plot
        label={'Open contracts on Derive by strike for ' + day(trade.exp)}
        bars={near.length > 1 ? near : rows}
        marks={[{ x: spot, name: 'Now ' + price(spot) }]}
        x={(v) => price(v)}
        y={(v, exact) => amount(exact ? +v.toFixed(2) : v) + (exact ? ' ' + s.under : '')}
      />
    </>
  );
}
