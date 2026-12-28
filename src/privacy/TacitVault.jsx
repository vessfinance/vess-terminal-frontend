import { useEffect, useRef, useState } from 'react';

function signingOrigin() {
  const value = import.meta.env.VITE_TACIT_ORIGIN;
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  const local = (host) => host === 'localhost' || host === '127.0.0.1';
  if (url.origin === location.origin || (value !== url.origin && value !== url.origin + '/')) return null;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local(location.hostname) && local(url.hostname)))
    return url.origin;
  return null;
}
export const tacitOrigin = signingOrigin();

export default function TacitVault({ route: product }) {
  const frame = useRef(null);
  const [route, title] = {
    swap: ['/#/defi/swap', 'Swap with Tacit'],
    borrow: ['/vault/#btc', 'Borrow cUSD against cBTC'],
    starfish: ['/starfish/', 'Tacit Starfish'],
  }[product];
  const [status, setStatus] = useState('review');
  useEffect(() => {
    if (status !== 'loading') return;
    function ready(event) {
      if (
        event.source === frame.current?.contentWindow &&
        event.origin === tacitOrigin &&
        event.data === 'tacit-wallet-ready'
      )
        setStatus('ready');
    }
    window.addEventListener('message', ready);
    const timeout = setTimeout(() => setStatus('failed'), 20000);
    frame.current.src = tacitOrigin + route;
    return () => {
      window.removeEventListener('message', ready);
      clearTimeout(timeout);
    };
  }, [status, route]);
  if (status === 'review')
    return (
      <div className="pv-box">
        <h2>{title}</h2>
        <p>
          The Tacit app runs inside Vess on <strong>{tacitOrigin}</strong>. Opening it contacts Tacit and its
          network providers. Check this origin in your wallet.
        </p>
        <p>
          Your identity signature controls all your Tacit funds. Never share it. Use a wallet you can recover. The
          first unlock may ask you to sign twice.
        </p>
        {product === 'borrow' && (
          <p>
            Locking BTC and posting an Ethereum bond are separate steps. Confirm the bond, liquidation price and
            recovery options before moving funds.
          </p>
        )}
        <p>
          Check the route before signing. Public swaps, deposits and exits reveal activity. Closing the panel does
          not lock the Tacit wallet. Lock it in the app first.
        </p>
        <button className="cta" onClick={() => setStatus('loading')}>
          Load Tacit wallet
        </button>
      </div>
    );
  if (status === 'failed')
    return <p role="alert">The signing app couldn’t start. Check the wallet service and reopen Tacit.</p>;
  return (
    <>
      {status === 'loading' && <p role="status">Loading Tacit wallet…</p>}
      <iframe
        ref={frame}
        hidden={status !== 'ready'}
        title={'Tacit wallet · ' + title}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
      />
    </>
  );
}
