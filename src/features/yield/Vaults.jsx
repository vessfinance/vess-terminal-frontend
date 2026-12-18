import { useState, useRef, useEffect } from 'react';
import { rate, usd, date, Updated, Metrics, Pair, Tabs, Chart, useRead, errorText } from './Shared.jsx';

const share = (v) => (v.slug === 'orchard' ? 'orchardUSDC' : 'lockstepUSDC');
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
                  <b>{rate(v.estApy30)}</b> annualized at 30-day funding, before fees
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

export function Holding({ v, owner }) {
  const { value: b, error, reload } = useBalance(v, owner);
  return (
    <div className="y-box">
      <div className="y-title">
        <h3>
          {v.name} · {v.chain}
        </h3>
        <a href={'#yield/vaults/' + v.slug}>Manage →</a>
      </div>
      {error ? (
        <button className="btn" onClick={reload}>
          Retry balance
        </button>
      ) : !b ? (
        <p>Checking shares…</p>
      ) : (
        <>
          <Pair label="Shares">
            {b.shares} {share(v)}
          </Pair>
          <Pair label="Pending">
            {b.pendingDeposit} USDC · {b.pendingRedeem} shares
          </Pair>
          <Pair label="Ready to claim">
            {b.claimShares} shares · {b.claimAssets} USDC
          </Pair>
        </>
      )}
    </div>
  );
}

function VaultTicket({ v, mode, setMode, owner, terminal, stale }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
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
  const invalid =
    !b ||
    b.paused ||
    !(+text > 0) ||
    +text > +balance ||
    !Number.isFinite(+text) ||
    (deposit && (!b.enabled || stale));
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
    <dialog
      ref={dialog}
      className="y-ticket y-drawer"
      aria-label="Vault transaction"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) setMode(null);
      }}
    >
      <div className="y-title">
        <div>
          <h3>{v.name}</h3>
          <small>
            {share(v)} · {v.chain}
          </small>
        </div>
        <button aria-label="Close vault ticket" disabled={busy} onClick={() => setMode(null)}>
          ×
        </button>
      </div>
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
          autoFocus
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
      <Pair label={deposit ? 'Estimated shares' : 'Estimated USDC'}>
        {estimate == null ? '—' : estimate.toLocaleString('en-US', { maximumFractionDigits: 6 })}
      </Pair>
      <Pair label="Current share value">{usd(v.price, 4)}</Pair>
      <Pair label="Settlement">{!b ? 'Check on connection' : instant ? 'Immediate' : 'Curator queue'}</Pair>
      <p>
        Estimates use current marks. The final price can change. Queued requests require a claim after settlement.
      </p>
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>Retry</button>
        </p>
      )}
      {b?.paused && <p>Vault paused</p>}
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
          <h3>Your position</h3>
          <Pair label="Wallet shares">{b.shares}</Pair>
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
    </dialog>
  );
}

