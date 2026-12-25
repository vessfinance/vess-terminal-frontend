import { useEffect, useState } from 'react';
import { money, pct } from '../../terminal/format.js';
import { Facts, Go, Head, Line } from '../../components/ui.jsx';
import Picker from '../../components/Picker.jsx';
import { worth } from './common.js';

const FIRST = 4;
const signed = (x) => (x < 0 ? '−' : '') + money(Math.abs(x));
const name = (r) => r.protocol + (r.tx.kind === 'aave4' ? ' ' + r.market : '');

// The same loan somewhere else, on other collateral, or in another token.
export default function MoveLoan({ e, now, busy, act }) {
  const own = act.options(e, {}),
    [collateral, setCollateral] = useState(own.collaterals[0]),
    [asset, setAsset] = useState(own.assets[0]),
    [key, setKey] = useState(null),
    [all, setAll] = useState(false),
    [plan, setPlan] = useState(null);
  const s = act.options(e, { collateral, asset });
  const to = s.rows.find((x) => x.key === key) || s.rows[0];
  useEffect(() => {
    let dead = false;
    setPlan(null);
    if (to) act.preview(e, to.r).then((p) => !dead && setPlan(p));
    return () => (dead = true);
  }, [e, to?.key]);
  const pick = (value, set) => {
    set(value);
    setKey(null);
  };
  const shown = all ? s.rows : s.rows.slice(0, FIRST);
  const option = (value) => ({ value });
  return (
    <>
      <div className="swaps">
        <span>
          <span className="caption">Locked in</span>
          <Picker
            label="New collateral"
            value={collateral}
            options={s.collaterals.map(option)}
            onChange={(v) => pick(v, setCollateral)}
          />
        </span>
        <span>
          <span className="caption">Borrowed in</span>
          <Picker
            label="New loan"
            value={asset}
            options={s.assets.map(option)}
            onChange={(v) => pick(v, setAsset)}
          />
        </span>
      </div>
      {to && <Head columns={['Lender', 'Max loan', 'Liquidated at', 'Saves a year', 'APY']} />}
      {shown.map((x) => (
        <Line
          key={x.key}
          name={name(x.r)}
          className={x === to ? 'best' : ''}
          aria-pressed={x === to}
          phone={'Up to ' + Math.round(x.r.ltv * 100) + '% of the collateral'}
          cells={[
            Math.round(x.r.ltv * 100) + '%',
            x.drop == null ? worth(x.liquidation) : Math.round(x.drop * 100) + '% drop',
            signed(x.saves),
            pct(x.r.apy),
          ]}
          onClick={() => setKey(x.key)}
        />
      ))}
      {s.rows.length > FIRST && (
        <button type="button" className="text" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : 'Show all ' + s.rows.length}
        </button>
      )}
      {to && (
        <Facts
          items={[
            ['You pay', pct(e.r.apy) + ' to ' + pct(to.r.apy)],
            ['You keep owing', worth(now.debtUsd)],
          ]}
        />
      )}
      <div className="foot">
        <p className={plan?.error ? 'caution' : ''}>
          {!to
            ? s.same
              ? 'No other lender on ' + e.r.chain + ' takes this loan. Try other collateral or another token.'
              : 'No lender on ' + e.r.chain + ' takes this pair.'
            : plan?.error ||
              (collateral !== s.collaterals[0]
                ? 'Your ' + s.collaterals[0] + ' is swapped into ' + collateral + '. '
                : '') + (to.saves < 0 ? 'This costs more than your loan does today.' : '')}
        </p>
        <Go busy={busy} disabled={!to || !plan || !!plan.error} onClick={() => act.move(e, to.r)}>
          {to ? 'Move to ' + name(to.r) : 'No lender'}
        </Go>
      </div>
    </>
  );
}
