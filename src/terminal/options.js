import { setPicker } from './picker.js';
import { ethers } from 'ethers';
import { apiJson, userError, measure, timing, mapBounded, reviewAction } from './runtime.js';
import { $ } from './shared.js';
import { pct, esc, chainLabel, FORK, same, ERC20, switchChain, approve, log, money } from './app.js';
import { terminalState } from './state.js';
import { openWithdrawal } from './withdraw.js';
import { Funding, openFunding } from './funding.js';
import { Rysk } from './rysk.js';
import { walletProvider, signer, connect } from './wallet.js';
import { tradingKey, keyLifetime, saveKey } from './sessions.js';
import { OPTV } from './optvenues.js';

// Rysk markets and Derive order books are independent. Warm both before the user switches tabs.
const op = { u: 'ETH', dir: 'both', all: false, side: 'buy', pos: [], posAt: 0, chains: new Map() };
const rysk = { rows: [], call: {}, put: {} };
const optDay = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);
const optDayLabel = (day) =>
  new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const optPx = (x) =>
  x == null ? '—' : Number(x).toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 2 : 6 });
const optRows = () => (op.chains.get(op.u)?.rows || []).filter((r) => r.exp * 1000 > Date.now());
const optIndexPx = () => optRows().find((r) => r.idx)?.idx;
const ladderOpen = () =>
  document.body.dataset.view === 'options' && ['#options', '#options/ladder'].includes(location.hash);
const ryskType = () => (location.hash === '#options/puts' ? 'put' : 'call');

async function marketJson(url) {
  return apiJson(url);
}

function ryskSelect(id, values, selected, info) {
  const select = $(id);
  const choices = [...new Set(values)];

  const value = choices.includes(selected) ? selected : choices[0];
  setPicker(
    select,
    choices.map((v) => ({ value: v, label: String(v), ...info(v) })),
    value,
  );
  return value;
}

function renderRysk() {
  const type = ryskType(),
    state = rysk[type],
    put = type === 'put';
  const markets = rysk.rows.filter((row) => row.type === type && row.expiry * 1000 > Date.now());
  $('ryskStatus').textContent =
    rysk.error ||
    (markets.length ? '' : rysk.at ? 'No active markets for this strategy.' : 'Loading Rysk markets…');
  $('ryskMarkets').hidden = !markets.length;
  if (!markets.length) return closeRyskTicket();
  $('ryskTitle').textContent = put ? 'Cash-secured put' : 'Covered call';
  $('ryskCurrencyLabel').textContent = put ? 'Collateral' : 'Settlement';
  const networks = { 1: 'Ethereum', 999: 'HyperEVM' };
  state.chainId = ryskSelect(
    'ryskNetwork',
    markets.map((r) => r.chainId),
    state.chainId ?? 999,
    (id) => ({ network: id, label: networks[id] || String(id) }),
  );
  const network = markets.filter((r) => r.chainId === state.chainId);
  state.asset = ryskSelect('ryskAsset', network.map((r) => r.asset).sort(), state.asset || 'WHYPE', (symbol) => ({
    token: { chainId: state.chainId, address: network.find((r) => r.asset === symbol).assetAddress },
  }));
  const assets = network.filter((r) => r.asset === state.asset);
  state.currency = ryskSelect(
    'ryskCurrency',
    assets.map((r) => r.currency),
    state.currency || 'USDC',
    (symbol) => ({ token: { chainId: state.chainId, address: assets.find((r) => r.currency === symbol).usd } }),
  );
  const series = assets.filter((r) => r.currency === state.currency);
  const expiries = [...new Set(series.map((r) => r.expiry))].sort((a, b) => a - b);
  if (!expiries.includes(state.expiry)) state.expiry = expiries[0];
  $('ryskDays').innerHTML = expiries
    .map(
      (expiry) =>
        `<button type="button" data-expiry="${expiry}" class="${state.expiry === expiry ? 'on' : ''}">${optDayLabel(optDay(expiry))}</button>`,
    )
    .join('');
  const strikes = series.filter((r) => r.expiry === state.expiry).sort((a, b) => a.strike - b.strike);
  const selected = strikes.find((r) => r.strike === state.strike) || strikes[Math.floor(strikes.length / 2)];
  state.strike = selected.strike;
  $('ryskSpot').textContent = `${selected.underlying} $${optPx(+selected.spot.toPrecision(5))}`;
  $('ryskStrikes').innerHTML = strikes
    .map(
      (
        r,
      ) => `<button type="button" class="rysk-row num" data-strike="${r.strike}" aria-pressed="${r === selected}">
    <span>$${optPx(r.strike)}</span><span>${r.strike > r.spot ? '+' : ''}${pct(r.strike / r.spot - 1)}</span>
    <span class="pos">${r.apr == null ? '—' : pct(r.apr)}</span></button>`,
    )
    .join('');

  const key = [
    type,
    selected.chainId,
    selected.asset,
    selected.assetAddress,
    selected.collateralAsset,
    selected.usd,
    selected.strike,
    selected.expiry,
    selected.minTradeSize,
    selected.maxTradeSize,
    selected.decimals,
  ].join(':');
  const previousSize = rysk.ticket?.key === key ? $('ryskSize').value : '';
  if (rysk.ticket?.key !== key || rysk.ticket.owner !== terminalState.account) {
    closeRyskTicket();
    const ticket = (rysk.ticket = {
      key,
      market: selected,
      owner: terminalState.account,
      symbol: put ? state.currency : state.asset,
    });
    const asset = esc(state.asset),
      strike = '$' + optPx(state.strike);
    const assigned = put
      ? `Buy ${asset} at ${strike}, even if its market price is lower.`
      : `Sell ${asset} at ${strike}, giving up gains above that price.`;
    const min = ryskUnits(selected.minTradeSize, 18),
      max = ryskUnits(selected.maxTradeSize, 18);
    $('ryskSummary').innerHTML = `<div class="ticket-body">
      <div class="op-title"><b>${put ? 'Cash-secured put' : 'Covered call'}</b><small class="muted"><i>Powered by Rysk</i></small></div>
      <p>${asset} · ${strike} strike · ${esc(chainLabel(selected.chainId))}</p>
      <div class="field"><label for="ryskSize">Option size <span>Step ${min} · Max ${max}</span></label>
        <div class="box"><input id="ryskSize" inputmode="decimal" autocomplete="off" maxlength="40" placeholder="${min}">
        <span class="unit">${asset}</span></div></div>
      <dl class="facts"><div><dt>Expiry (UTC)</dt><dd>${optDayLabel(optDay(state.expiry))}</dd></div>
        <div><dt>Est. APR</dt><dd id="ryskAPR" class="num pos"></dd></div>
        <div><dt>Collateral</dt><dd id="ryskLock"></dd></div>
        <div><dt>Premium</dt><dd id="ryskPremium"></dd></div>
        <div><dt>Rysk gas fee</dt><dd id="ryskFee"></dd></div>
        <div><dt>Net premium</dt><dd class="pos" id="ryskNet"></dd></div></dl>
      <button type="button" class="cta" id="ryskAction"></button>
      <button type="button" class="link fund-link" id="ryskFund">Fund ${esc(ticket.symbol)} from another network</button>
      <button type="button" class="link fund-link" id="ryskPayout">Move available wallet funds</button>
      <button type="button" class="btn btn-sm" id="ryskCancel" hidden>Discard quote</button>
      <p class="fine" id="ryskHint" role="status"></p>
      <p class="fine" id="ryskResult" role="status"></p>
      <button type="button" class="btn btn-sm" id="ryskAcknowledge" hidden>I've checked the order status</button>
      <h3>At expiry</h3>
      <p><strong>${put ? 'Below' : 'Above'} ${strike}</strong> · ${assigned}</p>
      <p><strong>Otherwise</strong> · Get your ${esc(ticket.symbol)} back.</p></div>`;
    $('ryskSize').value = previousSize;
    $('ryskSize').oninput = () => {
      clearRyskQuote(ticket);
      updateRyskTicket();
    };
    $('ryskCancel').onclick = () => {
      clearRyskQuote(ticket);
      updateRyskTicket();
    };
    $('ryskAcknowledge').onclick = () => {
      rysk.result = null;
      updateRyskTicket();
    };
    $('ryskPayout').onclick = () =>
      openWithdrawal('wallet', [
        { address: selected.usd, symbol: selected.currency, decimals: 6, chainId: selected.chainId },
        ...(put
          ? []
          : [
              {
                address: selected.collateralAsset,
                symbol: ticket.symbol,
                decimals: selected.decimals,
                chainId: selected.chainId,
              },
            ]),
      ]);
    $('ryskFund').onclick = () => {
      const dest = Funding.wallet('Rysk collateral', selected.chainId, {
        address: selected.collateralAsset,
        decimals: selected.decimals,
        symbol: ticket.symbol,
      });
      clearRyskQuote(ticket);
      updateRyskTicket();
      openFunding(dest);
    };
    $('ryskAction').onclick = () => runRysk(ticket);
  }
  $('ryskAPR').textContent = selected.apr == null ? '—' : pct(selected.apr);
  updateRyskTicket();
}

