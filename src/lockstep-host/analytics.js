// Vess sends no product analytics. These keep Lockstep's calls harmless.
export const identifyWallet = () => {};
export const resetWalletIdentity = () => {};
export default { capture() {}, captureException() {}, identify() {}, reset() {}, get_distinct_id: () => '' };
