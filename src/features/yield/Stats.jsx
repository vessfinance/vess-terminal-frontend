import { useEffect, useState } from 'react';
import Coin from '../../components/Coin.jsx';
import { Figure } from '../../components/motion.jsx';
import { Bone, Fold, Head, Line, Section } from '../../components/ui.jsx';
import { bookOf } from '../../terminal/yieldStats.js';
import { dollars, fmtUsd, shortDate } from '../../terminal/format.js';
import { assetName, venue } from './common.js';

const out = { target: '_blank', rel: 'noopener noreferrer', className: 'text' };
const deriveUrl = (method, query) =>
  'https://api.derive.xyz/v3/public/' + method + '?' + new URLSearchParams(query);
const part = (share) => (share > 0 && share < 0.005 ? '<1%' : Math.round(share * 100) + '%');

function Shares({ first, rows }) {
  return (
    <>
      <div className="share head" aria-hidden="true">
        <span>{first}</span>
        <span>Share</span>
        <span>Size</span>
        <span />
      </div>
      {rows.map((r) => (
        <div className="share" key={r.name}>
          <b className={r.icon ? 'with-icon' : undefined}>
            {r.icon && <Coin symbol={r.icon} />}
            {r.name}
          </b>
          <i aria-hidden="true">
            <i style={{ width: r.share * 100 + '%' }} />
          </i>
          <Figure rise as="span">
            {fmtUsd(r.value)}
          </Figure>
          <Figure rise as="span">
            {part(r.share)}
          </Figure>
        </div>
      ))}
    </>
  );
}

function SharesBones({ first, icon, shares = [72, 48, 30, 16] }) {
  return (
    <div aria-hidden="true">
      <div className="share head">
        <span>{first}</span>
        <span>Share</span>
        <span>Size</span>
        <span />
      </div>
      {shares.map((share, i) => (
        <div className="share" key={share}>
          <b className={icon && 'with-icon'}>
            {icon && <Bone kind="round" />}
            <Bone w={['3em', '3.6em', '2.6em', '3.2em'][i % 4]} />
          </b>
          <i>
            <Bone w={share + '%'} />
          </i>
          <span>
            <Bone w="3.4em" />
          </span>
          <span>
            <Bone w="2em" />
          </span>
        </div>
      ))}
    </div>
  );
}

function Positions({ book }) {
  const [open, setOpen] = useState(false);
  const rows = [...book.rows].sort((a, b) => b.notional - a.notional);
  return (
    <Section
      title="Open positions"
      action={
        <button type="button" className="text" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Close' : 'See all ' + rows.length}
        </button>
      }
    >
      <Fold open={open}>
        <Head columns={['Market', 'Held by', 'Ends', 'Units', 'Size']} />
        {rows.map((r, i) => (
          <Line
            key={i}
            icon={r.asset}
            name={assetName(r.asset)}
            detail={
              r.side === 'long'
                ? 'Long forward, short perp'
                : r.side === 'short'
                  ? 'Short forward, long perp'
                  : null
            }
            cells={[
              r.vault ? r.vault.name + ' vault' : 'Own account, ' + venue(r.venue),
              shortDate(r.expiry),
              r.units.toLocaleString('en-US', { maximumFractionDigits: 3 }),
              fmtUsd(r.notional),
            ]}
          />
        ))}
      </Fold>
      {book.unlisted > 0 && (
        <p className="why">{book.unlisted} more are open without a recorded size, so they are not counted here.</p>
      )}
    </Section>
  );
}

function Proof({ vaults }) {
  const [open, setOpen] = useState(false);
  return (
    <Section title="The vaults">
      <Head columns={['Vault', 'Platform', 'Network', 'Total value', 'Leverage']} />
      {vaults.map((v) => (
        <Line
          key={v.slug}
          name={v.name}
          cells={['Derive', v.chain, dollars(v.nav), v.leverage > 0 ? v.leverage.toFixed(2) + '×' : 'None']}
          onClick={() => (location.hash = '#yield/vaults/' + v.slug)}
          aria-label={'Open ' + v.name + ' vault'}
        />
      ))}
      <div className="offer">
        <p>Vault money sits in public Safes. Anyone can check it.</p>
        <button type="button" className="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide the contracts' : 'See the contracts'}
        </button>
      </div>
      <Fold open={open}>
        {vaults.map((v) => {
          const chain = v.chain.toLowerCase();
          const safe = v.contracts?.find(
            (c) => c.label.startsWith('Vault Safe') && (c.chain || 'ethereum') === chain,
          );
          const explorer = chain === 'arbitrum' ? 'https://arbiscan.io' : 'https://etherscan.io';
          return (
            <div className="offer" key={v.slug}>
              <p>{v.name}</p>
              <div className="links">
                {v.contract && (
                  <a {...out} href={explorer + '/address/' + v.contract}>
                    Vault contract
                  </a>
                )}
                {safe && (
                  <a {...out} href={explorer + '/address/' + safe.address}>
                    Safe on {v.chain}
                  </a>
                )}
                {v.margin?.map((m) => (
                  <a key={m.account} {...out} href={deriveUrl('margin_watch', { subaccount_id: m.account })}>
                    Derive account {m.account}
                  </a>
                ))}
              </div>
            </div>
          );
        })}
      </Fold>
    </Section>
  );
}

