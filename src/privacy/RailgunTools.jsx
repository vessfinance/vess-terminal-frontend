import { useState } from 'react';
import RailgunShield from './RailgunShield.jsx';
import { railNetworks, validateRecipient } from './railgun.js';

// Keep provider origins and paths fixed. No addresses, hashes or wallet state in outgoing URLs.
const stake = 'https://stakerail.fi';
const proofs = 'https://ppoi.info';
const services = {
  Shield: [
    [
      'TokenShielder',
      'More tokens',
      'https://tokenshielder.com',
      '/',
      'Select your network and asset inside TokenShielder. Check the approval and the complete recipient address before sending.',
    ],
  ],
  Stake: [
    [
      'StakeRAIL',
      'Stake & claim',
      stake,
      '/',
      'Stake RAIL, manage existing stakes and claim rewards. Your staking address, amounts and votes are public. Check the lock period before signing.',
    ],
    [
      'Proposals',
      'Review proposals',
      stake,
      '/proposals',
      'Read proposals and vote with an eligible staking wallet. Check the proposal and chain in your wallet.',
    ],
    [
      'Staking calculator',
      'Calculate rewards',
      stake,
      '/yield-calculator',
      'Estimate staking rewards. Estimates change with protocol activity and do not guarantee a payout.',
    ],
  ],
  Proofs: [
    [
      'PPOI',
      'Check a transaction',
      proofs,
      '/',
      'Enter a transaction hash directly in the lookup. The service can associate that hash with your IP.',
    ],
    [
      'Flagged shields',
      'Check flagged shields',
      proofs,
      '/flagged-shields',
      'Inspect flagged shields. Check proof eligibility with the wallet holding the notes.',
    ],
  ],
  Protocol: [
    [
      'RAILGUN',
      'Protocol metrics',
      'https://railgun.org',
      '/',
      'View network volume, the privacy set and treasury metrics.',
    ],
    [
      'Audit archive',
      'Audit reports',
      'https://assets.railgun.org',
      '/docs/audits/',
      'Review published reports and check which contracts and versions they cover.',
    ],
  ],
};
function Receive() {
  const [network, setNetwork] = useState(railNetworks[0]);
  const [address, setAddress] = useState('');
  const [valid, setValid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const reset = () => {
    setValid(false);
    setMessage('');
  };
  async function check() {
    setBusy(true);
    try {
      await validateRecipient(address, network);
      setValid(true);
      setMessage('Valid address format. Verify ownership and network in your wallet before sharing.');
    } catch {
      setMessage('Check the full 0zk address and selected network.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="pv-box">
      <h2>Receive privately</h2>
      <p>
        Paste your public 0zk address from a backed-up wallet. Vess checks it locally. Never paste a viewing key or
        a recovery phrase.
      </p>
      <fieldset disabled={busy}>
        <label>
          Receive on
          <select
            value={network.chainId}
            onChange={(e) => {
              reset();
              setNetwork(railNetworks.find((n) => n.chainId === Number(e.target.value)));
            }}
          >
            {railNetworks.map((n) => (
              <option key={n.chainId} value={n.chainId}>
                {n.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Receiving address
          <input
            autoComplete="off"
            spellCheck="false"
            placeholder="0zk1…"
            value={address}
            onChange={(e) => {
              reset();
              setAddress(e.target.value.trim());
            }}
          />
        </label>
        {valid ? (
          <>
            <code>{address}</code>
            <button
              className="cta"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(address);
                  setMessage('Address copied. Share the network separately.');
                } catch {
                  setMessage('Copy the full address above manually.');
                }
              }}
            >
              Copy 0zk address
            </button>
          </>
        ) : (
          <button className="cta" disabled={!address} onClick={check}>
            Validate address
          </button>
        )}
      </fieldset>
      <div role="status" className="pv-note">
        {message}
      </div>
    </section>
  );
}
function Records({ records }) {
  const csv = [
    'Time (UTC),Network,Token,Shielded amount (gross),Protocol fee,Transaction hash',
    ...records.map((x) => [x.date, x.network, x.asset, x.amount, x.fee, x.hash].join(',')),
  ].join('\r\n');
  return (
    <section className="pv-box">
      <h2>Shield receipts</h2>
      <p>
        Only confirmed shields checked here appear in this list. Export before leaving RAILGUN. The CSV contains
        public transaction hashes and excludes private addresses, gas and wallet history.
      </p>
      {records.length ? (
        <>
          <dl>
            {records.map((x) => (
              <div key={x.network + x.hash}>
                <dt>
                  {x.network} · {x.date}
                </dt>
                <dd>
                  {x.amount} {x.asset} · Fee {x.fee} {x.asset}
                  <br />
                  {x.hash}
                </dd>
              </div>
            ))}
          </dl>
          <a
            className="btn"
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent(csv)}
            download="vess-railgun-shields.csv"
          >
            Export CSV
          </a>
        </>
      ) : (
        <p className="pv-note">No confirmed shields in this session.</p>
      )}
      <p>
        For a complete tax export, use the history in your RAILGUN wallet. Viewing keys can reveal private activity
        indefinitely. Keep them out of Vess.
      </p>
    </section>
  );
}
function Wallet() {
  return (
    <section className="pv-box">
      <h2>Private send, swaps & withdrawals</h2>
      <p>
        Use the wallet that controls your 0zk address for balances, private transfers, swaps and unshielding. These
        independent wallets require a separate window. Vess sends no address or amount.
      </p>
      <p>
        Creating a new wallet does not give it access to an existing private balance. Confirm the network and
        recovery method before depositing.
      </p>
      <a className="btn" href="https://app.anon.inc/" target="_blank" rel="noopener noreferrer">
        Open Anon Wallet ↗
      </a>
      <a className="btn" href="https://facelessprivacy.eth.limo/wallet/" target="_blank" rel="noopener noreferrer">
        Open Faceless ↗
      </a>
      <details>
        <summary>Desktop and command-line wallets</summary>
        <p>
          <a className="link" href="https://www.railway.xyz/" target="_blank" rel="noopener noreferrer">
            Railway Wallet ↗
          </a>{' '}
          for desktop or{' '}
          <a className="link" href="https://terminal-wallet.com/" target="_blank" rel="noopener noreferrer">
            Terminal Wallet ↗
          </a>{' '}
          for the command line. Verify installers with the provider.
        </p>
      </details>
      <p className="pv-note">
        Faceless describes its frontend as unaudited. A wallet identity signature can control funds. Verify the
        origin and message before signing.
      </p>
    </section>
  );
}
export default function RailgunTools({ WalletAction }) {
  const [tab, setTab] = useState('Shield');
  const [records, setRecords] = useState([]);
  return (
    <div className="rg-tools">
      <div className="rg-tabs" role="group" aria-label="RAILGUN tools">
        {['Shield', 'Receive', 'Wallet', 'Stake', 'Proofs', 'Activity', 'Protocol'].map((t) => (
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <div hidden={tab !== 'Shield'}>
        <RailgunShield
          onRecord={(x) =>
            setRecords((prev) => [x, ...prev.filter((r) => r.hash !== x.hash || r.network !== x.network)])
          }
        />
      </div>
      {tab === 'Receive' && <Receive />}
      {tab === 'Wallet' && <Wallet />}
      {tab === 'Activity' && <Records records={records} />}
      {tab === 'Stake' && (
        <section className="pv-box">
          <h2>RAIL staking & governance</h2>
          <p>
            StakeRAIL handles staking, claims and voting. These are public transactions, separate from your 0zk
            wallet.
          </p>
        </section>
      )}
      {tab === 'Proofs' && (
        <section className="pv-box">
          <h2>Private proofs of innocence</h2>
          <p>
            Look up proof status or flagged deposits. Your wallet generates proofs when spending. A confirmed
            shield alone does not establish spendability.
          </p>
        </section>
      )}
      {tab === 'Protocol' && (
        <section className="pv-box">
          <h2>Protocol contracts</h2>
          <p>
            <a className="link" href="https://docs.railgun.org/wiki" target="_blank" rel="noopener noreferrer">
              User guide ↗
            </a>{' '}
            ·{' '}
            <a
              className="link"
              href="https://docs.railgun.org/developer-guide"
              target="_blank"
              rel="noopener noreferrer"
            >
              Developer guide ↗
            </a>{' '}
            ·{' '}
            <a className="link" href="https://railgun.org/bug-bounty" target="_blank" rel="noopener noreferrer">
              Bug bounty ↗
            </a>
          </p>
          <details>
            <summary>Governance tokens</summary>
            <dl>
              <div>
                <dt>RAIL · Ethereum</dt>
                <dd>0xe76c6c83af64e4c60245d8c7de953df673a7a33d</dd>
              </div>
              <div>
                <dt>RAILBSC · BNB Chain</dt>
                <dd>0x3F847b01d4d498a293e3197B186356039eCd737F</dd>
              </div>
              <div>
                <dt>RAILPOLY · Polygon</dt>
                <dd>0x92A9C92C215092720C731c96D4Ff508c831a714f</dd>
              </div>
            </dl>
          </details>
          <p>Verified pool targets for shielding. Do not transfer tokens directly to these addresses.</p>
          <dl>
            {railNetworks.map((n) => (
              <div key={n.chainId}>
                <dt>
                  {n.name} · {n.chainId}
                </dt>
                <dd>{n.pool}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {services[tab]?.map(([name, action, origin, path, description]) => (
        <WalletAction key={name} name={name} action={action} app={{ name, origin, path, description }} />
      ))}
    </div>
  );
}
