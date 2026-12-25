import { borrowActions, mkey } from './app.js';
import { levActions } from './leverage.js';
import { fixedActions } from './fixed.js';
import { lendActions } from './lend.js';
import { moveActions } from './move.js';
import { ptActions, ptKey, ptName } from './pt.js';
import { autoActions } from './automate.js';
import { needActions } from './need.js';
import { connect } from './wallet.js';

// The one door between the Credit screens and the trading modules.
export const creditActions = {
  connect,
  lend: lendActions,
  borrow: borrowActions,
  move: moveActions,
  auto: autoActions,
  need: needActions,
  lev: { ...levActions, keyOf: mkey },
  pt: { ...ptActions, keyOf: ptKey, nameOf: ptName },
  fixed: fixedActions,
};
