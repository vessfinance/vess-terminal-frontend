import { useState, useRef } from 'react';
import { ethers } from 'ethers';
import TacitVault, { tacitOrigin } from './TacitVault.jsx';
import RailgunShield from './RailgunShield.jsx';
import RailgunTools from './RailgunTools.jsx';
import { apps, ProviderPanel, Protocols } from './Protocols.jsx';
import Perps from './PrivatePerps.jsx';
import { read } from './routes.js';
import { privacyPools, namadaRoutes, penumbra, aztec, renegade } from './providers.js';
import PrivateSwap from './PrivateSwap.jsx';
import './privacy.css';

function External({ href, children }) {
  return (
    <a href={href} className="pv-external" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}
function Lookup({ label, load }) {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    try {
      setData(await load());
    } catch {
      setData('Currently unavailable. No wallet request was made.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={refresh}>
        {busy ? 'Checking…' : label}
      </button>
      <div role="status" className="pv-note">
        {Array.isArray(data) ? (
          <dl>
            {data.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          data
        )}
      </div>
    </>
  );
}
async function tacit() {
  const r = await read('/api/privacy/tacit');
  if (!Number.isSafeInteger(r.attestedHeight) || !Number.isSafeInteger(r.confirmations)) throw Error();
  return (
    (r.ready ? 'Relay online' : 'Relay unavailable') +
    ' · BTC block ' +
    r.attestedHeight.toLocaleString() +
    ' · ' +
    r.confirmations +
    ' confirmations required.'
  );
}
function WalletAction({ name, action, route = 'borrow', app }) {
  const dialog = useRef(null);
  const [open, setOpen] = useState(false);
  const tacit = name === 'Tacit';
  return (
    <>
      <button
        aria-label={action}
        className={tacit && route === 'borrow' ? 'cta' : 'btn btn-sm'}
        disabled={tacit && !tacitOrigin}
        onClick={() => {
          setOpen(true);
          dialog.current.showModal();
        }}
      >
        {action}
      </button>
      <dialog className="pc-wallet pv panel" ref={dialog} aria-label={name} onClose={() => setOpen(false)}>
        <div className="panel-h">
          <h2>
            {name} · {tacit ? tacitOrigin : (app?.origin ?? 'Shield tokens')}
          </h2>
          <button className="btn btn-sm" onClick={() => dialog.current.close()}>
            Close
          </button>
        </div>
        {open &&
          (tacit ? (
            <TacitVault route={route} />
          ) : app ? (
            <ProviderPanel app={app} />
          ) : (
            name === 'RAILGUN' && <RailgunShield />
          ))}
      </dialog>
    </>
  );
}

function AppCard({ app }) {
  return (
    <section className="pv-box">
      <small>{app.network} · Provider app</small>
      <h2>{app.name}</h2>
      <p>{app.description}</p>
      <WalletAction name={app.name} action={'Open ' + app.name} app={app} />
    </section>
  );
}
function Pools() {
  return (
    <section className="pv-box">
      <small>Private transfers · External</small>
      <h2>Privacy Pools</h2>
      <p>
        Check relayer support for private transfers. Some tokens are swap inputs only. Review eligibility and save
        your recovery information before depositing.
      </p>
      <Lookup label="Relayer assets" load={privacyPools} />
      <External href="https://v2.privacypools.com/">Open Privacy Pools</External>
    </section>
  );
}
function Protect() {
  const [hash, setHash] = useState('');
  return (
    <section className="pv-box">
      <small>Ethereum · Submission privacy</small>
      <h2>Flashbots Protect</h2>
      <p>
        For transfers already sent through Protect. Mempool protection ends at inclusion. Checking shares this hash
        with Vess and Flashbots.
      </p>
      <label>
        Transaction hash
        <input
          autoComplete="off"
          spellCheck="false"
          placeholder="0x…"
          value={hash}
          onChange={(e) => setHash(e.target.value.trim())}
        />
      </label>
      <Lookup
        key={hash}
        label="Check Protect status"
        load={async () => {
          if (!ethers.isHexString(hash, 32)) return 'Enter a 32-byte transaction hash.';
          const result = await read('/api/privacy/flashbots', { hash });
          if (result.status === 'UNKNOWN') return 'No recent record. Protect retains status for about 45 minutes.';
          return result.status + (result.seenInMempool ? ' · Also seen in the public mempool.' : '');
        }}
      />
      <External href="https://docs.flashbots.net/flashbots-protect/quick-start">Configure your wallet</External>
    </section>
  );
}
function OtherNetworks() {
  return (
    <>
      <h2 className="pv-heading">Other networks and venues</h2>
      <div className="pv-grid">
        {tacitOrigin && (
          <section className="pv-box">
            <small>Private DeFi</small>
            <h2>Tacit</h2>
            <p>Use your Tacit wallet inside Vess. Check the privacy setting on the swap before signing.</p>
            <WalletAction name="Tacit" action="Open Tacit swaps" route="swap" />
          </section>
        )}
        <section className="pv-box">
          <small>Private balances · 5 networks</small>
          <h2>RAILGUN</h2>
          <p>Shield tokens to a backed-up 0zk address. Public deposits disclose the source and amount.</p>
          <WalletAction name="RAILGUN" action="Shield USDC" />
          <a href="#credit/railgun" className="link">
            All RAILGUN tools →
          </a>
        </section>
        {tacitOrigin && (
          <section className="pv-box">
            <small>Ethereum · Tacit</small>
            <h2>Starfish</h2>
            <p>Deposit, send or withdraw in the private pool. Entry and exit transfers are public.</p>
            <WalletAction name="Tacit" action="Open Starfish" route="starfish" />
          </section>
        )}
        <AppCard app={apps['privacy-cash']} />
        <AppCard app={apps.hinkal} />
        <AppCard app={apps.umbra} />
        <section className="pv-box">
          <small>Ethereum · External bridge</small>
          <h2>Aztec</h2>
          <p>
            Check the Alpha rollup before using Shield. Deposits and exits are public on Ethereum. You need an
            Aztec wallet to manage private funds.
          </p>
          <Lookup label="Verify Aztec network" load={aztec} />
          <External href="https://shield.human.tech/">Open Shield</External>
        </section>
        <section className="pv-box">
          <small>IBC · External</small>
          <h2>Namada</h2>
          <p>
            Check registered direct channels and gas tokens before using Namadillo. Verify the route in your Namada
            wallet. Crossing chains can reveal transfers.
          </p>
          <Lookup label="Find IBC channels" load={namadaRoutes} />
          <External href="https://app.namada.net/">Open Namadillo</External>
        </section>
        <section className="pv-box">
          <small>Dark pool · Read only</small>
          <h2>Renegade</h2>
          <p>
            Check the Arbitrum contract and token registry. A listing does not guarantee a match. Vess has no
            authenticated order route.
          </p>
          <Lookup label="Check Arbitrum markets" load={renegade} />
          <External href="https://renegade.fi/">About Renegade</External>
        </section>
        <section className="pv-box">
          <small>IBC · Unavailable</small>
          <h2>Penumbra</h2>
          <p>
            The documented swap app was unavailable. Check the Penumbra client on Osmosis before considering an IBC
            transfer.
          </p>
          <Lookup label="Check Penumbra route" load={penumbra} />
          <External href="https://guide.penumbra.zone/usage/web/swap">Swap guide</External>
        </section>
        <Pools />
        <Protect />
      </div>
    </>
  );
}

const markets = [
  {
    id: 'tacit',
    name: 'Tacit',
    action: 'Borrow cUSD',
    title: 'Borrow against Bitcoin',
    network: 'Bitcoin',
    description: 'Lock BTC at an address you control. Mint cBTC and use it as collateral for a cUSD loan.',
  },
  {
    id: 'zama',
    name: 'Zama',
    action: 'Shield USDT',
    title: 'Shield tokens',
    network: 'Ethereum',
    description:
      'Convert USDT to confidential cUSDT in the same wallet. Your address and the amount you wrap stay public.',
  },
  {
    id: 'hinkal',
    name: 'Hinkal',
    action: 'Private account',
    title: 'Shielded account',
    network: 'Multi-chain',
    description:
      'Connect inside Hinkal to manage a private account. Check the selected network and recovery settings before depositing.',
  },
  {
    id: 'railgun',
    name: 'RAILGUN',
    action: 'Shield & manage',
    title: 'RAILGUN',
    network: '5 networks',
  },
  {
    id: 'alpend',
    name: 'Alpend',
    action: 'Lend & borrow',
    title: 'Private lending',
    network: 'Canton',
    description: 'Supply assets, borrow and manage positions with an approved Loop wallet.',
  },
];
function Credit({ market }) {
  const current = markets.find((m) => m.id === market) ?? markets[0];
  const { id, name, title, network, description } = current;
  const app = apps[id];
  return (
    <div className="private-credit" data-market={id}>
      <nav aria-label="Credit providers">
        {markets.map((m) => (
          <a key={m.id} href={'#credit/' + m.id} aria-current={m === current ? 'page' : undefined}>
            <img width="36" height="36" alt="" src={'/privacy/' + m.id + '.webp'} />
            <span>
              {m.name}
              <span>{m.action}</span>
            </span>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.6" fill="none" />
            </svg>
          </a>
        ))}
      </nav>
      <section className="pc-market" key={id} aria-label={id === 'tacit' ? 'Tacit borrowing' : name}>
        <div className="pc-intro">
          <div className="pc-provider">
            <img width="26" height="26" alt="" src={'/privacy/' + id + '.webp'} />
            {name}
            <span>{network}</span>
          </div>
          {description && (
            <>
              <h2>{title}</h2>
              <p>{description}</p>
            </>
          )}
        </div>
        {id === 'tacit' && (
          <div className="pv-box">
            <h2>cBTC → cUSD</h2>
            <dl>
              <div>
                <dt>Collateral</dt>
                <dd>cBTC</dd>
              </div>
              <div>
                <dt>Borrow</dt>
                <dd>cUSD</dd>
              </div>
              <div>
                <dt>Bond</dt>
                <dd>Ethereum · Public</dd>
              </div>
            </dl>
            {tacitOrigin ? (
              <WalletAction name="Tacit" action="Open Tacit Borrow" />
            ) : (
              <p className="pv-note">View only · Tacit wallet signing isn’t configured here.</p>
            )}
            <Lookup label="Check relay and BTC sync" load={tacit} />
          </div>
        )}
        {id === 'zama' && <PrivateSwap zamaOnly />}
        {id === 'railgun' && <RailgunTools WalletAction={WalletAction} />}
        {app && (
          <div className="pv-box">
            <h2>{id === 'hinkal' ? 'Connect to Hinkal' : 'Access with Loop'}</h2>
            <p>
              {id === 'hinkal'
                ? 'For an MPC wallet, select password-protected mode in Hinkal before using it.'
                : 'Alpend checks access when you connect. You need an eligible Canton account.'}
            </p>
            <p className="pv-note">
              Verify {app.origin} in your wallet. {name} handles signing inside this panel.
            </p>
            <WalletAction name={name} action={'Open ' + name} app={app} />
          </div>
        )}
      </section>
    </div>
  );
}

const sections = {
  credit: ['Private credit', 'Borrow, lend or shield assets with your preferred protocol.'],
  swap: [
    'Swap, bridge or shield',
    'Use a separate receiving wallet for transfers, or shield USDT in your own wallet with Zama.',
  ],
  home: [
    'Privacy mode',
    'Portfolio balances, activity and public trading sessions stay out of this view. Vess will only ask for a wallet when you choose one.',
  ],
};
const choices = [
  ['#swap', 'Swap, bridge & shield', 'Bungee, NEAR, Zama and RAILGUN', 'Open routes'],
  ['#credit', 'Credit', 'Tacit, Zama, Hinkal, RAILGUN and Alpend', 'View markets'],
  ['#credit/railgun', 'RAILGUN', 'Shield, receive, check proofs and stake RAIL', 'Open RAILGUN'],
  ['#swap/spot', 'Spot', 'Paradex spot limit orders with USDC settlement', 'Trade spot'],
  ['#options', 'Options', 'Paradex dated calls and puts', 'Trade options'],
  ['#perps', 'Perpetuals', 'NEAR Intents + Hyperliquid and Paradex', 'Compare venues'],
];
export default function PrivateView({ section, market }) {
  const trading = ['perps', 'options', 'spot'].includes(section);
  const fundRef = useRef(null);
  const [funding, setFunding] = useState(false);
  const [title, subtitle] = sections[section] ?? [];
  return (
    <>
      {trading && (
        <div className="wrap tw:mx-auto tw:px-7">
          <Perps
            key={section}
            product={section}
            fund={() => {
              fundRef.current.open = true;
              fundRef.current.scrollIntoView({ block: 'start' });
            }}
          />
        </div>
      )}
      <div className={trading ? 'wrap pv pv-terminal-footer' : 'wrap pv'}>
        <div hidden={trading}>
          <div className="pv-head">
            {section !== 'credit' && <small>Private session</small>}
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
          <div hidden={section !== 'swap'}>
            <a className="link" href="#swap/spot">
              Trade spot on Paradex →
            </a>
            <PrivateSwap />
          </div>
          {section === 'credit' && <Credit market={market} />}
          {section === 'home' && (
            <div className="pv-grid">
              {choices.map(([href, label, text, action]) => (
                <a href={href} key={href} className="pv-box">
                  <h2>{label}</h2>
                  <p>{text}</p>
                  <strong>{action} →</strong>
                </a>
              ))}
            </div>
          )}
        </div>
        <div hidden={section !== 'perps'}>
          <details
            className="pv-fund"
            ref={fundRef}
            onToggle={(e) => {
              if (e.currentTarget.open) setFunding(true);
            }}
          >
            <summary>Fund Hyperliquid with NEAR Intents</summary>
            {funding && <PrivateSwap perps />}
          </details>
        </div>
        {section === 'swap' && <OtherNetworks />}
        {section === 'home' && <Protocols />}
        <footer>
          Existing loans and orders stay active when you leave. Monitor them where you opened them. No automatic
          balance checks or public fallback. Providers can see your IP when you request data or visit their site.
          {!trading && section !== 'credit' && ' External links open in a new tab without your wallet details.'}
        </footer>
      </div>
    </>
  );
}
