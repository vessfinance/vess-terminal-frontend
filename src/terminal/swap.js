import { acted, spoken } from './activity.js';
import { networkBalance, holding, walletBalances } from './balances.js';
import { quantity, balanceUsd } from './format.js';
import { ethers } from 'ethers';
import { venueFetch, timing, withRpc, measure, userError } from './runtime.js';
import { LIFI_ROUTERS } from './contracts.js';
import { chainLabel, esc, ERC20, FORK, switchChain, log, approve, sendTx, same, money } from './app.js';
import { $, bone, showLoading } from './shared.js';
import { terminalState } from './state.js';
import { walletProvider, connect, signer } from './wallet.js';
import { Funding } from './funding.js';
import { openBatch, flushBatch } from './transactions.js';
import { discOf } from './logos.js';
import { keepFor, readGas } from './costs.js';
import { floorTo } from './assets.js';
import { LIMIT_CHAINS, placeOrder, renderLimit } from './limit.js';

// Swap & Bridge: any token → any token across 60+ EVM chains, routed by LI.FI (keyless API, browser-direct).
// One quote = best route across DEXs + bridges; we approve (if ERC-20) + send its transaction (one confirmation with
// batching wallets), then poll LI.FI's status endpoint until a bridge lands on the destination chain.
const LIFI = 'https://li.quest/v1',
  LIFI_INTEGRATOR = 'vess';
const LIFI_FEE = 0; // Vess's own fee (0.001 = 0.1%). Register "vess" at portal.li.fi with a payout wallet before raising it.
const PREVIEW_FROM = '0x1111111111111111111111111111111111111111'; // quotes before a wallet is connected
const PIN = [
  'ETH',
  'USDC',
  'USDT',
  'USDC.e',
  'USDT0',
  'WETH',
  'WBTC',
  'cbBTC',
  'DAI',
  'BNB',
  'POL',
  'AVAX',
  'S',
  'MON',
  'HYPE',
];
let sw = {
  mode: 'now',
  chains: [],
  tokens: {},
  from: { chainId: 42161, token: null },
  to: { chainId: 8453, token: null },
  slip: 0.005,
  quote: null,
  qKey: '',
  qErr: '',
  qBusy: false,
  pick: null,
  pickChain: null,
  q: '',
  bal: {},
  track: null,
  ready: false,
};
let swTimer = null,
  swSeq = 0;

async function lifi(path, params) {
  const r = await venueFetch(LIFI + path + '?' + new URLSearchParams(params), {
    signal: AbortSignal.timeout(timing.api),
  });
  if (r.status === 429) throw new Error('The route service is busy. Wait a minute and try again.');
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `LI.FI ${r.status}`);
  return j;
}
const supportedChains = (catalog) =>
  catalog.chains
    .filter((c) => c.mainnet && LIFI_ROUTERS[c.id])
    .map((c) => ({ ...c, diamondAddress: LIFI_ROUTERS[c.id] }))
    .sort((a, b) => a.name.localeCompare(b.name));
const chainOf = (id) => sw.chains.find((c) => c.id === +id);
// Portfolio discovery can return additional networks outside the transfer catalog.
export function networkLogo(id) {
  if (!Number.isSafeInteger(+id) || +id <= 0) return null;
  return LIFI_ROUTERS[+id]
    ? '/networks/' + +id + '.svg'
    : 'https://raw.githubusercontent.com/SmolDapp/tokenAssets/main/chains/' + +id + '/logo-128.png';
}
const isNative = (t) => t && (t.address === ethers.ZeroAddress || /^0xe{40}$/i.test(t.address));
const fmtAmt = (x) =>
  !isFinite(x)
    ? '0'
    : x === 0
      ? '0'
      : x >= 1e6
        ? x.toLocaleString(undefined, { maximumFractionDigits: 0 })
        : x >= 1
          ? x.toLocaleString(undefined, { maximumFractionDigits: 4 })
          : x.toPrecision(4);