const ryskUnits = (value, decimals) => ethers.formatUnits(value, decimals).replace(/\.0$/, '');

function clearRyskQuote(t, error = '') {
  clearInterval(t.clock);
  t.socket?.close();
  t.socket = t.quote = t.order = null;
  t.preview = t.fundingIssue = '';
  t.approved = false;
  t.error = error;
}

function closeRyskTicket() {
  const t = rysk.ticket;
  if (t && !t.sent) clearRyskQuote(t);
  rysk.ticket = null;
}

function ryskOrder(t) {
  const size = $('ryskSize').value.trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(size)) throw Error('Enter the option size.');
  const quantity = ethers.parseUnits(size, 18);
  return Rysk.order(
    t.market,
    quantity,
    ethers.parseUnits(String(t.market.strike), 8),
    t.owner || ethers.ZeroAddress,
  );
}

function updateRyskTicket() {
  const t = rysk.ticket;
  if (!t) return;
  const m = t.market,
    quote = t.quote,
    result = rysk.result;
  let order, invalid;
  try {
    order = ryskOrder(t);
  } catch (e) {
    invalid = userError(e);
  }
  const money = (n) => (n == null ? '—' : ryskUnits(n, 6) + ' ' + m.currency);
  $('ryskLock').textContent = order ? ryskUnits(order.amount, m.decimals) + ' ' + t.symbol : '—';
  $('ryskPremium').textContent = money(quote?.premium);
  $('ryskFee').textContent = money(quote?.terms.gasFee);
  $('ryskNet').textContent = money(quote?.net);
  const seconds = quote && Math.ceil((quote.terms.validUntil * 1000 - Date.now()) / 1000);
  const locked = rysk.working || result?.unknown;
  const button = $('ryskAction');
  $('ryskSize').disabled = !!rysk.working;
  button.disabled = !!(locked || invalid || (quote && FORK));
  let action = 'Get live quote',
    hint = invalid || 'You can request a quote without a wallet or collateral.';
  if (quote) {
    if (!terminalState.account || FORK) {
      action = FORK ? 'Preview only' : 'Connect wallet';
      hint = FORK ? 'Live orders are unavailable in fork mode.' : 'Connect to request a tradable quote.';
    } else if (t.preview) {
      action = t.preview === 'network' ? 'Switch to ' + chainLabel(m.chainId) : 'Retry wallet';
      hint = 'Connect on ' + chainLabel(m.chainId) + ' to trade. Your quote will refresh.';
    } else if (t.fundingIssue) {
      action = 'Check balance';
      hint = t.fundingIssue;
    } else if (!t.approved) {
      action = 'Approve ' + t.symbol;
      hint = `Approve ${$('ryskLock').textContent} for Rysk’s margin pool. You’ll review a fresh quote before signing. Wallet gas is separate.`;
    } else {
      action = 'Sign and submit order';
      hint = 'Signing submits this order to Rysk.';
    }
    hint = `Quote expires in ${Math.max(0, seconds)}s. ` + hint;
  }
  button.textContent = rysk.working || (result?.unknown ? 'Check previous order' : action);
  $('ryskCancel').hidden = !quote || !!locked;
  $('ryskHint').classList.toggle('bad', !!t.error);
  $('ryskHint').textContent = t.error || hint;
  $('ryskResult').textContent = result?.text || '';
  $('ryskAcknowledge').hidden = !result?.unknown;
}

