import { ethers } from 'ethers';
import { $, features } from './shared.js';
import { pickerStore, accountStore, activityStore, holdingsStore } from './stores.js';
import { FORK, switchChain, loadPositions, log, same, renderPositions } from './app.js';
import { terminalState } from './state.js';
import { ptS } from './pt.js';
import { fx } from './fixed.js';
import { op } from './options.js';
import { pp, tick } from './perps.js';

// Each connection starts with a user choice. Keep the chosen EIP-1193 provider local to Vess.
const Wallets = (() => {
  const announced = new Map(),
    dialog = $('walletDialog');
  let session = null,
    pending = null,
    version = 0,
    page = 'wallets';
  let stopRestore;

  function legacyName(p) {
    if (p.isRabby) return 'Rabby Wallet';
    if (p.isCoinbaseWallet) return 'Coinbase Wallet';
    if (p.isBraveWallet) return 'Brave Wallet';
    if (p.isPhantom) return 'Phantom';
    if (p.isTrust || p.isTrustWallet) return 'Trust Wallet';
    if (p.isOKExWallet || p.isOkxWallet) return 'OKX Wallet';
    if (p.isMetaMask) return 'MetaMask';
    return 'Browser wallet';
  }

  function providers() {
    const list = new Map();
    for (const { provider, name } of announced.values()) list.set(provider, name);
    const injected = window.ethereum;
    const legacy =
      Array.isArray(injected?.providers) && injected.providers.length ? injected.providers : [injected];
    for (const p of legacy) {
      if (typeof p?.request !== 'function' || list.has(p)) continue;
      const label = legacyName(p);
      // The default injected object is often a second wrapper around an announced wallet.
      if (p === injected && [...list.values()].includes(label)) continue;
      list.set(p, label);
    }
    return [...list];
  }

  function heading(title, message) {
    pickerStore.set({ title, message, choices: [] });
  }
  function choice(label, action, address = false, icon) {
    const safe = icon && /^data:image\/(png|webp|jpeg|svg\+xml);base64,/i.test(icon) && icon.length < 100000;
    const screen = pickerStore.get();
    pickerStore.set({
      ...screen,
      choices: [...screen.choices, { label, action, address, icon: safe ? icon : null }],
    });
  }
  function showWallets(message) {
    page = 'wallets';
    const list = providers();
    heading(
      'Connect wallet',
      message ||
        (list.length
          ? 'Choose a wallet installed in this browser.'
          : 'No wallets detected. Enable a browser wallet for this site and try again.'),
    );
    list.forEach(([provider, name], i) => {
      const duplicate = list.some(([other, label]) => other !== provider && name === label);
      choice(
        duplicate ? name + ' · ' + (i + 1) : name,
        () => request(provider, name),
        false,
        [...announced.values()].find((x) => x.provider === provider)?.icon,
      );
    });
    if (!list.length) choice('Check again', discover);
  }
  function discover() {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    showWallets();
  }
  window.addEventListener('eip6963:announceProvider', ({ detail }) => {
    const { info, provider } = detail || {};
    if (
      typeof provider?.request !== 'function' ||
      !info?.uuid ||
      typeof info.name !== 'string' ||
      !info.name.trim()
    )
      return;
    if (announced.has(info.uuid)) return;
    announced.set(info.uuid, { provider, icon: info.icon, rdns: info.rdns, name: info.name.trim().slice(0, 64) });
    if (pending && page === 'wallets') showWallets();
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  function finish() {
    ++version;
    const done = pending;
    pending = null;
    dialog.close();
    done?.resolve();
  }
  function open() {
    if (pending) return pending.promise;
    stopRestore?.();
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    pending = { promise, resolve };
    discover();
    dialog.showModal();
    return promise;
  }
  $('walletCancel').onclick = finish;
  dialog.oncancel = (e) => {
    e.preventDefault();
    finish();
  };

  const addresses = (values) => [...new Set(values.filter(ethers.isAddress).map((a) => ethers.getAddress(a)))];
  function chooseAccount(provider, name, accounts, manual = false) {
    page = 'accounts';
    heading(
      name,
      manual
        ? 'Switch accounts in your wallet, then refresh this list.'
        : 'Choose an account to connect. Only accounts shared by this wallet appear here.',
    );
    for (const address of accounts) choice(address, () => request(provider, name, 'select', address), true);
    choice(manual ? 'Refresh accounts' : 'Choose another account', () =>
      request(provider, name, manual ? 'refresh' : 'permissions'),
    );
    choice('Back to wallets', () => showWallets());
  }

  async function request(provider, name, mode = 'connect', selected) {
    if (!pending || page === 'request') return;
    const id = ++version;
    page = 'request';
    heading(name, 'Waiting for your wallet…');
    let owner;
    try {
      let manual = mode === 'refresh';
      if (mode === 'permissions') {
        try {
          await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
        } catch (error) {
          if (
            ![4200, -32601].includes(error.code) &&
            !/unsupported|not supported|not implemented|method not found/i.test(error.message)
          )
            throw error;
          manual = true;
        }
      }
      if (version !== id) return;
      let accounts = addresses(await provider.request({ method: 'eth_accounts' }));
      if (version !== id) return;
      const alreadyShared = accounts.length > 0;
      if (!alreadyShared && mode === 'connect') {
        accounts = addresses(await provider.request({ method: 'eth_requestAccounts' }));
      }
      if (version !== id) return;
      if (manual || (!selected && (alreadyShared || accounts.length > 1)))
        return chooseAccount(provider, name, accounts, manual);
      if (!accounts.length || (selected && !accounts.includes(selected)))
        throw Error('Accounts changed. Select your wallet again.');
      owner = selected || accounts[0];
      if (FORK) await switchChain(1, provider);
      if (version !== id) return;
      bind(provider, accounts);
      remember(provider, owner);
    } catch (error) {
      if (version !== id) return;
      return showWallets(
        error.code === 4001
          ? 'Connection cancelled. Choose a wallet to try again.'
          : error.code === -32002
            ? 'A request is already open. Check your wallet.'
            : error.shortMessage || error.message,
      );
    }
    finish();
    setWalletAccount(owner);
  }

  function unbind() {
    const old = session;
    session = null;
    if (old)
      for (const [event, listener] of Object.entries(old.handlers)) old.provider.removeListener?.(event, listener);
    return old?.provider;
  }
  function bind(provider, accounts) {
    unbind();
    const current = { provider, accounts, handlers: {} };
    session = current;
    current.handlers = {
      accountsChanged(values) {
        if (session !== current) return;
        const next = addresses(values);
        if (!next.length) return clear();
        const changed = next[0] !== current.accounts[0] || !next.includes(terminalState.account);
        current.accounts = next;
        if (changed && terminalState.account !== next[0]) {
          remember(provider, next[0]);
          setWalletAccount(next[0]);
        }
      },
      chainChanged() {
        if (session !== current || !terminalState.account) return;
        features.walletNetworkChanged?.();
        void loadPositions();
      },
      disconnect() {
        if (session === current) clear();
      },
    };
    for (const [event, listener] of Object.entries(current.handlers)) provider.on?.(event, listener);
  }
  // Announcement UUIDs and the default injected provider can change on reload.
  function walletKey(provider) {
    const entry = [...announced.values()].find((x) => x.provider === provider);
    if (entry?.rdns) return 'rdns:' + entry.rdns;
    return entry ? 'name:' + entry.name : 'legacy:' + legacyName(provider);
  }
  function remember(provider, owner) {
    try {
      sessionStorage.removeItem('vess-wallet');
      if (owner && $('rememberWallet').checked) {
        sessionStorage.setItem('vess-wallet', JSON.stringify({ key: walletKey(provider), owner }));
      }
    } catch {
      /* Storage is optional. */
    }
  }
  function resume() {
    if (FORK || pending || session || terminalState.account || stopRestore) return;
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem('vess-wallet'));
    } catch {
      return;
    }
    if (!saved || !ethers.isAddress(saved.owner)) return;
    const owner = ethers.getAddress(saved.owner);
    const key = saved.key || (saved.rdns && 'rdns:' + saved.rdns);
    if (!key) return;
    const match = () => {
      const matches = providers().filter(([provider]) => walletKey(provider) === key);
      return matches.length === 1 ? matches[0][0] : null;
    };

    // Some extensions inject late or briefly return an empty list while starting.
    const delays = [250, 750, 1500, 3000];
    let timer,
      candidate,
      attempt = 0,
      stopped = false;
    function stop() {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('eip6963:announceProvider', onInjection);
      window.removeEventListener('ethereum#initialized', onInjection);
      stopRestore = null;
    }
    function onInjection() {
      if (!candidate && match()) {
        clearTimeout(timer);
        void retry();
      }
    }
    async function retry() {
      if (stopped) return;
      const provider = match();
      if (provider) {
        if (!candidate) attempt = 0;
        candidate = provider;
        let accounts = [];
        try {
          accounts = addresses(await provider.request({ method: 'eth_accounts' }));
        } catch {
          /* The provider may still be initializing. Never request permission here. */
        }
        if (stopped || match() !== provider) return;
        if (accounts.includes(owner)) {
          stop();
          $('rememberWallet').checked = true;
          bind(provider, accounts);
          setWalletAccount(owner);
          return;
        }
      }
      if (attempt < delays.length) timer = setTimeout(retry, delays[attempt++]);
      else if (candidate) stop();
    }
    stopRestore = stop;
    window.addEventListener('eip6963:announceProvider', onInjection);
    window.addEventListener('ethereum#initialized', onInjection);
    return retry();
  }
  function clear() {
    stopRestore?.();
    remember(null, null);
    const provider = unbind();
    setWalletAccount(null);
    return provider;
  }
  async function disconnect() {
    const provider = clear();
    log('Wallet disconnected.');
    try {
      await provider?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] });
    } catch {
      /* Vess stays disconnected even if the wallet retains site permissions. */
    }
  }
  function provider() {
    if (!session) throw Error('Connect a wallet first.');
    return session.provider;
  }
  return { open, disconnect, provider, resume };
})();

