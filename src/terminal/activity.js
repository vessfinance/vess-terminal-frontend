import { activityStore, doneStore } from './stores.js';
import { terminalState } from './state.js';

// What this wallet did, one line for each finished action. Approvals and other steps on the way are left out.
// Kept in this browser only.
const KEY = 'vess-activity:',
  KEEP = 30;
const EXPLORERS = {
  1: 'etherscan.io',
  10: 'optimistic.etherscan.io',
  56: 'bscscan.com',
  100: 'gnosisscan.io',
  130: 'uniscan.xyz',
  137: 'polygonscan.com',
  146: 'sonicscan.org',
  8453: 'basescan.org',
  42161: 'arbiscan.io',
  59144: 'lineascan.build',
  534352: 'scrollscan.com',
};
export function showActivity(owner) {
  let rows = [];
  try {
    const saved = owner && JSON.parse(localStorage.getItem(KEY + owner.toLowerCase()));
    if (Array.isArray(saved))
      rows = saved.filter((r) => typeof r?.who === 'string' && typeof r.what === 'string' && r.at > 0);
  } catch {
    /* start empty */
  }
  doneStore.set(rows);
}
// who: the protocol. what: a short sentence in the past. chainId: where its transaction is, when there is one.
export function acted(who, what, { chainId, logo, hash = chainId && activityStore.get()[0]?.hash } = {}) {
  const owner = terminalState.account;
  if (!owner || !who) return;
  const row = { at: Date.now(), who, what };
  if (logo) row.logo = logo;
  if (/^0x[0-9a-f]{64}$/i.test(hash || '')) Object.assign(row, { chainId: +chainId, hash });
  const rows = [row, ...doneStore.get()].slice(0, KEEP);
  doneStore.set(rows);
  try {
    localStorage.setItem(KEY + owner.toLowerCase(), JSON.stringify(rows));
  } catch {
    /* shown until the page closes */
  }
}
// Built here from the network and the hash, never read from storage.
export const explorerLink = ({ chainId, hash }) =>
  /^0x[0-9a-f]{64}$/i.test(hash || '')
    ? 'https://' + (EXPLORERS[chainId] || 'blockscan.com') + '/tx/' + hash
    : undefined;
// An amount as people say it: 1.4148, 1,250 or 0.000321.
export const spoken = (n) => (+(+n).toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 8 });