// logo over a letter avatar: a missing or broken logo leaves the letter showing
const trustedLogo = (src) =>
  typeof src === 'string' &&
  (/^\/networks\/\d+\.svg$/.test(src) ||
    /^\/coin-(eth|usdc|fluid)\.png$/.test(src) ||
    /^https:\/\/(raw\.githubusercontent\.com|assets\.coingecko\.com|coin-images\.coingecko\.com|static\.debank\.com|li\.fi)\//i.test(
      src,
    ));
const img = (src, cls, label = '') =>
  `<span class="av ${cls || ''}" aria-hidden="true" data-l="${esc((label || '?')[0].toUpperCase())}"${discOf(src) ? ` data-disc="${discOf(src)}"` : ''}>${trustedLogo(src) ? `<img referrerpolicy="no-referrer" src="${esc(src)}" alt="" loading="lazy" data-token-logo>` : ''}</span>`;
const POPULAR = [
  1, 42161, 8453, 10, 137, 56, 43114, 324, 59144, 534352, 130, 146, 143, 999, 100, 5000, 81457, 34443,
];

async function loadTokens(id) {
  if (!sw.tokens[id]) sw.tokens[id] = (await lifi('/tokens', { chains: id })).tokens[id] || [];
  return sw.tokens[id];
}
function resetSwapWallet() {
  clearTimeout(swTimer);
  ++swSeq;
  Object.assign(sw, { track: null, bal: {}, quote: null, qKey: '', qErr: '', qBusy: false });
  $('swFromBal').textContent = $('swToBal').textContent = '';
  $('swPick').hidden = true;
  sw.balances = null;
  sw.needsQuote = sw.ready;
}
async function swInit() {
  if (sw.ready || sw.initing) return;
  sw.initing = true;
  sw.initFailed = false;
  renderSwap();
  try {
    const [catalog, a, b] = await Promise.all([
      lifi('/chains', { chainTypes: 'EVM' }),
      loadTokens(sw.from.chainId),
      loadTokens(sw.to.chainId),
    ]);
    sw.chains = supportedChains(catalog);
    sw.from.token = a.find((t) => t.symbol === 'USDC') || a[0];
    sw.to.token = b.find(isNative) || b[0];
    if (!sw.from.token || !sw.to.token) throw Error('Missing token list');
    sw.ready = true;
  } catch {
    sw.initFailed = true;
    delete sw.tokens[sw.from.chainId];
    delete sw.tokens[sw.to.chainId];
  }
  sw.initing = false;
  renderSwap();
  if (sw.ready) requote();
}

// balances via configured public RPCs, so no network switch is needed to see them
async function balanceOf(side) {
  return tokenBalance(sw[side].chainId, sw[side].token);
}
async function tokenBalance(chainId, token, refresh = false) {
  if (!terminalState.account || !token) return null;
  const k = `${terminalState.account}:${chainId}:${token.address}`;
  if (!refresh && k in sw.bal) return sw.bal[k];
  const owner = terminalState.account,
    cache = sw.bal;
  const read = async (p) => {
    const raw = isNative(token)
      ? await p.getBalance(owner)
      : await new ethers.Contract(token.address, ERC20, p).balanceOf(owner);
    return ethers.formatUnits(raw, token.decimals);
  };
  const pending =
    FORK && chainId === 1 ? read(new ethers.BrowserProvider(walletProvider())) : withRpc(chainId, read);
  // Concurrent renders share the same fallback when the network is unavailable.
  cache[k] = pending.catch(() => {
    delete cache[k];
    return null;
  });
  return cache[k];
}

