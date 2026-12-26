import { Reveal } from '../../components/motion.jsx';
import { useEffect, useState } from 'react';
import { accountStore, fundsStore, levStore, loansStore, ptStore } from '../../terminal/stores.js';
import { assetOf, dollars, fmtUsd, money, pct } from '../../terminal/format.js';
import {
  Bone,
  Amount,
  Examples,
  Facts,
  Go,
  Head,
  Line,
  Result,
  Section,
  setAmount,
  Slider,
} from '../../components/ui.jsx';
import Need, { needAction } from '../../components/Need.jsx';
import Picker from '../../components/Picker.jsx';
import { choices, short, useStore, worth } from './common.js';
import Empty from './Empty.jsx';
import Markets from './Markets.jsx';

const signed = (x) => (x < 0 ? '−' : '') + pct(Math.abs(x));
const times = (x) => (Number.isFinite(x) ? +x.toFixed(2) + '×' : '—');
const EXAMPLES = {
  USDC: [1000, 5000, 10000],
  USDT: [1000, 5000, 10000],
  ETH: [1, 5, 10],
  WBTC: [0.1, 0.5, 1],
  cbBTC: [0.1, 0.5, 1],
};
const coin = assetOf;

function why(s, pt) {
  if (s.failed) return 'Pendle rates are unavailable right now. Retrying.';
  if (!s.selected) return 'No market fits right now.';
  if (s.adding) return 'You have a position here. This adds to it.';
  if (s.amount > 0 && s.next.netApy < 0)
    return pt || s.next.pair
      ? 'The loan costs more than this pays today.'
      : s.collateral + ' earns less than the loan costs, so this only pays off if it rises.';
  if (s.picked) return 'You picked this one.';
  return pt
    ? 'A deep market with time left to run, so it is easier to leave.'
    : s.routes[0]?.selected
      ? 'The best net APY at this leverage.'
      : 'Plenty left to borrow, so it is easier to leave.';
}
const falls = (x) => Math.max(0, Math.round((x || 0) * 100)) + '%';
function footnote(s, pt) {
  if (!s.selected) return '';
  if (s.error) return s.error;
  if (s.swaps && !s.need) return 'Your ' + s.unit + ' is swapped to ' + s.collateral + ' first. ' + falling(s, pt);
  return falling(s, pt);
}
function falling(s, pt) {
  if (!s.next.liqPrice) return 'No loan, so it cannot be liquidated.';
  const cost = s.cost > 0.5 ? ' Buying in costs about ' + money(s.cost) + '.' : '';
  if (pt)
    return (
      'Liquidated if it drops ' +
      falls(s.drop) +
      '.' +
      (s.breakeven ? ' You lose money if the loan costs more than ' + pct(s.breakeven) + '.' : '') +
      cost
    );
  if (s.next.pair)
    return (
      'Liquidated if ' + s.collateral + ' drops ' + falls(s.next.drop) + ' against ' + coin(s.asset) + '.' + cost
    );
  return (
    'Liquidated if ' +
    s.collateral +
    ' falls to ' +
    money(s.next.liqPrice) +
    ', ' +
    falls(s.next.drop) +
    ' below today.' +
    cost
  );
}

