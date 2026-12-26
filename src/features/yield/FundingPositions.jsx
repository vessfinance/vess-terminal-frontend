import { lazy, Suspense, useSyncExternalStore } from 'react';
import { accountStore, holdingsStore } from '../../terminal/stores.js';
import { DerivePositions } from './Markets.jsx';

const Portfolio = lazy(() => import('../../lockstep-host').then((m) => ({ default: m.Portfolio })));

// The Lockstep part of Home: positions on Derive and Paradex, with their close, hedge and auto-close controls.
export default function FundingPositions({ view }) {
  const owner = useSyncExternalStore(accountStore.subscribe, accountStore.get);
  const info = useSyncExternalStore(holdingsStore.subscribe, holdingsStore.get);
  if (view !== 'home' || !owner) return null;
  const want = info?.want ?? document.getElementById('hChain')?.value;
  return (
    <section
      className="yield-page"
      id="hFunding"
      aria-label="Funding positions"
      hidden={!!want && want !== 'exchanges'}
    >
      <Suspense fallback={<p role="status">Loading funding positions…</p>}>
        <div className="ls y-positions">
          <Portfolio key={owner} />
        </div>
      </Suspense>
      <details className="y-box">
        <summary>Close with your wallet instead</summary>
        <p>
          For positions this browser holds no trading key for. Your wallet signs one quote that closes all three
          legs together.
        </p>
        <DerivePositions key={owner} owner={owner} />
      </details>
    </section>
  );
}
