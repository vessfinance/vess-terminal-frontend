import { features, $ } from './shared.js';
import { clearTradingKeys, renderKeyControls, migrateKeys, tradingKeys, revokeKey } from './sessions.js';
import { homeDirty, renderHome } from './home.js';
import { loadPT, renderPT } from './pt.js';
import { renderFixed } from './fixed.js';
import { renderLend, renderDeposits } from './lend.js';
import { renderPerps } from './perps.js';
import { renderSwap, resetSwapWallet } from './swap.js';
import { renderOptions, walletNetworkChanged } from './options.js';
import { restoreFunding } from './funding.js';
import { restoreWithdrawal } from './withdraw.js';
import { connect, Wallets, disconnect } from './wallet.js';
import {
  useSuggested,
  switchChain,
  loadPositions,
  log,
  render,
  renderPositions,
  load,
  activateView,
} from './app.js';
import { userError } from './runtime.js';

Object.assign(features, {
  clearTradingKeys,
  renderKeyControls,
  homeDirty,
  renderHome,
  loadPT,
  renderPT,
  renderFixed,
  renderLend,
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
  if (button.dataset.action === 'suggest') useSuggested();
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
$('revokeHL').onclick = () => revokeKey('hl');
$('revokeDerive').onclick = () => revokeKey('derive');

['asset', 'amount', 'chain'].forEach((id) => ($(id).oninput = render));
// poll only while the tab is visible; the CDN copy changes at most once a minute
renderPositions();
features.initialRates = load();
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && load());

void Wallets.resume();
const homeTabs = $('hTabs');
homeTabs.addEventListener('keydown', (event) => {
  const items = [...homeTabs.querySelectorAll('button')];
  const i = items.indexOf(event.target);
  const to = {
    ArrowRight: i + 1,
    ArrowDown: i + 1,
    ArrowLeft: i - 1,
    ArrowUp: i - 1,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (i < 0 || to === undefined) return;
  event.preventDefault();
  const next = items[(to + items.length) % items.length];
  next.focus();
  next.click();
});

const terminal = { activateView, connect, disconnect, refreshBorrowQuote: render };

export { terminal };
