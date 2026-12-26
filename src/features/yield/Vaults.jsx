import { Reveal } from '../../components/motion.jsx';
import { useEffect, useRef, useState } from 'react';
import {
  Amount,
  amountText,
  Bone,
  Examples,
  Facts,
  Fold,
  FootBones,
  Go,
  Head,
  Line,
  Result,
  Section,
  setAmount,
  Skeleton,
} from '../../components/ui.jsx';
import { dayOf, dollars, fmtUsd, money, shortDate, vaultHolding } from '../../terminal/format.js';
import { fundsStore } from '../../terminal/stores.js';
import Need, { needAction } from '../../components/Need.jsx';
import { tooSmall, useStore } from '../credit/common.js';
import List from '../credit/Markets.jsx';
import Trace from './Trace.jsx';
import { assetKind, assetName, errorText, percent, signed, usd, useRead } from './common.js';

// Where each vault lives, and where people can also deposit into it directly.
const HOMES = {
  'lagoon-usdc': ['Lagoon', 'https://app.lagoon.finance/vault/1/'],
  orchard: ['T3tris', 'https://earn.t3tris.finance/vaults/42161/'],
  t3tris: ['T3tris', 'https://earn.t3tris.finance/vaults/42161/'],
};
const COLUMNS = ['Vault', 'Trades', 'Share price', 'TVL', 'APY'];
const module = () => import('../../terminal/yieldVaults.js');
const list = (items) =>
  items.length < 3 ? items.join(' and ') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1);
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// What a vault holds, one entry for each market it trades.
function holdings(v) {
  const names = [...new Set([...(v.forwards || []), ...(v.perps || [])].map((p) => p.underlying))];
  return names.map((name) => {
    const forwards = (v.forwards || []).filter((f) => f.underlying === name);
    const perp = (v.perps || []).find((p) => p.underlying === name);
    const ends = [...new Set(forwards.map((f) => f.expiry))].sort((a, b) => a - b);
    return {
      name,
      forward: forwards.length
        ? upper(forwards[0].side) +
          (ends.length > 1 ? ', ' + ends.length + ' dates' : ', to ' + shortDate(ends[0] * 1000))
        : 'None',
      perp: perp ? (perp.units < 0 ? 'Short' : 'Long') : 'None',
      size: forwards.reduce((n, f) => n + (f.notional || 0), 0) || perp?.notional,
      funding: perp?.funding,
    };
  });
}
function trades(v) {
  const names = [...new Set([...(v.forwards || []), ...(v.perps || [])].map((p) => p.underlying))];
  if (!names.length) return 'Nothing yet';
  if (names.length < 3) return list(names.map(assetName));
  const kinds = [...new Set(names.map(assetKind))];
  return upper(kinds.join(', '));
}
const gain = (v) => v.price - 1;
const active = (v) => !!(v.forwards?.length || v.perps?.length);

// 30, or fewer when a perp the vault holds has a shorter funding history.
const fundingDays = (v) =>
  Math.min(30, ...(v.perps || []).map((p) => (p.avg30 != null ? 30 : (p.longDays ?? 30))));
// The vault's own estimate, from funding over those days, with its fee taken off.
const rate = (v) =>
  v?.estApy30 == null
    ? null
    : v.estApy30 * (v.estApy30 > 0 ? 1 - (v.fees?.performance ?? v.performanceFee ?? 0) : 1);

const tvl = (n) => (n == null ? '—' : n < 1e6 ? dollars(n) : fmtUsd(n));
// How much people have put in and what a share is worth, side by side since the first day on record.
function Growth({ v }) {
  const over = (key) =>
    (v.history || []).filter((p) => Number.isFinite(p[key])).map((p) => ({ t: p.t, v: p[key] }));
  const size = over('nav'),
    price = over('price'),
    four = (x) => '$' + x.toFixed(4);
  return (
    <div className="charts">
      <div>
        <span className="caption">TVL</span>
        <strong>{tvl(v.nav)}</strong>
        <small>
          {size.length > 1 && v.nav !== size[0].v
            ? (v.nav > size[0].v ? 'Up from ' : 'Down from ') + tvl(size[0].v) + ' on ' + dayOf(size[0].t)
            : 'Total in the vault'}
        </small>
        {size.length > 1 && <Trace label="TVL over time" points={size} level={0} fill say={tvl} />}
      </div>
      <div>
        <span className="caption">Share price</span>
        <strong>{v.price == null ? '—' : four(v.price)}</strong>
        <small>{v.price == null ? 'No price yet' : signed(gain(v)) + ' since launch'}</small>
        {price.length > 1 && (
          <Trace
            label="Share price since launch"
            points={price}
            level={1}
            levelText="$1.00 at launch"
            say={four}
            down={gain(v) < 0}
          />
        )}
      </div>
    </div>
  );
}

