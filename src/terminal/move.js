import { acted } from './activity.js';
import { ethers } from 'ethers';
import {
  allLoans,
  data,
  ERC20,
  freshLoan,
  loadPositions,
  log,
  mkey,
  render,
  renderPositions,
  same,
  send,
  sendTx,
  switchChain,
  unwrap,
} from './app.js';
import { assetOf, kindOf, priceOf } from './assets.js';
import { dropFound } from './home.js';
import { approvals, isNativeAsset, lender, opensAtOnce, pooled, targetOf } from './lenders.js';
import { canSwap, kyberQuote, units, wethOn } from './leverage.js';
import { planMove, ROOM } from './movePlan.js';
import { userError } from './runtime.js';
import { validateMarket } from './safety.js';
import { terminalState } from './state.js';
import { flushBatch, openBatch } from './transactions.js';
import { signer } from './wallet.js';

const share = (a, b) => same(targetOf(a.tx), targetOf(b.tx)) && pooled(a.tx);

const amounts = (e) => ({
  col: +ethers.formatUnits(e.col, e.r.collateral.decimals),
  debt: +ethers.formatUnits(e.debt, e.r.asset.decimals),
});
const tokenKey = (token) => assetOf(token.symbol);
// Every market on the same network that could take this loan over.
function targets(e) {
  const { r } = e,
    { debt } = amounts(e),
    usd = debt * priceOf(r.asset);
  return data.loans.filter(
    (x) =>
      x.chainId === r.chainId &&
      !opensAtOnce(x.tx) &&
      !x.full &&
      (x.tradable !== false || tokenKey(x.collateral) === tokenKey(r.collateral)) &&
      mkey(x) !== mkey(r) &&
      (x.liquidityUsd == null || x.liquidityUsd > usd * 1.1) &&
      // The same account can only change what it holds, not its mode.
      (!share(x, r) || (x.tx.emode ?? 0) === (r.tx.emode ?? 0)) &&
      (canSwap(r.chainId) ||
        (tokenKey(x.collateral) === tokenKey(r.collateral) && tokenKey(x.asset) === tokenKey(r.asset))) &&
      // Another loan with the new lender would count in, and this plan does not know about it.
      (share(x, r) ||
        !allLoans().some(
          (p) =>
            p !== e &&
            p.debt > 0n &&
            p.r.chainId === x.chainId &&
            pooled(x.tx) &&
            same(targetOf(p.r.tx), targetOf(x.tx)),
        )),
  );
}
const terms = (r) => ({ ltv: r.ltv, col: priceOf(r.collateral), debt: priceOf(r.asset) });
const shape = (e, to) => ({
  ...amounts(e),
  from: terms(e.r),
  to: terms(to),
  sameCol: tokenKey(e.r.collateral) === tokenKey(to.collateral),
  sameDebt: tokenKey(e.r.asset) === tokenKey(to.asset),
  sameAccount: share(e.r, to),
});
const guess = (e, to) => async (side, x) => {
  const [a, b] = side === 'col' ? [e.r.collateral, to.collateral] : [to.asset, e.r.asset];
  return { out: ((x * priceOf(a)) / priceOf(b)) * 0.998 };
};
const yearly = (r, at) => at.debt * priceOf(r.asset) * r.apy - at.col * priceOf(r.collateral) * (r.colApy || 0);

export const moveActions = {
  // Not for one loan out of several in the same account: they share the collateral.
  possible: (e) => e.debt > 0n && e.col > 0n && !(e.otherDebt > 1) && !(e.otherCol > 1) && targets(e).length > 0,
  options(e, { collateral, asset }) {
    const all = targets(e),
      names = (list, pick) => [...new Set(list.map((r) => tokenKey(pick(r))))];
    const own = [tokenKey(e.r.collateral), tokenKey(e.r.asset)],
      cols = names(all, (r) => r.collateral);
    const withCol = all.filter((r) => tokenKey(r.collateral) === collateral),
      now = yearly(e.r, amounts(e));
    const rows = withCol
      .filter((r) => tokenKey(r.asset) === asset)
      .sort((a, b) => a.apy - b.apy)
      .map((r) => {
        const { col, debt, from, to } = shape(e, r);
        const moved = { col: (col * from.col) / to.col, debt: (debt * from.debt) / to.debt };
        const ltv = (moved.debt * to.debt) / (moved.col * to.col);
        return {
          r,
          key: mkey(r),
          fits: ltv < r.ltv * ROOM,
          saves: now - yearly(r, moved),
          liquidation: (moved.debt * to.debt) / (moved.col * (r.lt || r.ltv)),
          // Against a loan that is not in dollars, only the distance means something.
          drop:
            kindOf(r.asset.symbol) === 'USD' && kindOf(r.collateral.symbol) !== 'USD'
              ? null
              : 1 - ltv / (r.lt || r.ltv),
        };
      })
      .filter((x) => x.fits);
    const first = (list, mine) => [...new Set([mine, ...list])];
    return {
      collaterals: first(cols, own[0]),
      assets: first(
        names(withCol.length ? withCol : all, (r) => r.asset),
        own[1],
      ),
      rows,
      same: collateral === own[0] && asset === own[1],
    };
  },
  async preview(e, to) {
    try {
      const plan = await planMove(shape(e, to), guess(e, to));
      return { steps: plan.steps.length };
    } catch (x) {
      return { error: x.message };
    }
  },
  move: moveLoan,
};