function walletProvider() {
  return Wallets.provider();
}
function connect() {
  return terminalState.account ? Promise.resolve() : Wallets.open();
}
function disconnect() {
  return Wallets.disconnect();
}
async function signer() {
  const owner = terminalState.account,
    provider = walletProvider();
  const users = await provider.request({ method: 'eth_accounts' });
  if (!owner || !users.some((a) => same(a, owner))) throw Error('Wallet changed. Reconnect before signing.');
  const wallet = await new ethers.BrowserProvider(provider).getSigner(owner);
  if (owner !== terminalState.account || provider !== walletProvider())
    throw Error('Wallet changed. Review the action again.');
  return wallet;
}

// Update both wallet indicators before any market, transfer or balance reads.
function renderWalletIdentity(owner) {
  const label = owner && owner.slice(0, 6) + '…' + owner.slice(-4);
  accountStore.set(owner);
  activityStore.set([]);
  holdingsStore.set(null);
  $('walletChain').hidden = true;
  $('hWallet').classList.toggle('on', !!owner);
  $('hWallet').replaceChildren(document.createElement('i'), label || 'No wallet');
  $('hWallet').title = owner || '';
  $('homeView').classList.toggle('has-wallet', !!owner);
  $('hIdeas').hidden = true;
  $('hMatches').replaceChildren();
  $('hRefresh').hidden = !owner;
  $('hRefresh').disabled = false;
  for (const id of ['hState', 'hTabs', 'hRows']) {
    $(id).replaceChildren();
  }
}

