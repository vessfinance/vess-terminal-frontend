import { Reveal } from '../../components/motion.jsx';
import { useState } from 'react';
import { accountStore, depositsStore, fundsStore, lendStore } from '../../terminal/stores.js';
import { dollars, fmtUsd, money, pct, shortDate } from '../../terminal/format.js';
import { Amount, Bone, Examples, Go, Head, Line, Result, Section, setAmount } from '../../components/ui.jsx';
import Picker from '../../components/Picker.jsx';
import { choices, chosenFor, short, tooSmall, useStore, worth } from './common.js';
import Empty from './Empty.jsx';
import Need, { blocked, needAction } from '../../components/Need.jsx';
import Term, { Dated, useDated } from './Term.jsx';
import Markets from './Markets.jsx';

export const vaultName = (r) =>
  r.pt || r.fixed ? r.market : r.tx.kind !== 'vault' ? r.protocol + ' ' + r.asset.symbol : r.market;
const until = (seconds) => shortDate(seconds * 1000);
const keyOf = (m) =>
  [m.chainId, m.protocol, m.market, m.asset.address, ...(m.pt || m.fixed ? [m.tx.vault] : [])].join('-');
const rewards = (r) =>
  r.merkl?.endsAt * 1000 > Date.now()
    ? 'Plus ' +
      pct(r.merkl.apr) +
      (r.merkl.tokens?.length ? ' in ' + r.merkl.tokens.join(', ') : '') +
      ' until ' +
      until(r.merkl.endsAt)
    : '';

function why(s, owner) {
  const { selected, symbol, held, amount } = s;
  if (!selected || s.picked) return '';
  if (s.term) return 'The rate cannot change until ' + shortDate(selected.expiry) + '.';
  const here = owner && held?.[selected.chainId] >= amount && amount > 0;
  if (here && selected !== s.top)
    return 'The best on ' + selected.chain + ', where your ' + symbol + ' already is.';
  if (!(amount > 0)) return 'The best rate today.';
  const passed = s.list.filter((m) => m.apy > selected.apy).map((m) => m.tvlUsd ?? Infinity);
  return chosenFor('best', passed, amount * s.price);
}

