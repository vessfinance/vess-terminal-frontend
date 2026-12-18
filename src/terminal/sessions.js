import { ethers } from 'ethers';
import { terminalState } from './state.js';
import { $ } from './shared.js';
import { reviewAction, userError } from './runtime.js';
import { HL } from './hl.js';
import { walletProvider } from './wallet.js';
import { pp } from './perps.js';
import { authorizeDerive } from './options.js';
import { log, renderActive } from './app.js';

// Secrets live only in this page. Keep public addresses so a disconnected owner can still revoke.
const keyLifetime = 7 * 86400;
const tradingKeys = new Map();
const keyId = (venue, owner) => 'vess-public:' + venue + ':' + owner.toLowerCase();
function saveKey(venue, owner, wallet, exp) {
  if (owner !== terminalState.account) throw Error('Account changed. Reconnect to review permissions.');
  tradingKeys.set(keyId(venue, owner), { key: wallet.privateKey, address: wallet.address, exp });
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
function clearTradingKeys(owner) {
  for (const venue of ['hl', 'derive']) tradingKeys.delete(keyId(venue, owner));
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
  $('revokeHL').hidden = !publicKey('hl', terminalState.account);
  $('revokeDerive').hidden = !publicKey('derive', terminalState.account);
  $('sessionControls').hidden = $('revokeHL').hidden && $('revokeDerive').hidden;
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
    tradingKeys.delete(keyId(venue, owner));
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
  renderKeyControls,
  migrateKeys,
  tradingKeys,
  revokeKey,
  tradingKey,
  keyLifetime,
  saveKey,
};
