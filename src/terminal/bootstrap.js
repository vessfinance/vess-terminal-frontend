import { features, $ } from './shared.js';
import { creditActions } from './creditActions.js';
import { limitActions } from './limit.js';
import {
  clearTradingKeys,
  forgetTradingKeys,
  restoreKeys,
  renderKeyControls,
  migrateKeys,
  tradingKeys,
  revokeKey,
} from './sessions.js';
import { homeActions, homeDirty, renderHome } from './home.js';
import { loadPT, renderPT } from './pt.js';
import { renderLend, renderDeposits } from './lend.js';
import { renderPerps } from './perps.js';
import { renderSwap, resetSwapWallet } from './swap.js';
import { optionActions, renderOptions, walletNetworkChanged } from './options.js';
import { restoreFunding } from './funding.js';
import { restoreWithdrawal } from './withdraw.js';
import { connect, Wallets, disconnect } from './wallet.js';
import { switchChain, loadPositions, log, render, renderPositions, load, activateView } from './app.js';
import { userError } from './runtime.js';
import { terminalState } from './state.js';

Object.assign(features, {
  clearTradingKeys,
  forgetTradingKeys,
  restoreKeys,
  renderKeyControls,
  homeDirty,
  renderHome,
  loadPT,
  renderPositions,
  renderPT,
  renderLend,
  renderBorrow: render,
  renderPerps,
  renderSwap,
  renderOptions,
  resetSwapWallet,
  restoreFunding,
  restoreWithdrawal,
  renderDeposits,
  walletNetworkChanged,
});
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  if (button.dataset.action === 'connect') connect();
  if (button.dataset.action === 'switch')
    switchChain(Number(button.dataset.chain))
      .then(() => loadPositions())
      .catch((e) => log(userError(e), 'bad'));
});
document.addEventListener(
  'error',
  (e) => {
    if (e.target.matches?.('img[data-token-logo]')) e.target.remove();
  },
  true,
);
migrateKeys();
restoreWithdrawal();
setInterval(() => {
  for (const [id, key] of tradingKeys) {
    if (key.exp * 1000 <= Date.now()) {
      tradingKeys.delete(id);
      renderKeyControls();
    }
  }
}, 60000);

$('amount').oninput = () => {
  terminalState.debtAuto = false;
  render();
};
$('collateral').oninput = () => {
  terminalState.lockTouched = true;
  render();
};
// poll only while the tab is visible; the CDN copy changes at most once a minute
renderPositions();
features.initialRates = load();
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && load());

void Wallets.resume();
const terminal = {
  activateView,
  connect,
  disconnect,
  credit: creditActions,
  limit: limitActions,
  home: homeActions,
  revokeKey,
  options: optionActions,
};

export { terminal };
