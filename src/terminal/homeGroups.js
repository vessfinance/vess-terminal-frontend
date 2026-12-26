import { ethers } from 'ethers';
import { marketLogo } from './logos.js';
import { quantity } from './format.js';
import { chainLabel } from './app.js';
import { fmtAmt } from './swap.js';
import { fxDate } from './fixed.js';
import { shortDate } from './format.js';

// Six digits are plenty to recognise a balance. Swap still uses the exact one.
const shortAmount = (t) =>
  t.amt >= 1e6 && t.exact
    ? quantity(t.exact.split('.')[0])
    : (+t.amt.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 8 });
const sum = (rows, field) => rows.reduce((total, r) => total + (r[field] ?? 0), 0);
const count = (n, one, many = one + 's') => (n ? n + ' ' + (n === 1 ? one : many) : '');
const signed = (n) => (n < 0 ? '−' : '+') + '$' + Math.abs(n).toFixed(2);
const percent = (n) => (n * 100).toFixed(2) + '%';
const OPTION = /^([A-Z0-9]+)-(\d{4})(\d\d)(\d\d)-([0-9.]+)-([CP])$/;

// A yield strategy on Derive is a call and a put at one strike and date, with the opposite perp of the same size.
export function strategies(positions) {
  return positions.flatMap((call) => {
    const match = OPTION.exec(call.instrument_name);
    if (match?.[6] !== 'C' || !+call.amount) return [];
    const put = positions.find((p) => p.instrument_name === call.instrument_name.slice(0, -1) + 'P');
    const perp = positions.find((p) => p.instrument_name === match[1] + '-PERP');
    if (!put || !perp || +put.amount !== -call.amount || +perp.amount !== +put.amount) return [];
    return [{ asset: match[1], ends: Date.UTC(match[2], match[3] - 1, match[4]), legs: [call, put, perp] }];
  });
}
const pnl = (p) => (Number.isFinite(+p.unrealized_pnl) ? +p.unrealized_pnl : null);
const total = (rows) => (rows.every((r) => r == null) ? null : rows.reduce((a, b) => a + (b ?? 0), 0));

function derive(account) {
  const found = strategies(account.positions || []),
    used = new Set(found.flatMap((s) => s.legs)),
    rest = (account.positions || []).filter((p) => !used.has(p) && +p.amount);
  const hedges = found.map((s) => {
    const [call, put, perp] = s.legs.map(pnl);
    return {
      icon: s.asset,
      name: s.asset + ' strategy',
      detail:
        signed((call ?? 0) + (put ?? 0)) + ' options, ' + signed(perp ?? 0) + ' perp, ends ' + shortDate(s.ends),
      profit: total([call, put, perp]),
    };
  });
  const single = rest.map((p) => {
    const m = OPTION.exec(p.instrument_name),
      size = Math.abs(p.amount);
    return m
      ? {
          icon: m[1],
          name: m[1] + (m[6] === 'C' ? ' above ' : ' below ') + '$' + Number(m[5]).toLocaleString('en-US'),
          detail:
            (p.amount > 0 ? 'Bought ' : 'Sold ') +
            (m[6] === 'C' ? 'call' : 'put') +
            ', ' +
            fmtAmt(size) +
            ' ' +
            m[1] +
            ', ends ' +
            shortDate(Date.UTC(m[2], m[3] - 1, m[4])),
          profit: pnl(p),
          option: true,
        }
      : {
          icon: p.instrument_name.replace('-PERP', ''),
          name: (p.amount > 0 ? 'Long ' : 'Short ') + p.instrument_name.replace('-PERP', ''),
          detail: fmtAmt(size) + ' on Derive',
          profit: pnl(p),
        };
  });
  // The account is one pool of margin. Count it once: in Yield when strategies are all it holds, otherwise in Options.
  const pool = { name: 'Derive account', detail: 'Everything in it, at market value', value: account.usd };
  const inYield = hedges.length > 0 && !rest.length;
  return { yield: inYield ? [...hedges, pool] : hedges, options: inYield ? [] : [...single, pool] };
}

function credit(items) {
  const seen = new Set();
  return items.map((x) => {
    if (x.kind === 'fixed') {
      const chain = chainLabel(x.p.chain_id);
      return {
        type: x.lend ? 'deposit' : 'loan',
        icon: x.t.symbol,
        name: (x.lend ? 'Lending ' : 'Borrowing ') + fmtAmt(x.now) + ' ' + x.t.symbol,
        detail: 'Fixed on ' + chain + (x.p.matures_at ? ', ends ' + fxDate(x.p.matures_at) : ''),
        value: x.supplied - x.debt,
      };
    }
    const where = x.r.protocol + ' on ' + x.r.chain;
    if (x.kind === 'deposit' && x.r.pt)
      return {
        type: 'deposit',
        icon: x.r.pt.symbol,
        name: fmtAmt(x.amount) + ' ' + x.r.market,
        detail: where + (x.r.expired ? ', ready to redeem' : ', fixed to ' + shortDate(x.r.expiry)),
        value: x.supplied,
      };
    if (x.kind === 'deposit')
      return {
        type: 'deposit',
        icon: x.r.asset.symbol,
        name: 'Lending ' + fmtAmt(x.amount) + ' ' + x.r.asset.symbol,
        detail: where + ', ' + percent(x.r.apy),
        value: x.supplied,
      };
    // Aave shares one collateral balance across every loan in a pool, so it is only counted once.
    const shared = x.colKey && seen.has(x.colKey);
    if (x.colKey) seen.add(x.colKey);
    const symbol = x.r.collateral.symbol;
    if (x.kind === 'pt')
      return {
        type: 'multiplied',
        icon: symbol,
        name: symbol + (x.debt ? ', multiplied' : ''),
        detail: where + ', ' + percent(x.st.netApy),
        value: x.supplied - x.debt,
      };
    return {
      type: x.debt ? 'loan' : 'deposit',
      icon: x.debt ? x.r.asset.symbol : symbol,
      name: x.debt
        ? 'Borrowing ' + fmtAmt(x.owed) + ' ' + x.r.asset.symbol
        : fmtAmt(x.col) + ' ' + symbol + ' supplied',
      detail: where + (x.debt ? ', ' + percent(x.r.apy) + ', against ' + fmtAmt(x.col) + ' ' + symbol : ''),
      value: (shared ? 0 : x.supplied) - x.debt,
    };
  });
}

