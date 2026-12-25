import { useEffect, useState } from 'react';
import { assetOf } from '../../terminal/format.js';
import { Amount, amountText, Facts, Go, setAmount } from '../../components/ui.jsx';
import { short } from './common.js';

const KINDS = {
  guard: ['Avoid liquidation', 'Pay a part back when'],
  stop: ['Stop loss', 'Close it when'],
  profit: ['Take profit', 'Close it when'],
};
const DONE = { guard: 'Pays a part back', stop: 'Stop loss', profit: 'Take profit', other: 'Automation' };
const figure = (x) => amountText(+x.toPrecision(x >= 1000 ? 6 : 4), 6);

// What DeFi Saver's bots do with this loan while nobody is looking.
export default function Automate({ e, busy, act }) {
  const name = assetOf(e.r.collateral.symbol),
    s = act.limits(e),
    first = (kind) =>
      kind === 'guard'
        ? s.lowest + (s.price - s.lowest) * 0.25
        : kind === 'stop'
          ? s.lowest + (s.price - s.lowest) * 0.4
          : s.price * 1.25;
  const [kind, setKind] = useState('guard'),
    [text, setText] = useState(''),
    [running, setRunning] = useState(null),
    [failed, setFailed] = useState('');
  const load = (force) =>
    act.list(e, force).then(
      (rows) => (setRunning(rows), setFailed('')),
      (x) => setFailed(x.message),
    );
  const pick = (k) => {
    setKind(k);
    const value = String(+first(k).toPrecision(4));
    setText(value);
    setAmount('autoPrice', value);
  };
  useEffect(() => {
    pick('guard');
    load();
  }, [e.r]);
  const price = +text || 0,
    old = running?.find((x) => x.kind === kind),
    up = kind === 'profit',
    p = price > 0 ? act.preview(e, kind, price) : null;
  const wrong = s.small
    ? 'DeFi Saver looks after loans of $' + amountText(s.small) + ' and more here.'
    : !up && s.tight
      ? 'This loan is too close to its limit. Pay back a part first.'
      : !(price > 0)
        ? ''
        : up
          ? price <= s.price && 'That is below the price now.'
          : price >= s.price
            ? 'That is above the price now.'
            : price < s.lowest && 'Too close to liquidation. Pick at least ' + figure(s.lowest) + '.';
  return (
    <>
      {running?.length > 0 && (
        <ul className="running">
          {running.map((x) => (
            <li key={x.id}>
              <span>
                <b>{DONE[x.kind]}</b>
                {x.price > 0 && <small>{'At ' + figure(x.price) + ' ' + s.unit + ' for one ' + name}</small>}
              </span>
              <button
                type="button"
                className="text"
                disabled={busy}
                onClick={() => act.cancel(e, x, running.length === 1).then((ok) => ok && load(true))}
              >
                Stop
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="words pay-with" role="group" aria-label="What should happen">
        {Object.entries(KINDS).map(([k, [title]]) => (
          <button type="button" key={k} aria-pressed={k === kind} onClick={() => pick(k)}>
            {title}
          </button>
        ))}
      </div>
      <span className="caption">
        {KINDS[kind][1]} one {name} {up ? 'reaches' : 'falls to'}
      </span>
      <Amount
        id="autoPrice"
        label={'Price of ' + name + ' in ' + s.unit}
        onInput={(x) => setText(x.target.value)}
        unit={<span className="unit-text">{s.unit}</span>}
      />
      <div className="under">
        <span>
          Now {figure(s.price)}, {price > 0 ? Math.round(Math.abs(1 - price / s.price) * 100) + '% away' : ''}
        </span>
      </div>
      {p && !wrong && (
        <Facts
          items={
            kind === 'guard'
              ? [
                  ['It sells about', short(p.sells) + ' ' + name],
                  ['It pays back about', short(p.pays) + ' ' + s.unit],
                ]
              : [
                  ['It sells', short(p.sells) + ' ' + name],
                  ['You are left with about', short(Math.max(0, p.left)) + ' ' + s.unit],
                ]
          }
        />
      )}
      <div className="foot">
        <p className={wrong || failed ? 'caution' : ''}>
          {wrong ||
            failed ||
            'DeFi Saver runs it, for about 0.3% of what it sells. It works through a Safe that only you own, and you can stop it any time.'}
        </p>
        <Go
          busy={busy}
          disabled={!!wrong || !(price > 0) || !running}
          onClick={() => act.add(e, kind, price, old).then((ok) => ok && load(true))}
        >
          {!running && !failed ? 'Checking' : old ? 'Change it' : 'Set it up'}
        </Go>
      </div>
    </>
  );
}
