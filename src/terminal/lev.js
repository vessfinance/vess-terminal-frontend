// Leverage planner (no DOM, no ethers): turns a position + a target debt into loop legs.
// Up:   borrow → swap to the collateral → supply, repeated.
// Down: withdraw collateral → swap to the loan → repay, repeated.
// No flash loan, so every intermediate step must be valid on its own: each leg stays under
// U × the market's borrow limit at price P. The page sends all legs as one batch (one confirmation).
const LEV = { U: 0.9, SLIP_BPS: 50, MAX_LOOPS: 12, DUST: 0.01 };

// Leverage L = exposure / equity. Debt that gives L at price P (equity kept, swap costs ignored).
const targetDebt = (col, debt, P, L) => Math.max(0, (L - 1) * (col * P - debt));
// Leverage after n full loops at cap c is 1 + c + … + c^n; past MAX_LOOPS the planner refuses, so that (minus 3% for swap costs) is the max
// It is offered as a whole number: 4, never 4.13. Only a market that cannot do 2 keeps its decimals.
const maxLeverage = (ltv) => {
  const c = ltv * LEV.U,
    most = Math.min(1 / (1 - c), ((1 - c ** (LEV.MAX_LOOPS + 1)) / (1 - c)) * 0.97);
  return most >= 2 ? Math.floor(most) : Math.floor(most * 20) / 20;
};
// A leverage slider goes from one whole number to the next. What lies in between can be typed.
const wholeSteps = (min, max) => {
  const from = Math.ceil(min),
    to = Math.floor(max);
  return to > from
    ? { min: from, max: to }
    : { min: Math.floor(min), max: Math.max(Math.floor(min) + 1, Math.ceil(max)) };
};

// col: collateral, debt: loan, P: price of one collateral in the loan token, lt: liquidation threshold, apys as fractions
function levStats({ col, debt, P, lt, colApy, apy }) {
  const value = col * P,
    equity = value - debt;
  return {
    value,
    equity,
    lev: equity > 0 ? value / equity : Infinity,
    ltv: value ? debt / value : 0,
    used: value ? debt / value / lt : 0, // share of the liquidation limit in use
    liqPrice: col ? debt / (col * lt) : 0,
    netApy: equity > 0 ? (value * colApy - debt * apy) / equity : 0,
  };
}

// swap(dir, amountIn) -> min amount out; dir 'buy' = loan→collateral, 'sell' = collateral→loan. May be async.
// close: also repay everything (final leg repays 'all').
// dust: an amount of the loan token too small to matter.
async function planLegs(
  { col, debt, P, ltv, target, close = false, dust = LEV.DUST, slip = LEV.SLIP_BPS / 1e4 },
  swap,
) {
  const legs = [],
    cap = ltv * LEV.U;
  const guard = () => {
    if (legs.length >= LEV.MAX_LOOPS)
      throw new Error(`Needs more than ${LEV.MAX_LOOPS} swaps. Pick a lower leverage.`);
  };
  if (close) target = 0;
  if (target > debt + dust) {
    while (target - debt > dust) {
      guard();
      const b = Math.min(target - debt, col * P * cap - debt);
      if (b <= dust) throw new Error('Position is at its safe borrow limit. Pick a lower leverage.');
      const out = await swap('buy', b);
      legs.push({ borrow: b, supply: out });
      col += out;
      debt += b;
    }
  } else {
    // Sales are sized from the price actually received (swap's guaranteed output per unit sold), which can sit below the
    // oracle P (e.g. Pendle PT oracles). The last leg only claims "repay all" if its guaranteed output covers the debt.
    let pMin = P * (1 - slip);
    while (debt > target + dust || (target === 0 && debt > 0)) {
      guard();
      const free = col - debt / (P * cap); // collateral that can leave while staying under the cap
      const final = target === 0;
      // final leg: 0.3% extra over the debt for interest that accrues before the batch lands
      const need = ((debt - target) * (final ? 1.003 : 1)) / pMin;
      const w = Math.min(need, free);
      if (w * P <= dust / 10)
        throw new Error('Too close to the limit to unwind with swaps. Add collateral or pay a part back first.');
      const out = await swap('sell', w);
      pMin = Math.min(pMin, out / w);
      const all = final && out >= debt * 1.001;
      legs.push({ withdraw: w, repay: all ? 'all' : out });
      col -= w;
      // A part is paid a little short, see lender().
      debt = all ? 0 : debt - out * 0.999;
    }
  }
  return { legs, col, debt };
}

export { LEV, levStats, maxLeverage, planLegs, targetDebt, wholeSteps };