function checkRyskTicket(t) {
  if (rysk.ticket !== t || terminalState.account !== t.owner || !t.order || t.market.expiry * 1000 <= Date.now()) {
    throw Error('Market or wallet changed. Request a new quote.');
  }
  if (t.quote && t.quote.terms.validUntil * 1000 <= Date.now()) throw Error('Quote expired. Request a new one.');
  if (t.socket && t.socket.readyState !== WebSocket.OPEN) throw Error('Rysk disconnected. Request a new quote.');
}

async function checkRyskWallet(t) {
  const [chain, wallets] = await Promise.all(
    ['eth_chainId', 'eth_accounts'].map((method) => walletProvider().request({ method })),
  );
  checkRyskTicket(t);
  if (Number(chain) !== t.market.chainId || !wallets.some((a) => same(a, t.owner)))
    throw Error('Check your wallet account and network.');
}

// Wallet reads must never hide a valid premium. Check again before any transaction.
async function checkRyskFunding(t) {
  const { request, amount, pool } = t.order;
  t.approved = false;
  try {
    await checkRyskWallet(t);
    t.signer = await signer();
    const token = (t.token = new ethers.Contract(
      request.collateralAsset,
      [...ERC20, 'function decimals() view returns (uint8)'],
      t.signer,
    ));
    const [balance, allowance, decimals] = await Promise.all([
      token.balanceOf(t.owner),
      token.allowance(t.owner, pool),
      token.decimals(),
    ]);
    await checkRyskWallet(t);
    if (Number(decimals) !== t.market.decimals) throw Error('Collateral decimals do not match this market.');
    t.fundingIssue =
      balance < amount
        ? `You have ${ryskUnits(balance, t.market.decimals)} ${t.symbol}. Add ${ryskUnits(amount - balance, t.market.decimals)} ${t.symbol} to trade.`
        : '';
    t.approved = !t.fundingIssue && allowance >= amount;
  } catch (e) {
    t.fundingIssue = userError(e) || 'Could not check your wallet balance.';
  }
  checkRyskTicket(t);
}

async function ryskQuote(t) {
  clearRyskQuote(t);
  t.order = ryskOrder(t);
  const { request } = t.order;
  t.isEIP1271 = false;
  if (t.owner && !FORK) {
    try {
      const chain = await walletProvider().request({ method: 'eth_chainId' });
      if (Number(chain) !== request.chainId) t.preview = 'network';
      else {
        const code = await walletProvider().request({ method: 'eth_getCode', params: [t.owner, 'latest'] });
        t.isEIP1271 = code !== '0x' && !code.startsWith('0xef0100');
      }
    } catch {
      t.preview = 'wallet';
    }
  } else t.preview = 'anonymous';
  checkRyskTicket(t);
  if (t.preview) request.taker = ethers.ZeroAddress;
  const started = globalThis.performance?.now();
  const socket = (t.socket = new WebSocket('wss://v12.rysk.finance/taker'));
  const quote = await Rysk.rpc(socket, 'request', { ...request, isEIP1271: t.isEIP1271 });
  checkRyskTicket(t);
  t.quote = await Rysk.review(t.order, quote);
  if (started != null) measure('vess.rysk-quote', started);
  checkRyskTicket(t);
  if (!t.preview) {
    rysk.working = 'Checking balance…';
    updateRyskTicket();
    await checkRyskFunding(t);
  }
  t.clock = setInterval(() => {
    if (rysk.working) return;
    try {
      checkRyskTicket(t);
    } catch (e) {
      clearRyskQuote(t, e.message);
    }
    updateRyskTicket();
  }, 1000);
}

async function submitRysk(t) {
  const { quote, signer: wallet, socket, market: m } = t;
  if (t.preview || !t.approved || !same(quote.terms.taker, t.owner))
    throw Error('Request a quote for the connected wallet.');
  const signed = await Rysk.sign(wallet, quote.terms, t.isEIP1271);
  await checkRyskWallet(t);
  clearInterval(t.clock);
  t.sent = true;
  rysk.working = 'Submitting to Rysk…';
  updateRyskTicket();
  const label = `${ryskUnits(signed.quantity, 18)} ${m.asset} $${m.strike} ${m.type} · ${chainLabel(m.chainId)}`;
  let hash;
  try {
    hash = await Rysk.rpc(socket, 'confirm', signed);
  } catch (e) {
    if (!e.rejected) {
      rysk.result = {
        unknown: true,
        text: `${label} · Status unknown. Check your wallet activity before submitting another order.`,
      };
      return;
    }
    throw e;
  } finally {
    t.sent = false;
    clearRyskQuote(t);
  }
  rysk.result = { text: `${label} submitted · ${hash}` };
  rysk.working = 'Waiting for settlement…';
  updateRyskTicket();
  const receipt = await wallet.provider.waitForTransaction(hash, 1, 60000).catch(() => null);
  const status = !receipt
    ? 'Settlement unverified. Check your wallet activity'
    : receipt.status === 1
      ? 'Settled'
      : 'Transaction reverted';
  rysk.result = { text: `${label} · ${status} · ${hash}`, unknown: !receipt };
  if (rysk.ticket === t) $('ryskSize').value = '';
}

