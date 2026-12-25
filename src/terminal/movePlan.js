// Moving a loan: to another lender, to other collateral, to another loan token, or all at once. No flash loan is needed.
// A part of the collateral that the old lender can spare goes over first, borrows there, and pays back a part here. That
// frees more, and so on. Every step holds by itself, and wallets that can bundle send the lot as one transaction.
// How far each step may go towards a lender's limit.
export const ROOM = 0.95;
const STEPS = 12;

// from, to: { ltv, col, debt } with the prices of their own tokens. All amounts in token units.
// swap('col' | 'debt', amount) -> { out, ... }: what comes out at least. Only asked for when the tokens differ, and kept
// with the step it belongs to.
export async function planMove({ col, debt, from, to, sameCol, sameDebt, sameAccount }, swap) {
  const steps = [],
    worth = (x) => x * 1e-7; // rounding
  let there = 0, // collateral with the new lender
    owed = 0, // loan with the new lender
    rate = 1; // what the last debt swap kept of its worth
  const all = debt;
  while (debt > 0 || (col > 0 && !(sameAccount && sameCol))) {
    if (steps.length >= STEPS) throw Error('This loan is too close to its limit to move. Pay back a part first.');
    const step = {};
    if (!(sameAccount && sameCol)) {
      // In one account the new collateral already carries its part.
      const carried = sameAccount ? there * to.col * to.ltv * ROOM : 0,
        burden = Math.max(0, debt * from.debt + (sameAccount ? owed * to.debt : 0) - carried);
      const free = burden > 0 ? col - burden / (from.col * from.ltv * ROOM) : col;
      if (!(free > col * 0.01)) throw Error('This loan is too close to its limit to move. Pay back a part first.');
      step.last = free >= col;
      step.withdraw = Math.min(free, col);
      if (!sameCol) step.colSwap = await swap('col', step.withdraw);
      step.supply = sameCol ? step.withdraw : step.colSwap.out;
      col = step.last ? 0 : col - step.withdraw;
      there += step.supply;
    }
    if (debt > 0 && !(sameAccount && sameDebt)) {
      const limit = sameAccount
        ? ((col * from.col * from.ltv + there * to.col * to.ltv) * ROOM - debt * from.debt) / to.debt - owed
        : (there * to.col * to.ltv * ROOM) / to.debt - owed;
      const ideal = (debt * from.debt) / to.debt;
      let take;
      // The last part pays whatever is left, so it has to cover the interest until then too. A swap that falls short of
      // that is asked for again with what it loses added.
      for (let tries = 0; tries < 3; tries++) {
        const need = ideal * (sameDebt ? 1.001 : 1.002 / rate);
        take = Math.min(limit, need);
        if (!(take > worth(all))) throw Error('The new lender does not lend enough against this.');
        if (!sameDebt) step.debtSwap = await swap('debt', take);
        step.repay = sameDebt ? take : step.debtSwap.out;
        step.done = step.repay >= debt * 1.0005;
        rate = (step.repay * from.debt) / (take * to.debt);
        if (step.done || take < need) break;
      }
      step.borrow = take;
      owed += take;
      // A part is paid a little short, see lender().
      debt = step.done ? 0 : debt - step.repay * 0.999;
    } else if (sameAccount && sameDebt && !step.withdraw) break;
    steps.push(step);
    if (sameAccount && sameDebt && !col) break;
  }
  return {
    steps,
    col: there + (sameAccount && sameCol ? col : 0),
    debt: owed || (sameAccount && sameDebt ? all : 0),
  };
}
