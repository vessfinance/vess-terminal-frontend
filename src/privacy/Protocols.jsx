import { useEffect, useState } from 'react';
import { read } from './routes.js';
import { tacitOrigin } from './TacitVault.jsx';

// Only reviewed origins may receive wallet interactions. Never load URLs from the feed.
export const apps = {
  alpend: {
    name: 'Alpend',
    network: 'Canton · Lending',
    origin: 'https://app.alpend.com',
    description: 'Supply, borrow and manage loans with a whitelisted Loop wallet. Access is permissioned.',
  },
  'privacy-cash': {
    name: 'Privacy Cash',
    network: 'Private transfers',
    origin: 'https://www.privacycash.org',
    description: 'Send, swap or bridge on supported networks. Check the destination and fees before signing.',
  },
  hinkal: {
    name: 'Hinkal',
    network: 'Shielded accounts',
    origin: 'https://app.hinkal.pro',
    description: 'Use your Hinkal wallet and its recovery settings. Check the selected network before depositing.',
  },
  umbra: {
    name: 'Umbra Cash',
    network: 'Stealth payments',
    origin: 'https://app.umbra.cash',
    description:
      'Set up a stealth address, send a payment or withdraw received funds. Transfer amounts are public.',
  },
};

export function ProviderPanel({ app }) {
  const [status, setStatus] = useState('review');
  useEffect(() => {
    if (status !== 'loading') return;
    const id = setTimeout(() => setStatus('slow'), 20000);
    return () => clearTimeout(id);
  }, [status]);
  if (status !== 'review')
    return (
      <>
        <p role="status">
          {status === 'loading'
            ? 'Loading ' + app.name + '…'
            : status === 'slow'
              ? 'The provider is taking longer than expected. Check your account before retrying.'
              : 'Blank panel or missing wallet? Your browser or the provider may block embedded access.'}
        </p>
        <iframe
          onLoad={() => setStatus('loaded')}
          title={app.name + ' app'}
          src={app.origin + (app.path ?? '/')}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin allow-forms"
        />
      </>
    );
  return (
    <div className="pv-box">
      <h2>{app.name}</h2>
      <p>{app.description}</p>
      <p>
        This panel loads <strong>{app.origin}</strong>. The provider sees your IP and handles wallet requests.
        Verify the domain in your wallet. Never enter a seed phrase or private key.
      </p>
      <p>
        Some wallets block embedded connections. Check your provider account for pending actions before retrying.
      </p>
      <button className="cta" onClick={() => setStatus('loading')}>
        Load {app.name} app
      </button>
    </div>
  );
}

const routes = new Map([
  ['tacit', [tacitOrigin ? 'Borrow' : 'Market status', 'credit']],
  ['alpend', ['Lend & borrow', 'credit/alpend']],
  ['paradex-spot', ['Trade spot', 'swap/spot']],
  ['paradex-options', ['Trade options', 'options']],
  ['paradex-perps', ['Trade perps', 'perps']],
  ['near-intents', ['Confidential quote', 'swap']],
  ['bungee-bridge-aggregator', ['Bridge', 'swap']],
  ['bungee-dex', ['Swap', 'swap']],
  ['railgun', ['Shield & manage', 'credit/railgun']],
  ['zama', ['Shield USDT', 'credit/zama']],
  ['hinkal', ['Shielded account', 'credit/hinkal']],
  ['privacy-cash', ['Transfers', 'swap']],
  ['privacy-pools-v2', ['Relayer assets', 'swap']],
  ['renegade', ['Check markets', 'swap']],
  ['namada-shielded-pools', ['Check channels', 'swap']],
  ['penumbra-dex', ['Check route', 'swap']],
]);
const tvl = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});
export function Protocols() {
  const [feed, setFeed] = useState(null),
    [query, setQuery] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    try {
      const data = await read('/api/privacy/protocols');
      if (
        !Array.isArray(data.protocols) ||
        !data.protocols.length ||
        !data.protocols.every(
          (p) =>
            typeof p?.name === 'string' &&
            typeof p.slug === 'string' &&
            typeof p.category === 'string' &&
            Array.isArray(p.chains) &&
            p.chains.every((c) => typeof c === 'string') &&
            (p.tvl == null || Number.isFinite(p.tvl)),
        )
      )
        throw Error();
      setFeed(data);
    } catch {
      setError(
        feed
          ? 'Refresh failed. Showing the previous list.'
          : 'Directory unavailable. You can still use the markets above.',
      );
    } finally {
      setBusy(false);
    }
  }
  const list = feed?.protocols.filter((p) =>
    [p.name, p.category, ...p.chains, routes.get(p.slug)?.[0]]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <section className="panel pv-directory" aria-label="DefiLlama protocols">
      <div className="panel-h">
        <h2>Privacy protocols</h2>
        <button className="btn btn-sm" onClick={load} disabled={busy}>
          {busy ? 'Loading…' : feed ? 'Refresh protocols' : 'Load DefiLlama protocols'}
        </button>
      </div>
      <div className="pv-directory-body">
        <p>
          DefiLlama’s Privacy category and selected related markets. Listings include separate versions and
          inactive protocols. Only supported actions open in Vess.
        </p>
        {error && <p role="alert">{error}</p>}
        {feed && (
          <>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search privacy protocols"
              placeholder="Search by protocol, network or action"
            />
            <div role="status" className="pv-note">
              {list.length} of {feed.protocols.length} listings ·{' '}
              {feed.protocols.filter((p) => p.category === 'Privacy').length} in Privacy
              {feed.stale ? ' · Cached data' : ''}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Protocol</th>
                    <th>Networks</th>
                    <th>TVL</th>
                    <th>In Vess</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => {
                    const route = routes.get(p.slug);
                    return (
                      <tr key={p.slug}>
                        <td>
                          {p.name}
                          <div className="pv-note">{p.category}</div>
                        </td>
                        <td>{p.chains.join(', ') || '—'}</td>
                        <td className="num">{p.tvl == null ? '—' : tvl.format(p.tvl)}</td>
                        <td>
                          {route ? (
                            <a className="link" href={'#' + route[1]}>
                              {route[0]}
                            </a>
                          ) : (
                            <span className="muted">Data only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
