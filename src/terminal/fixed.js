import { ethers } from 'ethers';
import { data, ERC20, log, renderActive, same, send, sendTx, switchChain } from './app.js';
import { assetOf, priceOf, wrapsEth } from './assets.js';
import { fixedStore } from './stores.js';
import { shortDate } from './format.js';
import { fmtAmt } from './swap.js';
import { features } from './shared.js';
import { measure, userError } from './runtime.js';
import { terminalState } from './state.js';
import { signer } from './wallet.js';
import { validateTenor } from './safety.js';
import { openBatch, flushBatch } from './transactions.js';

// Fixed Rate: lend or borrow at a rate locked until maturity on Morpho Midnight, routed by Tenor.
// Catalog (markets × maturities × rates) comes cached in /api/rates; quotes, transactions and positions go through the
// /api/tenor relay (Tenor sends no CORS headers). Every transaction is built by Tenor for the user's wallet and sent by it.
// Lifecycle: lend · exit a lend early (resell) · redeem at maturity · borrow against collateral · repay early or at
// maturity (withdrawing collateral in the same payload) · withdraw collateral after repaying.
const TENOR_NAME = { 1: 'Ethereum', 8453: 'Base', 5042: 'Arc' }; // chains Tenor serves
const MIN_ROOM = 1000; // offers smaller than this are not listed (in loan tokens)
const YEAR = 365;
let fx = { positions: [], posFor: null, posBusy: false };