async function runRysk(t) {
  if (rysk.working || rysk.result?.unknown || t !== rysk.ticket) return;
  if (t.quote && !terminalState.account) return connect();
  try {
    if (!t.quote || t.preview) {
      if (t.quote && FORK) return;
      rysk.working = 'Getting quote…';
      updateRyskTicket();
      if (t.preview === 'network') {
        clearRyskQuote(t);
        await switchChain(t.market.chainId);
        if (t !== rysk.ticket) return;
      }
      return await ryskQuote(t);
    }
    if (terminalState.busy || terminalState.batch) throw Error('Finish the other wallet action first.');
    const checking = !!t.fundingIssue,
      wasApproved = t.approved;
    rysk.working = checking ? 'Checking balance…' : wasApproved ? 'Sign in wallet…' : 'Approving collateral…';
    updateRyskTicket();
    await checkRyskFunding(t);
    // Never convert a balance check or an approval click into a signature prompt.
    if (checking || t.fundingIssue || wasApproved !== t.approved) return;
    if (!t.approved) {
      const { amount, pool } = t.order;
      clearInterval(t.clock);
      t.socket.close();
      t.socket = t.quote = null;
      await approve(t.token, pool, amount, t.symbol);
      await checkRyskWallet(t);
      rysk.working = 'Refreshing quote…';
      updateRyskTicket();
    }
    if (t.quote) await submitRysk(t);
    else await ryskQuote(t);
  } catch (e) {
    const message = e.code === 'ACTION_REJECTED' || e.code === 4001 ? 'Wallet request cancelled.' : userError(e);
    if (/custom strikes/i.test(message)) {
      clearRyskQuote(t, 'Rysk no longer lists this strike. Choose another strike to get a quote.');
      loadRysk();
    } else clearRyskQuote(t, message);
    if (rysk.ticket !== t) log(message, 'bad');
  } finally {
    rysk.working = '';
    updateRyskTicket();
  }
}

function walletNetworkChanged() {
  const t = rysk.ticket;
  if (t?.socket && !t.sent) {
    clearRyskQuote(t, 'Network changed. Request a new quote.');
    updateRyskTicket();
  }
}

for (const [id, key] of [
  ['ryskNetwork', 'chainId'],
  ['ryskAsset', 'asset'],
  ['ryskCurrency', 'currency'],
]) {
  $(id).onchange = (e) => {
    const state = rysk[ryskType()];
    state[key] = key === 'chainId' ? Number(e.target.value) : e.target.value;
    state.strike = null;
    renderRysk();
  };
}
$('ryskDays').onclick = (e) => {
  const button = e.target.closest('[data-expiry]');
  if (button) {
    rysk[ryskType()].expiry = +button.dataset.expiry;
    renderRysk();
  }
};
$('ryskStrikes').onclick = (e) => {
  const button = e.target.closest('[data-strike]');
  if (button) {
    rysk[ryskType()].strike = +button.dataset.strike;
    renderRysk();
    if (matchMedia('(max-width:1100px)').matches) $('ryskSummary').scrollIntoView({ block: 'start' });
  }
};

async function loadRysk() {
  if (rysk.loading) return;
  rysk.loading = true;
  try {
    const result = await marketJson('/api/options/rysk');
    if (!result.pending) {
      rysk.rows = result.rows;
      rysk.at = result.at;
      rysk.error = result.stale ? 'Showing older Rysk markets while refreshing.' : '';
    }
  } catch {
    rysk.error = 'Rysk refresh failed. Retrying…';
  } finally {
    rysk.loading = false;
  }
  if (document.body.dataset.view === 'options' && !ladderOpen()) renderRysk();
}

async function loadLadder() {
  const u = op.u;
  if (op.loading === u) return;
  op.loading = u;
  try {
    const [index, chain] = await Promise.allSettled([
      op.index && !op.partial && Date.now() - op.indexAt < 300000 ? op.index : marketJson('/api/options'),
      marketJson('/api/options?u=' + encodeURIComponent(u)),
    ]);
    if (op.u !== u) return;
    if (index.status === 'fulfilled' && op.index !== index.value) {
      op.index = index.value;
      op.indexAt = Date.now();
    }
    if (chain.status === 'fulfilled' && chain.value.rows?.length) {
      op.chains.set(u, chain.value);
      syncDerive();
    }
    const assets = op.index?.underlyings || [];
    op.partial = op.index?.errors?.derive === 'still loading';
    if (assets.length && !assets.some((a) => a.u === u) && (!op.partial || !op.chains.size)) {
      op.u = assets[0].u;
      op.sel = null;
      return loadLadder();
    }
    op.error =
      chain.status === 'rejected' || index.status === 'rejected' || (!op.partial && !!chain.value.errors?.derive);
  } finally {
    if (op.loading === u) op.loading = null;
  }
  if (ladderOpen()) renderLadder();
}