export default function Stats({ feed, feedLoading, refresh, revision }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      let body;
      try {
        const res = await fetch('/api/yield/stats', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        });
        if (!res.ok) throw Error();
        body = await res.json();
        if (!controller.signal.aborted) setData(body);
      } catch {
        if (!controller.signal.aborted) setData(null);
      }
      if (controller.signal.aborted) return;
      setLoading(false);
      // A source that is still waking up is asked again soon, not in a minute.
      timer = setTimeout(load, body?.stats && body.volume ? 60000 : 5000);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [revision]);

  const { stats, volume } = data || {};
  const vaults = feed?.vaults;
  if (loading || (feedLoading && !feed))
    return (
      <>
        <span className="sr-only" role="status">
          Loading stats.
        </span>
        <div className="pair totals" aria-hidden="true">
          {['Deposited and open', 'Open positions'].map((name, i) => (
            <div key={name}>
              <span className="caption">{name}</span>
              <strong>
                <Bone w={i ? '1.1em' : undefined} />
              </strong>
              <p>
                <Bone w="13em" />
              </p>
            </div>
          ))}
        </div>
        <Section title="What is being traded">
          <SharesBones first="Market" icon shares={[72, 48, 30, 16, 9, 5]} />
        </Section>
        <Section title="When it settles">
          <SharesBones first="Date" />
        </Section>
      </>
    );
  const book = bookOf(stats, vaults?.rows);
  const missing = [
    (!vaults || vaults.partial) && 'Some vaults are missing from these totals.',
    !stats && 'Positions held in people’s own accounts are missing from these totals.',
  ].filter(Boolean);
  const slices = (items, name, icon) =>
    items.map((s) => ({ icon: icon && s.key, name: name(s.key), value: s.notional, share: s.share }));
  return (
    <>
      <div className="pair totals">
        <div>
          <span className="caption">Deposited and open</span>
          <Figure rise>{vaults || stats ? dollars(book.total) : '—'}</Figure>
          <p>{stats ? 'in vaults and positions that are open now' : 'in vaults now'}</p>
        </div>
        <div>
          <span className="caption">Open positions</span>
          <Figure rise>{vaults || stats ? String(book.rows.length + book.unlisted) : '—'}</Figure>
          <p>
            worth at least {fmtUsd(book.notional)}
            {stats ? ', ' + stats.positions.total + ' opened so far' : ''}
          </p>
        </div>
      </div>
      {missing.length > 0 && (
        <div className="offer">
          <p className="why" role="status">
            {missing.join(' ')}
          </p>
          <button type="button" className="text" onClick={refresh}>
            Try again
          </button>
        </div>
      )}
      {book.rows.length > 0 && (
        <>
          <Section title="What is being traded">
            <Shares first="Market" rows={slices(book.assets, assetName, true)} />
          </Section>
          <Section title="When it settles">
            <Shares first="Date" rows={slices(book.expiries, shortDate)} />
          </Section>
          <Positions book={book} />
        </>
      )}
      {volume?.total > 0 && (
        <Section title="Volume on Derive">
          <p className="why">
            {fmtUsd(volume.total)} so far, {fmtUsd(volume.last28)} of it in the past 28 days. Counted by Derive.
          </p>
          <Shares
            first="Market"
            rows={volume.assets.slice(0, 5).map((a) => ({
              icon: a.asset,
              name: assetName(a.asset),
              value: a.volume,
              share: a.volume / volume.total,
            }))}
          />
        </Section>
      )}
      {vaults?.rows.length > 0 && <Proof vaults={vaults.rows} />}
    </>
  );
}
