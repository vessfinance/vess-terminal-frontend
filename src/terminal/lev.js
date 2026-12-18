// Leverage planner (no DOM, no ethers): turns a position + a target debt into loop legs.
// Up:   borrow stablecoin → swap to ETH → supply, repeated.
// Down: withdraw ETH → swap to stablecoin → repay, repeated.
// No flash loan, so every intermediate step must be valid on its own: each leg stays under
// U × the market's borrow limit at price P. The page sends all legs as one batch (one confirmation).
const LEV = { U: 0.9, SLIP_BPS: 50, MAX_LOOPS: 12, DUST: 0.01 };

// Leverage L = exposure / equity. Debt that gives L at price P (equity kept, swap costs ignored).
const targetDebt = (col, debt, P, L) => Math.max(0, (L - 1) * (col * P - debt));
// Leverage after n full loops at cap c is 1 + c + … + c^n; past MAX_LOOPS the planner refuses, so that (minus 3% for swap costs) is the max
const maxLeverage = (ltv) => {
  const c = ltv * LEV.U;
  return Math.min(1 / (1 - c), ((1 - c ** (LEV.MAX_LOOPS + 1)) / (1 - c)) * 0.97);
};

// col: ETH, debt: USD, P: ETH price, lt: liquidation threshold, apys as fractions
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

// swap(dir, amountIn) -> min amount out; dir 'buy' = stablecoin→ETH, 'sell' = ETH→stablecoin. May be async.
// close: also repay everything (final leg repays 'all').
async function planLegs({ col, debt, P, ltv, target, close = false }, swap) {
  const legs = [],
    cap = ltv * LEV.U,
    slip = LEV.SLIP_BPS / 1e4;
  const guard = () => {
    if (legs.length >= LEV.MAX_LOOPS)
      throw new Error(`Needs more than ${LEV.MAX_LOOPS} swaps. Pick a lower leverage.`);
  };
  if (close) target = 0;
  if (target > debt + LEV.DUST) {
    while (target - debt > LEV.DUST) {
      guard();
      const b = Math.min(target - debt, col * P * cap - debt);
      if (b <= LEV.DUST) throw new Error('Position is at its safe borrow limit. Pick a lower leverage.');
      const out = await swap('buy', b);
      legs.push({ borrow: b, supply: out });
      col += out;
      debt += b;
    }
  } else {
    // Sales are sized from the price actually received (swap's guaranteed output per unit sold), which can sit below the
    // oracle P (e.g. Pendle PT oracles). The last leg only claims "repay all" if its guaranteed output covers the debt.
    let pMin = P * (1 - slip);
    while (debt > target + LEV.DUST || (target === 0 && debt > 0)) {
      guard();
      const free = col - debt / (P * cap); // ETH that can leave while staying under the cap
      const final = target === 0;
      // final leg: 0.3% extra over the debt for interest that accrues before the batch lands
      const need = ((debt - target) * (final ? 1.003 : 1)) / pMin;
      const w = Math.min(need, free);
      if (w <= 1e-9)
        throw new Error(
          'Too close to the limit to unwind with swaps. Add collateral or repay with stablecoins first.',
        );
      const out = await swap('sell', w);
      pMin = Math.min(pMin, out / w);
      const all = final && out >= debt * 1.001;
      legs.push({ withdraw: w, repay: all ? 'all' : out });
      col -= w;
      debt = all ? 0 : debt - out;
    }
  }
  return { legs, col, debt };
}

export { LEV, levStats, maxLeverage, planLegs, targetDebt };
