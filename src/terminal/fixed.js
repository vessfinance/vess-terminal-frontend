import { ethers } from 'ethers';
import { data, pct, esc, gauge, money, levelOf, same, switchChain, log, sendTx } from './app.js';
import { lifi, fmtAmt } from './swap.js';
import { $, features } from './shared.js';
import { measure, userError } from './runtime.js';
import { terminalState } from './state.js';
import { connect, signer } from './wallet.js';
import { validateTenor } from './safety.js';
import { openBatch, flushBatch } from './transactions.js';

// Fixed Rate: lend or borrow at a rate locked until maturity on Morpho Midnight, routed by Tenor.
// Catalog (markets × maturities × rates) comes cached in /api/rates; quotes, transactions and positions go through the
// /api/tenor relay (Tenor sends no CORS headers). Every transaction is built by Tenor for the user's wallet and sent by it.
// Lifecycle: lend · exit a lend early (resell) · redeem at maturity · borrow against collateral · repay early or at
// maturity (withdrawing collateral in the same payload) · withdraw collateral after repaying.
const TENOR_NAME = { 1: 'Ethereum', 8453: 'Base', 5042: 'Arc' }; // chains Tenor serves
const FX_MIN_LIQ = 1000; // hide sides with less than this much available (in loan-token units)
let fx = {
  side: 'lend',
  key: null,
  col: null,
  quote: null,
  qKey: '',
  qErr: '',
  qBusy: false,
  positions: [],
  posFor: null,
  posBusy: false,
  px: {},
};
let fxTimer = null,
  fxSeq = 0;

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
const fxKey = (r) => `${r.chainId}:${r.maturityId}`;
const fxRows = () =>
  (data.fixed || []).filter(
    (r) =>
      (r.lendRate && r.lendLiq >= FX_MIN_LIQ) ||
      (r.borrowRate && r.borrowLiq >= FX_MIN_LIQ && r.collaterals.length),
  );
const fxSideOk = (r, side) =>
  side === 'lend'
    ? r.lendRate && r.lendLiq >= FX_MIN_LIQ
    : r.borrowRate && r.borrowLiq >= FX_MIN_LIQ && r.collaterals.length;
const fxDate = (t) =>
  new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fxDays = (t) => Math.max(0, (t * 1000 - Date.now()) / 864e5);
const fxBacked = (r) => r.collaterals.map((c) => c.symbol).join(', ') || r.asset.symbol;
function fxSel() {
  const rows = fxRows(),
    cur = rows.find((r) => fxKey(r) === fx.key);
  if (cur && fxSideOk(cur, fx.side)) return cur;
  const ok = rows.filter((r) => fxSideOk(r, fx.side)); // default: deepest liquidity on this side
  return (
    cur ||
    ok.sort((a, b) => (fx.side === 'lend' ? b.lendLiq - a.lendLiq : b.borrowLiq - a.borrowLiq))[0] ||
    rows[0]
  );
}
const fxSibs = (r) =>
  fxRows()
    .filter((x) => x.chainId === r.chainId && x.marketId === r.marketId)
    .sort((a, b) => a.maturesAt - b.maturesAt);

// USD price of a token, for the borrow LTV preview (LI.FI's token API; stablecoins at 1 if it doesn't know them)
async function fxPrice(chainId, t) {
  const k = chainId + t.address;
  if (k in fx.px) return fx.px[k];
  try {
    fx.px[k] = +(await lifi('/token', { chain: chainId, token: t.address })).priceUSD || null;
  } catch {
    fx.px[k] = null;
  }
  if (!fx.px[k] && /^USD/.test(t.symbol)) fx.px[k] = 1;
  return fx.px[k];
}

