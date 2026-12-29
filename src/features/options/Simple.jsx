import { useState } from 'react';
import { Amount, Bone, Examples, Facts, FootBones, Go, Result, setAmount } from '../../components/ui.jsx';
import { dollars } from '../../terminal/format.js';
import { worthOf } from '../../terminal/optionChart.js';
import { amount, cents, chanceAbove, day, price } from './common.js';
import Need, { needAction } from '../../components/Need.jsx';
import Chart from './Chart.jsx';
import Positions from './Positions.jsx';

function Pick({ label, items, value, onPick }) {
  return (
    <div className="pick" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        {items.map(([key, title, small]) => (
          <button type="button" key={key} aria-pressed={key === value} onClick={() => onPick(key)}>
            {title}
            <small>{small}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
function Title({ children }) {
  return (
    <div className="part-head">
      <h2>{children}</h2>
      <a className="text" href="#options/ladder">
        All options
      </a>
    </div>
  );
}
const STEPS = ['3.6em', '4em', '3.4em', '4em', '3.8em'];
function Loading({ labels, facts, route }) {
  return (
    <>
      <span className="sr-only" role="status">
        Loading options.
      </span>
      <div aria-hidden="true">
        <Title>
          <Bone w="13em" />
        </Title>
        <p className="why">
          <Bone w="16em" />
        </p>
        <div className="picks">
          {labels.slice(0, 2).map((label) => (
            <div className="pick" key={label}>
              <span>{label}</span>
              <div>
                {STEPS.map((w, i) => (
                  <button type="button" key={i} disabled>
                    <Bone w={w} />
                    <small>
                      <Bone w="2.6em" />
                    </small>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="pair">
          {labels.slice(2).map((label, i) => (
            <div key={label}>
              <span className="caption">{label}</span>
              <div className="figure">
                <strong>
                  <Bone w={i ? undefined : '1.7em'} />
                </strong>
              </div>
              <div className="under">
                <Bone w="8em" />
              </div>
              {route && !i && (
                <div className="under route">
                  <Bone w="9em" />
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="graphs">
          <div className="graphs-top">
            <span className="text">
              <Bone w="11em" />
            </span>
          </div>
          <div className="candles">
            <Bone kind="bars" />
          </div>
        </div>
        {facts && <Facts items={facts.map((name) => [name, <Bone w="3em" key="b" />])} />}
        <FootBones />
      </div>
    </>
  );
}
function Waiting({ s, text, ...shape }) {
  if (s.loading && !s.error) return <Loading {...shape} />;
  return (
    <>
      <Title>{s.under} options</Title>
      <p className="why" role="status">
        {s.error || text}
      </p>
    </>
  );
}
// A round number close to what is likely, so the slider starts somewhere sensible.
const stepOf = (spot) =>
  10 ** (Math.floor(Math.log10(spot)) - 2) * (spot / 10 ** Math.floor(Math.log10(spot)) > 4 ? 5 : 1);
const sizeText = (n) => amount(n);
// The example price in the middle of a sentence, for someone who would rather type it than drag it.
function PriceBox({ label, value, least, most, onChange }) {
  const [text, setText] = useState(null);
  return (
    <span className="typed-in">
      $
      <input
        inputMode="decimal"
        autoComplete="off"
        maxLength="12"
        aria-label={label}
        value={text ?? price(value).slice(1)}
        onFocus={() => setText(String(+value.toPrecision(8)))}
        onChange={(e) => {
          setText(e.target.value);
          // Half a number is not a price yet.
          if (+e.target.value >= least) onChange(Math.min(most, +e.target.value));
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
        onBlur={() => setText(null)}
      />
    </span>
  );
}

export function Buy({ s, act }) {
  const [target, setTarget] = useState(null);
  const [notice, setNotice] = useState(null);
  const put = s.mode === 'down',
    side = put ? -1 : 1;
  if (!s.ready)
    return (
      <>
        <Waiting
          s={s}
          text={'Nobody is selling ' + s.under + ' options right now.'}
          labels={[put ? 'Below' : 'Above', 'By', 'You pay', 'You can get']}
          facts={['Implied volatility', 'Delta', 'Time takes', 'Open interest']}
        />
        <Positions s={s} act={act} />
      </>
    );
  const { under, spot, strike, size, cost, breakeven, swing } = s;
  const step = stepOf(spot),
    ends = day(s.exp);
  const likely = spot * (1 + side * 1.05 * swing),
    beyond = breakeven + (breakeven - spot) * 0.5;
  const auto = Math.round((put ? Math.min(likely, beyond) : Math.max(likely, beyond)) / step) * step;
  // What if: a price, and the day it is there. Before the last day the option can be sold, and time is still worth
  // something, so its value is an estimate at today's volatility.
  const mine = target?.key === under + s.exp ? target : null,
    top = mine?.value ?? Math.max(step, auto),
    at = mine?.at > Date.now() / 1000 ? mine.at : null;
  const back = size * worthOf(!put, top, strike, at ? s.iv : 0, at ? (s.exp - at) / (365 * 86400) : 0),
    gain = back - cost;
  const aim = (value, when = at) => setTarget({ key: under + s.exp, value, at: when });
  const above = chanceAbove(spot, breakeven, s.iv * Math.sqrt(s.left / 365));
  const chance = above == null ? null : Math.round((put ? 1 - above : above) * 100);
  const free = s.derive?.known ? Math.max(0, ...Object.values(s.derive.free), 0) : null;
  const poor = free != null && s.amount > free;
  const small = s.amount > 0 && !(size > 0 && cost >= s.least - 1e-9);
  const run = async (task) => {
    setNotice(null);
    const r = await task();
    if (r) setNotice(r);
  };
  const text = notice?.error
    ? notice.error
    : notice?.ok && notice.text !== undefined
      ? 'Done. It is in your positions.'
      : !(s.amount > 0)
        ? 'Enter an amount.'
        : small
          ? `The smallest order here costs about ${cents(s.least)}.`
          : !s.owner
            ? null
            : poor
              ? free > 0
                ? `You have ${amount(Math.floor(free * 100) / 100)} USDC on Derive.`
                : 'Options are bought with USDC in your Derive account.'
              : !s.setUp
                ? 'One signature first, so Vess can place your option orders for 7 days. It can never withdraw.'
                : !s.enough
                  ? `Only ${sizeText(s.offered)} ${under} is for sale at this price. You pay for what fills.`
                  : null;
  return (
    <>
      <Title>
        {under} {put ? 'below' : 'above'} {price(strike)} by {ends}
      </Title>
      <p className="why">
        {under} is at {price(spot)}.
        {size > 0 &&
          ` You get a ${sizeText(size)} ${under} ${put ? 'put' : 'call'}, at ${price(cost / size)} per ${under}.`}
      </p>
      <div className="picks">
        <Pick
          label={put ? 'Below' : 'Above'}
          value={strike}
          onPick={act.strike}
          items={s.strikes.map((k) => [
            k,
            price(k),
            (k < spot ? '−' : '+') + Math.abs((k / spot - 1) * 100).toFixed(swing < 0.08 ? 1 : 0) + '%',
          ])}
        />
        <Pick
          label="By"
          value={s.exp}
          onPick={act.date}
          items={s.days.map((d) => [d.exp, day(d.exp), d.left + (d.left === 1 ? ' day' : ' days')])}
        />
      </div>
      <div className="pair">
        <div>
          <span className="caption">You pay</span>
          <Amount
            id="optAmt"
            label="USDC to pay"
            initial={s.amount || 100}
            onInput={(e) => {
              setNotice(null);
              act.amount(e.target.value);
            }}
            unit={<span className="unit-text">USDC</span>}
          />
          <div className="under">
            {free != null ? (
              <>
                <span>
                  {free > 0 ? 'You have ' + amount(Math.floor(free * 100) / 100) : 'You have no'} USDC on Derive
                </span>
                {free > 0 && (
                  <button
                    type="button"
                    className="text"
                    onClick={() => setAmount('optAmt', Math.floor(free * 100) / 100)}
                  >
                    Max
                  </button>
                )}
              </>
            ) : (
              <>
                <span>Examples</span>
                <Examples id="optAmt" values={[100, 500, 1000]} />
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">
            If {under} is{' '}
            <PriceBox
              label={'Example price for ' + under}
              value={top}
              least={spot / 5}
              most={spot * 5}
              onChange={aim}
            />{' '}
            {at ? 'and you sell on ' + day(at) : 'on ' + ends}
          </span>
          <div className={back <= cost ? 'dim' : ''}>
            <Result>{dollars(back)}</Result>
          </div>
          <div className="under">
            {cost > 0 ? (
              <span>
                {at ? 'About ' : ''}
                {gain >= 0 ? '+' + dollars(gain) + ' profit' : dollars(-gain) + ' loss'},{' '}
                {(back / cost).toFixed(1)}× what you paid
              </span>
            ) : (
              <span>Enter an amount to see it</span>
            )}
          </div>
        </div>
      </div>
      <Chart
        {...{ s, spot, swing, step }}
        what={{
          target: top,
          at,
          days: true,
          note: cost > 0 ? (gain >= 0 ? '+' : '−') + dollars(Math.abs(gain)) : '',
          onTarget: aim,
        }}
        trade={{ call: !put, bought: true, k: strike, exp: s.exp, size, paid: cost, each: s.row.ask, iv: s.iv }}
        lines={[
          { price: strike, title: 'Strike', plain: true },
          { price: breakeven, title: 'Break-even' },
        ]}
      />
      <Facts
        items={[
          ['Implied volatility', Math.round(s.iv * 100) + '%'],
          ['Delta', s.row.delta == null ? '—' : s.row.delta.toFixed(2).replace('-', '−')],
          ['Time takes', s.row.theta == null || !size ? '—' : cents(Math.abs(s.row.theta) * size) + ' a day'],
          ['Open interest', s.row.oi == null ? '—' : amount(+s.row.oi.toFixed(2)) + ' ' + under],
        ]}
      />
      <div className="foot">
        <p className={notice?.error ? 'caution' : ''} role="status">
          {text ||
            `Profit ${put ? 'below' : 'above'} ${price(breakeven)} on ${ends}.${chance == null ? '' : ` The chance is about ${chance}%.`}`}
        </p>
        <Go
          id="optGo"
          busy={s.busy}
          disabled={!act.connect || (s.owner && (small || !(s.amount > 0)) && !poor)}
          onClick={() =>
            !s.owner
              ? act.connect()
              : poor
                ? act.deposit(s.amount - free)
                : !s.setUp
                  ? run(act.setUp)
                  : run(act.buy)
          }
        >
          {!s.owner
            ? 'Connect wallet'
            : poor
              ? 'Add USDC'
              : !s.setUp
                ? 'Set up Derive'
                : `Pay ${amount(Math.ceil(cost * 100) / 100)} USDC`}
        </Go>
      </div>
      <Positions s={s} act={act} />
    </>
  );
}

export function Earn({ s, act }) {
  const [target, setTarget] = useState(null);
  const put = s.mode === 'put';
  if (!s.ready)
    return (
      <>
        <Waiting
          s={s}
          text="No one is buying these options right now."
          labels={[put ? 'Buy at' : 'Sell at', 'On', 'You lock', 'You get now']}
          route
        />
        <Positions s={s} act={act} />
      </>
    );
  const { under, spot, strike, unit, quote, stage } = s;
  const ends = day(s.expiry),
    step = stepOf(spot);
  // The range on the graph uses how much the price moved in the past 60 days.
  const moves = s.history.slice(1).map((p, i) => Math.log(p[1] / s.history[i][1]));
  const daily = moves.length > 20 ? Math.sqrt(moves.reduce((a, m) => a + m * m, 0) / moves.length) : 0.022;
  const swing = daily * Math.sqrt(3 * s.days);
  const top =
    target?.key === under + s.expiry ? target.value : Math.max(step, Math.round((spot * 1.04) / step) * step);
  const past = put ? top < strike : top > strike;
  const aim = (value) => setTarget({ key: under + s.expiry, value });
  // The closest contract on Derive says how volatile this strike is priced.
  const near = s.smile?.reduce((a, p) => (Math.abs(p[0] - strike) < Math.abs(a[0] - strike) ? p : a), [Infinity]);
  const above = chanceAbove(spot, strike, swing),
    chance = above == null ? null : Math.round((put ? 1 - above : above) * 100);
  const get = quote ? quote.net : s.estimate;
  const need = s.owner && !quote && s.need;
  const values = [1, 5, 10].map((n) =>
    put ? Math.ceil((s.least * n) / 100) * 100 : +(s.least * n).toPrecision(6),
  );
  const text = s.failed
    ? s.failed
    : s.invalid
      ? s.invalid
      : s.result
        ? s.result.text
        : stage === 'fund'
          ? s.issue
          : stage === 'network'
            ? `Your ${unit} needs your wallet on ${s.network}.`
            : quote
              ? `This price holds for ${quote.seconds} seconds.` +
                (stage === 'approve'
                  ? ` Approve ${amount(s.locks)} ${unit} first, then you see a fresh price before you sign.`
                  : ` ${cents(quote.fee)} for gas is already taken off.`)
              : put
                ? `If ${under} ends below ${price(strike)}, you buy it at ${price(strike)}.`
                : `If ${under} ends above ${price(strike)}, yours sells at ${price(strike)}.`;
  const plain = !s.failed && !s.invalid && !s.result && !quote && stage !== 'network';
  return (
    <>
      <Title>
        Get paid to {put ? 'buy' : 'sell'} {under} at {price(strike)} on {ends}
      </Title>
      <p className="why">
        {under} is at {price(spot)}.{s.apr != null && ` This pays ${(s.apr * 100).toFixed(1)}% a year.`}
      </p>
      <div className="picks">
        <Pick
          label={put ? 'Buy at' : 'Sell at'}
          value={strike}
          onPick={act.strike}
          items={s.strikes.map((x) => [
            x.k,
            price(x.k),
            x.apr == null ? 'No price' : (x.apr * 100).toFixed(x.apr < 0.1 ? 1 : 0) + '% APR',
          ])}
        />
        <Pick
          label="On"
          value={s.expiry}
          onPick={act.date}
          items={s.expiries.map((e) => {
            const left = Math.round(e - Date.now() / 1000) / 86400;
            return [e, day(e), Math.round(left) + (Math.round(left) === 1 ? ' day' : ' days')];
          })}
        />
      </div>
      <div className="pair">
        <div>
          <span className="caption">You lock</span>
          <Amount
            key={s.route + under}
            id="lockAmt"
            label={unit + ' to lock'}
            initial={s.lock}
            onInput={(e) => act.lock(e.target.value)}
            unit={<span className="unit-text">{unit}</span>}
          />
          <div className="under">
            {s.owner && s.held != null && (
              <span>
                {s.held > 0
                  ? 'You have ' + amount(s.held) + ' ' + unit
                  : 'You have no ' + unit + ' on ' + s.network}
              </span>
            )}
            {s.owner && s.held > 0 ? (
              <button type="button" className="text" onClick={() => setAmount('lockAmt', s.held)}>
                Max
              </button>
            ) : (
              <Examples id="lockAmt" values={s.held == null ? values : values.slice(0, 2)} />
            )}
          </div>
          <div className="under route">
            {s.routes.length > 1 ? (
              <select
                className="inline"
                aria-label="Token and network"
                value={s.route}
                onChange={(e) => act.route(e.target.value)}
              >
                {s.routes.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label}
                  </option>
                ))}
              </select>
            ) : (
              <span>{s.routes[0].label}</span>
            )}
          </div>
        </div>
        <div>
          <span className="caption">{quote ? 'You get now' : 'You get now, about'}</span>
          <Result>{get == null || !s.locks ? '$0' : get < 100 ? cents(get) : dollars(get)}</Result>
          <div className="under">
            <span>
              If {under} is{' '}
              <PriceBox
                label={'Example price for ' + under}
                value={top}
                least={spot / 5}
                most={spot * 5}
                onChange={aim}
              />{' '}
              on {ends}
              {s.locks > 0 &&
                ', then you get ' +
                  (past
                    ? put
                      ? `${amount(s.size)} ${under}`
                      : `${dollars(strike * s.size)} for your ${under}`
                    : `your ${amount(s.locks)} ${unit} back`)}
            </span>
          </div>
        </div>
      </div>
      {need && (
        <Need
          need={need}
          max={s.held}
          least={s.least}
          busy={!!s.working}
          onBring={act.fund}
          onGas={act.gas}
          onUse={(v) => setAmount('lockAmt', v)}
        />
      )}
      <Chart
        {...{ s, spot, swing, step }}
        what={{
          target: top,
          onTarget: aim,
        }}
        trade={{
          call: !put,
          bought: false,
          held: !put,
          k: strike,
          exp: s.expiry,
          size: s.size,
          paid: get || 0,
          each: s.size ? (get || 0) / s.size : 0,
          iv: near?.[1],
        }}
        lines={[{ price: strike, title: put ? 'You buy below' : 'You sell above' }]}
      />
      <div className="foot">
        <div className="say">
          <p className={s.failed || s.invalid ? 'caution' : ''} role="status">
            {text}
            {plain && chance != null && ` The chance is about ${chance}%.`}
          </p>
          {quote && !s.working && stage !== 'unknown' && (
            <button type="button" className="text" onClick={act.discard}>
              Cancel
            </button>
          )}
        </div>
        <Go
          id="lockGo"
          disabled={!act.connect || !!s.working || !!s.invalid || stage === 'fork'}
          onClick={
            stage === 'connect'
              ? act?.connect
              : stage === 'unknown'
                ? act?.checked
                : stage === 'fund' || need
                  ? act?.fund
                  : act?.act
          }
        >
          {s.working ||
            (stage === 'connect'
              ? 'Connect wallet'
              : stage === 'unknown'
                ? 'I have checked'
                : need
                  ? needAction(need)
                  : stage === 'fund'
                    ? 'Add ' + unit
                    : stage === 'network'
                      ? 'Switch to ' + s.network
                      : stage === 'approve'
                        ? 'Approve ' + unit
                        : stage === 'accept'
                          ? 'Accept ' + cents(quote.net)
                          : s.locks > 0
                            ? `Lock ${amount(s.locks)} ${unit}`
                            : 'Lock ' + unit)}
        </Go>
      </div>
      <Positions s={s} act={act} />
    </>
  );
}