async function refreshWalletView(refresh) {
  try {
    await refresh();
  } catch (error) {
    console.error('Wallet update failed in ' + refresh.name, error);
  }
}

function setWalletAccount(owner) {
  if (terminalState.account && terminalState.account !== owner) features.clearTradingKeys?.(terminalState.account);
  ++terminalState.walletRevision;
  terminalState.account = owner;
  renderWalletIdentity(owner);
  features.renderKeyControls?.();
  terminalState.walletChainId = null;
  terminalState.positions = [];
  if (typeof terminalState.deposits !== 'undefined') terminalState.deposits = [];
  if (typeof ptS !== 'undefined') {
    ptS.positions = [];
    ptS.wallet = [];
  }
  if (typeof fx !== 'undefined') {
    fx.positions = [];
    fx.failed = [];
    fx.posFor = null;
    fx.posBusy = false;
  }
  if (typeof op !== 'undefined') {
    op.pos = [];
    op.posFor = null;
  }
  if (typeof pp !== 'undefined')
    Object.assign(pp, {
      sync: null,
      st: null,
      dst: {},
      orders: [],
      fills: [],
      userFor: null,
      agentOk: false,
      approved: 0,
      levSet: {},
      unified: false,
      spotUsdc: 0,
      fee: 0.00045,
      pool: { pos: [], pending: [], at: 0, usdc: null },
    });
  features.resetSwapWallet?.();
  // A failed transfer restore or market renderer must not block the other views.
  for (const refresh of [
    features.renderHome,
    features.restoreFunding,
    features.restoreWithdrawal,
    renderPositions,
    features.renderDeposits,
    features.renderSwap,
    features.renderOptions,
    features.renderFixed,
    features.renderPT,
    features.renderPerps,
  ]) {
    if (refresh) void refreshWalletView(refresh);
  }
  if (owner) {
    void loadPositions();
    if (document.body.dataset.view === 'perps') void tick();
  }
}

export { walletProvider, connect, signer, Wallets, disconnect };
