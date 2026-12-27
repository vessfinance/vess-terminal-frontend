import { Reveal } from '../../components/motion.jsx';
import { useEffect, useState } from 'react';
import { accountStore, borrowStore, fundsStore, loansStore } from '../../terminal/stores.js';
import { assetOf, fmtUsd, money, pct, shortDate } from '../../terminal/format.js';
import {
  Amount,
  Bone,
  Examples,
  Facts,
  Go,
  Head,
  Line,
  Section,
  setAmount,
  Slider,
} from '../../components/ui.jsx';
import Picker from '../../components/Picker.jsx';
import { chosenFor, choices, short, useStore, worth } from './common.js';
import Empty from './Empty.jsx';
import Need, { needAction } from '../../components/Need.jsx';
import Term, { Dated, useDated } from './Term.jsx';
import Markets from './Markets.jsx';
import MoveLoan from './MoveLoan.jsx';
import Automate from './Automate.jsx';

// Aave v4 has several markets on one network, each with its own limits.
const lenderName = (r) => r.protocol + (r.tx.kind === 'aave4' ? ' ' + r.market : '');

function why(s, owner) {
  const { selected, lock, held, collateral } = s;
  if (!selected || s.picked) return '';
  if (s.term)
    return (
      'This rate cannot change until ' +
      shortDate(selected.expiry) +
      '. ' +
      (s.any < selected.apy
        ? 'Any time is cheaper today, but it can go up.'
        : 'It is cheaper than any time today.')
    );
  if (owner && selected !== s.top && collateral > 0 && held?.[selected.chainId] >= collateral)
    return 'The cheapest on ' + selected.chain + ', where your ' + lock + ' already is.';
  const passed = s.list.filter((m) => m.apy < selected.apy).map((m) => m.liquidityUsd ?? Infinity);
  return chosenFor('cheapest', passed, s.amountUsd, 25_000);
}