function Details({ v }) {
  const held = holdings(v);
  const spare = v.margin?.reduce((n, m) => n + m.equity - m.maintenance, 0);
  return (
    <>
      <p>
        {HOMES[v.slug] && HOMES[v.slug][0] !== v.name && v.name + ' is hosted on ' + HOMES[v.slug][0] + '. '}
        The vault buys a price for later and sells the same price today, or the other way round. Price moves cancel
        out. What is left is funding, the fee traders pay each other every hour.
      </p>
      <Growth v={v} />
      {held.length > 0 && (
        <>
          <Head columns={['Market', 'Forward', 'Perp', 'Size', 'Funding']} />
          {held.map((h) => (
            <Line
              key={h.name}
              icon={h.name}
              name={assetName(h.name)}
              phone={h.forward + ', ' + h.perp.toLowerCase() + ' perp'}
              cells={[h.forward, h.perp, dollars(h.size), usd(h.funding)]}
            />
          ))}
        </>
      )}
      <Facts
        items={[
          ['Getting money out', 'About a week, 30 days at most'],
          ['Leverage', v.leverage > 0 ? v.leverage.toFixed(2) + '×' : 'None'],
          ['Spare margin', dollars(spare)],
          ['Fee', percent(v.fees?.performance ?? v.performanceFee, 0) + ' of profit'],
          [
            fundingDays(v) + '-day estimate, before fees',
            v.estApy30 == null ? 'None yet' : percent(v.estApy30) + ' APY',
          ],
          [
            'Waiting to leave',
            !v.queue ? '—' : +v.queue.redemptions ? amountText(+v.queue.redemptions, 2) + ' shares' : 'Nothing',
          ],
        ]}
      />
    </>
  );
}

// Runs one vault action at a time and reports what happened.
function useAction(v, owner, done) {
  const [state, set] = useState({});
  const active = useRef(null);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );
  async function run(action, text) {
    if (state.busy) return;
    set({ busy: action });
    const controller = (active.current = new AbortController());
    try {
      const { vaultAction } = await module();
      const hash = await vaultAction(v, owner, action, text, controller.signal);
      set(hash ? { done: action } : {});
      setTimeout(() => !controller.signal.aborted && set((s) => (s.done ? {} : s)), 4000);
    } catch (e) {
      if (!controller.signal.aborted) set({ error: errorText(e) });
    }
    done();
  }
  return { ...state, run, clear: () => set({}) };
}

