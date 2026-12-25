import { ethers } from 'ethers';
import { terminalState } from './state.js';
import { keysStore } from './stores.js';
import { forget, keep, recall } from './keyVault.js';
import { reviewAction, userError } from './runtime.js';
import { HL } from './hl.js';
import { walletProvider } from './wallet.js';
import { pp } from './perps.js';
import { authorizeDerive } from './options.js';
import { log, renderActive } from './app.js';

// Trading keys: in memory while the page is open, encrypted in this browser between visits (keyVault.js).
// Public addresses are kept apart, so a disconnected owner can still revoke.
const keyLifetime = 7 * 86400;
const tradingKeys = new Map();
const keyId = (venue, owner) => 'vess-public:' + venue + ':' + owner.toLowerCase();
function saveKey(venue, owner, wallet, exp) {
  if (owner !== terminalState.account) throw Error('Account changed. Reconnect to review permissions.');
  const entry = { key: wallet.privateKey, address: wallet.address, exp };
  tradingKeys.set(keyId(venue, owner), entry);
  // Without storage the key simply lasts until the page closes.
  keep(keyId(venue, owner), entry).catch(() => {});
  try {
    localStorage.setItem(keyId(venue, owner), JSON.stringify({ address: wallet.address, exp }));
  } catch {
    /* Public metadata is optional. */
  }
  renderKeyControls();
}
function tradingKey(venue) {
  if (!terminalState.account) return null;
  const id = keyId(venue, terminalState.account),
    value = tradingKeys.get(id);
  if (value?.exp > Date.now() / 1000) return value;
  tradingKeys.delete(id);
  return null;
}
function publicKey(venue, owner) {
  if (!owner) return null;
  const live = tradingKeys.get(keyId(venue, owner));
  if (live?.exp > Date.now() / 1000) return live;
  try {
    const saved = JSON.parse(localStorage.getItem(keyId(venue, owner)));
    return saved?.exp > Date.now() / 1000 && ethers.isAddress(saved.address) ? saved : null;
  } catch {
    return null;
  }
}
function dropKey(id) {
  tradingKeys.delete(id);
  forget(id).catch(() => {});
}
function clearTradingKeys(owner) {
  for (const venue of ['hl', 'derive']) tradingKeys.delete(keyId(venue, owner));
}
// Disconnecting on purpose removes the keys. A locked wallet or another account only takes them out of memory.
function forgetTradingKeys(owner) {
  for (const venue of ['hl', 'derive']) dropKey(keyId(venue, owner));
}
// Bring back this wallet's keys after a reload.
async function restoreKeys(owner) {
  const found = await Promise.all(
    ['hl', 'derive'].map(async (venue) => {
      const id = keyId(venue, owner);
      const saved = tradingKeys.has(id) ? null : await recall(id).catch(() => null);
      if (!saved || new ethers.Wallet(saved.key).address !== saved.address || tradingKeys.has(id)) return false;
      if (terminalState.account !== owner) return false;
      tradingKeys.set(id, saved);
      return true;
    }),
  );
  return found.some(Boolean);
}
function migrateKeys() {
  try {
    for (const k of Object.keys(localStorage)) {
      const match = /^(hl-agent|opt-derive):(0x[a-f\d]{40})$/i.exec(k);
      if (!match) continue;
      const raw = localStorage.getItem(k);
      localStorage.removeItem(k);
      try {
        const old = match[1] === 'hl-agent' ? { key: raw, exp: Date.now() / 1000 + 180 * 86400 } : JSON.parse(raw);
        const address = new ethers.Wallet(old.key).address;
        localStorage.setItem(
          keyId(match[1] === 'hl-agent' ? 'hl' : 'derive', match[2]),
          JSON.stringify({ address, exp: old.exp }),
        );
      } catch {
        /* Malformed legacy secrets were already removed. */
      }
    }
  } catch {
    /* Storage disabled. */
  }
}
function renderKeyControls() {
  const owner = terminalState.account;
  keysStore.set({ hl: !!publicKey('hl', owner), derive: !!publicKey('derive', owner) });
}
async function revokeKey(venue) {
  const owner = terminalState.account,
    entry = publicKey(venue, owner);
  if (
    !entry ||
    terminalState.busy ||
    !(await reviewAction(
      'Revoke trading key',
      entry.address + '\nSign with the owner wallet. Existing orders and open positions will remain active.',
      'Revoke key',
    ))
  )
    return;
  if (owner !== terminalState.account || terminalState.busy) return;
  terminalState.busy = true;
  try {
    if (venue === 'hl') {
      const action = {
        type: 'approveAgent',
        agentName: 'Vess',
        agentAddress: ethers.ZeroAddress,
        nonce: Date.now(),
      };
      await HL.exchange(action, action.nonce, await HL.signUser(walletProvider(), owner, action));
      if (terminalState.account === owner) pp.agentOk = false;
    } else {
      await authorizeDerive(owner, entry.address, Math.floor(Date.now() / 1000) + 60);
    }
    dropKey(keyId(venue, owner));
    try {
      localStorage.removeItem(keyId(venue, owner));
    } catch {
      /* Storage disabled. */
    }
    log(
      venue === 'hl'
        ? 'Hyperliquid revocation submitted.'
        : 'Derive key disabled here. Venue expiry requested within one minute.',
      'ok',
    );
  } catch (error) {
    log('Revocation unconfirmed. Check venue permissions. ' + userError(error), 'bad');
  } finally {
    terminalState.busy = false;
    renderKeyControls();
    renderActive(document.body.dataset.view);
  }
}

export {
  clearTradingKeys,
  forgetTradingKeys,
  restoreKeys,
  renderKeyControls,
  migrateKeys,
  tradingKeys,
  revokeKey,
  tradingKey,
  keyLifetime,
  saveKey,
};
