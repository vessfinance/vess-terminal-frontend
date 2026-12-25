// Everything Lockstep runs: the vaults' value and the deposits behind self-custody positions, every open forward
// from both, and how the notional splits. A vault's strikes on one expiry and side count as one position.
export function bookOf(stats, vaults, now = Date.now()) {
  const rows = [];
  for (const v of vaults || []) {
    const groups = new Map();
    for (const f of v.forwards || []) {
      if (!f.expiry || !Number.isFinite(f.notional)) continue;
      const key = [f.underlying, f.expiry, f.side].join('|');
      const g = groups.get(key) || {
        vault: v,
        venue: 'derive',
        asset: f.underlying,
        side: f.side,
        expiry: f.expiry * 1000,
        units: 0,
        notional: 0,
        opened: null,
        auto: true,
      };
      g.units += f.units;
      g.notional += f.notional;
      if (f.opened) g.opened = Math.min(g.opened ?? Infinity, f.opened * 1000);
      groups.set(key, g);
    }
    rows.push(...groups.values());
  }
  for (const o of stats?.open || [])
    rows.push({ ...o, vault: null, expiry: o.expiry * 1000, opened: o.openedDay });

  const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);
  const notional = sum(rows, (r) => r.notional);
  const split = (keyOf) => {
    const slices = new Map();
    for (const r of rows) {
      const s = slices.get(keyOf(r)) || { key: keyOf(r), notional: 0 };
      s.notional += r.notional;
      slices.set(s.key, s);
    }
    return [...slices.values()]
      .map((s) => ({ ...s, share: notional ? s.notional / notional : 0 }))
      .sort((a, b) => b.notional - a.notional);
  };

  // Older positions can lack their own deposit, so each venue's known deposits are scaled to the published total.
  const venues = new Map();
  for (const o of stats?.open || []) venues.set(o.venue, (venues.get(o.venue) || 0) + (o.deposit || 0));
  const known = sum([...venues.values()], (x) => x);
  const self = stats?.deposits.open || 0;
  const holders = [
    ...(vaults || []).map((v) => ({ key: v.slug, vault: v, value: v.nav })),
    ...(known
      ? [...venues].map(([venue, usd]) => ({ key: 'self-' + venue, venue, value: (usd * self) / known }))
      : [{ key: 'self', value: self }]),
  ]
    .filter((h) => h.value > 0)
    .sort((a, b) => b.value - a.value);

  const live = rows.filter((r) => r.expiry > now);
  const weight = sum(live, (r) => r.notional);
  return {
    total: sum(holders, (h) => h.value),
    holders,
    rows,
    notional,
    assets: split((r) => r.asset),
    expiries: split((r) => r.expiry).sort((a, b) => a.key - b.key),
    venues: split((r) => r.venue),
    long: sum(
      rows.filter((r) => r.side === 'long'),
      (r) => r.notional,
    ),
    short: sum(
      rows.filter((r) => r.side === 'short'),
      (r) => r.notional,
    ),
    daysLeft: weight ? sum(live, (r) => (r.notional * (r.expiry - now)) / 86400000) / weight : null,
    unlisted: stats ? Math.max(0, stats.positions.open - stats.open.length) : 0,
  };
}