// live quote for the selected side/maturity/amount (debounced; Tenor allows ~30 keyless quotes/min, shared via the relay)
function fxRequote() {
  const r = fxSel(),
    amt = +$('fxAmt').value || 0;
  if (!r || !(amt > 0)) {
    clearTimeout(fxTimer);
    fx.quote = null;
    fx.qErr = '';
    return;
  }
  const principal = ethers.parseUnits(amt.toFixed(r.asset.decimals), r.asset.decimals).toString(),
    k = `${fxKey(r)}:${fx.side}:${principal}`;
  if (k === fx.qKey || k === fx.tried) return; // each distinct quote is asked for once (no retry loop on errors)
  fx.tried = k;
  clearTimeout(fxTimer); // only a new request replaces a pending one
  fxTimer = setTimeout(async () => {
    const started = performance.now();
    const seq = ++fxSeq;
    fx.qBusy = true;
    renderFixed();
    try {
      const q = await tenor('POST', '/v1/quotes', {
        chain_id: r.chainId,
        maturity_id: r.maturityId,
        action: fx.side,
        size: { principal },
      });
      if (seq === fxSeq) {
        measure('vess.fixed-quote', started);
        fx.quote = q;
        fx.qKey = k;
        fx.qErr = '';
      }
    } catch (e) {
      if (seq === fxSeq) {
        fx.quote = null;
        fx.qKey = '';
        fx.qErr =
          e.code === 'INSUFFICIENT_LIQUIDITY' && e.details?.available
            ? `Only ${fmtAmt(+ethers.formatUnits(e.details.available, r.asset.decimals))} ${r.asset.symbol} available at this maturity.`
            : e.message;
      }
    }
    if (seq === fxSeq) {
      fx.qBusy = false;
      renderFixed();
    }
  }, 500);
}

