// What Lockstep's modules get from Vess instead of window.ethereum, process.env and document.body.
import { terminalState } from '../terminal/state.js';
import { accountStore } from '../terminal/stores.js';
import { connect, walletProvider } from '../terminal/wallet.js';

export const hostEnv = {
  NODE_ENV: import.meta.env.PROD ? 'production' : 'development',
  // the live order engine: it works orders at a protected price and closes positions at expiry
  NEXT_PUBLIC_KEEPER_URL:
    import.meta.env.VITE_LOCKSTEP_KEEPER_URL ?? 'https://lockstep-production-aafa.up.railway.app',
  NEXT_PUBLIC_DERIVE_REFERRAL_CODE: import.meta.env.VITE_LOCKSTEP_REFERRAL_CODE,
  NEXT_PUBLIC_TELEGRAM_BOT_URL: import.meta.env.VITE_LOCKSTEP_TELEGRAM_URL,
};

const watchers = new Map();
// Vess lets people pick among several wallets. This passes requests to the one they chose, for the account they chose.
export const hostEthereum = {
  async request({ method, params }) {
    if (method === 'eth_requestAccounts') {
      await connect();
      if (!terminalState.account) throw Object.assign(Error('Wallet connection cancelled.'), { code: 4001 });
    }
    if (method === 'eth_accounts' || method === 'eth_requestAccounts')
      return terminalState.account ? [terminalState.account] : [];
    const owner = terminalState.account;
    if (!owner) throw Error('Connect a wallet first.');
    const signer =
      method === 'eth_sendTransaction'
        ? params?.[0]?.from
        : method.startsWith('eth_signTypedData')
          ? params?.[0]
          : method === 'personal_sign'
            ? params?.[1]
            : null;
    if (signer && signer.toLowerCase() !== owner.toLowerCase())
      throw Error('Wallet changed. Review the action again.');
    return walletProvider().request({ method, params });
  },
  on(event, listener) {
    if (event !== 'accountsChanged' || watchers.has(listener)) return;
    let last = accountStore.get();
    watchers.set(
      listener,
      accountStore.subscribe(() => {
        const next = accountStore.get();
        if (next === last) return;
        last = next;
        listener(next ? [next] : []);
      }),
    );
  },
  removeListener(event, listener) {
    if (event !== 'accountsChanged') return;
    watchers.get(listener)?.();
    watchers.delete(listener);
  },
};

export function hostPortal() {
  let el = document.getElementById('lockstep-portal');
  if (!el) {
    el = document.createElement('div');
    el.id = 'lockstep-portal';
    el.className = 'ls';
    document.body.append(el);
  }
  return el;
}
