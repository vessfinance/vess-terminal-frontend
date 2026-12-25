// Every trade in one batch moves the price for the next one, but a quote only knows the market as it is now.
// So the later trades are priced as part of the running total, and get that much more room.
const MOST_ROOM = 0.05;
export function runningPrices({ ask, keyOf, me, slip }) {
  const tally = new Map();
  return async (mk, dir, amountIn) => {
    const tokens = [mk.asset.address, mk.collateral.address],
      [from, to] = dir === 'buy' ? tokens : tokens.reverse(),
      key = keyOf(mk) + dir,
      before = tally.get(key);
    const quote = (amount, room = slip) => ask(mk, from, to, amount, me, room);
    // After the date PT pays out 1:1, whatever the size.
    if (!before || mk.expired) {
      const q = await quote(amountIn);
      tally.set(key, { in: amountIn, out: q.out, trades: 1 });
      return q;
    }
    const [alone, total] = await Promise.all([quote(amountIn), quote(before.in + amountIn)]);
    const share = Number(total.out - before.out) / Number(alone.out);
    tally.set(key, { in: before.in + amountIn, out: total.out, trades: before.trades + 1 });
    // The running total is itself an estimate: measured on chain it was up to 0.2% off by the third trade.
    const room = 1 - share * (1 - slip) + 0.001 * before.trades;
    if (room > MOST_ROOM) throw Error('This market is too small for that. Use a smaller amount or less leverage.');
    return quote(amountIn, +room.toFixed(4));
  };
}