export default function Borrow({ view, actions }) {
  const s = useStore(borrowStore) || {
    list: [],
    terms: [],
    collaterals: [],
    assets: [],
    pending: true,
    symbol: 'USDC',
    lock: 'ETH',
    amount: 0,
    ltv: 0,
  };
  const owner = useStore(accountStore);
  useStore(fundsStore);
  const { selected: r, amount, symbol, lock, risk } = s;
  const act = actions?.borrow;
  const keyOf = (m) => act?.keyOf(m);
  const known = owner && s.held;
  const rows = s.list.map((m) => ({
    rowKey: keyOf(m),
    name: lenderName(m),
    detail: [m.fixed && 'To ' + shortDate(m.expiry), known && s.held[m.chainId] > 0 && 'Your ' + lock + ' is here']
      .filter(Boolean)
      .join('. '),
    phone: m.chain + ', up to ' + Math.round(m.ltv * 100) + '% of the collateral',
    cells: [m.chain, Math.round(m.ltv * 100) + '%', fmtUsd(m.liquidityUsd), pct(m.apy)],
    onClick: () => act.select(m),
    'aria-label': 'Choose ' + m.protocol + ' ' + m.market + ' on ' + m.chain,
  }));
  const over = risk?.level === 'over' && amount > 0;
  const max = r ? Math.floor(r.ltv * 100) - 1 : 75;
  const ltv = Math.round((s.ltv || 0) * 100);
  const fall = s.liquidation ? Math.round((1 - s.liquidation / s.price) * 100) : 0;
  const yearly = r ? s.amountUsd * r.apy : 0,
    q = s.quote,
    // What has to be paid back on the date. The estimate stands until the exact price is there.
    owed = r?.fixed ? q?.final || amount * (1 + r.apy * r.years) : 0;
  // Some lenders have a smallest loan.
  const small = r?.min > 0 && amount > 0 && amount < r.min && !over;
  const need = owner && s.need;
  return (
    <div hidden={view !== 'borrow'} id="borrow">
      <div className="pair">
        <div>
          <span className="caption">You lock</span>
          <Amount
            id="collateral"
            label={lock + ' to lock as collateral'}
            initial="1"
            unit={
              <Picker
                id="lockAsset"
                label="Collateral"
                value={lock}
                options={choices(s.collaterals, { owner: known, rate: 'Loans from' })}
                onChange={(v) => act?.lock(v)}
              />
            }
          />
          <div className="under">
            {known && s.total > 0 ? (
              <>
                <span>
                  {worth(s.collateralUsd)}, you have {short(s.total)} {lock}
                </span>
                {s.max > 0 && (
                  <button type="button" className="text" onClick={() => setAmount('collateral', s.max)}>
                    Max
                  </button>
                )}
              </>
            ) : (
              <>
                <span>
                  {s.pending ? <Bone w="8em" /> : s.collateralUsd ? 'Worth ' + worth(s.collateralUsd) : ' '}
                </span>
                {!known && !s.pending && (
                  <Examples
                    id="collateral"
                    values={s.price > 10000 ? [0.1, 1] : s.price > 5 ? [1, 10] : [1000, 10000]}
                  />
                )}
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">You borrow</span>
          <Amount
            id="amount"
            label={'Amount of ' + symbol + ' to borrow'}
            result
            loading={s.pending}
            unit={
              <Picker
                id="debtAsset"
                label="Asset to borrow"
                value={symbol}
                options={s.assets.map((a) => ({ value: a.value, detail: 'From ' + pct(a.rate) }))}
                onChange={(v) => act?.asset(v)}
              />
            }
          />
          <div className="under">
            <span>
              {s.pending ? (
                <Bone w="11em" />
              ) : !(r && amount > 0) ? (
                ' '
              ) : r.fixed ? (
                'You pay back ' + short(owed) + ' ' + symbol + ' by ' + shortDate(r.expiry)
              ) : (
                pct(r.apy) + ' APY, ' + (yearly < 0.01 ? 'under $0.01' : 'about ' + worth(yearly)) + ' a year'
              )}
            </span>
          </div>
        </div>
      </div>
      {need && (
        <Need
          need={need}
          busy={s.busy}
          max={s.max}
          onBring={act.fund}
          onGas={actions.need.gas}
          onUse={(v) => setAmount('collateral', v)}
        />
      )}
      <Slider
        id="borrowLtv"
        label="Loan as a share of the collateral"
        loading={s.pending}
        value={ltv}
        min={5}
        max={max}
        step={1}
        left={(ltv > 999 ? 'Over 999' : ltv) + '% of your collateral'}
        right={'Max ' + max + '%'}
        onChange={(v) => act?.ltv(v / 100)}
      />
      <Facts
        items={[
          s.against
            ? ['Liquidated if ' + lock + ' falls', s.liquidation ? fall + '% against ' + s.against : '—']
            : [
                'Liquidated if ' + lock + ' falls to',
                s.pending ? <Bone w="3.4em" /> : s.liquidation ? worth(s.liquidation) : '—',
              ],
          [lock + ' price now', s.pending ? <Bone w="3.4em" /> : s.price ? worth(s.price) : '—'],
        ]}
      />
      <Term
        loading={s.pending && 3}
        label="You pay back"
        terms={s.terms}
        value={s.term}
        any={s.any}
        onChange={(key) => act.term(key)}
      />
      <Markets
        id="borrowRoute"
        title={symbol + ' loans against ' + lock}
        columns={['Lender', 'Network', 'Max loan', 'Available', s.term ? 'Fixed rate' : 'APY']}
        loading={s.pending && { label: 'Loading lenders.' }}
        why={why(s, owner)}
        rows={rows}
        chosen={r && keyOf(r)}
        empty="No lender fits this amount. Try a smaller one or another network."
        tools={
          <button type="button" className="chooser" id="chainDD">
            All networks
          </button>
        }
      />
      <div className="foot">
        <p className={over || small || q?.error || risk?.level === 'risky' ? 'caution' : ''}>
          {s.pending ? (
            <Bone w="88%" />
          ) : !r || !(amount > 0) ? (
            ''
          ) : small ? (
            r.protocol + ' lends ' + short(r.min) + ' ' + symbol + ' or more.'
          ) : q?.error ? (
            q.error
          ) : over ? (
            'That is more than ' + r.protocol + ' lends against this much ' + lock + '. Borrow less or lock more.'
          ) : s.better ? (
            s.top.protocol + ' on ' + s.top.chain + ' saves ' + money(s.better) + ' in a year, after fees.'
          ) : s.liquidation ? (
            'Safe until ' +
            lock +
            ' falls ' +
            fall +
            '%' +
            (s.against ? ' against ' + s.against : '') +
            (r.fixed ? '. Pay back early at the market price.' : '. Pay back any time.')
          ) : (
            ''
          )}
        </p>
        <Go
          id="borrowGo"
          busy={s.busy}
          disabled={!r || !(amount > 0) || over || small || !(s.collateral > 0) || !!q?.error}
          onClick={() => act.borrow()}
        >
          {!owner
            ? 'Connect wallet'
            : need
              ? needAction(need)
              : 'Borrow ' + (s.pending ? '' : short(amount) + ' ') + symbol}
        </Go>
      </div>
      <Loans owner={owner} actions={actions} />
      <select id="chain" hidden>
        <option value="">All networks</option>
      </select>
    </div>
  );
}

function Loans({ owner, actions }) {
  const act = actions?.borrow;
  const { list, busy, scanning } = useStore(loansStore);
  const [open, setOpen] = useState(null);
  const after = act?.after;
  const dated = useDated(actions, 'borrow');
  return (
    <Section id="tab-positions" title="Your loans">
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : (!list.length && !dated.length) || !after ? (
        <Empty scanning={scanning}>No open loans.</Empty>
      ) : (
        <>
          <Head columns={['Loan', 'Locked', 'Network', 'Liquidated at', 'APY']} />
          {dated.map(({ p, v }) => (
            <div key={v.key}>
              <Line
                icon={v.symbol}
                name={v.now}
                detail={'Morpho Midnight, by ' + v.until}
                cells={[
                  v.locked || '—',
                  v.chain,
                  v.liquidation ? worth(v.liquidation) : '—',
                  v.rate ? pct(v.rate) : 'Fixed',
                ]}
                aria-expanded={open === v.key}
                onClick={() => setOpen(open === v.key ? null : v.key)}
              />
              <Reveal open={open === v.key}>
                <Dated v={v} busy={busy} onGo={() => actions.fixed.manage(p)} />
              </Reveal>
            </div>
          ))}
          {list.map((e) => {
            const now = after(e),
              key = act.keyOf(e.r) + (e.nft ?? '');
            return (
              <div key={key}>
                <Line
                  icon={assetOf(e.r.collateral.symbol)}
                  name={short(now.debt) + ' ' + assetOf(e.r.asset.symbol)}
                  detail={
                    lenderName(e.r) + (now.debt ? ', ' + Math.round(now.ltv * 100) + '% of the collateral' : '')
                  }
                  cells={[
                    short(now.col) + ' ' + assetOf(e.r.collateral.symbol),
                    e.r.chain,
                    !now.liquidation
                      ? 'No loan'
                      : now.drop != null
                        ? percent(now.drop) + ' drop'
                        : worth(now.liquidation),
                    now.debt ? pct(e.r.apy) : '—',
                  ]}
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? null : key)}
                />
                <Reveal open={open === key}>
                  <Manage e={e} now={now} busy={busy} actions={actions} />
                </Reveal>
              </div>
            );
          })}
        </>
      )}
    </Section>
  );
}