export default function Lend({ view, actions }) {
  const s = useStore(lendStore) || {
    list: [],
    terms: [],
    options: [],
    pending: true,
    symbol: 'USDC',
    amount: 1000,
    price: 1,
  };
  const owner = useStore(accountStore);
  useStore(fundsStore);
  const { selected: r, amount, symbol, price } = s;
  const stable = Math.abs(price - 1) < 0.02;
  const act = actions?.lend;
  const here = (m) => owner && s.held?.[m.chainId] > 0;
  const rows = s.list.map((m) => ({
    rowKey: keyOf(m),
    name: vaultName(m),
    icon: m.pt?.symbol,
    detail: [
      (m.pt || m.fixed) && 'To ' + shortDate(m.expiry),
      here(m) && 'Your ' + symbol + ' is here',
      rewards(m),
    ]
      .filter(Boolean)
      .join('. '),
    cells: [m.protocol, m.chain, fmtUsd(m.liquidityUsd), pct(m.apy)],
    onClick: () => act.select(m),
    'aria-label': 'Choose ' + vaultName(m) + ' on ' + m.chain,
  }));
  // A PT earns until its date. With a live quote the figure is what this exact amount buys.
  const hold = (r?.pt || r?.fixed) && r;
  const earn = !(r && amount > 0)
      ? 0
      : r.fixed
        ? (s.quote?.final || amount * (1 + r.apy * r.years)) - amount
        : hold
          ? amount * ((1 + r.apy) ** r.years - 1)
          : amount * r.apy,
    usd = r?.pt && s.quote?.out ? s.quote.out * r.end - amount * price : earn * price;
  const need = owner && s.need,
    // Fees are paid once. When they are more than what comes in, that is the thing to know.
    tiny = amount > 0 && s.keeps?.keeps < 0 && !need?.short;
  const known = owner && s.held;
  const cents = usd > 0 && usd < 10;
  return (
    <div hidden={view !== 'lend'} id="lendPage">
      <div className="pair">
        <div>
          <span className="caption">You deposit</span>
          <Amount
            id="lendAmt"
            label={'Amount of ' + symbol + ' to deposit'}
            initial="1000"
            unit={
              <Picker
                id="lendAsset"
                label="Asset to deposit"
                value={symbol}
                options={choices(s.options, { owner: known, rate: 'Up to' })}
                onChange={(v) => act?.asset(v)}
              />
            }
          />
          <div className="under">
            {known && s.total > 0 ? (
              <>
                <span>
                  {!stable && amount > 0 ? worth(amount * price) + ', you' : 'You'} have {short(s.total)} {symbol}
                </span>
                {s.max > 0 && (
                  <button type="button" className="text" onClick={() => setAmount('lendAmt', s.max)}>
                    Max
                  </button>
                )}
              </>
            ) : known ? (
              <span>You have no {symbol} yet</span>
            ) : (
              <>
                <span>{!stable && amount > 0 ? 'Worth ' + worth(amount * price) : 'Examples'}</span>
                <Examples id="lendAmt" values={price > 10000 ? [0.1, 1] : price > 5 ? [1, 10] : [1000, 10000]} />
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">You can earn</span>
          <Result
            loading={s.pending}
            bad={usd < 0}
            unit={<span className="unit-text">{hold ? 'by ' + shortDate(r.expiry) : 'a year'}</span>}
          >
            {cents || usd < 0 ? money(usd) : dollars(usd)}
          </Result>
          <div className="under">
            <span>
              {s.pending ? (
                <Bone w="7em" />
              ) : !(r && amount > 0) ? (
                ' '
              ) : hold ? (
                pct(r.apy) + ' a year, fixed' + (s.quote?.busy ? '. Getting a price' : '')
              ) : (
                pct(r.apy) + ' APY' + (stable ? '' : ', paid in ' + symbol)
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
          onUse={(v) => setAmount('lendAmt', v)}
        />
      )}
      <Term
        loading={s.pending && 8}
        label="You take it out"
        terms={s.terms}
        value={s.term}
        any={s.any}
        onChange={(key) => act.term(key)}
      />
      <Markets
        id="lendRoute"
        title={'Where ' + symbol + ' earns'}
        columns={[
          'Vault',
          'Platform',
          'Network',
          s.term ? 'Market size' : 'Withdrawable',
          s.term ? 'Fixed rate' : 'APY',
        ]}
        loading={s.pending && { label: 'Loading vaults.' }}
        why={why(s, owner)}
        rows={rows}
        chosen={r && keyOf(r)}
        empty={
          s.merkl
            ? 'No vault with rewards fits this amount.'
            : 'No vault fits this amount. Try a smaller one or another network.'
        }
        tools={
          <>
            <button
              type="button"
              className="text"
              id="lendMerkl"
              hidden={!!s.fork || !s.incentives || !!s.term}
              aria-pressed={!!s.merkl}
              onClick={() => act?.merkl()}
            >
              With rewards ({s.incentives || 0})
            </button>
            <button type="button" className="chooser" id="lendDD">
              All networks
            </button>
          </>
        }
      />
      <div className="foot">
        <p className={tiny || (hold && (s.quote?.error || usd < 0)) ? 'caution' : ''}>
          {s.pending ? (
            <Bone w="88%" />
          ) : !r ? (
            ''
          ) : hold && s.quote?.error ? (
            s.quote.error
          ) : tiny ? (
            tooSmall(s.keeps, price, symbol, hold ? 'by then' : 'in a year')
          ) : hold ? (
            usd < 0 ? (
              'Fees cost more than this earns by then. Try a larger amount or a later date.'
            ) : r.fixed ? (
              'Lent on Morpho Midnight. You can leave early at the market price.'
            ) : (
              'Backed by ' +
              r.market.replace(/^PT-/, '') +
              '. You can sell before ' +
              shortDate(r.expiry) +
              ' at the market price.'
            )
          ) : s.better ? (
            vaultName(s.top) + ' on ' + s.top.chain + ' earns ' + money(s.better) + ' more in a year, after fees.'
          ) : (
            (r.protocol === 'Morpho'
              ? 'Your ' + symbol + ' goes into ' + r.market
              : 'Your ' + symbol + ' goes to ' + r.protocol) +
            ' on ' +
            r.chain +
            (r.liquidityUsd == null ? '. Withdraw any time.' : '. Withdraw any time, up to what is withdrawable.')
          )}
        </p>
        <Go
          id="lendGo"
          busy={s.busy}
          disabled={!r || !(amount > 0) || !!s.quote?.error || blocked(need)}
          onClick={() => (owner ? (need ? act.fund() : act.deposit()) : actions.connect())}
        >
          {!owner ? 'Connect wallet' : need ? needAction(need) : 'Deposit ' + short(amount) + ' ' + symbol}
        </Go>
      </div>
      <Deposits owner={owner} act={act} actions={actions} />
    </div>
  );
}

function Deposits({ owner, act, actions }) {
  const dated = useDated(actions, 'lend');
  const { list, busy, scanning } = useStore(depositsStore);
  const [open, setOpen] = useState(null);
  return (
    <Section id="tab-deposits" title="Your deposits">
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : !list.length && !dated.length ? (
        <Empty scanning={scanning}>Nothing deposited yet.</Empty>
      ) : (
        <>
          <Head columns={['Vault', 'Platform', 'Network', 'Balance', 'APY']} />
          {dated.map(({ p, v }) => (
            <div key={v.key}>
              <Line
                icon={v.symbol}
                name={v.symbol + ' to ' + v.until}
                cells={['Morpho Midnight', v.chain, v.now, v.rate ? pct(v.rate) : 'Fixed']}
                aria-expanded={open === v.key}
                onClick={() => setOpen(open === v.key ? null : v.key)}
              />
              <Reveal open={open === v.key}>
                <Dated v={v} busy={busy} onGo={() => actions.fixed.manage(p)} />
              </Reveal>
            </div>
          ))}
          {list.map((d) => {
            const key = d.r.chainId + d.receipt,
              units = Number(d.assets) / 10 ** d.r.asset.decimals;
            return (
              <div key={key}>
                <Line
                  icon={d.r.asset.symbol}
                  name={vaultName(d.r)}
                  cells={
                    d.r.pt
                      ? [
                          d.r.protocol,
                          d.r.chain,
                          worth(units * d.r.pt.usd),
                          d.r.expired ? 'Ready' : 'To ' + shortDate(d.r.expiry),
                        ]
                      : [d.r.protocol, d.r.chain, short(units) + ' ' + d.r.asset.symbol, pct(d.r.apy)]
                  }
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? null : key)}
                />
                <Reveal open={open === key}>
                  <Withdraw d={d} units={units} busy={busy} act={act} />
                </Reveal>
              </div>
            );
          })}
        </>
      )}
    </Section>
  );
}