function renderOptions() {
  clearTimeout(op.timer);
  syncDerive();
  if (ladderOpen() || document.body.dataset.view !== 'options') closeRyskTicket();
  if (document.body.dataset.view !== 'options') return;
  const ladder = ladderOpen();
  $('ryskView').hidden = ladder;
  $('deriveView').hidden = !ladder;
  for (const link of $('opNav').querySelectorAll('a')) {
    if (link.hash === (ladder ? '#options/ladder' : location.hash)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (ladder) {
    renderLadder();
    if (!op.chains.has(op.u) || Date.now() - op.chains.get(op.u).at > 30000) loadLadder();
    if (terminalState.account && op.posFor !== terminalState.account) optLoadPositions().then(renderOptPositions);
  } else {
    renderRysk();
    if (!rysk.at || Date.now() - rysk.at > 30000) loadRysk();
  }
  scheduleOptions();
}

function scheduleOptions() {
  if (document.body.dataset.view !== 'options') return;
  const ladder = ladderOpen();
  const waiting = ladder ? !op.chains.has(op.u) : !rysk.at;
  op.retries = waiting ? Math.min((op.retries || 0) + 1, 5) : 0;
  const delay = waiting
    ? Math.min(8000, 500 * 2 ** (op.retries - 1))
    : ladder && op.partial
      ? 3000
      : timing.ladder;
  op.timer = setTimeout(() => {
    if (document.visibilityState === 'visible') {
      if (ladder) {
        if (op.partial || !deriveLive() || Date.now() - (op.lastContracts || 0) > 90000) {
          op.lastContracts = Date.now();
          loadLadder();
        }
        if (op.sel && !deriveLive()) refreshTicker();
        if (terminalState.account && Date.now() - op.posAt > timing.positions)
          optLoadPositions().then(renderOptPositions);
      } else if (!rysk.at || Date.now() - rysk.at > 30000) loadRysk();
    }
    scheduleOptions();
  }, delay);
}

async function deriveSession() {
  const s = tradingKey('derive');
  if (!s?.key || s.exp < Date.now() / 1000 + 3600) return null;
  return { ...s, w: new ethers.Wallet(s.key) };
}
async function deriveSubaccount(mgr) {
  const s = await deriveSession(),
    h = await OPTV.deriveHeaders(terminalState.account, s.w);
  const { subaccount_ids: ids = [] } = await OPTV.deriveCall(
    'private/get_subaccounts',
    { wallet: terminalState.account },
    h,
  );
  const matches = await mapBounded(ids, 3, async (id) => {
    const sa = await OPTV.deriveCall(
      'private/get_subaccount',
      { subaccount_id: id },
      await OPTV.deriveHeaders(terminalState.account, s.w),
    );
    return sa.manager_id === mgr || sa.margin_manager_id === mgr ? { id, sa } : null;
  });
  if (matches.some(Boolean)) return matches.find(Boolean);
  return null;
}

async function authorizeDerive(owner, address, keyExp) {
  await switchChain(1);
  const s = await signer(),
    expiry = Math.floor(Date.now() / 1000) + 600,
    nonce = OPTV.deriveNonce();
  if (terminalState.account !== owner || !same(await s.getAddress(), owner)) throw Error('Wallet changed.');
  const data = OPTV.deriveSessionData(address, keyExp, [OPTV.DERIVE.SCOPE_TRADE_OPTION], []);
  const signature = await OPTV.deriveSignAction(s, {
    subaccountId: 0,
    nonce,
    module: OPTV.DERIVE.SESSION,
    data,
    expiry,
    owner,
    signer: owner,
  });
  if (terminalState.account !== owner) throw Error('Wallet changed.');
  await OPTV.deriveCall(
    'private/set_session_key',
    {
      wallet: owner,
      public_session_key: address,
      expiry_sec: keyExp,
      subaccount_ids: [],
      protocol_scopes: ['trade:orderbook:option'],
      offchain_scopes: ['account_info'],
      label: 'Vess',
      nonce,
      signer: owner,
      signature,
      signature_expiry_sec: expiry,
      module: OPTV.DERIVE.SESSION,
    },
    await OPTV.deriveHeaders(owner, s),
  );
}
async function setupDerive() {
  const owner = terminalState.account,
    sk = ethers.Wallet.createRandom(),
    exp = Math.floor(Date.now() / 1000) + keyLifetime;
  log('Approve a seven-day options key. Reloading or disconnecting removes the local key.');
  await authorizeDerive(owner, sk.address, exp);
  saveKey('derive', owner, sk, exp);
}

async function optSend(r, { isBuy, size, price, ioc, reduce, subaccount }) {
  if (!r || r.v !== 'derive' || r.exp * 1000 <= Date.now()) throw new Error('Select an active Derive contract.');
  const s = await deriveSession(),
    sub = subaccount ? { id: subaccount } : await deriveSubaccount(r.x.mgr);
  if (!sub) throw new Error(`Derive: no ${r.x.cur} account yet. Deposit USDC first (below).`);
  const fee = Math.max(+r.x.takerFee * (r.idx || r.k) + +r.x.baseFee / size, price * 0.125) * 2; // max fee per contract; actual is lower
  const expiry = Math.floor(Date.now() / 1000) + 600,
    nonce = OPTV.deriveNonce(),
    tick = +r.x.tick,
    px = Math.round(price / tick) * tick;
  const data = OPTV.deriveOrderData(r.x, {
    price: px,
    amount: size,
    maxFee: fee,
    subaccountId: sub.id,
    isBid: isBuy,
  });
  const signature = await OPTV.deriveSignAction(s.w, {
    subaccountId: sub.id,
    nonce,
    module: OPTV.DERIVE.TRADE,
    data,
    expiry,
    owner: terminalState.account,
    signer: s.w.address,
  });
  const res = await OPTV.deriveCall(
    'private/order',
    {
      instrument_name: r.id,
      direction: isBuy ? 'buy' : 'sell',
      order_type: 'limit',
      time_in_force: ioc ? 'ioc' : 'gtc',
      reduce_only: !!reduce,
      limit_price: String(+px.toFixed(12)),
      amount: String(size),
      max_fee: String(+fee.toFixed(6)),
      nonce,
      signature,
      signature_expiry_sec: expiry,
      signer: s.w.address,
      subaccount_id: sub.id,
      label: 'vess',
    },
    await OPTV.deriveHeaders(terminalState.account, s.w),
  );
  return `${res.order?.order_status || 'sent'}${res.trades?.length ? `, filled ${res.trades.reduce((a, t) => a + +t.trade_amount, 0)}` : ''}`;
}

function renderLadder() {
  const rows = optRows();
  const days = [...new Set(rows.map((r) => r.exp))].sort((a, b) => a - b);
  if (!days.includes(op.exp)) {
    op.exp = days.find((day) => rows.some((r) => r.exp === day && (r.bid || r.ask))) ?? days[0];
    op.sel = null;
    op.scrolled = false;
  }
  const assets = op.index?.underlyings.length ? op.index.underlyings : [{ u: op.u }];
  $('opUnders').innerHTML = assets
    .map(
      ({ u }) => `<button type="button" data-u="${esc(u)}" class="${op.u === u ? 'on' : ''}">${esc(u)}</button>`,
    )
    .join('');
  const spot = optIndexPx();
  $('opSpot').textContent = spot ? `${op.u} $${optPx(spot)}` : '';
  $('opDays').innerHTML = days
    .map(
      (exp) =>
        `<button type="button" data-exp="${exp}" class="${op.exp === exp ? 'on' : ''}">${optDayLabel(optDay(exp))}</button>`,
    )
    .join('');
  $('opDirs').innerHTML = Object.entries({ both: 'Calls & puts', C: 'Calls', P: 'Puts' })
    .map(
      ([dir, label]) =>
        `<button type="button" data-dir="${dir}" class="${dir === op.dir ? 'on' : ''}">${label}</button>`,
    )
    .join('');
  $('opExplain').textContent = 'Derive · Select a bid to sell or an ask to buy.';
  $('opNote').textContent = deriveLive()
    ? 'Live · Derive'
    : op.error
      ? 'Refresh failed. Retrying…'
      : op.partial
        ? 'Loading more expiries…'
        : op.chains.has(op.u)
          ? 'Updated ' + new Date(op.chains.get(op.u).at).toLocaleTimeString()
          : '';
  if (op.sel && !rows.some((row) => row.id === op.sel.id)) op.sel = null;
  renderOptChain();
  if (!$('opTicket').contains(document.activeElement) || op.ticketAccount !== terminalState.account || !op.sel)
    renderOptTicket();
  renderOptPositions();
}

function renderOptChain() {
  const rows = optRows().filter((r) => r.exp === op.exp);
  const spot = optIndexPx();
  const contracts = new Map(rows.map((row) => [row.k + row.t, row]));
  let strikes = [...new Set(rows.map((r) => r.k))].sort((a, b) => a - b);
  if (!op.all && spot) {
    const near = strikes.filter((k) => Math.abs(k / spot - 1) <= 0.25);
    if (near.length >= 6) strikes = near;
  }
  $('opAllK').textContent = op.all ? 'Nearby strikes' : 'Show all strikes';
  if (!strikes.length) {
    $('opChain').innerHTML =
      `<p class="empty">${op.error ? 'Derive is unavailable. Retrying…' : 'Loading Derive contracts…'}</p>`;
    return;
  }
  function cell(row, side) {
    if (!row) return '<span>—</span>';
    const px = side === 'buy' ? row.ask : row.bid;
    const active = row.id === op.sel?.id && op.side === side;
    return `<button type="button" class="oq ${px ? side : 'est'} ${active ? 'on' : ''}" data-contract="${esc(row.id)}" data-side="${side}"
      aria-label="${side} ${esc(row.id)} ${px ? '$' + px : 'limit order'}">${px ? '$' + optPx(px) : '—'}</button>`;
  }
  const both = op.dir === 'both';
  let html = both
    ? '<div class="och head both"><span>Call bid</span><span>Call ask</span><b>Strike</b><span>Put bid</span><span>Put ask</span></div>'
    : '<div class="och head one"><b>Strike</b><span>Bid</span><span>Ask</span><span>Mark</span><span class="hide-sm">Delta</span><span class="hide-sm">IV</span></div>';
  let marked = false;
  for (const k of strikes) {
    if (!marked && spot && k >= spot) {
      html += `<div class="och spot"><span>${esc(op.u)} $${optPx(spot)}</span></div>`;
      marked = true;
    }
    const strike = `<b class="num">$${optPx(k)}</b>`;
    const prices = (row) => cell(row, 'sell') + cell(row, 'buy');
    if (both) {
      html += `<div class="och both">${prices(contracts.get(k + 'C'))}${strike}${prices(contracts.get(k + 'P'))}</div>`;
    } else {
      const row = contracts.get(k + op.dir);
      html += `<div class="och one">${strike}${prices(row)}<span>${optPx(row?.mark)}</span>
        <span class="hide-sm">${row?.delta?.toFixed(2) ?? '—'}</span><span class="hide-sm">${row?.iv ? pct(row.iv) : '—'}</span></div>`;
    }
  }
  $('opChain').innerHTML = html;
  const marker = $('opChain').querySelector('.spot');
  if (!op.scrolled && marker) {
    $('opChain').scrollTop = marker.offsetTop - $('opChain').clientHeight / 2;
    op.scrolled = true;
  }
}

async function optQuote(row) {
  const started = performance.now();
  const t = await OPTV.deriveCall('public/get_ticker', { instrument_name: row.id });
  measure('vess.derive-quote', started);
  const price = (value) => (+value > 0 ? +value : null);
  return {
    ...row,
    bid: price(t.b ?? t.best_bid_price),
    ask: price(t.a ?? t.best_ask_price),
    bidSz: price(t.B ?? t.best_bid_amount),
    askSz: price(t.A ?? t.best_ask_amount),
    mark: +(t.M ?? t.mark_price) || row.mark,
  };
}
async function refreshTicker() {
  const row = op.sel;
  if (!row) return;
  try {
    const updated = await optQuote(row);
    if (op.sel !== row) return;
    op.sel = updated;
    op.quoteStatus = 'Live quote';
    if (op.price == null) op.price = (op.side === 'buy' ? updated.ask : updated.bid) ?? '';
  } catch {
    if (op.sel !== row) return;
    op.quoteStatus = 'Live quote unavailable. Showing the last snapshot.';
  }
  if (ladderOpen() && !$('opTicket').contains(document.activeElement)) renderOptTicket();
}

function selectContract(row, side) {
  op.sel = row;
  op.side = side;
  op.price = null;
  op.quoteStatus = 'Refreshing quote…';
  renderOptChain();
  renderOptTicket();
  refreshTicker();
}

function deriveReady() {
  const session = terminalState.account && tradingKey('derive');
  return session?.key && session.exp > Date.now() / 1000 + 3600;
}

function renderOptTicket() {
  op.ticketAccount = terminalState.account;
  const row = op.sel;
  const buy = op.side === 'buy';
  const px = row && (buy ? row.ask : row.bid);
  const form = row
    ? `
    <div class="op-title"><b>${esc(row.id)}</b><button class="link" id="opClear">Clear</button></div>
    <div class="seg pp-sidebar" id="opSide" style="width:100%;margin:12px 0">
      <button data-side="buy" class="${buy ? 'on' : ''}">Buy</button><button data-side="sell" class="${buy ? '' : 'on'}">Sell</button>
    </div>
    <div class="op-quotes"><div class="oqv"><span>Derive</span><span>${optPx(row.bid)}</span><span>${optPx(row.ask)}</span><span>${row.iv ? pct(row.iv) : '—'}</span></div>
      <div class="oqv head"><span>Venue</span><span>Bid</span><span>Ask</span><span>IV</span></div></div>
    <p class="fine">${op.quoteStatus}</p>
    <div class="field"><label for="opSize">Contracts (${esc(row.u)})</label><div class="box"><input id="opSize" type="number" min="${row.x.min}" step="${row.x.step}" value="${op.size ?? 1}"></div></div>
    <div class="field"><label for="opPx">Limit price (USD)<button class="link" id="opBestPx" ${px ? '' : 'disabled'}>Best</button></label>
      <div class="box"><input id="opPx" type="number" min="${row.x.tick}" step="${row.x.tick}" value="${op.price ?? px ?? ''}"></div></div>
    <label class="sw"><input id="opIoc" type="checkbox" ${op.ioc ? 'checked' : ''}>Fill now or cancel (IOC)</label>
    <dl class="facts" id="opFacts"></dl>
    <button class="cta" id="opGo"></button>`
    : '<h3 class="op-how">Derive order ticket</h3><p class="muted">Choose a strike and select a bid or ask to preview your order.</p>';
  $('opTicket').innerHTML = `<div class="ticket-body">${form}
    ${
      terminalState.account
        ? `<div class="op-accts"><div class="ovs"><b>Derive account</b>${deriveReady() ? 'Ready' : '<button class="btn btn-sm" id="opSetup">Set up</button>'}</div>
    <div class="row"><input type="number" id="opDepAmt" aria-label="USDC deposit" placeholder="USDC" min="10"><button class="btn btn-sm" id="opDeposit">Deposit</button></div>
    <button type="button" class="link fund-link" id="deriveWithdraw">Withdraw USDC</button>
    <p class="fine">Fund from any supported EVM network. At least 10 USDC must reach the ${esc(op.u)} options account.</p></div>`
        : ''
    }</div>`;
  if (terminalState.account) {
    if ($('opSetup')) $('opSetup').onclick = () => deriveAction(setupDerive);
    $('deriveWithdraw').onclick = () => openWithdrawal('derive');
    $('opDeposit').disabled = terminalState.busy || !optRows().length;
    $('opDeposit').onclick = () => openFunding(Funding.derive(optRows()[0]), $('opDepAmt').value);
  }
  if (!row) return;
  $('opClear').onclick = () => {
    op.sel = null;
    renderLadder();
  };
  $('opSide').onclick = (e) => {
    if (e.target.dataset.side) selectContract(row, e.target.dataset.side);
  };
  $('opBestPx').onclick = () => {
    op.price = px;
    $('opPx').value = px;
    updateFacts();
  };
  $('opIoc').onchange = (e) => {
    op.ioc = e.target.checked;
  };
  function updateFacts() {
    const size = +$('opSize').value,
      price = +$('opPx').value;
    const premium = price * size;
    const call = row.t === 'C';
    const breakeven = row.k + (call ? price : -price);
    const loss = buy ? money(premium) : call ? 'Unlimited' : money(Math.max(0, breakeven * size));
    $('opFacts').innerHTML = `<div><dt>Premium ${buy ? 'paid' : 'received'}</dt><dd>${money(premium)}</dd></div>
      <div><dt>Breakeven</dt><dd>${price ? money(breakeven) : '—'}</dd></div><div><dt>Max loss</dt><dd>${loss}</dd></div>
      <div><dt>Delta</dt><dd>${row.delta == null ? '—' : (row.delta * size * (buy ? 1 : -1)).toFixed(3)}</dd></div>`;
    const go = $('opGo');
    go.textContent = terminalState.busy
      ? 'Waiting…'
      : !terminalState.account
        ? 'Connect wallet'
        : !deriveReady()
          ? 'Set up Derive'
          : `${buy ? 'Buy' : 'Sell'} on Derive`;
    go.disabled =
      terminalState.busy ||
      (terminalState.account &&
        deriveReady() &&
        (!size || !price || !$('opSize').validity.valid || !$('opPx').validity.valid));
    go.onclick = !terminalState.account
      ? connect
      : !deriveReady()
        ? () => deriveAction(setupDerive)
        : () => deriveAction(() => optSend(row, { isBuy: buy, size, price, ioc: op.ioc }));
  }
  $('opSize').oninput = (e) => {
    op.size = e.target.value;
    updateFacts();
  };
  $('opPx').oninput = (e) => {
    op.price = e.target.value;
    updateFacts();
  };
  updateFacts();
}

async function deriveAction(action) {
  if (terminalState.busy) return;
  terminalState.busy = true;
  try {
    const result = await action();
    log(result || 'Derive is ready.', 'ok');
    await optLoadPositions();
  } catch (e) {
    log(userError(e), 'bad');
  } finally {
    terminalState.busy = false;
    if (ladderOpen()) {
      renderOptTicket();
      renderOptPositions();
    }
  }
}

async function optLoadPositions() {
  const wallet = terminalState.account;
  if (!wallet || !deriveReady() || op.reading === wallet) return;
  op.reading = wallet;
  const positions = [];
  try {
    const session = await deriveSession();
    const headers = () => OPTV.deriveHeaders(wallet, session.w);
    const { subaccount_ids: ids } = await OPTV.deriveCall('private/get_subaccounts', { wallet }, await headers());
    await mapBounded(ids, 3, async (id) => {
      const result = await OPTV.deriveCall('private/get_positions', { subaccount_id: id }, await headers());
      for (const p of result.positions || []) {
        if (p.instrument_type !== 'option' || !+p.amount) continue;
        positions.push({
          id: p.instrument_name,
          subaccount: id,
          amt: +p.amount,
          entry: p.average_price,
          mark: p.mark_price,
          pnl: p.unrealized_pnl == null ? null : +p.unrealized_pnl,
        });
      }
    });
    if (terminalState.account !== wallet) return;
    op.pos = positions;
    op.posFor = wallet;
    op.posAt = Date.now();
    op.posError = false;
  } catch {
    op.posError = true;
  } finally {
    if (op.reading === wallet) op.reading = null;
  }
}

async function optClose(p) {
  const row = optRows().find((r) => r.id === p.id);
  if (!row) throw new Error('Select the underlying for this position in the ladder first.');
  const quote = await optQuote(row);
  const isBuy = p.amt < 0,
    price = isBuy ? quote.ask : quote.bid;
  if (!price) throw new Error('No matching quote on Derive right now.');
  if (
    !(await reviewAction(
      'Close Derive position',
      Math.abs(p.amt) +
        ' ' +
        p.id +
        ' at $' +
        price +
        ' · Reduce only, immediate or cancel. Partial fills can leave a position open.',
      'Close position',
    ))
  )
    return 'Close cancelled.';
  return optSend(row, { isBuy, size: Math.abs(p.amt), price, ioc: true, reduce: true, subaccount: p.subaccount });
}

function renderOptPositions() {
  const rows = terminalState.account && terminalState.account === op.posFor ? op.pos : [];
  $('opPosNote').textContent = terminalState.account && op.posError ? 'Could not refresh positions' : '';
  const message = !terminalState.account
    ? 'Connect your wallet to see Derive positions.'
    : !deriveReady()
      ? 'Set up Derive to see positions.'
      : op.reading
        ? 'Loading positions…'
        : 'No open Derive options.';
  $('opPos').innerHTML = !rows.length
    ? `<p class="empty">${message}</p>`
    : `<div class="table-wrap"><table><thead><tr><th>Contract</th><th>Size</th><th>Entry</th><th>Mark</th><th>PnL</th><th></th></tr></thead>
    <tbody>${rows
      .map(
        (p, i) => `<tr><td>${esc(p.id)}</td><td>${p.amt}</td><td>${optPx(p.entry)}</td><td>${optPx(p.mark)}</td>
      <td>${p.pnl == null ? '—' : money(p.pnl)}</td><td><button class="btn btn-sm" data-close-option="${i}" ${terminalState.busy ? 'disabled' : ''}>Close</button></td></tr>`,
      )
      .join('')}</tbody></table></div>`;
  $('opPos')
    .querySelectorAll('[data-close-option]')
    .forEach((b) => (b.onclick = () => deriveAction(() => optClose(rows[+b.dataset.closeOption]))));
}

$('opRefresh').onclick = async () => {
  await optLoadPositions();
  renderOptPositions();
};
$('opUnders').onclick = (e) => {
  const button = e.target.closest('[data-u]');
  if (!button) return;
  op.u = button.dataset.u;
  syncDerive();
  op.sel = null;
  op.scrolled = false;
  renderLadder();
  loadLadder();
};
$('opDays').onclick = (e) => {
  const button = e.target.closest('[data-exp]');
  if (!button) return;
  op.exp = +button.dataset.exp;
  op.sel = null;
  op.scrolled = false;
  renderLadder();
};
$('opDirs').onclick = (e) => {
  const button = e.target.closest('[data-dir]');
  if (!button) return;
  op.dir = button.dataset.dir;
  op.sel = null;
  renderLadder();
};
$('opAllK').onclick = () => {
  op.all = !op.all;
  op.scrolled = false;
  renderOptChain();
};
$('opChain').onclick = (e) => {
  const button = e.target.closest('[data-contract]');
  if (!button) return;
  const row = optRows().find((r) => r.id === button.dataset.contract);
  if (!row) return;
  op.ioc = true;
  selectContract(row, button.dataset.side);
  if (matchMedia('(max-width:1100px)').matches) $('opTicket').scrollIntoView({ block: 'center' });
};

// One public feed, scoped to the visible underlying. The REST path stays available
// during startup, connection loss, and on browsers without WebSockets.
let deriveStream = null,
  deriveReconnect = null,
  deriveFailures = 0;
function deriveLive() {
  return deriveStream?.u === op.u && Date.now() - deriveStream.last < 7000;
}
function syncDerive() {
  const rows = ladderOpen() && document.visibilityState === 'visible' ? optRows() : [];
  if (
    deriveStream &&
    rows.length &&
    deriveStream.u === op.u &&
    deriveStream.rows.size === rows.length &&
    rows.every((row) => deriveStream.rows.has(row.id))
  ) {
    // REST refreshes replace objects. Retain recent streamed prices when rebinding them.
    for (const r of rows) {
      const previous = deriveStream.rows.get(r.id);
      if (previous !== r && previous.liveAt > Date.now() - 7000) Object.assign(r, previous);
      deriveStream.rows.set(r.id, r);
    }
    return;
  }
  if (deriveStream) {
    const old = deriveStream;
    deriveStream = null;
    clearTimeout(old.paint);
    old.ws.close();
  }
  if (!rows.length || !globalThis.WebSocket || deriveReconnect) return;
  const ws = new WebSocket('wss://api.derive.xyz/v3/ws');
  const stream = (deriveStream = { ws, u: op.u, rows: new Map(rows.map((r) => [r.id, r])), last: 0 });
  ws.onopen = () => {
    if (deriveStream !== stream) return;
    const channels = rows.map((r) => 'ticker_slim.' + r.id + '.1000');
    ws.send(JSON.stringify({ id: 1, method: 'subscribe', params: { channels } }));
  };
  ws.onclose = () => {
    if (deriveStream !== stream) return;
    deriveStream = null;
    clearTimeout(stream.paint);
    deriveReconnect = setTimeout(
      () => {
        deriveReconnect = null;
        syncDerive();
      },
      Math.min(60000, 3000 * 2 ** deriveFailures++) + Math.random() * 1000,
    );
  };
  ws.onmessage = (event) => {
    if (deriveStream !== stream) return;
    let params;
    try {
      params = JSON.parse(event.data).params;
    } catch {
      return;
    }
    const ticker = params?.data?.instrument_ticker;
    const row = stream.rows.get(params?.channel?.slice(12, -5));
    if (!row || !ticker || !(Number(ticker.t) > 0) || ticker.t < row.liveAt) return;
    const num = (x) => (x != null && Number.isFinite(+x) ? +x : null);
    const price = (x) => (num(x) > 0 ? +x : null);
    const o = ticker.option_pricing;
    Object.assign(row, {
      liveAt: +ticker.t,
      bid: price(ticker.b),
      ask: price(ticker.a),
      bidSz: price(ticker.B),
      askSz: price(ticker.A),
      mark: num(ticker.M),
      idx: num(ticker.I),
      iv: num(o?.i),
      delta: num(o?.d),
      gamma: num(o?.g),
      theta: num(o?.t),
      vega: num(o?.v),
      oi: num(ticker.stats?.oi),
    });
    stream.last = Date.now();
    deriveFailures = 0;
    stream.paint ??= setTimeout(() => {
      stream.paint = null;
      if (deriveStream !== stream || !ladderOpen()) return;
      $('opSpot').textContent = op.u + ' $' + optPx(optIndexPx());
      $('opNote').textContent = 'Live · Derive';
      renderOptChain();
    }, 500);
  };
}
document.addEventListener?.('visibilitychange', syncDerive);

export { op, renderOptions, walletNetworkChanged, deriveSession, marketJson, authorizeDerive, deriveReady };
