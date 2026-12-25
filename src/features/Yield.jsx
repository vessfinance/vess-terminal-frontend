import { useEffect, useState, useSyncExternalStore } from 'react';
import { accountStore } from '../terminal/stores.js';
import { Explore, MarketDetail } from './yield/Markets.jsx';
import { Stats } from './yield/Stats.jsx';
import { Vaults, VaultDetail } from './yield/Vaults.jsx';
import '../styles/yield.css';

function Guide() {
  return (
    <>
      <h1>How Yield works</h1>
      <div className="y-columns">
        <section className="y-box">
          <h2>Managed vaults</h2>
          <p>
            Pick a vault and review its positions, leverage, fees and chain. Connect your wallet and enter a USDC
            amount. Vess asks for approval only when the current allowance is too low.
          </p>
          <p>
            For queued deposits, return after settlement to claim shares. Withdraw by entering shares, then claim
            USDC after the curator settles the request. Open positions and vault balances are on Home.
          </p>
        </section>
        <section className="y-box">
          <h2>Individual markets</h2>
          <p>
            A call and a put with the same strike and expiry form a forward. The opposite perpetual offsets the
            price movement. Funding changes over time and can fall short of trading costs.
          </p>
          <p>
            Positions open in your own Derive or Paradex account. On Derive, orders fill in slices at the better of
            a market maker&apos;s quote and the order book, never below the median price of the last 30 minutes.
            They can fill in part. What fills stays hedged.
          </p>
        </section>
        <section className="y-box">
          <h2>Trading key</h2>
          <p>
            You register a key that can trade one Derive account and can&apos;t withdraw. It is stored in this
            browser. The Lockstep keeper uses a copy to work your order. With auto-close on, it keeps that copy
            until the position ends.
          </p>
          <p>You can turn auto-close off on Home, which deletes the keeper&apos;s copy.</p>
        </section>
        <section className="y-box">
          <h2>Closing</h2>
          <p>
            With auto-close, the keeper closes the perpetual while the options settle. It can also reopen above an
            APY you choose. With alerts only, you close the perpetual yourself or it stays open unhedged.
          </p>
          <p>
            Close now sells the forward back in slices with a price floor. What doesn&apos;t fill stays hedged.
          </p>
        </section>
      </div>
      <section className="y-box">
        <h2>What can go wrong</h2>
        <p>
          Leverage magnifies losses. Your position can be liquidated before expiry. Spreads, incomplete liquidity,
          smart contract failures and bridge delays can reduce the amount you recover. Market estimates use
          historical data and can differ from executable quotes.
        </p>
      </section>
    </>
  );
}

export default function Yield({ hash, terminal }) {
  const owner = useSyncExternalStore(accountStore.subscribe, accountStore.get);
  const [, section = 'vaults', slug] = hash.split('/');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      let nextCheck = 30000;
      setLoading(true);
      try {
        const res = await fetch('/api/yield/lockstep', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (!res.ok) throw Error();
        const body = await res.json();
        if (!body.vaults && !body.markets) throw Error();
        if (body.vaults?.stale || body.markets?.stale) nextCheck = 10000;
        if (!controller.signal.aborted) setData(body);
      } catch {
        if (!controller.signal.aborted) setData(null);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, nextCheck);
        }
      }
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);

  const v = data?.vaults?.rows.find((v) => v.slug === slug);
  const row = data?.markets?.rows.find((r) => r.slug === slug);
  const missing = (
    <p role="status">
      This listing is currently unavailable. <a href={'#yield/' + section}>Back to listings</a>
    </p>
  );
  return (
    <div className="yield-page">
      <div className="y-nav">
        <nav aria-label="Yield">
          {[
            ['vaults', 'Vaults'],
            ['explore', 'Explore'],
            ['stats', 'Stats'],
            ['guide', 'How it works'],
          ].map(([key, label]) => (
            <a
              key={key}
              href={key === 'vaults' ? '#yield' : '#yield/' + key}
              aria-current={section === key ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <button className="btn btn-sm" disabled={loading} onClick={() => setRefresh((x) => x + 1)}>
          {loading ? 'Updating…' : 'Refresh'}
        </button>
      </div>
      {section === 'guide' ? (
        <Guide />
      ) : section === 'stats' ? (
        <Stats feed={data} feedLoading={loading} refresh={refresh} />
      ) : !data ? (
        <p className="y-box" role="status">
          {loading ? 'Loading vaults and markets…' : 'Lockstep data is unavailable. Try refreshing.'}
        </p>
      ) : section === 'explore' ? (
        slug ? (
          row ? (
            <MarketDetail key={slug} row={row} feed={data.markets} owner={owner} terminal={terminal} />
          ) : (
            missing
          )
        ) : (
          <Explore feed={data.markets} />
        )
      ) : slug ? (
        v ? (
          <VaultDetail key={slug} v={v} owner={owner} terminal={terminal} stale={data.vaults.stale} />
        ) : (
          missing
        )
      ) : (
        <Vaults feed={data.vaults} />
      )}
    </div>
  );
}