function perps(rows) {
  return rows.flatMap((v) => {
    if (v.perps?.length) {
      const held = v.perps.map((p) => ({
        icon: p.name,
        logo: marketLogo(p.name, p.id ? [{ v: 'hl', id: p.id }] : []),
        name: (p.size > 0 ? 'Long ' : 'Short ') + p.name + (p.leverage ? ', ' + p.leverage + '×' : ''),
        detail: fmtAmt(Math.abs(p.size)) + ' ' + p.name + ' on ' + v.name,
        value: p.margin,
        profit: p.pnl,
        position: true,
      }));
      const free = v.usd - sum(held, 'value');
      return [
        ...held,
        {
          icon: 'USDC',
          name: v.unified ? fmtAmt(Math.max(0, free)) + ' USDC' : 'Free margin',
          detail: 'On ' + v.name,
          value: free,
        },
      ];
    }
    if (v.market)
      return [
        {
          icon: v.market.replace(/ (long|short)$/, ''),
          name: v.market.replace(
            /^(.*) (long|short)$/,
            (_, n, side) => (side === 'long' ? 'Long ' : 'Short ') + n,
          ),
          detail: 'On ' + v.name,
          value: v.usd,
          profit: v.pnl,
          position: true,
        },
      ];
    return [{ name: v.symbol ? fmtAmt(v.amt) + ' ' + v.symbol : v.detail, detail: 'On ' + v.name, value: v.usd }];
  });
}

// What someone has in a vault, in one or two short lines.
export function vaultLines(v) {
  const shares = (n) => fmtAmt(n) + (n === 1 ? ' share' : ' shares');
  const lines = [
    v.held > 0 && shares(v.held),
    v.ready > 0 && shares(v.ready) + ' ready to claim',
    v.leaving > 0 && shares(v.leaving) + ' leaving at the next settlement',
    v.claim > 0 && fmtAmt(v.claim) + ' USDC ready to claim',
    v.waiting > 0 && !v.shares && !v.claim && 'Deposit waiting',
  ].filter(Boolean);
  lines[0] = (lines[0] || 'Deposit waiting') + ' on ' + v.chain;
  if (v.waiting > 0 && v.coming > 0)
    lines.push(
      'About ' +
        fmtAmt(+v.coming.toPrecision(3)) +
        (v.shares > 0 ? ' more' : ' shares') +
        ' at the next settlement',
    );
  return lines;
}

// Everything a wallet holds, once, in the same five parts as the sidebar.
export function homeGroups({ tokens, items, exchanges, vaults, logoOf }) {
  const accounts = exchanges.filter((v) => v.positions).map(derive),
    strategiesHeld = accounts.flatMap((a) => a.yield),
    optionsHeld = accounts.flatMap((a) => a.options),
    perpsHeld = perps(exchanges.filter((v) => !v.positions)),
    creditHeld = credit(items);
  const vaultsHeld = vaults.map((v) => ({
    name: v.name + ' vault',
    detail: vaultLines(v),
    value: v.usd,
  }));
  const wallet = tokens
    .slice()
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1))
    .map((t) => ({
      icon: t.symbol,
      logo: logoOf(t),
      name: shortAmount(t) + ' ' + t.symbol,
      detail: 'On ' + chainLabel(t.chainId),
      value: t.usd ?? null,
      small: t.usd != null && t.usd < 1,
      address: t.address && t.address !== ethers.ZeroAddress ? t.address : undefined,
    }));
  const types = (type) => creditHeld.filter((x) => x.type === type).length;
  const group = (key, summary, held) => ({
    key,
    summary,
    items: held,
    value: sum(held, 'value'),
    profit: total(held.map((x) => x.profit)),
  });
  // A deposit that waits for its first settlement is not running yet.
  const running = vaults.filter((v) => v.shares > 0 || !v.waiting).length;
  const plans = strategiesHeld.filter((x) => x.profit !== undefined).length + running;
  return [
    group(
      'Yield',
      [
        count(plans, 'strategy', 'strategies'),
        vaults.length > running && count(vaults.length - running, 'deposit') + ' waiting',
      ]
        .filter(Boolean)
        .join(', '),
      [...strategiesHeld, ...vaultsHeld],
    ),
    group(
      'Credit',
      [
        count(types('deposit'), 'deposit'),
        count(types('loan'), 'loan'),
        types('multiplied') ? types('multiplied') + ' multiplied' : '',
      ]
        .filter(Boolean)
        .join(', '),
      creditHeld,
    ),
    group(
      'Perps',
      count(perpsHeld.filter((x) => x.position).length, 'position') ||
        (perpsHeld.length ? 'No open positions' : ''),
      perpsHeld,
    ),
    group(
      'Options',
      count(optionsHeld.filter((x) => x.option).length, 'position') ||
        (optionsHeld.length ? 'No open positions' : ''),
      optionsHeld,
    ),
    group('Wallet', count(wallet.length, 'token'), wallet),
  ];
}
