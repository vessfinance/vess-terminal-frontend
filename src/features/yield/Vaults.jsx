import { useState, useRef, useEffect } from 'react';
import { rate, usd, date, Updated, Metrics, Pair, Tabs, Chart, useRead, errorText } from './Shared.jsx';

const share = (v) => (v.slug === 'orchard' ? 'orchardUSDC' : 'lockstepUSDC');
// 30, or fewer when a perp the vault holds has a shorter funding history
const fundingDays = (v) =>
  Math.min(30, ...(v.perps || []).map((p) => (p.avg30 != null ? 30 : (p.longDays ?? 30))));
function Coin({ orchard }) {
  return (
    <svg className="y-coin" viewBox="0 0 200 200" aria-hidden="true">
      <circle
        cx="100"
        cy="100"
        r="98"
        fill={orchard ? '#241e28' : '#285446'}
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle cx="100" cy="100" r="89" stroke="currentColor" fill="none" opacity=".45" />
      {orchard ? (
        Array.from({ length: 8 }, (_, i) => (
          <path
            key={i}
            transform={'rotate(' + i * 45 + ' 100 100)'}
            d="M100 96 Q61 57 100 26 Q139 57 100 96"
            fill="currentColor"
            opacity={i % 2 ? '.7' : '.95'}
          />
        ))
      ) : (
        <>
          <path
            d="M65 39a70 70 0 0 0 0 122M135 39a70 70 0 0 1 0 122"
            stroke="currentColor"
            fill="none"
            strokeWidth="8"
            strokeLinecap="round"
          />
          <path d="M56 70h21l24 55 24-55h19l-34 75H91Z" fill="currentColor" />
          <path
            d="M100 95V48m-13 13 13-13 13 13"
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}
export function Vaults({ feed }) {
  return (
    <>
      <div className="y-title">
        <h1>Vaults</h1>
        <Updated feed={feed} />
      </div>
      <p>
        Deposit USDC into a managed funding strategy. Inspect the holdings, fees and settlement history of each
        vault.
      </p>
      {(!feed || feed.partial) && (
        <p role="status" className="y-warn">
          {feed ? 'Some vaults are' : 'Vault data is'} unavailable.
        </p>
      )}
      <div className="y-vaults">
        {feed?.rows.map((v) => (
          <a key={v.slug} className={'y-card y-' + v.slug} href={'#yield/vaults/' + v.slug}>
            <Coin orchard={v.slug === 'orchard'} />
            <h2>
              USDC<span>{v.name}</span>
            </h2>
            <p>
              {share(v)} on {v.chain}
              <br />
              Trades on Derive
            </p>
            <strong>{usd(v.nav, 0)}</strong>
            <small>Total value</small>
            <div className="y-caption">
              {v.estApy30 == null ? (
                'No current yield estimate'
              ) : (
                <>
                  <b>{rate(v.estApy30)}</b> annualized at {fundingDays(v)}-day funding, before fees
                </>
              )}{' '}
              <span aria-hidden="true">→</span>
            </div>
          </a>
        ))}
      </div>
      <p className="y-muted">
        Funding can reverse. Leverage, trading costs and price differences can cause losses.
      </p>
    </>
  );
}

function useBalance(v, owner) {
  return useRead(
    async () => (owner ? (await import('../../terminal/yieldVaults.js')).vaultBalance(v, owner) : null),
    [owner, v.slug, v.contract],
  );
}

function VaultTicket({ v, owner, terminal, stale }) {
  const [mode, setMode] = useState('deposit');
  const { value: b, error, reload } = useBalance(v, owner);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  const deposit = mode === 'deposit';
  const unit = deposit ? 'USDC' : share(v);
  const balance = b?.[deposit ? 'usdc' : 'shares'];
  const estimate = v.price > 0 && +text > 0 ? (deposit ? +text / v.price : +text * v.price) : null;
  const instant = b?.instant && (deposit || v.chain === 'Arbitrum');
  const waiting = b?.[deposit ? 'pendingDeposit' : 'pendingRedeem'];
  const blocked = !b
    ? null
    : deposit && !b.enabled
      ? 'This vault is not taking deposits right now.'
      : deposit && !b.allowed
        ? 'This vault only takes deposits from approved wallets.'
        : +b.claimShares > 0 || +b.claimAssets > 0
          ? 'Claim what has settled first.'
          : +waiting > 0
            ? 'Your ' + (deposit ? 'deposit' : 'withdrawal') + ' is waiting to settle.'
            : null;
  const invalid =
    !b || blocked || b.paused || !(+text > 0) || +text > +balance || !Number.isFinite(+text) || (deposit && stale);
  async function submit(action) {
    if (busy) return;
    setBusy(true);
    setNotice('Checking wallet and vault…');
    const controller = (active.current = new AbortController());
    try {
      const { vaultAction } = await import('../../terminal/yieldVaults.js');
      const hash = await vaultAction(v, owner, action, text, controller.signal);
      if (hash) {
        setText('');
        setNotice('Confirmed · ' + hash);
        reload();
      } else setNotice('Review cancelled.');
    } catch (e) {
      setNotice(errorText(e));
      reload();
    } finally {
      setBusy(false);
    }
  }
  const actions = [
    ['claimShares', 'Claim shares', 'shares'],
    ['claimAssets', 'Claim USDC', 'USDC'],
    ['pendingDeposit', 'Cancel deposit', 'USDC'],
    ['pendingRedeem', v.chain === 'Ethereum' ? null : 'Cancel withdrawal', 'shares'],
  ];
  return (
    <section className="y-box y-ticket" aria-label="Deposit or withdraw">
      <Tabs
        label="Vault action"
        items={[
          ['deposit', 'Deposit'],
          ['withdraw', 'Withdraw'],
        ]}
        value={mode}
        onChange={(next) => {
          if (!busy) {
            setMode(next);
            setText('');
            setNotice('');
          }
        }}
      />
      <label htmlFor="vault-amount">You {mode}</label>
      <div className="y-input">
        <input
          id="vault-amount"
          inputMode="decimal"
          value={text}
          placeholder="0.00"
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value);
            setNotice('');
          }}
        />
        {unit}
      </div>
      {b && (
        <Pair label="Available">
          <button disabled={busy} onClick={() => setText(balance)}>
            {balance} · Max
          </button>
        </Pair>
      )}
      <Pair label="You get about">
        {estimate == null
          ? '—'
          : estimate.toLocaleString('en-US', { maximumFractionDigits: deposit ? 4 : 2 }) +
            (deposit ? ' shares' : ' USDC')}
      </Pair>
      <p>
        {instant
          ? 'This goes through right away at the current share price.'
          : deposit
            ? 'Your USDC joins the vault about twice a week, at that day’s share price. You can cancel until then. Come back afterwards to claim your shares.'
            : 'Withdrawals are paid about once a week, but can take up to 30 days. Your shares keep earning until then. Come back to claim your USDC.'}
      </p>
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>Retry</button>
        </p>
      )}
      {b?.paused && <p>Vault paused</p>}
      {!b?.paused && blocked && <p className="y-warn">{blocked}</p>}
      {deposit && stale && <p className="y-warn">Waiting for fresh vault data before deposits.</p>}
      {owner ? (
        <button className="y-primary" disabled={busy || invalid} onClick={() => submit(mode)}>
          {busy
            ? 'Checking…'
            : +text > +balance
              ? 'Insufficient balance'
              : 'Review ' + (deposit ? 'deposit' : 'withdrawal')}
        </button>
      ) : (
        <button className="y-primary" disabled={!terminal} onClick={terminal?.connect}>
          Connect wallet
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      {b && (
        <>
          <h3>Your deposit</h3>
          <Pair label="Worth now">{usd(+b.shares * v.price)}</Pair>
          {actions.map(([key, title, unit]) =>
            +b[key] > 0 ? (
              <div key={key}>
                <Pair label={key.startsWith('pending') ? 'Pending' : 'Claimable'}>
                  {b[key]} {unit}
                </Pair>
                {title && (
                  <button className="btn" disabled={busy} onClick={() => submit(key)}>
                    {title}
                  </button>
                )}
              </div>
            ) : null,
          )}
          <button onClick={reload} disabled={busy}>
            Refresh position
          </button>
        </>
      )}
    </section>
  );
}