async function renderFixed() {
  if (document.body.dataset.view !== 'fixed' || !data.fixed) return;
  const seq = (fx.rseq = (fx.rseq || 0) + 1); // a render that awaited prices bails if a newer one started meanwhile
  const rows = fxRows(),
    r = fxSel();
  const lendBest = rows.filter((x) => fxSideOk(x, 'lend')).sort((a, b) => b.lendRate - a.lendRate)[0],
    borBest = rows.filter((x) => fxSideOk(x, 'borrow')).sort((a, b) => a.borrowRate - b.borrowRate)[0];
  $('fxStatLend').textContent = lendBest ? pct(lendBest.lendRate) : '—';
  $('fxStatBorrow').textContent = borBest ? pct(borBest.borrowRate) : '—';
  $('fxStatN').textContent = rows.length || '—';
  renderFxTable(rows, r);
  renderFxPositions();
  if (terminalState.account && fx.posFor !== terminalState.account && !fx.posBusy) fxLoadPositions();
  if (!r) {
    $('fxSum').innerHTML = '';
    $('fxGo').disabled = true;
    $('fxGo').textContent = data.errors?.['Tenor fixed']
      ? 'Tenor data unavailable. Retrying…'
      : data.pending?.includes('fixed')
        ? 'Loading fixed-rate markets…'
        : 'No fixed-rate markets right now';
    return;
  }
  fx.key = fxKey(r);
  const borrow = fx.side === 'borrow',
    amt = +$('fxAmt').value || 0,
    q = fx.quote && fx.qKey.startsWith(fxKey(r) + ':' + fx.side) ? fx.quote : null;
  document.querySelectorAll('#fxSide button').forEach((b) => b.classList.toggle('on', b.dataset.v === fx.side));
  $('fxMkt').innerHTML =
    `<span><b>${esc(r.asset.symbol)} · ${esc(r.chain)}</b><small>${borrow ? 'against ' : 'backed by '}${esc(fxBacked(r))}</small></span><span class="num">matures<br>${fxDate(r.maturesAt)}</span>`;
  $('fxMats').innerHTML = fxSibs(r)
    .map((x) => {
      const rate = borrow ? x.borrowRate : x.lendRate,
        ok = fxSideOk(x, fx.side);
      return `<button type="button" data-k="${fxKey(x)}" class="${fxKey(x) === fxKey(r) ? 'on' : ''}" ${ok ? '' : 'disabled'}>${new Date(x.maturesAt * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}<small>${ok ? pct(rate) : 'no offers'}</small></button>`;
    })
    .join('');
  $('fxAmtLbl').textContent = borrow ? 'You borrow' : 'You lend';
  $('fxUnit').textContent = r.asset.symbol;
  $('fxColF').hidden = !borrow;

  // borrow: collateral picker, LTV vs the market's LLTV
  let ltvUsed = NaN,
    liq = null,
    c = null;
  if (borrow) {
    const sel = $('fxColTok'),
      cur = sel.value;
    sel.innerHTML = r.collaterals
      .map((x) => `<option value="${esc(x.address)}">${esc(x.symbol)}</option>`)
      .join('');
    sel.value = r.collaterals.some((x) => x.address === cur) ? cur : r.collaterals[0]?.address;
    c = r.collaterals.find((x) => x.address === sel.value);
    const [pc, pl] = await Promise.all([fxPrice(r.chainId, c), fxPrice(r.chainId, r.asset)]);
    if (seq !== fx.rseq) return;
    const owe = q ? +ethers.formatUnits(q.size.amount_at_maturity, r.asset.decimals) : amt,
      colAmt = +$('fxCol').value || 0;
    if (pc && pl && colAmt) {
      const ltv = (owe * pl) / (colAmt * pc);
      ltvUsed = ltv / c.lltv;
      liq = (owe * pl) / (colAmt * c.lltv);
    }
    $('fxGauge').innerHTML = gauge(isFinite(ltvUsed) ? ltvUsed : NaN, 28, true);
    $('fxColHint').innerHTML = !pc
      ? `No price for ${esc(c.symbol)}: Tenor still checks your loan's health before it builds anything.`
      : !colAmt
        ? `Max ${pct(c.lltv)} of the collateral's value (LLTV). <b>Suggest</b> uses half.`
        : `≈ ${money(colAmt * pc)} of ${esc(c.symbol)} · loan uses <b class="lv-${levelOf(ltvUsed)}">${Math.round(ltvUsed * 100)}%</b> of the limit · liquidated if ${esc(c.symbol)} hits ${money(liq)}`;
    $('fxColSug').onclick = () => {
      if (pc && pl) {
        $('fxCol').value = +((owe * pl) / pc / (c.lltv * 0.5)).toPrecision(5);
        renderFixed();
      }
    };
  }

  // quote facts
  const atMat = q ? +ethers.formatUnits(q.size.amount_at_maturity, r.asset.decimals) : 0,
    interest = q ? atMat - amt : 0;
  $('fxSum').innerHTML = `
    <div><dt>Fixed APR${q ? ' (incl. fees)' : ''}</dt><dd class="num fire">${q ? pct(+q.rate) : fx.qBusy ? '…' : '—'}</dd></div>
    <div><dt>${borrow ? 'You owe at maturity' : 'You get at maturity'}</dt><dd class="num">${q ? fmtAmt(atMat) + ' ' + esc(r.asset.symbol) : '—'}</dd></div>
    <div><dt>${borrow ? 'Interest cost' : 'Interest earned'}</dt><dd class="num ${borrow ? '' : 'pos'}">${q ? fmtAmt(interest) + ' ' + esc(r.asset.symbol) : '—'}</dd></div>
    <div><dt title="How much your size moves the rate from the best offer">Rate impact</dt><dd class="num">${q ? (+q.rate_impact * 100).toFixed(2) + '%' : '—'}</dd></div>`;
  const go = $('fxGo'),
    colAmt = +$('fxCol').value || 0;
  go.className = 'cta' + (borrow && levelOf(ltvUsed) === 'risky' ? ' warn' : '');
  go.disabled =
    terminalState.busy || (terminalState.account && (!q || (borrow && (!(colAmt > 0) || ltvUsed > 1))));
  go.textContent = terminalState.busy
    ? 'Confirm in your wallet…'
    : !terminalState.account
      ? 'Connect wallet'
      : !(amt > 0)
        ? 'Enter an amount'
        : fx.qErr
          ? fx.qErr
          : !q
            ? 'Getting a fixed quote…'
            : borrow && !(colAmt > 0)
              ? `Enter ${c?.symbol || 'collateral'} to post`
              : borrow && ltvUsed > 1
                ? 'Over the limit: post more collateral'
                : `${borrow ? 'Borrow' : 'Lend'} ${fmtAmt(amt)} ${r.asset.symbol} at ${pct(+q.rate)} fixed`;
  go.onclick = !terminalState.account ? connect : fxOpen;
  fxRequote(); // no-op unless the side, maturity or amount changed
  $('fxFine').textContent =
    `Rate locked until ${fxDate(r.maturesAt)} (${Math.ceil(fxDays(r.maturesAt))} days). ${borrow ? 'Repay any time: early at the market rate, at maturity at par.' : 'Exit early at the market rate, or redeem 1:1 at maturity.'} Tenor's signed rate holds 5 minutes.`;
}