export default function Vaults({ feed, owner, terminal, loading, refresh, slug }) {
  const [amount, setValue] = useState(1000);
  const [open, setOpen] = useState(false);
  const typed = useRef(false);
  const [tools, setTools] = useState(null);
  const rows = feed?.rows || [];
  const best = [...rows].sort((a, b) => active(b) - active(a) || (rate(b) ?? -9) - (rate(a) ?? -9))[0];
  const picked = rows.find((v) => v.slug === slug);
  const v = picked || best;
  const balance = useRead(
    async () => (owner && v ? (await module()).vaultBalance(v, owner) : null),
    [owner, v?.slug, v?.contract],
  );
  const action = useAction(v, owner, balance.reload);
  useEffect(() => action.clear(), [amount, v?.slug]);
  const b = balance.value;
  const apy = rate(v),
    yearly = amount * (apy || 0);
  const wallet = b ? +b.usdc : null;
  const short = wallet != null && amount > wallet;
  useStore(fundsStore);
  useEffect(() => {
    if (owner) module().then((m) => setTools(() => m));
  }, [owner]);
  const { start, keeps, need: missing } = (owner && v && tools?.vaultFunds(v, amount, apy)) || {};
  const need = short ? missing : null;
  // Start from what the wallet holds. An edited amount stays.
  useEffect(() => {
    // Less than a cent is what an earlier deposit left behind.
    if (typed.current || !(start >= 0.01)) return;
    const input = document.getElementById('vaultAmt');
    input.value = String(start);
    setValue(start);
  }, [start]);
  const share = v && amount > 0 ? amount / (v.nav + amount) : 0;
  const row = (x) => ({
    rowKey: x.slug,
    icon: x.name,
    logo: x.slug === 'orchard' ? '/lockstep/vaults/orchard.svg' : '/lockstep/vaults/lockstepUSDC.svg',
    name: x.name,
    detail: x.chain,
    phone: trades(x),
    cells: [trades(x), usd(x.price, 4), tvl(x.nav), rate(x) == null ? 'None yet' : percent(rate(x))],
    onClick: () => (location.hash = '#yield/vaults/' + x.slug),
    'aria-label': 'Select ' + x.name + ' vault',
  });
  const blocked = !v
    ? ''
    : slug && !picked && !loading
      ? 'That vault is not listed right now, so we picked one for you.'
      : feed.stale
        ? 'Vault data is delayed. Deposits open again when it updates.'
        : b?.paused || (b && !b.enabled)
          ? 'This vault is not taking deposits right now.'
          : b && !b.allowed
            ? 'This vault only takes deposits from approved wallets.'
            : b && (+b.claimShares > 0 || +b.claimAssets > 0)
              ? 'Claim what has settled first, under your positions.'
              : b && +b.pendingDeposit > 0
                ? 'Your last deposit is still waiting to settle.'
                : '';
  const tiny = !blocked && !need && !short && keeps?.keeps < 0;
  const note = action.error
    ? action.error
    : action.done === 'deposit'
      ? b?.instant
        ? 'Deposited. Your shares are below.'
        : 'Deposit requested. Your shares arrive at the next settlement.'
      : blocked ||
        (balance.error && owner && !b
          ? 'Your balance could not be read. It is tried again every minute.'
          : short
            ? need
              ? ''
              : 'You have ' + amountText(wallet, 2) + ' USDC on ' + v.chain + '.'
            : tiny
              ? tooSmall(keeps, 1, 'USDC')
              : (share > 0.2 ? 'You would own ' + Math.round(share * 100) + '% of this small vault. ' : '') +
                (b && !b.instant
                  ? 'Your USDC joins at the next settlement. ' + lastOne(v) + 'You can cancel until then.'
                  : 'If funding turns, the share price falls. Leaving can take about a week.'));
  return (
    <>
      <div className="pair">
        <div>
          <span className="caption">You deposit</span>
          <Amount
            id="vaultAmt"
            label="USDC to deposit"
            initial="1000"
            onInput={(e) => {
              typed.current = true;
              setValue(+e.target.value);
            }}
            unit={<span className="unit-text">USDC</span>}
          />
          <div className="under">
            {b ? (
              <>
                <span>
                  {wallet > 0 ? amountText(wallet, 2) + ' USDC on ' + v.chain : 'No USDC on ' + v.chain + ' yet'}
                </span>
                {wallet > 0 && (
                  <button type="button" className="text" onClick={() => setAmount('vaultAmt', b.usdc)}>
                    Max
                  </button>
                )}
              </>
            ) : (
              <>
                <span>Examples</span>
                <Examples id="vaultAmt" values={[1000, 5000, 10000]} />
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">{yearly < 0 ? 'You can lose' : 'You can make'}</span>
          <Result loading={!v && loading} bad={yearly < 0} unit={<span className="unit-text">a year</span>}>
            {Math.abs(yearly) < 10 && yearly ? money(yearly) : dollars(yearly)}
          </Result>
          <div className="under">
            <span>
              {!v ? (
                loading ? (
                  <Bone w="15em" />
                ) : (
                  ' '
                )
              ) : apy == null ? (
                'No estimate yet, it has not traded'
              ) : (
                percent(apy) + ' APY after fees, if funding stays as it is'
              )}
            </span>
          </div>
        </div>
      </div>
      {need && (
        <Need
          need={need}
          max={start}
          onBring={() => tools.fundVault(v, need)}
          onGas={(n) => tools.vaultGas(n)}
          onUse={(x) => setAmount('vaultAmt', x)}
        />
      )}
      {!v && loading ? (
        <>
          <List
            title="Vaults"
            columns={COLUMNS}
            rows={[]}
            loading={{ label: 'Loading vaults.', rows: 2, icon: true, detail: true }}
          />
          <FootBones />
          <Section title="Your positions">
            {owner ? (
              <Skeleton rows={1} icon />
            ) : (
              <p className="why">Connect your wallet to see and manage them here.</p>
            )}
          </Section>
        </>
      ) : !v ? (
        <Section
          title="Vaults"
          action={
            <button type="button" className="text" onClick={refresh}>
              Try again
            </button>
          }
        >
          <p className="why" role="status">
            Vault data is unavailable right now.
          </p>
        </Section>
      ) : (
        <>
          <List
            id="vaultRoute"
            title="Vaults"
            columns={COLUMNS}
            why={
              picked && picked !== best
                ? 'You picked ' + v.name + '.'
                : 'The estimate comes from funding over the past ' +
                  fundingDays(v) +
                  ' days. It changes every day.'
            }
            rows={[...rows].sort((a, b) => (rate(b) ?? -9) - (rate(a) ?? -9)).map(row)}
            chosen={v.slug}
            empty="No vault is listed right now."
          />
          <button type="button" className="text after" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide details' : 'What ' + v.name + ' holds and how it earns'}
          </button>
          <Fold open={open}>
            <div className="detail">
              <Details v={v} />
              {HOMES[v.slug] && v.contract && (
                <a className="text" target="_blank" rel="noopener noreferrer" href={HOMES[v.slug][1] + v.contract}>
                  See this vault on {HOMES[v.slug][0]}
                </a>
              )}
            </div>
          </Fold>
          <div className="foot">
            <p className={action.error || (tiny && !action.done) ? 'caution' : ''} role="status">
              {note}
            </p>
            <Go
              id="vaultGo"
              busy={action.busy === 'deposit'}
              disabled={
                owner
                  ? !b ||
                    !(amount > 0) ||
                    (blocked && !short) ||
                    need?.short ||
                    need?.checking ||
                    !!action.busy ||
                    !!action.done
                  : !terminal
              }
              onClick={async () =>
                !owner
                  ? terminal.connect()
                  : short
                    ? (await module()).fundVault(v, need)
                    : action.run('deposit', document.getElementById('vaultAmt').value)
              }
            >
              {!owner
                ? 'Connect wallet'
                : action.done
                  ? 'Done'
                  : short
                    ? need
                      ? needAction(need)
                      : 'Get USDC on ' + v.chain
                    : 'Deposit ' + amountText(amount, 6) + ' USDC'}
            </Go>
          </div>
          <Shares key={owner} rows={rows} owner={owner} changed={action.done} partial={feed.partial} />
        </>
      )}
    </>
  );
}

function Shares({ rows, owner, changed, partial }) {
  const [held, setHeld] = useState({});
  const mine = rows.filter((v) => held[v.slug]);
  return (
    <Section title="Your positions">
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : (
        <>
          {!mine.length &&
            (rows.some((v) => held[v.slug] === undefined) ? (
              <Skeleton rows={1} icon label="Checking your vault shares." />
            ) : (
              <p className="why">You have no vault shares yet.</p>
            ))}
          {mine.length > 0 && <Head columns={['Vault', 'Trades', 'Network', 'Shares', 'Value']} />}
          {rows.map((v) => (
            <Holding
              key={v.slug + changed}
              v={v}
              owner={owner}
              found={(yes) => setHeld((h) => (h[v.slug] === yes ? h : { ...h, [v.slug]: yes }))}
            />
          ))}
          {partial && <p className="why">Some vaults are missing right now, so shares in them are not shown.</p>}
        </>
      )}
    </Section>
  );
}

// The people who run a vault settle it, on no fixed day. The last time is all that can be said for sure.
const lastOne = (v) => {
  const at = Math.max(0, ...(v.settlements || []).map((s) => s.at));
  return at ? 'The last one was on ' + dayOf(at) + '. ' : '';
};

function Holding({ v, owner, found }) {
  const {
    value: b,
    error,
    reload,
  } = useRead(async () => (await module()).vaultBalance(v, owner), [owner, v.slug, v.contract]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const action = useAction(v, owner, reload);
  const mine = b && vaultHolding(b, v.price);
  const waiting = b
    ? [
        ['claimAssets', amountText(+b.claimAssets, 2) + ' USDC from your last withdrawal is ready.', 'Claim USDC'],
        ['claimShares', amountText(+b.claimShares) + ' shares from your deposit are ready.', 'Claim shares'],
        [
          'pendingDeposit',
          'Your ' +
            amountText(mine.waiting, 2) +
            ' USDC is waiting for the next settlement. You get about ' +
            amountText(mine.coming, 2) +
            ' shares then. ' +
            lastOne(v),
          'Cancel deposit',
        ],
        [
          'pendingRedeem',
          amountText(+b.pendingRedeem) + ' shares are waiting to be paid out at the next settlement.',
          v.chain === 'Ethereum' ? null : 'Cancel withdrawal',
        ],
      ].filter(([key]) => +b[key] > 0)
    : [];
  const has = b ? +b.shares > 0 || waiting.length > 0 : error ? false : undefined;
  useEffect(() => {
    if (has !== undefined) found(has);
  }, [has]);
  if (error && !b)
    return (
      <div className="offer">
        <p>Your {v.name} shares could not be read.</p>
        <button type="button" className="text" onClick={reload}>
          Try again
        </button>
      </div>
    );
  if (!has) return null;
  const instant = b.instant && v.chain === 'Arbitrum';
  const over = +text > +b.shares;
  const field = 'shares-' + v.slug;
  return (
    <div data-vault={v.slug}>
      <Line
        name={v.name}
        cells={[
          trades(v),
          v.chain,
          mine.shares > 0 || !mine.waiting ? amountText(mine.shares) : 'About ' + amountText(mine.coming, 2),
          money(mine.usd),
        ]}
        note={
          +b.shares > 0 && (
            <button
              type="button"
              className="text"
              aria-expanded={open}
              onClick={() => {
                setOpen(!open);
                action.clear();
              }}
            >
              {open ? 'Close' : 'Withdraw'}
            </button>
          )
        }
      />
      <Reveal open={open}>
        <div className="manage">
          <span className="caption">You withdraw</span>
          <Amount
            id={field}
            label={v.name + ' shares to withdraw'}
            initial={b.shares}
            onInput={(e) => {
              setText(e.target.value);
              action.clear();
            }}
            unit={<span className="unit-text">shares</span>}
          />
          <div className="under">
            <span>{amountText(+b.shares)} shares</span>
            <button type="button" className="text" onClick={() => setAmount(field, b.shares)}>
              Max
            </button>
          </div>
          <div className="foot">
            <p className={action.error || over ? 'caution' : ''} role="status">
              {action.error ||
                (over
                  ? 'You have ' + amountText(+b.shares) + ' shares.'
                  : 'About ' +
                    money((text === '' ? +b.shares : +text) * v.price) +
                    (instant
                      ? ', straight to your wallet.'
                      : ' at the next settlement. The final price is set then.'))}
            </p>
            <Go
              busy={action.busy === 'withdraw'}
              disabled={over || !!action.busy || !!action.done || (text !== '' && !(+text > 0))}
              onClick={() => action.run('withdraw', document.getElementById(field).value)}
            >
              {action.done === 'withdraw' ? 'Done' : instant ? 'Withdraw' : 'Request withdrawal'}
            </Go>
          </div>
        </div>
      </Reveal>
      {waiting.map(([key, sentence, label]) => (
        <div className="offer" key={key}>
          <p>{sentence}</p>
          {label && (
            <button type="button" className="outline" disabled={!!action.busy} onClick={() => action.run(key)}>
              {action.busy === key ? 'Confirm in your wallet' : label}
            </button>
          )}
        </div>
      ))}
      {!open && action.error && (
        <p className="caution" role="alert">
          {action.error}
        </p>
      )}
    </div>
  );
}