// fresh=true: right before sending (quotes go stale in seconds)
async function getQuote(fresh) {
  const { from, to } = sw,
    amt = +$('swAmt').value || 0;
  if (!from.token || !to.token || !(amt > 0)) return null;
  const p = {
    fromChain: from.chainId,
    toChain: to.chainId,
    fromToken: from.token.address,
    toToken: to.token.address,
    fromAmount: ethers.parseUnits($('swAmt').value, from.token.decimals).toString(),
    fromAddress: terminalState.account || PREVIEW_FROM,
    toAddress: terminalState.account || PREVIEW_FROM,
    slippage: sw.slip,
    integrator: LIFI_INTEGRATOR,
    order: 'CHEAPEST',
  };
  if (LIFI_FEE > 0) p.fee = LIFI_FEE;
  if (!fresh && JSON.stringify(p) === sw.qKey && sw.quote) return sw.quote;
  const start = performance.now();
  const q = await lifi('/quote', p);
  measure('vess.swap-quote', start);
  sw.qKey = JSON.stringify(p);
  return q;
}
function requote() {
  clearTimeout(swTimer);
  sw.qErr = '';
  swTimer = setTimeout(async () => {
    const seq = ++swSeq;
    sw.qBusy = true;
    renderSwap();
    try {
      const q = await getQuote(false);
      if (seq === swSeq) sw.quote = q;
    } catch (e) {
      if (seq === swSeq) {
        sw.quote = null;
        sw.qErr = e.message;
      }
    }
    if (seq === swSeq) {
      sw.qBusy = false;
      renderSwap();
    }
  }, 450);
}

// Unknown chains must be added through the wallet's own network settings.
async function swChain(id) {
  await switchChain(id);
}