function renderFxTable(rows, sel) {
  $('fxCount').textContent = rows.length ? `· ${rows.length}` : '';
  $('fxRows').innerHTML =
    rows
      .map(
        (r) => `<tr class="${sel && fxKey(r) === fxKey(sel) ? 'sel' : ''}">
      <td class="proto"><b>${esc(r.asset.symbol)} · ${esc(r.chain)}</b><span>backed by ${esc(fxBacked(r))}</span></td>
      <td class="hide-sm">${fxDate(r.maturesAt)} <span class="mat">${Math.ceil(fxDays(r.maturesAt))}d</span></td>
      <td class="r num">${fxSideOk(r, 'lend') ? `<b class="pos">${pct(r.lendRate)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="r num">${fxSideOk(r, 'borrow') ? `<b>${pct(r.borrowRate)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="r num hide-sm hide-md">${r.lendLiq >= FX_MIN_LIQ ? fmtAmt(r.lendLiq) : '—'}</td><td class="r num hide-sm hide-md">${r.borrowLiq >= FX_MIN_LIQ ? fmtAmt(r.borrowLiq) : '—'}</td>
      <td class="r"><button class="btn btn-sm" data-fk="${fxKey(r)}">${sel && fxKey(r) === fxKey(sel) ? 'Selected' : 'Select'}</button></td></tr>`,
      )
      .join('') ||
    `<tr><td colspan="7" class="empty">${data.errors?.['Tenor fixed'] ? 'Tenor data unavailable. Retrying…' : data.pending?.includes('fixed') ? 'Loading Tenor quotes…' : 'No fixed-rate liquidity right now.'}</td></tr>`;
  document.querySelectorAll('button[data-fk]').forEach(
    (b) =>
      (b.onclick = () => {
        fx.key = b.dataset.fk;
        const r = fxSel();
        if (r && !fxSideOk(r, fx.side)) fx.side = fx.side === 'lend' ? 'borrow' : 'lend';
        fx.qKey = '';
        fx.tried = '';
        renderFixed();
        fxRequote();
        $('fxGrid').scrollIntoView({ behavior: 'smooth' });
      }),
  );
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
async function fxLoadPositions() {
  if (!terminalState.account) {
    fx.positions = [];
    return renderFxPositions();
  }
  fx.posBusy = true;
  fx.posFor = terminalState.account;
  const failed = [];
  const revision = terminalState.walletRevision,
    found = await fxFetchPositions(terminalState.account, (name) => failed.push(name));
  if (revision !== terminalState.walletRevision) return;
  fx.failed = failed;
  fx.positions = [...found, ...fx.positions.filter((p) => failed.includes(TENOR_NAME[p.chain_id]))];
  fx.posBusy = false;
  renderFixed();
  features.homeDirty?.();
}
function renderFxPositions() {
  $('fxPosNote').textContent = fx.posBusy
    ? '· loading…'
    : fx.failed?.length
      ? 'Delayed on ' + fx.failed.join(', ') + '. Showing last known positions.'
      : '';
  $('fxPos').innerHTML = !terminalState.account
    ? '<p class="empty" style="padding:14px 20px">Connect your wallet to see your fixed-rate lends and loans. <button class="link" data-action="connect">Connect wallet</button></p>'
    : !fx.positions.length && fx.failed?.length
      ? '<p class="empty">Some balances are unavailable. Refresh before trading.</p>'
      : !fx.positions.length
        ? '<p class="empty" style="padding:14px 20px">No fixed-rate positions on Base, Ethereum or Arc yet.</p>'
        : fx.positions
            .map((p, i) => {
              const t = fxTok(p.token, p.chain_id),
                lend = p.side === 'lend',
                b = p.balance || {},
                now = fxAmtOf(b.current_value, t),
                atMat = fxAmtOf(b.amount_at_maturity, t);
              const col = (p.collateral || [])
                .map((c) => {
                  const ct = fxTok(c.token, p.chain_id);
                  return `${fmtAmt(fxAmtOf(c.amount, ct))} ${esc(ct.symbol)}`;
                })
                .join(', ');
              const matured = ['matured', 'redeemable'].includes(p.status),
                repaid = p.status === 'repaid';
              const act = lend
                ? matured
                  ? ['redeem', 'Redeem']
                  : ['resell', 'Exit early']
                : repaid
                  ? ['withdraw', 'Withdraw collateral']
                  : ['repay', matured ? 'Repay & withdraw' : 'Repay early'];
              return `<div class="fxp"><div><b>${lend ? 'Lend' : 'Borrow'} ${esc(t.symbol)}</b> <span class="side-tag ${lend ? 'long' : 'short'}">${esc(p.status.toUpperCase())}</span><small>${esc(TENOR_NAME[p.chain_id] || p.chain_id)} · matures ${p.matures_at ? fxDate(p.matures_at) : '—'}</small></div>
        <div><small>${lend ? 'Worth now' : 'Owed now'}</small><b class="num">${fmtAmt(now)}</b></div><div><small>At maturity</small><b class="num">${fmtAmt(atMat)}</b></div>
        <div><small>${lend ? 'Fixed' : 'Collateral'}</small><b class="num">${lend ? (p.cost_basis?.rate ? pct(+p.cost_basis.rate) : 'locked') : col || '—'}</b>${p.health ? `<small class="lv-${p.health.is_healthy ? 'safe' : 'over'}">health ${p.health.ltv ? pct(+p.health.ltv) + ' LTV' : ''}</small>` : ''}</div>
        <span class="acts"><button class="btn btn-sm" data-fp="${i}" data-a="${act[0]}" ${terminalState.busy ? 'disabled' : ''}>${act[1]}</button></span></div>`;
            })
            .join('');
  document
    .querySelectorAll('button[data-fp]')
    .forEach((b) => (b.onclick = () => fxManage(fx.positions[+b.dataset.fp], b.dataset.a)));
}

// ---------- actions: Tenor prepares, the wallet signs ----------
async function fxRun(chainId, path, body, what) {
  terminalState.busy = true;
  renderFixed();
  try {
    await switchChain(chainId);
    const s = await signer(),
      me = await s.getAddress();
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
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  fx.posFor = null;
  fx.qKey = '';
  fx.tried = '';
  renderFixed();
  fxRequote();
  setTimeout(fxLoadPositions, 4000); // Tenor indexes after a confirmation
}
function fxOpen() {
  const r = fxSel(),
    amt = $('fxAmt').value,
    principal = ethers.parseUnits(amt, r.asset.decimals).toString();
  const body = { maturity_id: r.maturityId, size: { principal } };
  if (fx.side === 'borrow') {
    const c = r.collaterals.find((x) => x.address === $('fxColTok').value);
    body.deposit_collateral = {
      token: c.address,
      amount: ethers.parseUnits($('fxCol').value, c.decimals).toString(),
    };
  }
  fxRun(r.chainId, `/v1/${fx.side}/prepare`, body, `${fx.side} ${amt} ${r.asset.symbol} fixed`);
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

// ---------- wiring ----------
document.querySelectorAll('#fxSide button').forEach(
  (b) =>
    (b.onclick = () => {
      fx.side = b.dataset.v;
      fx.qKey = '';
      fx.tried = '';
      renderFixed();
      fxRequote();
    }),
);
$('fxMats').onclick = (e) => {
  const b = e.target.closest('[data-k]');
  if (b && !b.disabled) {
    fx.key = b.dataset.k;
    fx.qKey = '';
    fx.tried = '';
    renderFixed();
    fxRequote();
  }
};
$('fxAmt').oninput = () => {
  renderFixed();
  fxRequote();
};
$('fxCol').oninput = $('fxColTok').onchange = () => renderFixed();
$('fxChange').onclick = $('fxMkt').onclick = () => $('fxMarketsP').scrollIntoView({ behavior: 'smooth' });
$('fxRefresh').onclick = () => {
  fx.posFor = null;
  fxLoadPositions();
};

export { renderFixed, fxSel, fx, fxFetchPositions, fxTok, fxAmtOf, TENOR_NAME, fxDate };
