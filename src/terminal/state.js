export const terminalState = {
  busy: false,
  account: null,
  positions: [],
  // Borrow: what you lock and borrow. Empty means the biggest holding.
  lockWant: null,
  lockTouched: false,
  debtWant: 'USDC',
  debtAuto: true,
  walletChainId: null,
  readChainId: null, // the network whose positions came through the wallet
  lendWant: null,
  lendTouched: false,
  // The month a loan or a deposit has to end in, like '2027-01'. Empty means any time, at a rate that can move.
  borrowTerm: null,
  lendTerm: null,
  lendChain: '',
  lendKey: null,
  borrowKey: null,
  merklOnly: false,
  deposits: [],
  batch: null,
  walletRevision: 0,
};