async function tenor(method, path, body, query = {}) {
  const r = await fetch(`/api/tenor?${new URLSearchParams({ path, ...query })}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 429) throw new Error('Tenor is rate-limiting. Wait a minute and try again.');
  if (!r.ok || j.error) {
    const e = j.error || {};
    throw Object.assign(new Error(e.message || `Tenor ${r.status}`), { code: e.code, details: e.details });
  }
  return j.data;
}
const fxDate = (t) => shortDate(t * 1000);
const daysTo = (seconds) => Math.ceil(seconds / 86400 - Date.now() / 864e5);

// Offers in the shape of the other Earn and Borrow rows. The rate holds until the date.
export function fixedRows(side, asset, collateral) {
  const lend = side === 'lend';
  return (data.fixed || []).flatMap((f) => {
    const rate = lend ? f.lendRate : f.borrowRate,
      room = lend ? f.lendLiq : f.borrowLiq,
      days = daysTo(f.maturesAt),
      token = !lend && f.collaterals.find((c) => assetOf(c.symbol) === collateral);
    if (assetOf(f.asset.symbol) !== asset || !rate || !(room >= MIN_ROOM) || days < 3 || (!lend && !token))
      return [];
    const years = days / YEAR,
      row = {
        fixed: f,
        protocol: 'Morpho Midnight',
        market: asset + ' to ' + fxDate(f.maturesAt),
        chainId: f.chainId,
        chain: f.chain,
        asset: f.asset,
        apy: rate,
        years,
        expiry: f.maturesAt * 1000,
        liquidityUsd: room * (priceOf(f.asset) || 1),
        tx: { kind: 'midnight', vault: f.maturityId },
      };
    // What is owed on the date is counted from the start, so a little less can be borrowed.
    const limit = lend ? 0 : token.lltv / (1 + rate * years);
    return [lend ? row : { ...row, collateral: token, ltv: limit, lt: limit }];
  });
}
// The dates in a list of rows, one choice per month, each with the rate of the row that `suggest` picks.
export function termsOf(rows, suggest) {
  const months = new Map();
  for (const r of rows) {
    const time = new Date(r.expiry),
      key = time.toISOString().slice(0, 7);
    if (!months.has(key)) months.set(key, { key, days: new Set(), rows: [], time });
    months.get(key).days.add(shortDate(time));
    months.get(key).rows.push(r);
  }
  return [...months.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ key, days, rows, time }) => ({
      key,
      label:
        days.size === 1
          ? 'By ' + [...days][0]
          : time.toLocaleDateString('en-GB', {
              month: 'long',
              timeZone: 'UTC',
              ...(time.getUTCFullYear() > new Date().getUTCFullYear() + 1 && { year: 'numeric' }),
            }),
      rate: suggest(rows).apy,
    }));
}
export const inTerm = (key) => (r) => new Date(r.expiry).toISOString().startsWith(key);

// The exact rate for an amount. Asked for once per amount: Tenor allows about 30 a minute.
let quoted = {},
  quoteTimer = null;
export function fixedQuote(r, side, amount, done) {
  const principal = ethers.parseUnits(amount.toFixed(r.asset.decimals), r.asset.decimals).toString(),
    key = [r.tx.vault, side, principal].join();
  if (quoted.key === key) return quoted;
  clearTimeout(quoteTimer);
  const mine = (quoted = { key, busy: true });
  quoteTimer = setTimeout(async () => {
    const started = performance.now();
    try {
      const q = await tenor('POST', '/v1/quotes', {
        chain_id: r.chainId,
        maturity_id: r.tx.vault,
        action: side,
        size: { principal },
      });
      measure('vess.fixed-quote', started);
      mine.rate = +q.rate;
      mine.final = +ethers.formatUnits(q.size.amount_at_maturity, r.asset.decimals);
    } catch (e) {
      mine.error =
        e.code === 'INSUFFICIENT_LIQUIDITY' && e.details?.available
          ? `Only ${fmtAmt(+ethers.formatUnits(e.details.available, r.asset.decimals))} ${r.asset.symbol} is available for this date.`
          : e.message;
    }
    mine.busy = false;
    if (mine === quoted) done();
    setTimeout(() => mine === quoted && ((quoted = {}), done()), 90000);
  }, 500);
  return mine;
}

// ---------- positions (Tenor indexes Base, Ethereum, Arc) ----------
const fxTok = (t, chainId) =>
  typeof t === 'object' && t
    ? t
    : (data.fixed || []).flatMap((r) => [r.asset, ...r.collaterals]).find((x) => same(x.address, t || '')) || {
        symbol: '?',
        decimals: 18,
        address: t,
      };
const fxAmtOf = (v, t) => (v == null ? 0 : +ethers.formatUnits(String(v).split('.')[0], t.decimals ?? 18));
async function fxFetchPositions(addr, onError = () => {}) {
  const res = await Promise.allSettled(
    Object.keys(TENOR_NAME).map((id) =>
      tenor('GET', `/v1/accounts/${addr}/positions`, null, { chain_id: id, rate_type: 'fixed' }),
    ),
  );
  res.forEach((x, i) => {
    if (x.status === 'rejected') onError(Object.values(TENOR_NAME)[i]);
  });
  return res.flatMap((x) => (x.status === 'fulfilled' ? x.value : [])).filter((p) => p.status !== 'closed');
}
export function resetFixed() {
  fx = { positions: [], posFor: null, posBusy: false };
  publish();
}
const publish = () => fixedStore.set({ positions: fx.positions, loading: fx.posBusy, delayed: fx.failed || [] });
async function fxLoadPositions() {
  if (!terminalState.account) {
    fx.positions = [];
    return publish();
  }
  fx.posBusy = true;
  fx.posFor = terminalState.account;
  publish();
  const failed = [];
  const revision = terminalState.walletRevision,
    found = await fxFetchPositions(terminalState.account, (name) => failed.push(name));
  if (revision !== terminalState.walletRevision) return;
  fx.failed = failed;
  fx.positions = [...found, ...fx.positions.filter((p) => failed.includes(TENOR_NAME[p.chain_id]))];
  fx.posBusy = false;
  publish();
  features.homeDirty?.();
}
// Called with every drawing of Earn and Borrow. Reads once per wallet.
export function readFixed() {
  if (terminalState.account === fx.posFor || fx.posBusy) return;
  if (!terminalState.account) fx.posFor = null;
  void fxLoadPositions();
}
// What a position can do next, by side and status.
export function fxAction(p) {
  const matured = ['matured', 'redeemable'].includes(p.status);
  if (p.side === 'lend') return matured ? ['redeem', 'Redeem'] : ['resell', 'Exit early'];
  if (p.status === 'repaid') return ['withdraw', 'Withdraw collateral'];
  return ['repay', matured ? 'Repay and withdraw' : 'Repay early'];
}

// ---------- actions: Tenor prepares, the wallet signs ----------
const redraw = () => renderActive(document.body.dataset.view);
// wrap: [token, amount] that has to be there as WETH before Tenor looks.
async function fxRun(chainId, path, body, what, wrap) {
  if (terminalState.busy || terminalState.batch) return;
  let done = false;
  terminalState.busy = true;
  redraw();
  try {
    await switchChain(chainId);
    const s = await signer(),
      me = await s.getAddress();
    if (wrap && wrapsEth(chainId, wrap[0])) {
      const token = new ethers.Contract(wrap[0].address, ERC20, s),
        missing = wrap[1] - (await token.balanceOf(me));
      if (missing > 0n) await send(`Wrap ${ethers.formatEther(missing)} ETH`, token, 'deposit', [], missing);
    }
    log(`Preparing ${what} with Tenor…`);
    const request = {
      chain_id: chainId,
      wallet: me,
      wallet_kind: 'eoa',
      client_id: 'vess',
      deadline_at: Math.floor(Date.now() / 1000) + 300,
      ...body,
    };
    const position = fx.positions.find((x) => x.chain_id === chainId && x.maturity_id === body.maturity_id);
    const market = data.fixed?.find((x) => x.chainId === chainId && x.maturityId === body.maturity_id);
    const p = await tenor('POST', path, request);
    for (const w of p.warnings || []) log(w.message, 'warn');
    if (p.status !== 'ready' || !p.steps?.length)
      throw new Error(p.summary ? `Can't send yet: ${p.summary}` : 'Tenor returned nothing to send.');
    validateTenor(p, request, path.split('/')[2], {
      asset: market?.asset || fxTok(position?.token, chainId),
      maturesAt: market?.maturesAt || position?.matures_at,
      repayLimit: position?.balance?.amount_at_maturity,
    });
    log(p.summary);
    await openBatch(chainId, s);
    for (const st of p.steps)
      await sendTx(st.description || st.role, s, {
        to: st.transaction.to,
        data: st.transaction.data,
        value: BigInt(st.transaction.value || 0),
      });
    await flushBatch(p.summary);
    terminalState.busy = false;
    log(`${p.summary}: done.`, 'ok');
    done = true;
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  quoted = {};
  redraw();
  // Tenor lists it a moment after the confirmation.
  setTimeout(() => {
    fx.posFor = null;
    readFixed();
  }, 4000);
  return done;
}
export function openFixed(r, side, text, collateral) {
  const amount = ethers.parseUnits(text, r.asset.decimals),
    body = { maturity_id: r.tx.vault, size: { principal: String(amount) } };
  let wrap = side === 'lend' && [r.asset, amount];
  if (side === 'borrow') {
    const locked = ethers.parseUnits(collateral, r.collateral.decimals);
    body.deposit_collateral = { token: r.collateral.address, amount: String(locked) };
    wrap = [r.collateral, locked];
  }
  return fxRun(r.chainId, `/v1/${side}/prepare`, body, `${side} ${text} ${r.asset.symbol} fixed`, wrap);
}
function fxManage(p, a) {
  const col = (p.collateral || [])[0],
    ct = col && fxTok(col.token, p.chain_id),
    base = { maturity_id: p.maturity_id };
  if (a === 'redeem') return fxRun(p.chain_id, '/v1/redeem/prepare', base, 'redeem');
  if (a === 'resell') return fxRun(p.chain_id, '/v1/resell/prepare', base, 'early exit');
  if (a === 'repay')
    return fxRun(
      p.chain_id,
      '/v1/repay/prepare',
      ct ? { ...base, withdraw_collateral: { token: ct.address } } : base,
      'repay',
    ); // no size = the whole debt; no amount = all collateral
  if (a === 'withdraw')
    return fxRun(
      p.chain_id,
      '/v1/manage/prepare',
      { ...base, withdraw_collateral: { token: ct.address } },
      'withdraw collateral',
    );
}

// The collateral's price at which the loan is closed.
function liquidation(p, token) {
  const c = (p.collateral || [])[0],
    offer = (data.fixed || []).find((f) => f.chainId === p.chain_id && f.maturityId === p.maturity_id),
    limit = c && offer?.collaterals.find((t) => same(t.address, fxTok(c.token, p.chain_id).address))?.lltv,
    amount = c && fxAmtOf(c.amount, fxTok(c.token, p.chain_id));
  if (p.side === 'lend' || !limit || !amount) return null;
  return (fxAmtOf(p.balance?.amount_at_maturity, token) * (priceOf(token) || 1)) / (amount * limit);
}

// ---------- wiring ----------
export const fixedActions = {
  describe(p) {
    const token = fxTok(p.token, p.chain_id),
      [step, action] = fxAction(p),
      locked = (p.collateral || []).map((c) => {
        const t = fxTok(c.token, p.chain_id);
        return fmtAmt(fxAmtOf(c.amount, t)) + ' ' + t.symbol;
      });
    return {
      key: [p.chain_id, p.maturity_id, p.side].join(':'),
      name: (p.side === 'lend' ? 'Lending ' : 'Borrowing ') + token.symbol,
      locked: locked.join(', '),
      until: p.matures_at ? fxDate(p.matures_at) : '—',
      chain: TENOR_NAME[p.chain_id] || String(p.chain_id),
      symbol: token.symbol,
      now: fmtAmt(fxAmtOf(p.balance?.current_value, token)) + ' ' + token.symbol,
      final: fmtAmt(fxAmtOf(p.balance?.amount_at_maturity, token)) + ' ' + token.symbol,
      rate: p.cost_basis?.rate || null,
      liquidation: liquidation(p, token),
      action,
      hint: {
        redeem: 'It has ended. Take out the full amount.',
        resell: 'Leaving early sells it at the market price.',
        withdraw: 'The loan is repaid. Your collateral is free.',
        repay: 'Repays all of it and returns your collateral.',
      }[step],
    };
  },
  manage: (p) => fxManage(p, fxAction(p)[0]),
};

export { fxFetchPositions, fxTok, fxAmtOf, TENOR_NAME, fxDate };