async function swGo() {
  if (!terminalState.account) return connect();
  if (terminalState.busy || terminalState.batch || !sw.quote) return;
  const expected = sw.quote,
    ownerAtClick = terminalState.account;
  const amt = +$('swAmt').value || 0,
    bal = await balanceOf('from');
  if (terminalState.busy || terminalState.batch || terminalState.account !== ownerAtClick || expected !== sw.quote)
    return;
  if (bal != null && amt > +bal + 1e-12)
    return log(`You have ${quantity(bal)} ${sw.from.token.symbol} on ${chainOf(sw.from.chainId).name}.`, 'bad');
  terminalState.busy = true;
  renderSwap();
  try {
    log('Getting a fresh route…');
    const from = { ...sw.from.token, chainId: sw.from.chainId },
      to = { ...sw.to.token, chainId: sw.to.chainId },
      owner = terminalState.account;
    const input = ethers.parseUnits($('swAmt').value, from.decimals).toString();
    const plan = {
      source: from,
      target: to,
      owner,
      receiver: owner,
      input,
      router: LIFI_ROUTERS[from.chainId],
      // The fresh route is priced seconds later. A move this small is normal, a bigger one needs another look.
      minimum: String((BigInt(expected.estimate?.toAmountMin || 1) * 997n) / 1000n || 1n),
      quoted: true,
      slippage: sw.slip,
    };
    const requestedAt = Date.now();
    const q = await getQuote(true),
      cross = from.chainId !== to.chainId;
    let t;
    try {
      t = Funding.validate(q, plan);
    } catch (e) {
      if (e.moved) sw.quote = q; // show the new amount, so the next click is for that one
      throw e;
    }
    if (owner !== terminalState.account) throw Error('The wallet changed. Check the swap again.');
    sw.quote = q;
    renderSwap();
    await swChain(from.chainId);
    if (owner !== terminalState.account) throw Error('The wallet changed. Check the swap again.');
    const s = await signer();
    await openBatch(from.chainId, s);
    terminalState.batch.expiresAt = requestedAt + 90000;
    if (!isNative(from))
      await approve(
        new ethers.Contract(from.address, ERC20, s),
        q.estimate.approvalAddress,
        BigInt(q.action.fromAmount),
        from.symbol,
      );
    const what = `${cross ? 'Bridge' : 'Swap'} ${fmtAmt(amt)} ${from.symbol} → ${q.action.toToken.symbol} via ${q.toolDetails?.name || q.tool}`;
    const hash =
      (await sendTx(what, s, { to: t.to, data: t.data, value: BigInt(t.value || 0) })) || (await flushBatch(what));
    sw.bal = {};
    acted(
      q.toolDetails?.name || q.tool,
      cross
        ? `Sent ${spoken(amt)} ${from.symbol} to ${chainLabel(q.action.toToken.chainId)}`
        : `Swapped ${spoken(amt)} ${from.symbol} for ${q.action.toToken.symbol}`,
      { chainId: from.chainId, logo: q.toolDetails?.logoURI },
    );
    if (cross && hash && terminalState.account && same(terminalState.account, q.action.fromAddress)) {
      sw.track = { hash, q, status: 'PENDING', sub: '' };
      trackBridge();
    } else log(`${what}: done.`, 'ok');
  } catch (e) {
    terminalState.batch = null;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderSwap();
}
// poll LI.FI until the bridge delivers on the destination chain (or fails/refunds)
async function trackBridge() {
  const tr = sw.track;
  if (!tr) return;
  for (let i = 0; i < 360 && sw.track === tr; i++) {
    try {
      const st = await lifi('/status', {
        txHash: tr.hash,
        fromChain: tr.q.action.fromChainId,
        toChain: tr.q.action.toChainId,
        bridge: tr.q.tool,
      });
      if (tr !== sw.track) return;
      tr.status = st.status;
      tr.sub = st.substatusMessage || st.substatus || '';
      tr.recv = st.receiving;
      renderSwap();
      if (st.status === 'DONE') {
        log(
          `Arrived on ${chainOf(tr.q.action.toChainId)?.name}: ${fmtAmt(+ethers.formatUnits(st.receiving?.amount || tr.q.estimate.toAmount, tr.q.action.toToken.decimals))} ${tr.q.action.toToken.symbol}.`,
          'ok',
        );
        sw.bal = {};
        return;
      }
      if (st.status === 'FAILED') {
        log('Bridge failed: ' + (tr.sub || 'see the explorer link'), 'bad');
        return;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---------- render ----------
const ROUTE = `<h3>Best route</h3><div class="tool">${bone('30px', 'round')}<span><b>${bone('5em')}</b><small>${bone('8em')}</small></span></div><dl>${['Rate', 'You get at least', 'Network fee', 'Total cost'].map((name) => `<div><dt>${name}</dt><dd>${bone('6em')}</dd></div>`).join('')}</dl>`;
const TOKENS = Array.from(
  { length: 8 },
  (_, i) =>
    `<div class="sw-it">${bone('30px', 'round')}<span><b>${bone(3 + (i % 3) + 'em')}</b><small>${bone('8em')}</small></span></div>`,
).join('');
const tokBtn = (side) => {
  const { chainId, token } = sw[side],
    c = chainOf(chainId);
  return token
    ? `<span class="ti">${img(token.logoURI, 't', token.symbol)}${img(networkLogo(chainId), 'c', c?.name)}</span><span><b>${esc(token.symbol)}</b><small>on ${esc(c?.name || chainId)}</small></span><svg width="10" height="7" viewBox="0 0 12 8"><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`
    : '<span><b>Select</b></span>';
};

async function renderSwap() {
  if (document.body.dataset.view !== 'swap') return;
  for (const id of ['swFromTok', 'swToTok', 'swGo', 'swFlip', 'swMax']) $(id).disabled = !sw.ready;
  if (!sw.ready) {
    if (!sw.initing && !sw.initFailed) return swInit();
    if (!sw.initFailed) {
      showLoading($('swOut'), bone('3.4em'));
      return showLoading($('swRoute'), ROUTE);
    }
    $('swOut').textContent = '0';
    $('swRoute').innerHTML =
      '<h3>Route unavailable</h3><p class="muted">Couldn’t load networks and tokens.</p><button type="button" class="btn" id="swRetry">Try again</button>';
    $('swRetry').onclick = swInit;
    return;
  }
  readGas(() => {});
  if (sw.needsQuote) {
    sw.needsQuote = false;
    requote();
  }
  // a preview quote was priced for a placeholder sender: re-quote for the connected wallet
  if (
    terminalState.account &&
    sw.quote &&
    sw.quote.action.fromAddress?.toLowerCase() !== terminalState.account.toLowerCase() &&
    !sw.qBusy
  )
    requote();
  const q = sw.quote,
    amt = +$('swAmt').value || 0,
    f = sw.from.token,
    t = sw.to.token;
  $('swFromTok').innerHTML = tokBtn('from');
  $('swToTok').innerHTML = tokBtn('to');
  $('swSlipBtn').textContent = `Slippage ${+(sw.slip * 100).toFixed(2)}%`;
  document.querySelectorAll('#swSlip button').forEach((b) => b.classList.toggle('on', +b.dataset.s === sw.slip));
  $('swFromUsd').textContent = f?.priceUSD && amt ? money(amt * +f.priceUSD) : '';
  const out = q ? +ethers.formatUnits(q.estimate.toAmount, q.action.toToken.decimals) : 0;
  // The first answer is on its way. Later ones replace the figure that is there.
  const finding = !q && !sw.qErr && amt > 0;
  if (finding && sw.mode !== 'limit') showLoading($('swOut'), bone('3.4em'));
  else $('swOut').textContent = q ? fmtAmt(out) : '0';
  $('swOut').classList.toggle('loading', sw.qBusy && !!q);
  $('swToUsd').textContent = q?.estimate?.toAmountUSD ? money(+q.estimate.toAmountUSD) : '';
  const cross = sw.from.chainId !== sw.to.chainId;

  const go = $('swGo'),
    waits = sw.mode === 'limit';
  document
    .querySelectorAll('#swMode button')
    .forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.m === 'limit') === waits)));
  $('swLimitBox').hidden = $('swOrders').hidden = !waits;
  $('swRoute').parentElement.hidden = waits;
  const order = waits ? renderLimit() : null;
  if (waits) {
    $('swOut').textContent = order.out ? fmtAmt(order.out) : '0';
    $('swOut').classList.remove('loading');
    $('swToUsd').textContent = t.priceUSD && order.out ? money(order.out * +t.priceUSD) : '';
    go.disabled =
      terminalState.busy || (terminalState.account && (!(amt > 0) || !(order.rate > 0) || order.blocked));
    go.textContent = terminalState.busy
      ? 'Confirm in your wallet'
      : !terminalState.account
        ? 'Connect wallet'
        : !(amt > 0)
          ? 'Enter an amount'
          : 'Place limit order';
    go.onclick = () => (terminalState.account ? placeOrder() : connect());
    return showBalances(f, t, amt, go);
  }

  go.disabled = terminalState.busy || (terminalState.account && (!(amt > 0) || !q || sw.qBusy));
  go.textContent = terminalState.busy
    ? 'Confirm in your wallet'
    : !terminalState.account
      ? 'Connect wallet'
      : !(amt > 0)
        ? 'Enter an amount'
        : sw.qBusy && !q
          ? 'Finding the best route'
          : !q
            ? sw.qErr
              ? 'No route found'
              : 'Finding the best route'
            : `${cross ? 'Bridge' : 'Swap'} ${fmtAmt(amt)} ${f.symbol} to ${t.symbol}`;
  go.onclick = swGo;

  // route panel
  const e = q?.estimate,
    gas = e ? (e.gasCosts || []).reduce((a, x) => a + (+x.amountUSD || 0), 0) : 0;
  const lost = e?.fromAmountUSD && e?.toAmountUSD ? +e.fromAmountUSD - +e.toAmountUSD : null;
  const tr = sw.track,
    trackHtml = !tr
      ? ''
      : `<div class="sw-track ${tr.status === 'DONE' ? 'done' : tr.status === 'FAILED' ? 'fail' : ''}">
      <b>${tr.status === 'DONE' ? 'Arrived' : tr.status === 'FAILED' ? 'Bridge failed' : 'Bridging'}</b> ${esc(tr.q.action.fromToken.symbol)} on ${esc(chainOf(tr.q.action.fromChainId)?.name || '')} to ${esc(tr.q.action.toToken.symbol)} on ${esc(chainOf(tr.q.action.toChainId)?.name || '')}
      <div class="muted" style="margin-top:4px">${esc(tr.sub || (tr.status === 'DONE' ? '' : 'Waiting for the destination chain. Usually seconds to a few minutes.'))}</div>
      ${tr.recv?.txLink ? `<a class="link" href="${esc(tr.recv.txLink)}" target="_blank" rel="noopener">View on destination explorer</a>` : ''}</div>`;
  if (finding && !trackHtml) showLoading($('swRoute'), ROUTE);
  else
    $('swRoute').innerHTML = !q
      ? `<h3>Route</h3><p class="muted">${sw.qErr ? esc(sw.qErr) : !(amt > 0) ? 'Enter an amount to see the best route.' : 'Finding the best route.'}</p>${trackHtml}`
      : `<h3>Best route</h3>
      <div class="tool">${img(q.toolDetails?.logoURI, '', q.toolDetails?.name || q.tool)}<span><b>${esc(q.toolDetails?.name || q.tool)}</b><small>${cross ? 'Bridge' : 'Swap'}, about ${Math.max(1, Math.round((e.executionDuration || 30) / 60))} min</small></span></div>
      <dl>
        <div><dt>Rate</dt><dd>1 ${esc(f.symbol)} = ${fmtAmt(out / amt)} ${esc(t.symbol)}</dd></div>
        <div><dt>You get at least</dt><dd>${fmtAmt(+ethers.formatUnits(e.toAmountMin, q.action.toToken.decimals))} ${esc(t.symbol)}</dd></div>
        <div><dt>Network fee</dt><dd>${gas < 0.01 ? 'Under $0.01' : money(gas)}</dd></div>
        ${lost != null ? `<div><dt>Total cost</dt><dd>${money(Math.max(0, lost))} (${((Math.max(0, lost) / +e.fromAmountUSD) * 100).toFixed(2)}%)</dd></div>` : ''}
      </dl>${trackHtml}`;

  return showBalances(f, t, amt, go);
}
async function showBalances(f, t, amt, go) {
  const owner = terminalState.account;
  const [fb, tb] = await Promise.all([balanceOf('from'), balanceOf('to')]);
  if (owner !== terminalState.account || f !== sw.from.token || t !== sw.to.token) return;
  $('swFromBal').textContent = fb != null ? `Balance ${fmtAmt(+fb)}` : '';
  $('swToBal').textContent = tb != null ? `Balance ${fmtAmt(+tb)}` : '';
  $('swMax').hidden = fb == null;
  if (!terminalState.account || fb == null || terminalState.busy) return;
  // Start from what the wallet holds. An edited amount stays.
  if (!sw.typed && amt > +fb && +sendable(fb) > 0) {
    return fill(sendable(fb), false);
  }
  if (amt > +fb + 1e-12) {
    go.disabled = true;
    go.textContent = `Not enough ${f.symbol}`;
  } else if (isNative(f) && amt > +fb - keepFor(sw.from.chainId, +f.priceUSD)) {
    go.disabled = true;
    go.textContent = `Leave some ${f.symbol} for the fee`;
  }
}

// ---------- token picker ----------
async function openPick(side) {
  sw.pick = side;
  sw.pickChain = sw[side].chainId;
  sw.q = '';
  $('swTokQ').value = '';
  $('swChainQ').value = '';
  $('swPickTitle').textContent = side === 'from' ? 'You send' : 'You receive';
  $('swPick').hidden = false;
  const initial = renderPick();
  $('swTokQ').focus();
  const revision = terminalState.walletRevision;
  const [balances] = await Promise.all([walletBalances(), initial]);
  if (revision !== terminalState.walletRevision || $('swPick').hidden) return;
  sw.balances = balances;
  renderPick();
}
async function renderPick() {
  const cq = $('swChainQ').value.trim().toLowerCase();
  const shown = sw.chains.filter((c) => !cq || c.name.toLowerCase().includes(cq));
  const info = new Map(shown.map((c) => [c.id, networkBalance([...(sw.balances?.get(c.id)?.values() || [])])]));
  const funded = shown
    .filter((c) => info.get(c.id).rank != null)
    .sort((a, b) => info.get(b.id).rank - info.get(a.id).rank);
  const rest = shown.filter((c) => !funded.includes(c));
  const popular = POPULAR.map(chainOf).filter((c) => rest.includes(c));
  const chains = cq ? [...funded, ...rest] : [...funded, ...popular, ...rest.filter((c) => !popular.includes(c))];
  $('swChains').innerHTML =
    chains
      .map(
        (c) =>
          `<button type="button" class="sw-it ${c.id === sw.pickChain ? 'on' : ''}" data-chain="${c.id}" aria-pressed="${c.id === sw.pickChain}">${img(networkLogo(c.id), '', c.name)}<span><b>${esc(c.name)}</b>${info.get(c.id).hint ? '<small>' + esc(info.get(c.id).hint) + '</small>' : ''}</span></button>`,
      )
      .join('') || '<small>No networks found</small>';
  showLoading($('swToks'), TOKENS);
  const chain = sw.pickChain,
    list = await loadTokens(chain).catch(() => []);
  if (chain !== sw.pickChain) return;
  const q = $('swTokQ').value.trim(),
    ql = q.toLowerCase(),
    isAddr = /^0x[0-9a-f]{40}$/i.test(q);
  let toks = list.filter(
    (t) =>
      !ql ||
      t.symbol.toLowerCase().includes(ql) ||
      t.name.toLowerCase().includes(ql) ||
      t.address.toLowerCase() === ql,
  );
  // anyone can deploy a token named USDT: verified tokens first, the rest labelled
  const ok = (t) => t.verificationStatus === 'verified',
    rank = (t) => {
      const i = PIN.indexOf(t.symbol);
      return (isNative(t) ? -1 : i < 0 ? 99 : i) + (ok(t) ? 0 : 1000);
    };
  const value = (t) => {
    const row = holding(sw.balances, t);
    return row ? (row.usd ?? 0) : -1;
  };
  toks = toks.sort((a, b) => value(b) - value(a) || rank(a) - rank(b)).slice(0, 150);
  if (!toks.length && isAddr) {
    try {
      const t = await lifi('/token', { chain, token: q });
      if (t?.address) {
        list.push(t);
        toks = [t];
      }
    } catch {}
  }
  if (chain !== sw.pickChain || q !== $('swTokQ').value.trim()) return;
  $('swToks').innerHTML =
    toks
      .map((t) => {
        const row = holding(sw.balances, t);
        const amount = row ? esc(quantity(row.exact)) + '<small>' + esc(balanceUsd(row.usd)) + '</small>' : '';
        return `<button type="button" class="sw-it tk" data-i="${list.indexOf(t)}">${img(t.logoURI, '', t.symbol)}<span><b>${esc(t.symbol)}${ok(t) || isNative(t) ? '' : ' <em class="unv">unverified</em>'}</b><small>${esc(t.name)}${t.priceUSD && +t.priceUSD < 1e6 ? ' · $' + fmtAmt(+t.priceUSD) : ''}</small></span><span class="num">${amount}</span></button>`;
      })
      .join('') || '<p class="muted" style="padding:8px">No token found. Paste its contract address.</p>';
}
function choose(token) {
  const side = sw.pick;
  sw[side] = { chainId: sw.pickChain, token };
  if (sw.mode === 'limit') sameNetwork(side);
  $('swPick').hidden = true;
  sw.quote = null;
  renderSwap();
  requote();
}

// A limit order trades on one network, so the other side follows the one that was picked.
async function sameNetwork(side = 'from') {
  const other = side === 'from' ? 'to' : 'from',
    id = sw[side].chainId;
  if (sw[other].chainId === id && !same(sw[other].token.address, sw[side].token.address)) return;
  const list = await loadTokens(id).catch(() => []),
    dollar = /USD/.test(sw[side].token.symbol);
  const token =
    (sw[other].chainId !== id &&
      list.find((x) => x.symbol === sw[other].token.symbol && x.symbol !== sw[side].token.symbol)) ||
    (dollar ? list.find(isNative) : list.find((x) => x.symbol === 'USDC')) ||
    list.find((x) => !same(x.address, sw[side].token.address));
  if (!token) return;
  sw[other] = { chainId: id, token };
  sw.quote = null;
  renderSwap();
  requote();
}
// ---------- wiring ----------
document.querySelectorAll('#swMode button').forEach(
  (b) =>
    (b.onclick = async () => {
      sw.mode = b.dataset.m;
      if (sw.mode === 'limit' && sw.ready) {
        if (!LIMIT_CHAINS.has(sw.from.chainId) && LIMIT_CHAINS.has(sw.to.chainId)) await sameNetwork('to');
        else await sameNetwork('from');
      }
      renderSwap();
    }),
);
['swFromTok', 'swToTok'].forEach((id) => ($(id).onclick = () => openPick($(id).dataset.side)));
$('swPickClose').onclick = () => ($('swPick').hidden = true);
$('swPick').onclick = (e) => {
  if (e.target === $('swPick')) $('swPick').hidden = true;
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('swPick').hidden) $('swPick').hidden = true;
});
$('swChains').onclick = (e) => {
  const b = e.target.closest('[data-chain]');
  if (b) {
    sw.pickChain = +b.dataset.chain;
    renderPick();
  }
};
$('swToks').onclick = (e) => {
  const b = e.target.closest('[data-i]');
  if (b) choose(sw.tokens[sw.pickChain][+b.dataset.i]);
};
$('swChainQ').oninput = renderPick;
$('swTokQ').oninput = renderPick;
$('swAmt').oninput = () => {
  sw.typed = true;
  sw.quote = null;
  renderSwap();
  requote();
};
// Written the way typing would, so everything that shows the amount follows.
function fill(value, typed = true) {
  $('swAmt').value = value;
  $('swAmt').dispatchEvent(new Event('input', { bubbles: true }));
  sw.typed = typed;
}
$('swFlip').onclick = () => {
  const q = sw.quote,
    typed = sw.typed;
  [sw.from, sw.to] = [sw.to, sw.from];
  fill(
    q ? floorTo(+ethers.formatUnits(q.estimate.toAmount, q.action.toToken.decimals), 6) : $('swAmt').value,
    typed,
  );
};
// The most that can be sent, as text: a coin that pays its own fee keeps a little back.
function sendable(b) {
  const t = sw.from.token,
    keep = isNative(t) ? keepFor(sw.from.chainId, +t.priceUSD) : 0;
  // Cut, never round up: one digit too high and the wallet does not have enough.
  const digits = Math.min(8, sw.from.token.decimals),
    [whole, rest = ''] = keep
      ? Math.max(0, b - keep)
          .toFixed(12)
          .split('.')
      : String(b).split('.');
  return (whole + '.' + rest.slice(0, digits)).replace(/\.?0+$/, '');
}
$('swMax').onclick = async () => {
  const b = await balanceOf('from');
  if (b == null) return;
  fill(sendable(b));
};
$('swSlipBtn').onclick = () => ($('swSlip').hidden = !$('swSlip').hidden);
document.querySelectorAll('#swSlip button').forEach(
  (b) =>
    (b.onclick = () => {
      sw.slip = +b.dataset.s;
      $('swSlip').hidden = true;
      renderSwap();
      requote();
    }),
);

export {
  renderSwap,
  resetSwapWallet,
  lifi,
  fmtAmt,
  isNative,
  chainOf,
  LIFI_INTEGRATOR,
  swChain,
  tokenBalance,
  loadTokens,
  PIN,
  sw,
  supportedChains,
  img,
  trustedLogo,
  PREVIEW_FROM,
};