const percent = (x) => Math.round(x * 100) + '%';
const ACTIONS = {
  repay: ['Pay back', 'You pay back', 'asset'],
  borrow: ['Borrow more', 'You borrow', 'asset'],
  add: ['Add collateral', 'You add', 'collateral'],
  withdraw: ['Take collateral out', 'You take out', 'collateral'],
  move: ['Move or swap'],
  auto: ['Automate'],
};
function Manage({ e, now, busy, actions }) {
  const act = actions.borrow;
  const [action, setAction] = useState(now.debt ? 'repay' : 'withdraw');
  const [text, setText] = useState('');
  const [sell, setSell] = useState(false),
    [sale, setSale] = useState(null);
  const { r } = e,
    [label, caption, side = 'asset'] = ACTIONS[action],
    token = r[side],
    amount = +text || 0,
    next = act.after(e, action, amount);
  const limit = { repay: now.debt, borrow: now.canBorrow, withdraw: now.canWithdraw }[action];
  const over = limit != null && amount > limit * 1.000001;
  // What stays open has to be at least the lender's smallest loan.
  const small = action === 'repay' && r.min > 0 && amount > 0 && next.debt > 0 && next.debt < r.min;
  // Without a loan left, taking everything out closes the position too.
  const all =
    amount > 0 &&
    (action === 'repay'
      ? amount >= now.debt * 0.999
      : action === 'withdraw' && !now.debt && amount >= limit * 0.999);
  // Paying back can also come out of the collateral, without anything in the wallet.
  const selling = action === 'repay' && sell && actions.lev.sellable(e);
  useEffect(() => {
    let dead = false;
    setSale(null);
    if (selling && amount > 0)
      actions.lev
        .preview(e, all ? { mode: 'close', keep: true } : { mode: 'adjust', target: now.debt - amount })
        .then((p) => !dead && setSale(p));
    return () => (dead = true);
  }, [e, selling, amount]);
  // Paying back and adding take money from the wallet, on the network the loan is on.
  const need =
    !selling && !over && (action === 'repay' || action === 'add')
      ? actions.need.of({ chainId: r.chainId, token, amount, sure: true })
      : null;
  const field = 'loanAmt';
  const set = (v) => setAmount(field, v);
  return (
    <div className="manage">
      <div className="choices" role="group" aria-label="Change this loan">
        {Object.entries(ACTIONS)
          .filter(([k]) =>
            k === 'move' || k === 'auto' ? actions[k].possible(e) : now.debt || k === 'withdraw' || k === 'borrow',
          )
          .map(([k, [name]]) => (
            <button
              type="button"
              key={k}
              aria-pressed={k === action}
              onClick={() => {
                setAction(k);
                setText('');
                setAmount(field, '');
              }}
            >
              {name}
            </button>
          ))}
      </div>
      {action === 'move' ? (
        <MoveLoan e={e} now={now} busy={busy} act={actions.move} />
      ) : action === 'auto' ? (
        <Automate e={e} busy={busy} act={actions.auto} />
      ) : (
        <>
          {action === 'repay' && actions.lev.sellable(e) && (
            <div className="words pay-with" role="group" aria-label="Pay with">
              {[
                [false, 'From your wallet'],
                [true, 'By selling ' + assetOf(r.collateral.symbol)],
              ].map(([value, text]) => (
                <button type="button" key={text} aria-pressed={sell === value} onClick={() => setSell(value)}>
                  {text}
                </button>
              ))}
            </div>
          )}
          <span className="caption">{caption}</span>
          <Amount
            id={field}
            label={assetOf(token.symbol) + ', ' + label.toLowerCase()}
            onInput={(x) => setText(x.target.value)}
            unit={<span className="unit-text">{assetOf(token.symbol)}</span>}
          />
          <div className="under">
            {limit != null && (
              <>
                <span>
                  {action === 'repay' ? 'You owe ' : 'Up to '}
                  {short(limit)} {assetOf(token.symbol)}
                </span>
                <button
                  type="button"
                  className="text"
                  onClick={() => set(+(action === 'repay' || !now.debt ? limit : limit * 0.98).toPrecision(8))}
                >
                  {action === 'repay' ? 'All' : 'Max'}
                </button>
              </>
            )}
          </div>
          {need && (
            <Need
              need={need}
              busy={busy}
              onBring={() => actions.need.bring(need)}
              onGas={actions.need.gas}
              onUse={(v) => set(v)}
            />
          )}
          <Facts
            items={[
              ['Loan', change(short(now.debt), short(next.debt)) + ' ' + assetOf(r.asset.symbol)],
              [
                'Collateral',
                change(short(now.col), short(selling ? now.col - (sale?.sells || 0) : all ? 0 : next.col)) +
                  ' ' +
                  assetOf(r.collateral.symbol),
              ],
              [
                'Liquidated at',
                change(at(now), all ? 'never' : selling ? (sale ? at(sold(sale)) : at(now)) : at(next)),
              ],
              [assetOf(r.collateral.symbol) + ' price now', worth(now.price)],
            ]}
          />
          <div className="foot">
            <p
              className={
                over || (small && !all) || (selling && sale?.error) || (next.debt > 0 && next.health < 1.1)
                  ? 'caution'
                  : ''
              }
            >
              {small && !all && !over
                ? r.protocol +
                  ' keeps loans of ' +
                  short(r.min) +
                  ' ' +
                  assetOf(r.asset.symbol) +
                  ' or more. Pay back less, or all of it.'
                : selling && !over
                  ? sale?.error ||
                    (sale
                      ? 'Sells about ' +
                        short(sale.sells) +
                        ' ' +
                        assetOf(r.collateral.symbol) +
                        '.' +
                        (all ? ' The rest comes back to you.' : '')
                      : '')
                  : over
                    ? action === 'repay'
                      ? 'You owe less than that.'
                      : 'That is more than this loan allows.'
                    : all
                      ? (now.debt ? 'Pays back everything, with interest, and your ' : 'All your ') +
                        assetOf(r.collateral.symbol) +
                        ' comes back.'
                      : next.debt > 0 && next.health < 1.1
                        ? 'This is very close to liquidation.'
                        : 'On ' + r.protocol + ', ' + r.chain + '.'}
            </p>
            <Go
              busy={busy}
              disabled={!(amount > 0) || over || (small && !all) || (selling && (!sale || !!sale.error))}
              onClick={() =>
                selling
                  ? actions.lev.change(
                      e,
                      all ? { mode: 'close', keep: true } : { mode: 'adjust', target: now.debt - amount },
                    )
                  : need
                    ? actions.need.bring(need)
                    : all
                      ? act.close(e)
                      : act.manage(e, action, text)
              }
            >
              {need ? needAction(need) : all && now.debt ? 'Pay back all' : label}
            </Go>
          </div>
        </>
      )}
    </div>
  );
}
const change = (a, b) => (a === b ? a : a + ' to ' + b);
const at = (x) => (!x.liquidation ? 'never' : x.drop != null ? percent(x.drop) + ' drop' : worth(x.liquidation));
// The same two figures, as Multiply gives them.
const sold = ({ next }) => ({ liquidation: next.liqPrice, drop: next.pair ? next.drop : null });