function Withdraw({ d, units, busy, act }) {
  const [text, setText] = useState('');
  const pt = d.r.pt,
    symbol = pt ? d.r.market : d.r.asset.symbol,
    // "Max" can round a hair over the balance.
    over = +text > units * 1.000001;
  return (
    <div className="manage">
      <span className="caption">{!pt ? 'You withdraw' : d.r.expired ? 'You redeem' : 'You sell'}</span>
      <Amount
        id="withdrawAmt"
        label={symbol + ' to withdraw'}
        onInput={(e) => setText(e.target.value)}
        unit={<span className="unit-text">{symbol}</span>}
      />
      <div className="under">
        <span>
          {short(units)} {symbol} {pt ? 'in your wallet' : 'deposited'}
        </span>
        <button
          type="button"
          className="text"
          onClick={() => setAmount('withdrawAmt', Number(d.assets) / 10 ** d.r.asset.decimals)}
        >
          Max
        </button>
      </div>
      <div className="foot">
        <p className={over ? 'caution' : ''}>
          {over
            ? 'You have ' + short(units) + ' ' + symbol + ' here.'
            : pt
              ? (d.r.expired ? 'You get about ' : 'At today’s price you get about ') +
                worth((+text || units) * pt.usd) +
                ' in ' +
                d.r.pays.symbol +
                '.' +
                (d.r.expired ? '' : ' Holding to ' + shortDate(d.r.expiry) + ' keeps the full rate.')
              : 'It goes to your wallet on ' + d.r.chain + '.'}
        </p>
        <Go busy={busy} disabled={!(+text > 0) || over} onClick={() => act.withdraw(d, text)}>
          {!pt ? 'Withdraw' : d.r.expired ? 'Redeem' : 'Sell'}
        </Go>
      </div>
    </div>
  );
}
