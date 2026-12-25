// Vess already remembers the wallet, so Lockstep's own memory of it points there.
import { terminalState } from '../terminal/state.js';
import { disconnect } from '../terminal/wallet.js';

export const rememberedWallet = () => terminalState.account || null;
export function rememberWallet(address) {
  if (!address && terminalState.account) void disconnect();
}
export async function quietAccount(waitMs = 0) {
  const until = Date.now() + waitMs;
  while (!terminalState.account && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
  return terminalState.account || null;
}
export async function approvedAccounts(waitMs = 0) {
  const account = await quietAccount(waitMs);
  return account ? [account] : [];
}
