import { useEffect, useState } from 'react';

const NAMES = { US500: 'US 500', US100: 'US 100', WTI: 'Oil (WTI)', XAU: 'Gold' };
export const assetName = (asset) => NAMES[asset] || asset;
const CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'HYPE', 'ZEC']);
const KINDS = { US500: 'indices', US100: 'indices', WTI: 'oil', XAU: 'gold' };
export const assetKind = (asset) => (CRYPTO.has(asset) ? 'crypto' : KINDS[asset] || 'stocks');

const VENUES = {
  derive: 'Derive',
  paradex: 'Paradex',
  hypercall: 'Hypercall',
  ethereum: 'Ethereum',
  base: 'Base',
  arc: 'Arc',
  hyperliquid: 'Hyperliquid',
};
export const venue = (name) => VENUES[name] || name;

export const signed = (n, digits = 2) =>
  Number.isFinite(n) ? (n < 0 ? '−' : '+') + Math.abs(n * 100).toFixed(digits) + '%' : '—';
export const percent = (n, digits = 1) =>
  Number.isFinite(n) ? (n < 0 ? '−' : '') + Math.abs(n * 100).toFixed(digits) + '%' : '—';
export const usd = (n, digits = 2) =>
  Number.isFinite(n)
    ? (n < 0 ? '−$' : '$') +
      Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—';
export const errorText = (e) =>
  e?.code === 4001 || e?.code === 'ACTION_REJECTED'
    ? 'Cancelled in your wallet.'
    : e.shortMessage || e.message || 'Request failed.';

// Reads now, then every 45 seconds. A failed read keeps the last value and says so.
export function useRead(load, deps) {
  const [state, set] = useState({});
  const [revision, update] = useState(0);
  useEffect(() => {
    let cancelled = false,
      timer;
    async function read() {
      try {
        const value = await load();
        if (!cancelled) set({ value });
      } catch (e) {
        if (!cancelled) set((s) => ({ ...s, error: errorText(e) }));
      }
      if (!cancelled) timer = setTimeout(read, 45000);
    }
    read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [...deps, revision]);
  return { ...state, reload: () => update((x) => x + 1) };
}