function Fact({ label, value, note }) {
  return (
    <li>
      <span>{label}</span>
      <div>
        <b>{value}</b>
        <small>{note}</small>
      </div>
    </li>
  );
}

function Positions({ v }) {
  const rows = [
    ...(v.forwards || []).map((p) => ({ ...p, type: p.side === 'long' ? 'Long forward' : 'Short forward' })),
    ...(v.perps || []).map((p) => ({ ...p, type: p.units < 0 ? 'Short perp' : 'Long perp' })),
  ];
  if (!rows.length) return <p>No open positions reported.</p>;
  return (
    <div className="y-table" tabIndex={0} role="region" aria-label="Vault positions">
      <table>
        <thead>
          <tr>
            {['Market', 'Position', 'Expiry', 'Strike', 'Size', 'Funding', 'P&L'].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => (
            <tr key={i}>
              <td>{p.underlying}</td>
              <td>{p.type}</td>
              <td>{p.expiry ? date(p.expiry * 1000) : '—'}</td>
              <td>{p.strike ? usd(p.strike, 0) : '—'}</td>
              <td>{Math.abs(p.units)}</td>
              <td>{p.expiry ? '—' : usd(p.funding)}</td>
              <td>{usd(p.upnl)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Everything behind the numbers, for people who want to check them.
function Details({ v }) {
  const [field, setField] = useState('price');
  const open = (v.forwards?.length || 0) + (v.perps?.length || 0);
  return (
    <details className="y-box y-more">
      <summary>
        <h2>Details</h2>
        <small>
          {[usd(v.nav, 0) + ' in the vault', open + ' open positions', v.leverage.toFixed(1) + '× leverage'].join(
            ' · ',
          )}
        </small>
      </summary>
      <Metrics
        items={[
          ['Total value', usd(v.nav), 'Settled ' + usd(v.settled)],
          ['Share price', usd(v.price, 4), 'Settled ' + usd(v.settledPrice, 4)],
          ['Leverage', v.leverage.toFixed(2) + '×', 'Current exposure'],
        ]}
      />
      <h3>Live positions</h3>
      <Positions v={v} />
      <div className="y-title">
        <h3>History</h3>
        <Tabs
          label="History"
          items={[
            ['price', 'Share price'],
            ['nav', 'Total value'],
          ]}
          value={field}
          onChange={setField}
        />
      </div>
      <Chart
        points={v.history}
        field={field}
        format={(n) => usd(n, field === 'price' ? 4 : 2)}
        title={field === 'price' ? 'Share price' : 'Total value'}
      />
      <div className="y-columns">
        <section>
          <h3>What the vault holds</h3>
          {v.balances?.map((b, i) => (
            <Pair key={i} label={b.label}>
              {usd(b.usd)}
            </Pair>
          ))}
          <Pair label="Total">{usd(v.nav)}</Pair>
        </section>
        <section>
          <h3>Margin</h3>
          {v.margin?.map((m) => (
            <div key={m.account}>
              <Pair label={'Derive · ' + m.account}>{usd(m.equity)}</Pair>
              <Pair label="Initial margin">{usd(m.initial)}</Pair>
              <Pair label="Maintenance">{usd(m.maintenance)}</Pair>
              <Pair label="Above maintenance">{usd(m.equity - m.maintenance)}</Pair>
            </div>
          ))}
        </section>
        <section>
          <h3>Settlements</h3>
          <Pair label="Pending deposits">{v.queue?.deposits ?? '—'} USDC</Pair>
          <Pair label="Queued redemptions">{v.queue?.redemptions ?? '—'} shares</Pair>
          {v.settlements?.slice(0, 6).map((r, i) => (
            <Pair key={i} label={date(r.at) + ' · ' + r.kind}>
              {usd(r.amount)}
            </Pair>
          ))}
        </section>
        <section>
          <h3>Fees</h3>
          {['performance', 'management', 'entry', 'exit'].map((key) => (
            <Pair key={key} label={key[0].toUpperCase() + key.slice(1)}>
              {rate(v.fees?.[key])}
            </Pair>
          ))}
        </section>
      </div>
      <h3>Contracts and accounts</h3>
      {v.contracts?.map((c, i) => (
        <Pair key={i} label={c.label}>
          {c.address}
        </Pair>
      ))}
    </details>
  );
}

export function VaultDetail({ v, owner, terminal, stale }) {
  const orchard = v.slug === 'orchard';
  // every vault's shares started at $1
  const result = v.price > 0 ? v.price - 1 : null;
  const started = Math.min(...[...(v.settlements || []).map((r) => r.at), ...(v.history || []).map((h) => h.t)]);
  const fee = v.fees?.performance ?? v.performanceFee;
  return (
    <>
      <a href="#yield">← Vaults</a>
      <div className="y-vault-head">
        <Coin orchard={orchard} />
        <div>
          <h1>{v.name}</h1>
          <p>USDC vault on {v.chain}</p>
        </div>
      </div>
      <div className="y-detail y-open">
        <section className="y-box">
          <h2>
            {orchard ? 'Earn from trading on stocks, gold and oil' : 'Earn from trading on Bitcoin and Ethereum'}
          </h2>
          <p>
            Traders pay each other a fee, called funding, to hold their bets. The vault takes the side that gets
            paid and hedges the price, so most of its return comes from the fee.
          </p>
          <ul className="y-facts">
            <Fact
              label="Estimated rate"
              value={v.estApy30 == null ? '—' : rate(v.estApy30) + ' a year'}
              note={
                v.estApy30 == null
                  ? 'No estimate right now'
                  : 'If funding stays at its ' + fundingDays(v) + '-day average. Before fees.'
              }
            />
            <Fact
              label="Result so far"
              value={result == null ? '—' : (result > 0 ? '+' : '') + rate(result)}
              note={'Change in share price' + (Number.isFinite(started) ? ' since ' + date(started) : '')}
            />
            <Fact
              label="Getting money out"
              value="About a week"
              note="Up to 30 days if positions have to close first"
            />
            <Fact
              label="Fee"
              value={fee == null ? '—' : rate(fee) + ' of profit'}
              note={
                [v.fees?.management, v.fees?.entry, v.fees?.exit].some((n) => n > 0)
                  ? 'Other fees apply, see Details'
                  : 'No other fees'
              }
            />
            <Fact
              label="Risk"
              value={orchard ? 'Very high' : 'High'}
              note={
                'You can lose your deposit. The vault trades with ' +
                v.leverage.toFixed(1) +
                '× leverage' +
                (orchard ? ' in thin markets.' : '.')
              }
            />
          </ul>
          <Updated feed={{ updatedAt: v.updatedAt, stale }} />
        </section>
        <VaultTicket key={v.slug + owner} {...{ v, owner, terminal, stale }} />
      </div>
      <Details key={v.slug} v={v} />
    </>
  );
}
