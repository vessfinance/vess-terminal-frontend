import { useEffect, useState } from 'react';
export default function WalletPicker({ connect }) {
  const [wallets, setWallets] = useState(null);
  useEffect(() => {
    if (wallets === null) return;
    function add({ detail }) {
      const { provider, info } = detail || {};
      if (typeof provider?.request !== 'function' || typeof info?.name !== 'string') return;
      setWallets((current) =>
        current.some((w) => w.provider === provider)
          ? current
          : [...current, { provider, name: info.name.slice(0, 64) }],
      );
    }
    window.addEventListener('eip6963:announceProvider', add);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', add);
  }, [wallets !== null]);

  return wallets === null ? (
    <button className="cta" onClick={() => setWallets([])}>
      Choose wallet
    </button>
  ) : (
    <>
      {wallets.map(({ name, provider }, i) => (
        <button key={i} className="btn" onClick={() => connect(provider, name)}>
          {name}
        </button>
      ))}
      {!wallets.length &&
        (window.ethereum?.request ? (
          <button className="btn" onClick={() => connect(window.ethereum, 'Browser wallet')}>
            Browser wallet
          </button>
        ) : (
          <p>Open Vess in a wallet browser or enable a wallet extension.</p>
        ))}
    </>
  );
}