// One screen for every kind of leverage. PT loops trade on Pendle, everything else on KyberSwap.
// The top only opens. Everything about an open position sits in its own row below.
export default function Multiply({ view, kind, actions }) {
  const pt = kind === 'pt';
  const s = useStore(pt ? ptStore : levStore) || {
    routes: [],
    units: [],
    pending: true,
    unit: pt ? 'USDC' : 'ETH',
  };
  const owner = useStore(accountStore);
  useStore(fundsStore);
  const act = actions?.[kind];
  const r = s.selected,
    waiting = !r && s.pending && !s.failed;
  const id = pt ? 'ptDep' : 'levDep';
  // Dollars that can buy a PT start there. The rest of the assets have their own side.
  const change = (unit) => {
    actions.lev.unit(unit);
    if (actions.pt.takes(unit)) {
      actions.pt.unit(unit);
      location.hash = '#pt';
    } else location.hash = '#leverage';
  };
  // The list holds both kinds. Picking the other kind moves the amount and the leverage along.
  const pick = (m) => {
    if (m.kind === kind) return act.select(m.key);
    // A PT is bought with dollars. From anything else the same worth of them is needed.
    const takes = m.kind === 'lev' || m.units.includes(s.unit);
    actions[m.kind].select(m.key, {
      unit: takes ? s.unit : m.units[0],
      amount: takes ? s.amount : Math.floor(s.amountUsd * 100) / 100,
      loan: s.loan,
      L: s.L,
    });
    location.hash = m.kind === 'pt' ? '#pt' : '#leverage';
  };
  // What this asset can do by itself, or every market there is.
  const kinds = (s.loans?.length > 1 ? s.loans : [s.loans?.[0] || 'one']).map((k) => [
    k,
    s.loans?.length > 1 ? (k === 'USD' ? 'Bet on the price' : 'Earn the yield') : 'For ' + s.unit,
  ]);
  const every = s.loan === 'all';
  const show = (value) => {
    if (value !== 'all' && !pt && actions.pt.takes(s.unit)) {
      actions.pt.select(null, { unit: s.unit, L: s.L, amount: s.amount });
      location.hash = '#pt';
    } else if (value === 'all' && pt) {
      actions.lev.select(null, { unit: s.unit, L: s.L, amount: s.amount, loan: 'all' });
      location.hash = '#leverage';
    } else act.loan(kinds.length > 1 || value === 'all' ? value : null);
  };
  const rows = s.routes.map((m) => ({
    rowKey: m.key,
    icon: m.icon,
    name: m.name,
    detail: m.detail + (m.yours ? ', already open' : ''),
    phone: 'Pays ' + pct(m.pays) + ', loan ' + pct(m.costs) + ' in ' + coin(m.asset),
    cells: [
      pct(m.pays),
      pct(m.costs) + ' in ' + coin(m.asset),
      fmtUsd(m.room),
      m.net < 0 ? <span className="caution">{signed(m.net)}</span> : signed(m.net),
    ],
    onClick: () => pick(m),
    'aria-label': 'Choose ' + m.name + ', ' + m.detail,
  }));
  const yearly = r ? Math.max(0, s.next.equity) * s.next.netApy : 0;
  const need = owner && s.amount > 0 && s.need;
  return (
    <div hidden={view !== kind} id={pt ? 'ptPage' : 'levPage'}>
      <div className="pair">
        <div>
          <span className="caption">You deposit</span>
          <Amount
            id={id}
            label={'Amount of ' + s.unit + ' to deposit'}
            initial={pt ? '1000' : '1'}
            unit={
              <Picker
                id={id + 'Asset'}
                label="Asset to deposit"
                value={s.unit}
                options={choices(s.units, { owner: owner && s.held != null })}
                onChange={change}
              />
            }
          />
          <div className="under">
            {owner && s.held != null ? (
              <>
                <span>
                  You have {short(s.held)} {s.unit} on {s.chain}
                </span>
                {s.most > 0 && (
                  <button type="button" className="text" onClick={() => setAmount(id, s.most)}>
                    Max
                  </button>
                )}
              </>
            ) : (
              <>
                <span>Examples</span>
                <Examples id={id} values={EXAMPLES[s.unit] || (pt ? EXAMPLES.USDC : [])} />
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">{yearly < 0 ? 'It costs you' : 'You can earn'}</span>
          <Result loading={waiting} bad={yearly < 0} unit={<span className="unit-text">a year</span>}>
            {Math.abs(yearly) < 10 && yearly ? money(Math.abs(yearly)) : dollars(yearly)}
          </Result>
          <div className="under">
            <span>
              {waiting ? (
                <Bone w="7em" />
              ) : r ? (
                signed(s.next.netApy) + ' net APY' + (s.adding ? ' on all of it' : '')
              ) : (
                ' '
              )}
            </span>
          </div>
        </div>
      </div>
      {need && <Need need={need} busy={s.busy} onBring={act.fund} onGas={actions.need.gas} />}
      {(r || waiting) && (
        <Slider
          id={pt ? 'ptL' : 'levL'}
          label="Leverage"
          loading={waiting}
          value={s.L || 1}
          min={s.min || 1}
          max={s.max || 2}
          step={0.05}
          left={'Leverage ' + times(s.L) + (s.borrows ? ', borrowing ' + worth(s.borrows) : '')}
          right={'Max ' + times(s.max)}
          onChange={(v) => act.leverage(v)}
        />
      )}
      <Markets
        id={pt ? 'ptRoute' : 'levRoute'}
        title={every ? 'Everything you can multiply' : 'Where ' + s.unit + ' is multiplied'}
        columns={['Asset', 'It pays', 'Loan costs', 'Borrowable', 'Net APY']}
        tabs={
          r && {
            label: 'Markets',
            value: s.loan || kinds[0][0],
            items: [...kinds, ['all', 'Every asset']],
            onChange: show,
          }
        }
        loading={
          waiting && { label: 'Checking every market.', icon: true, detail: true, tabs: ['5em', '5em', '4.4em'] }
        }
        why={why(s, pt)}
        rows={rows}
        chosen={s.routes.find((m) => m.selected)?.key}
        empty=""
      />
      <div className="foot">
        <p className={s.risky || s.error ? 'caution' : ''}>
          {waiting ? <Bone w="88%" /> : footnote(s, pt)}
          {pt && r && (
            <select
              className="inline"
              aria-label="Slippage limit"
              value={s.slip}
              onChange={(e) => act.slippage(+e.target.value)}
            >
              {[0.002, 0.005, 0.01].map((v) => (
                <option key={v} value={v}>
                  {+(v * 100).toFixed(1)}% slippage
                </option>
              ))}
            </select>
          )}
        </p>
        <Go
          id={pt ? 'ptGo' : 'levGo'}
          busy={s.busy}
          disabled={!r || (s.disabled && !need)}
          onClick={() => (!owner ? actions.connect() : need ? act.fund() : act.go())}
        >
          {!r
            ? 'Open position'
            : !owner
              ? 'Connect wallet'
              : need
                ? needAction(need)
                : !(s.amount > 0)
                  ? 'Enter an amount'
                  : (s.adding ? 'Add at ' : 'Open at ') + times(s.L)}
        </Go>
      </div>
      <Positions owner={owner} actions={actions} show={view === kind} />
    </div>
  );
}

function Positions({ owner, actions, show }) {
  useStore(ptStore);
  useStore(levStore);
  const { list, scanning, busy } = useStore(loansStore);
  const [open, setOpen] = useState(null);
  if (!show) return null;
  const rows = !actions
    ? []
    : [
        ...actions.pt
          .positions()
          .map((e) => ({ kind: 'pt', e, icon: e.r.collateral.symbol, name: actions.pt.nameOf(e.r) })),
        ...list
          .filter(actions.lev.mine)
          .map((e) => ({ kind: 'lev', e, icon: actions.lev.nameOf(e.r), name: actions.lev.nameOf(e.r) })),
      ];
  return (
    <Section title="Your positions" id="multiplied">
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : !rows.length ? (
        <Empty scanning={scanning} icon>
          Nothing multiplied yet.
        </Empty>
      ) : (
        <>
          <Head columns={['Asset', 'Your money', 'Leverage', 'Liquidated at', 'Net APY']} />
          {rows.map(({ kind, e, icon, name }) => {
            const act = actions[kind],
              key = kind + act.keyOf(e.r),
              now = act.stats(e);
            return (
              <div key={key}>
                <Line
                  icon={icon}
                  name={name}
                  detail={e.r.protocol + ', ' + e.r.chain}
                  cells={[
                    worth(now.equity),
                    times(now.lev),
                    !now.liqPrice ? 'No loan' : now.pair ? falls(now.drop) + ' drop' : money(now.liqPrice),
                    now.netApy < 0 ? <span className="caution">{signed(now.netApy)}</span> : signed(now.netApy),
                  ]}
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? null : key)}
                />
                <Reveal open={open === key}>
                  <Manage e={e} kind={kind} act={act} busy={busy} />
                </Reveal>
              </div>
            );
          })}
        </>
      )}
    </Section>
  );
}

