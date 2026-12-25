import { useSyncExternalStore } from 'react';
import { keysStore } from '../terminal/stores.js';

const VENUE = { hl: 'Hyperliquid', derive: 'Derive' };
// One quiet line under the positions of the venue the key belongs to.
export default function TradingKey({ venue, terminal }) {
  const on = useSyncExternalStore(keysStore.subscribe, keysStore.get)[venue];
  if (!on) return null;
  return (
    <p className="key-line">
      Vess has a 7-day key to place orders on {VENUE[venue]}.{' '}
      <button type="button" className="text" onClick={() => terminal?.revokeKey(venue)}>
        Revoke it
      </button>
    </p>
  );
}