export function VaultDetail({ v, owner, terminal, stale }) {
  const [mode, setMode] = useState(null);
  const [field, setField] = useState('price');
  const orchard = v.slug === 'orchard';
  return (
    <>
      <a href="#yield">← Vaults</a>
      <div className="y-title">
        <div className="y-vault-head">
          <Coin orchard={orchard} />
          <div>
            <h1>
              {v.name} · {orchard ? 'Orchard USDC' : 'Delta-neutral funding'}
            </h1>
            <p>
              {share(v)} · {v.chain} · Derive
            </p>
          </div>
        </div>
        <div className="y-actions">
          <button className="y-primary" onClick={() => setMode('deposit')}>
            Deposit
          </button>
          <button className="btn" onClick={() => setMode('withdraw')}>
            Withdraw
          </button>
        </div>
      </div>
      {mode && <VaultTicket key={v.slug + owner} {...{ v, owner, terminal, stale, mode, setMode }} />}
      <div className="y-box y-split">
        <div>
          <small>Strategy</small>
          <p>
            {orchard ? 'Equities, indices and commodities' : 'BTC and ETH'} options form a forward. A perpetual
            offsets its price exposure on Derive.
          </p>
        </div>
        <div>
          <small>Entry and exit</small>
          <p>
            {orchard
              ? 'The strategy can switch sides as funding changes. Thin markets can increase costs.'
              : 'The vault compares funding against carry and may roll the hedge at expiry.'}
          </p>
        </div>
        <div>
          <small>Risk</small>
          <p>
            Leverage increases liquidation risk. Returns depend on funding, execution and venue solvency.
            {v.chain === 'Arbitrum' ? ' Funds also cross a bridge.' : ''}
          </p>
        </div>
      </div>
      <Metrics
        items={[
          ['Total value', usd(v.nav), 'Settled ' + usd(v.settled)],
          ['Share price', usd(v.price, 4), 'Settled ' + usd(v.settledPrice, 4)],
          ['30-day funding estimate', rate(v.estApy30), 'Annualized before fees'],
          ['Leverage', v.leverage.toFixed(2) + '×', 'Current exposure'],
        ]}
      />
      <Updated feed={{ updatedAt: v.updatedAt, stale }} />
      <div className="y-columns">
        <section className="y-box">
          <h2>What the vault holds</h2>
          {v.balances?.map((b, i) => (
            <Pair key={i} label={b.label}>
              {usd(b.usd)}
            </Pair>
          ))}
          <Pair label="Total">{usd(v.nav)}</Pair>
        </section>
        <section className="y-box">
          <h2>Margin</h2>
          {v.margin?.map((m) => (
            <div key={m.account}>
              <Pair label={'Derive · ' + m.account}>{usd(m.equity)}</Pair>
              <Pair label="Initial margin">{usd(m.initial)}</Pair>
              <Pair label="Maintenance">{usd(m.maintenance)}</Pair>
              <Pair label="Above maintenance">{usd(m.equity - m.maintenance)}</Pair>
            </div>
          ))}
        </section>
      </div>
      <h2>Positions</h2>
      <div className="y-columns">
        {v.forwards?.map((p, i) => (
          <div className="y-box" key={i}>
            <h3>
              {p.underlying} · {date(p.expiry * 1000)} · {p.side} forward
            </h3>
            <Pair label="Strike">{usd(p.strike)}</Pair>
            <Pair label="Size">{p.units}</Pair>
            <Pair label="Unrealized P&L">{usd(p.upnl)}</Pair>
          </div>
        ))}
        {v.perps?.map((p) => (
          <div className="y-box" key={p.underlying}>
            <h3>
              {p.underlying} · {p.units < 0 ? 'Short' : 'Long'} perpetual
            </h3>
            <Pair label="Size">{Math.abs(p.units)}</Pair>
            <Pair label="Funding received">{usd(p.funding)}</Pair>
            <Pair label="Unrealized P&L">{usd(p.upnl)}</Pair>
          </div>
        ))}
      </div>
      {!v.forwards?.length && !v.perps?.length && <p>No open positions reported.</p>}
      <section className="y-box">
        <div className="y-title">
          <h2>History</h2>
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
          title="Vault marks"
        />
      </section>
      <div className="y-columns">
        <section className="y-box">
          <h2>Settlements</h2>
          <Pair label="Pending deposits">{v.queue?.deposits ?? '—'} USDC</Pair>
          <Pair label="Queued redemptions">{v.queue?.redemptions ?? '—'} shares</Pair>
          {v.settlements?.slice(-6).map((r, i) => (
            <Pair key={i} label={date(r.at) + ' · ' + r.kind}>
              {usd(r.amount)}
            </Pair>
          ))}
        </section>
        <section className="y-box">
          <h2>Fees</h2>
          {['performance', 'management', 'entry', 'exit'].map((key) => (
            <Pair key={key} label={key}>
              {rate(v.fees?.[key])}
            </Pair>
          ))}
        </section>
      </div>
      <details className="y-box">
        <summary>Contracts and accounts</summary>
        {v.contracts?.map((c, i) => (
          <Pair key={i} label={c.label}>
            {c.address}
          </Pair>
        ))}
      </details>
    </>
  );
}