const TABS = { adjust: 'Change leverage', roll: 'Move to a later date', close: 'Close' };
const change = (a, b) => (a === b ? a : a + ' to ' + b);
function Manage({ e, kind, act, busy }) {
  const { r } = e,
    pt = kind === 'pt',
    start = act.stats(e).lev;
  const [mode, setMode] = useState(pt && r.expired ? 'close' : 'adjust');
  const [L, setL] = useState(null); // follows the position until the slider moves
  const [keep, setKeep] = useState(false);
  const [later, setLater] = useState(null);
  const [p, setPreview] = useState(null);
  const lever = L ?? (Number.isFinite(start) ? +(Math.round(start * 20) / 20).toFixed(2) : 1);
  useEffect(() => {
    let dead = false;
    act.preview(e, { mode, L: lever, keep }).then((next) => !dead && setPreview({ ...next, mode }));
    return () => (dead = true);
  }, [e, mode, lever, keep]);
  if (!p) return null;
  const target = p.later?.find((x) => x.key === later) || p.later?.[0];
  const tabs = Object.entries(TABS).filter(([k]) =>
    k === 'roll' ? pt && p.later.length : k === 'close' || !(pt && r.expired),
  );
  const still = mode === 'adjust' && (L == null || p.still || Math.abs(lever - p.now.lev) < 0.03);
  const name = pt ? 'it' : act.nameOf(r),
    drop = falls(pt ? 1 - p.next.liqPrice / p.price : p.next.drop);
  const at = (x) => (!x.liqPrice ? 'never' : x.pair ? 'a ' + falls(x.drop) + ' drop' : money(x.liqPrice));
  const owes = (x) => worth(Math.max(0, x.value - x.equity));
  const back = p.returns && short(p.returns.amount) + ' ' + coin(p.returns.symbol);
  const text = p.error
    ? p.error
    : mode === 'close'
      ? 'Pays back ' + worth(p.owed) + '. About ' + back + ' comes back to you.'
      : mode === 'roll'
        ? 'Pays back ' + worth(p.owed) + ' and opens again to ' + target?.until + '.'
        : still
          ? 'Move the slider to change it.'
          : !p.next.liqPrice
            ? 'No loan left, so it cannot be liquidated.'
            : 'Liquidated if ' +
              name +
              ' falls ' +
              drop +
              (p.next.pair ? ' against ' + coin(r.asset.symbol) : '') +
              '.';
  return (
    <div className="manage">
      <div className="choices" role="group" aria-label="Change this position">
        {tabs.map(([k, label]) => (
          <button type="button" key={k} aria-pressed={mode === k} onClick={() => setMode(k)}>
            {label}
          </button>
        ))}
      </div>
      {mode !== 'close' && (
        <Slider
          id={'manage-' + kind}
          label="New leverage"
          value={lever}
          min={mode === 'roll' ? 1.1 : p.min}
          max={p.max}
          step={0.05}
          left={'Leverage ' + times(mode === 'adjust' && L == null ? p.now.lev : lever)}
          right={'Max ' + times(p.max)}
          onChange={setL}
        />
      )}
      {mode === 'roll' && (
        <select
          className="chooser"
          aria-label="New date"
          value={target?.key}
          onChange={(x) => setLater(x.target.value)}
        >
          {p.later.map((x) => (
            <option key={x.key} value={x.key}>
              {x.name}, to {x.until}, {signed(x.net)}
            </option>
          ))}
        </select>
      )}
      {mode === 'close' && (pt ? !r.expired : p.keeps) && (
        <label className="tick">
          <input type="checkbox" checked={keep} onChange={(x) => setKeep(x.target.checked)} /> Keep the rest as{' '}
          {pt ? r.collateral.symbol + ' until ' + p.until : p.keeps}
        </label>
      )}
      {mode === 'adjust' && (
        <Facts
          items={[
            ['You owe in ' + coin(r.asset.symbol), still ? owes(p.now) : change(owes(p.now), owes(p.next))],
            ['Liquidated at', still ? at(p.now) : change(at(p.now), at(p.next))],
            ['Net APY', still ? signed(p.now.netApy) : change(signed(p.now.netApy), signed(p.next.netApy))],
            [(pt ? 'PT' : name) + ' price now', money(p.price)],
          ]}
        />
      )}
      <div className="foot">
        <p className={p.error || (p.risky && !still) ? 'caution' : ''}>{text}</p>
        <Go
          busy={busy}
          disabled={!!p.error || still || p.mode !== mode}
          onClick={() => act.change(e, { mode, L: lever, keep, rollTo: target?.key })}
        >
          {mode === 'close'
            ? keep
              ? 'Pay back and keep ' + (pt ? 'PT' : p.keeps)
              : 'Close position'
            : mode === 'roll'
              ? 'Move to ' + target?.until
              : still
                ? 'Change leverage'
                : lever <= 1
                  ? 'Pay back the loan'
                  : 'Change to ' + times(lever)}
        </Go>
      </div>
    </div>
  );
}