async function moveLoan(shown, to) {
  const { r } = shown;
  if (terminalState.busy || terminalState.batch) return;
  terminalState.busy = true;
  render();
  renderPositions();
  let done = false;
  try {
    validateMarket(r);
    validateMarket(to);
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      e = await freshLoan(shown, s.provider, me);
    // ETH with a Fluid vault is the real thing. Everyone else takes WETH, so that is what travels.
    const weth = wethOn(r.chainId);
    const solid = (token) => (isNativeAsset(token) ? weth : token),
      c1 = solid(r.collateral),
      d1 = solid(r.asset),
      c2 = to.collateral,
      d2 = to.asset;
    let count = 0;
    const plan = await planMove(shape(e, to), async (side, x) => {
      const [a, b] = side === 'col' ? [c1, c2] : [d2, d1];
      log('Pricing swap ' + ++count + '…');
      // Decimals are rounded, so ask for a hair less than there is.
      const q = await kyberQuote(
        r.chainId,
        a.address,
        b.address,
        units(x * (1 - 1e-12), a.decimals),
        me,
        Math.min(100, 40 + 5 * count),
      );
      return { out: +ethers.formatUnits(q.min, b.decimals), q };
    });
    const router = plan.steps.flatMap((x) => [x.colSwap?.q, x.debtSwap?.q]).find(Boolean)?.router;
    await openBatch(r.chainId, s);
    const from = lender(r, s, me, e),
      dest = lender(to, s, me),
      need = approvals(s);
    // In whole units, so what is approved, supplied and repaid match to the last digit.
    let takenOut = 0n;
    const steps = plan.steps.map((x) => {
      const step = { ...x };
      if (x.withdraw) {
        const q = x.colSwap?.q;
        step.out = x.last ? e.col - takenOut : q ? q.amountIn : units(x.withdraw, c1.decimals);
        // A quote for the rest was asked for a rounded amount. Never trade more than there is.
        if (q && q.amountIn > step.out) throw Error('The amounts moved. Try again.');
        takenOut += step.out;
        step.in = q ? q.min : step.out;
        step.colQ = q;
      }
      if (x.borrow) {
        const q = x.debtSwap?.q;
        step.take = q ? q.amountIn : units(x.borrow, d2.decimals);
        step.pay = q ? q.min : step.take;
        step.debtQ = q;
      }
      return step;
    });
    for (const x of steps) {
      if (x.colQ) need.add(c1, router, x.colQ.amountIn);
      if (x.in) need.add(c2, dest.to, x.in);
      if (x.debtQ) need.add(d2, router, x.debtQ.amountIn);
      if (x.pay) from.owe !== null && need.add(d1, from.owe ?? from.to, x.pay);
    }
    await need.send();
    // From what just came out, not from what the wallet had.
    const wrapTo = (n) => send('Wrap ETH', new ethers.Contract(weth.address, ERC20, s), 'deposit', [], n);
    const trade = (q, a, b) =>
      sendTx(`Swap ${a.symbol} → ${b.symbol}`, s, { to: q.router, data: q.data, value: 0n });
    if (!share(r, to)) await dest.prepare();
    let first = true;
    for (const x of steps) {
      if (x.out) {
        await (x.last ? from.withdrawAll(x.out) : from.withdraw(x.out));
        if (isNativeAsset(r.collateral)) await wrapTo(x.out);
        if (x.colQ) await trade(x.colQ, c1, c2);
        await dest.supply(x.in);
        if (first) await dest.enable();
        first = false;
      }
      if (x.take) {
        await dest.borrow(x.take);
        if (x.debtQ) await trade(x.debtQ, d2, d1);
        if (isNativeAsset(r.asset)) await unwrap(s, { chainId: r.chainId, collateral: weth }, x.pay);
        await (x.done ? from.repayAll(x.pay) : from.repay(x.pay));
      }
    }
    await flushBatch('Move loan');
    terminalState.positions = terminalState.positions.filter((x) => x !== shown);
    dropFound('loans', shown);
    terminalState.busy = false;
    acted(to.protocol, `Moved the ${assetOf(r.asset.symbol)} loan here from ${r.protocol}`, r);
    log(`Done. Your loan is with ${to.protocol} now.`, 'ok');
    done = true;
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  }
  render();
  renderPositions();
  await loadPositions();
  return done;
}
