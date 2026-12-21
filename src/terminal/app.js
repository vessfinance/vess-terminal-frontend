import { setPicker } from './picker.js';
import { repayAdapter, repayAave, prepareRepayment, runRepayment } from './repay.js';
import { merklRate } from './merkl.js';
import { fmtUsd, money, pct, heat } from './format.js';
import { borrowStore } from './stores.js';
import { ethers } from 'ethers';
import { terminalState } from './state.js';
import { features, $ } from './shared.js';
import { activityStore, statusStore } from './stores.js';
import { openFunding, Funding } from './funding.js';
import { apiJson, withRpc, measure, userError, deadline, timing, reviewAction, venueFetch } from './runtime.js';
import { walletProvider, connect, signer } from './wallet.js';
import { checkWallet, openBatch, flushBatch } from './transactions.js';
import { validateMarket, validateKyber } from './safety.js';
import { loadDeposits, renderLend } from './lend.js';
import { loadPT, renderPT } from './pt.js';
import { LEV, levStats, maxLeverage, planLegs, targetDebt } from './lev.js';
import { pp, renderPerps } from './perps.js';
import { op, renderOptions } from './options.js';
import { VENUES } from './venues.js';
import { renderHome } from './home.js';
import { renderFixed } from './fixed.js';
import { renderSwap, img, networkLogo } from './swap.js';

const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
// chains whose gas token is ETH, so ETH can be wrapped into WETH; elsewhere the user must already hold WETH
const ETH_GAS = new Set([1, 10, 8453, 42161, 59144, 534352, 324, 1868, 57073, 130, 4326]);
const SAFE = 0.8; // warn above 80% of the protocol limit (Morpho's limit is its liquidation LTV)
let data = { rates: [] };

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const isUsdt = (s) => /^USD(T|T0|₮0)$/.test(s);

// Only confirmed transactions for this wallet session belong on Home.
function recordTransaction(revision, label, hash) {
  if (!terminalState.account || revision !== terminalState.walletRevision) return;
  features.homeDirty();
  activityStore.set([{ time: new Date().toLocaleTimeString(), label, hash }, ...activityStore.get()]);
}
let stepTimer;
const log = (msg, cls = '') => {
  const t = $('step');
  clearTimeout(stepTimer);
  const text =
    terminalState.busy && cls !== 'bad' ? msg.replace(/: confirm in wallet…$/, ': confirm in your wallet') : msg;
  t.className = 'show ' + cls;
  t.innerHTML =
    (terminalState.busy && cls !== 'bad' ? '<span class="spin"></span>' : '') + `<span>${esc(text)}</span>`;
  if (!terminalState.busy || cls === 'bad')
    stepTimer = setTimeout(() => (t.className = cls), cls === 'bad' ? 9000 : 4000);
};
// borrow() calls this when it finishes: bring the new loan into view
function showTab(t) {
  $('tab-' + t)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function candidates() {
  const want = $('asset').value,
    amt = +$('amount').value || 0,
    chain = $('chain').value;
  return data.rates.filter(
    (r) =>
      (want === 'USDT' ? isUsdt(r.asset.symbol) : r.asset.symbol === want) &&
      (!chain || String(r.chainId) === chain) &&
      (r.liquidityUsd == null || r.liquidityUsd >= amt),
  );
}
const colUsd = () => (+$('collateral').value || 0) * (data.ethUsd || 0);
const yourLtv = (r) => {
  const c = colUsd();
  return c ? (+$('amount').value || 0) / c : Infinity;
};
// share of the protocol's limit the loan would use
// Position risk scale from mint to rose.
// n segments, lit up to the share of the limit used; `mark` outlines the 80% warning segment
const gauge = (used, n, mark) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<i style="--c:${heat(i / (n - 1))}" class="${isFinite(used) && i < Math.ceil(Math.min(used, 1) * n - 1e-9) ? 'on' : ''}${mark && i === Math.round(SAFE * n) - 1 ? ' mark' : ''}"></i>`,
  ).join('');

function risk(r) {
  const used = yourLtv(r) / r.ltv;
  const level = used > 1 ? 'over' : used > SAFE ? 'risky' : used > 0.6 ? 'ok' : 'safe';
  return { used, level, label: { safe: 'Lower risk', ok: 'Moderate', risky: 'Risky', over: 'Over limit' }[level] };
}

// Suggested collateral: the loan uses about half of what the best market allows, at today's ETH price.
// Recomputed on every render (so every rate refresh) until the user types their own amount.
const TARGET = 0.5;

const suggest = (best) => {
  const amt = +$('amount').value || 0;
  return best && data.ethUsd && amt ? Math.ceil((amt / (data.ethUsd * best.ltv * TARGET)) * 1e4) / 1e4 : 0;
};
function useSuggested() {
  terminalState.colAuto = true;
  render();
}

function render() {
  const list = candidates(),
    best = terminalState.borrowKey ? list.find((r) => mkey(r) === terminalState.borrowKey) : list[0],
    amt = +$('amount').value || 0,
    sym = $('asset').value;
  const sug = suggest(best);
  if (terminalState.colAuto && sug) $('collateral').value = sug;
  const c = colUsd(),
    col = +$('collateral').value || 0;
  $('colTag').hidden = !terminalState.colAuto;
  $('colHint').innerHTML = !data.ethUsd
    ? ''
    : !c
      ? 'Enter how much ETH to lock.'
      : terminalState.colAuto
        ? `≈ <b>${money(c)}</b>. Sized so your loan uses half the limit; updates with the ETH price.`
        : `≈ <b>${money(c)}</b>.${sug && Math.abs(sug - col) > 1e-6 ? ` <button class="link" data-action="suggest">Use suggested ${sug} ETH</button>` : ''}`;

  $('statRate').textContent = list.length ? pct(list[0].apy) : '—';
  $('statMarkets').textContent = data.rates.length || '—';
  $('statNets').textContent = new Set(data.rates.map((r) => r.chainId)).size || '—';

  if (best) {
    const k = risk(best),
      fin = isFinite(k.used) && amt > 0,
      blocked = k.level === 'over' || !(amt > 0),
      p = esc(best.protocol);
    const liq = data.ethUsd * k.used,
      fall = 1 - k.used;
    $('best').innerHTML = `
      <div class="q-top"><span>${terminalState.borrowKey ? 'Selected market' : 'Cheapest for ' + esc(amt.toLocaleString()) + ' ' + esc(sym)}</span><span>${terminalState.borrowKey ? esc(best.market) : 'best of ' + list.length}</span></div>
      <div class="q-main"><div class="q-apy num fire">${pct(best.apy)}</div>
        <div class="q-who"><b>${p}</b><span>on ${esc(best.chain)} · per year, variable</span></div></div>
      ${merklRate(best)}
      <dl class="facts">
        <div><dt>Interest per year</dt><dd class="num">${money(amt * best.apy)}</dd></div>
        <div><dt>Max you could borrow</dt><dd class="num">${c ? money(c * best.ltv) : '—'}</dd></div>
        <div><dt>Liquidated if ETH hits</dt><dd class="num lv-${k.level}">${fin && fall > 0 ? '≈ ' + money(liq) : fin ? 'now' : '—'}</dd></div>
        <div><dt>Available to lend</dt><dd class="num">${fmtUsd(best.liquidityUsd)}</dd></div>
      </dl>
      <div class="risk"><div class="risk-row"><span>Loan uses <b class="num">${fin ? Math.round(k.used * 100) + '%' : '—'}</b> of the limit</span><b class="lv-${k.level}">${k.label}</b></div>
        <div class="gauge" aria-hidden="true">${gauge(fin ? k.used : NaN, 28, true)}</div>
        <div class="gauge-scale" aria-hidden="true"><span>Safe</span><span>80%</span><span>Limit</span></div></div>
      ${
        k.level === 'risky'
          ? `<p class="note warn">Close to the limit: a ${Math.round(fall * 100)}% drop in ETH would trigger liquidation.</p>`
          : k.level === 'over' && amt > 0
            ? `<p class="note over">More than ${p} allows for ${esc(col.toLocaleString())} ETH. Borrow less or lock more ETH.</p>`
            : fin
              ? `<p class="note">ETH can fall ${Math.round(fall * 100)}% from ${money(data.ethUsd)} before liquidation.</p>`
              : ''
      }
      <button class="cta ${k.level === 'risky' ? 'warn' : ''}" data-i="0" ${blocked ? 'disabled' : ''}>${terminalState.busy ? 'Waiting for your wallet…' : k.level === 'over' ? 'Borrow less or lock more ETH' : !(amt > 0) ? 'Enter an amount' : `Borrow ${esc(amt.toLocaleString())} ${esc(best.asset.symbol)} on ${p}`}</button>
      <p class="fine">You'll confirm 1–4 steps in your wallet. Network fees extra.</p>`;
  } else {
    $('best').innerHTML = terminalState.borrowKey
      ? '<p class="empty">Selected market unavailable for this amount. Change the amount or network, or choose another market.</p>'
      : data.rates.length
        ? `<p class="empty">No market can lend ${esc(amt.toLocaleString())} ${esc(sym)}${$('chain').value ? ' on this network' : ''}. Try a smaller amount${$('chain').value ? ' or all networks' : ''}.</p>`
        : `<p class="empty">Checking every market for the cheapest rate…</p>`;
  }

  $('ratesCount').textContent = list.length ? `· ${list.length}` : '';
  borrowStore.set({
    list,
    amount: amt,
    busy: terminalState.busy,
    merklRate,
    risks: list.map(risk),
    execute: borrow,
    selected: best,
  });
  const borrowButton = $('best').querySelector('button[data-i]');
  if (borrowButton) {
    if (terminalState.busy) borrowButton.disabled = true;
    borrowButton.onclick = () => borrow(best);
  }
  renderChainPicker();
  const errs = Object.keys(data.errors || {})
    .map((k) => `${k} unavailable`)
    .join(', ');
  if (document.body.dataset.view === 'lev') renderLev();
  $('status').innerHTML =
    `Updated ${data.updatedAt ? new Date(data.updatedAt).toLocaleTimeString() : '—'} · refreshes every minute` +
    (errs ? ` · <span class="lv-risky">${esc(errs)}</span>` : '');
}

// USDC/USDT toggle drives the hidden #asset select
document.querySelectorAll('#borrow .seg button').forEach(
  (b) =>
    (b.onclick = () => {
      terminalState.borrowKey = null;
      $('asset').value = b.dataset.v;
      document.querySelectorAll('#borrow .seg button').forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-checked', x === b);
      });
      render();
    }),
);

// Network picker: drives the hidden #chain select; lists each network's cheapest rate for this amount, cheapest first
function renderChainPicker() {
  const sel = $('chain'),
    want = $('asset').value,
    amt = +$('amount').value || 0;
  const cheapest = (id) => {
    const rs = data.rates.filter(
      (r) =>
        (want === 'USDT' ? isUsdt(r.asset.symbol) : r.asset.symbol === want) &&
        (!id || String(r.chainId) === id) &&
        (r.liquidityUsd == null || r.liquidityUsd >= amt),
    );
    return rs.length ? Math.min(...rs.map((r) => r.apy)) : null;
  };
  const opts = [...sel.options].map((o) => ({ v: o.value, t: o.text, rate: cheapest(o.value) }));
  const all = opts.shift(),
    rest = opts.sort((a, b) => (a.rate ?? 9) - (b.rate ?? 9));
  const cur = [all, ...rest].find((o) => o.v === sel.value) || all;
  setPicker(
    $('chainDD'),
    [all, ...rest].map((o) => ({
      value: o.v,
      label: o.t,
      network: +o.v,
      rate: o.rate != null ? (o.v ? 'from ' : 'cheapest ') + pct(o.rate) : 'No market',
    })),
    cur.v,
  );
}
$('chainDD').onchange = () => {
  terminalState.borrowKey = null;
  $('chain').value = $('chainDD').value;
  render();
};

let ratesTimer,
  loadingRates = false;
async function load() {
  if (loadingRates) return;
  loadingRates = true;
  clearTimeout(ratesTimer);
  try {
    const next = await apiJson('/api/rates');
    ratesUnavailable = false;
    if (!Array.isArray(next.rates)) throw new Error(next.error?.message || 'Invalid rates response');
    const ptArrived = !data.pt?.length && next.pt?.length;
    if (terminalState.account && !data.rates.length && next.rates.length) features.homeDirty?.();
    data = next;
    if (FORK) {
      data.rates = data.rates.filter((r) => r.chainId === 1);
      data.lend = (data.lend || []).filter((r) => r.chainId === 1);
      data.pt = (data.pt || []).filter((r) => r.chainId === 1);
      data.fixed = (data.fixed || []).filter((r) => r.chainId === 1);
    } // the fork only copies Ethereum
    const sel = $('chain'),
      cur = sel.value;
    const chains = [...new Map(data.rates.map((r) => [r.chainId, r.chain])).entries()].sort((a, b) =>
      a[1].localeCompare(b[1]),
    );
    sel.innerHTML =
      '<option value="">All networks</option>' +
      chains.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('');
    sel.value = cur;
    if (ptArrived && terminalState.account) {
      features.homeDirty?.();
      features.loadPT?.();
    }
    if (['borrow', 'lev', 'pt', 'lend', 'fixed', 'home'].includes(document.body.dataset.view))
      renderActive(document.body.dataset.view);
    if (!performance.getEntriesByName('vess.first-data').length)
      requestAnimationFrame(() => measure('vess.first-data', 0));
    sourceStatus();
  } catch (e) {
    ratesUnavailable = true;
    sourceStatus();
    $('status').innerHTML = `<span class="lv-over">Can't reach the rates server: ${esc(e.message)}</span>`;
  } finally {
    loadingRates = false;
    const delay = data.pending?.length ? 3000 : 60_000;
    ratesTimer = setTimeout(() => document.visibilityState === 'visible' && load(), delay);
  }
}

// ---------- wallet ----------
const MAX = ethers.MaxUint256,
  INT_MIN = -(2n ** 255n); // "repay/withdraw everything" sentinels (Aave/Spark, Fluid)
const ERC20 = [
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function deposit() payable',
  'function withdraw(uint256)',
];
const POOL = [
  'function supply(address,uint256,address,uint16)',
  'function borrow(address,uint256,uint256,uint16,address)',
  'function repay(address,uint256,uint256,address) returns (uint256)',
  'function withdraw(address,uint256,address) returns (uint256)',
  'function getUserAccountData(address) view returns (uint256 totalCollateralBase,uint256 totalDebtBase,uint256,uint256,uint256,uint256 healthFactor)',
  'function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address aToken,address,address variableDebtToken,address,uint128,uint128,uint128))',
];
const MP = '(address loanToken,address collateralToken,address oracle,address irm,uint256 lltv)';
const MORPHO = [
  `function supplyCollateral(${MP},uint256,address,bytes)`,
  `function borrow(${MP},uint256,uint256,address,address) returns (uint256,uint256)`,
  `function repay(${MP},uint256,uint256,address,bytes) returns (uint256,uint256)`,
  `function withdrawCollateral(${MP},uint256,address,address)`,
  'function position(bytes32,address) view returns (uint256 supplyShares,uint128 borrowShares,uint128 collateral)',
  'function market(bytes32) view returns (uint128,uint128,uint128 totalBorrowAssets,uint128 totalBorrowShares,uint128,uint128)',
];
const FLUID_VAULT = ['function operate(uint256,int256,int256,address) payable returns (uint256,int256,int256)'];
// only the leading UserPosition struct is decoded; the trailing vault data is ignored
const FLUID_RESOLVER = [
  'function positionsNftIdOfUser(address) view returns (uint256[])',
  'function vaultByNftId(uint256) view returns (address)',
  'function positionByNftId(uint256) view returns ((uint256 nftId,address owner,bool isLiquidated,bool isSupplyPosition,int256 tick,uint256 tickId,uint256 beforeSupply,uint256 beforeBorrow,uint256 beforeDustBorrow,uint256 supply,uint256 borrow,uint256 dustBorrow))',
];
const fluidResolver = (chainId) =>
  chainId === 1 ? '0x6943Ed9E53e3713Bf24a92016984254311772F1A' : '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC';
const morphoId = (mp) =>
  ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ['address', 'address', 'address', 'address', 'uint256'],
      [mp.loanToken, mp.collateralToken, mp.oracle, mp.irm, mp.lltv],
    ),
  );
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const CHAINS = {
  1: 'Ethereum',
  10: 'Optimism',
  56: 'BSC',
  137: 'Polygon',
  143: 'Monad',
  196: 'X Layer',
  999: 'HyperEVM',
  5000: 'Mantle',
  5042: 'Arc',
  8453: 'Base',
  9745: 'Plasma',
  42161: 'Arbitrum',
  42220: 'Celo',
  43114: 'Avalanche',
  57073: 'Ink',
  59144: 'Linea',
};
const chainLabel = (id) => CHAINS[id] || 'chain ' + id;

$('refreshPos').onclick = loadPositions;

// ?fork: local anvil fork of Ethereum on chain 31337, added to the wallet as its own network
// (MetaMask won't keep a custom RPC on its built-in Ethereum network). Page treats 31337 as Ethereum.
const FORK = new URLSearchParams(location.search).has('fork') ? 31337 : 0;
async function switchChain(id, provider = walletProvider()) {
  if (FORK && id === 1) id = FORK;
  const hex = '0x' + id.toString(16);
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    if (id === FORK)
      return provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: hex,
            chainName: 'Anvil Fork',
            rpcUrls: ['http://127.0.0.1:8545'],
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          },
        ],
      }); // adds + switches
    throw new Error(`Switch your wallet to chain ${id} (add it to your wallet first if missing).`);
  }
}

// Gas = estimate +30% +60k. Estimates run at the previous block's timestamp, so they skip interest accrual
// (Morpho skips it when 0s elapsed; the mined tx then pays ~30k more for the IRM call). Seen OOG on Spark borrow
// and Morpho withdrawCollateral on a fork. Unused gas is refunded, so the extra only costs headroom.
const send = (label, c, fn, args, value = 0n) =>
  sendTx(label, c.runner, { to: c.target, data: c.interface.encodeFunctionData(fn, args), value });
// raw calldata (aggregator swaps) and contract calls share this path
async function sendTx(label, s, tx, plan) {
  if (!plan && terminalState.batch) return void terminalState.batch.calls.push({ label, s, tx });
  const revision = terminalState.walletRevision;
  let gasLimit;
  try {
    gasLimit = ((await s.estimateGas(tx)) * 13n) / 10n + 60_000n;
  } catch (e) {
    // wallets report "insufficient funds" during estimation as a bare "missing revert data"
    const bal = await s.provider.getBalance(await s.getAddress());
    if (bal <= tx.value)
      throw new Error(
        `${label}: not enough ETH. Wallet has ${(+ethers.formatEther(bal)).toFixed(4)} ETH, needs ${ethers.formatEther(tx.value)} + gas.`,
      );
    throw new Error(`${label} would fail: ${e.reason || userError(e)}`);
  }
  log(`${label}: confirm in wallet…`);
  if (plan) await checkWallet(plan);
  const t = await s.sendTransaction({ ...tx, gasLimit });
  log(`${label}: sent ${t.hash}`);
  await deadline(t.wait(), timing.status, 'Confirmation unknown. Check ' + t.hash + ' before retrying.');
  log(`${label}: confirmed ✓`, 'ok');
  recordTransaction(revision, label, t.hash);
  return t.hash;
}
// USDT (Ethereum) rejects changing a non-zero allowance, so reset to 0 first
async function approve(t, spender, amt, sym) {
  const cur = await t.allowance(await t.runner.getAddress(), spender);
  if (cur >= amt) return;
  if (cur > 0n) await send(`Reset ${sym} approval`, t, 'approve', [spender, 0n]);
  await send(`Approve ${sym}`, t, 'approve', [spender, amt]);
}

// Make sure `me` holds `amt` of the ERC20 collateral and has approved `spender` for `approveAmt`. Wraps ETH->WETH for the shortfall when possible.
async function ensureCollateral(s, r, amt, spender, approveAmt = amt) {
  const me = await s.getAddress(),
    t = new ethers.Contract(r.collateral.address, ERC20, s);
  const bal = await t.balanceOf(me);
  if (bal < amt) {
    if (!ETH_GAS.has(r.chainId))
      throw new Error(
        `Need ${ethers.formatEther(amt - bal)} more ${r.collateral.symbol} on ${r.chain} (gas token isn't ETH, can't wrap).`,
      );
    await send(`Wrap ${ethers.formatEther(amt - bal)} ETH`, t, 'deposit', [], amt - bal);
  }
  await approve(t, spender, approveAmt, r.collateral.symbol);
}
// Undo the wrap: WETH -> ETH, on chains where ETH is the gas token
async function unwrap(s, r, amt) {
  if (!ETH_GAS.has(r.chainId) || same(r.collateral.address, NATIVE) || amt === 0n) return;
  await send(
    `Unwrap ${ethers.formatEther(amt)} WETH to ETH`,
    new ethers.Contract(r.collateral.address, ERC20, s),
    'withdraw',
    [amt],
  );
}

// Read the destination before requesting a network switch. An RPC failure is not a zero balance.
async function collateralShortfall(r, required, owner) {
  const read = async (p) => {
    if (same(r.collateral.address, NATIVE)) return required - (await p.getBalance(owner));
    const token = new ethers.Contract(r.collateral.address, ERC20, p);
    const missing = required - (await token.balanceOf(owner));
    if (missing <= 0n || !ETH_GAS.has(r.chainId)) return missing;
    return missing - (await p.getBalance(owner));
  };
  const wallet = walletProvider();
  const current = Number(await wallet.request({ method: 'eth_chainId' }));
  if (current !== (FORK || r.chainId)) {
    try {
      return await deadline(withRpc(r.chainId, read), timing.account, 'Balance unavailable');
    } catch {
      await switchChain(r.chainId, wallet);
    }
  }
  const provider = new ethers.BrowserProvider(wallet);
  if (Number((await provider.getNetwork()).chainId) !== (FORK || r.chainId))
    throw Error('Check your wallet network and retry.');
  return read(provider);
}

// Only restore display inputs. Borrowing always requires a new click and fresh checks.
export function reviewBorrow(job) {
  const { key, amount, col } = job.borrow;
  const market = data.rates.find(
    (r) =>
      mkey(r) === key &&
      r.chainId === job.target?.chainId &&
      Funding.matches(r.collateral.address, job.target.address),
  );
  if (
    !market ||
    ![amount, col].every((v) => typeof v === 'string' && v.length <= 78 && /^\d*\.?\d+$/.test(v) && +v > 0)
  ) {
    log('The original loan is unavailable. Review current markets before borrowing.', 'bad');
    return false;
  }
  selectBorrowMarket(market, amount, col);
  location.hash = 'borrow';
  render();
  requestAnimationFrame(() => $('best').scrollIntoView({ block: 'nearest' }));
  return true;
}

export function selectBorrowMarket(market, amount, col) {
  const symbol = isUsdt(market.asset.symbol) ? 'USDT' : 'USDC';
  $('amount').value = amount;
  $('collateral').value = col;
  terminalState.colAuto = false;
  $('chain').value = String(market.chainId);
  $('asset').value = symbol;
  for (const b of document.querySelectorAll('#borrow .seg button')) {
    b.classList.toggle('on', b.dataset.v === symbol);
    b.setAttribute('aria-checked', String(b.dataset.v === symbol));
  }
  terminalState.borrowKey = mkey(market);
}

async function borrow(r) {
  if (terminalState.busy || terminalState.batch) return;
  if (!terminalState.account) {
    await connect();
    if (!terminalState.account || terminalState.busy || terminalState.batch) return;
  }
  const owner = terminalState.account,
    revision = terminalState.walletRevision;
  const amount = $('amount').value,
    col = $('collateral').value;
  if (!(+amount > 0) || !(+col > 0)) return log('Enter a borrow amount and ETH collateral.', 'bad');
  const l = yourLtv(r);
  if (l > r.ltv)
    return log(`LTV ${pct(l)} exceeds ${r.protocol}'s limit ${pct(r.ltv)}. Add collateral or borrow less.`, 'bad');
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    validateMarket(r);
    const colAmt = ethers.parseUnits(col, r.collateral.decimals),
      debt = ethers.parseUnits(amount, r.asset.decimals);
    const missing = await collateralShortfall(r, colAmt, owner);
    const checkRequest = () => {
      if (
        revision !== terminalState.walletRevision ||
        owner !== terminalState.account ||
        $('amount').value !== amount ||
        $('collateral').value !== col ||
        document.body.dataset.view !== 'borrow' ||
        !candidates().some(
          (x) => mkey(x) === mkey(r) && same(x.collateral.address, r.collateral.address) && x.ltv === r.ltv,
        )
      )
        throw Error('Wallet or loan changed. Review the loan again.');
    };
    checkRequest();
    if (missing > 0n) {
      if (FORK) throw Error('Insufficient collateral on the local fork.');
      const dest = Funding.wallet(r.protocol + ' collateral', r.chainId, r.collateral);
      dest.min = missing.toString();
      dest.borrow = { key: mkey(r), amount, col, symbol: r.asset.symbol };
      dest.countsEth = ETH_GAS.has(r.chainId);
      return openFunding(dest);
    }
    if (l > r.ltv * SAFE) {
      const threshold = r.lt || r.ltv,
        factor = threshold / l,
        drop = 1 - 1 / factor;
      const message =
        'LTV ' +
        pct(l) +
        ' · Health factor ' +
        factor.toFixed(2) +
        '\nEstimated liquidation at ' +
        money(data.ethUsd / factor) +
        ' per ETH, a ' +
        pct(drop) +
        ' drop. Interest and other positions can move this threshold.';
      if (!(await reviewAction('Review liquidation risk', message, 'Continue borrowing'))) return;
      checkRequest();
    }

    if (Number(await walletProvider().request({ method: 'eth_chainId' })) !== (FORK || r.chainId))
      await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress();
    checkRequest();
    log(
      `Borrowing ${amount} ${r.asset.symbol} on ${r.protocol} (${r.chain}) against ${col} ${r.collateral.symbol}`,
    );
    await openBatch(r.chainId, s);

    if (r.tx.kind === 'aave') {
      // Aave + Spark share the v3 Pool interface
      const pool = new ethers.Contract(r.tx.pool, POOL, s);
      await ensureCollateral(s, r, colAmt, r.tx.pool);
      await send('Supply collateral', pool, 'supply', [r.collateral.address, colAmt, me, 0]);
      await send(`Borrow ${r.asset.symbol}`, pool, 'borrow', [r.asset.address, debt, 2, 0, me]);
    } else if (r.tx.kind === 'morpho') {
      const m = new ethers.Contract(r.tx.morpho, MORPHO, s);
      await ensureCollateral(s, r, colAmt, r.tx.morpho);
      await send('Supply collateral', m, 'supplyCollateral', [r.tx.marketParams, colAmt, me, '0x']);
      await send(`Borrow ${r.asset.symbol}`, m, 'borrow', [r.tx.marketParams, debt, 0, me, me]);
    } else if (r.tx.kind === 'fluid') {
      // one tx: nftId 0 opens a new position
      const v = new ethers.Contract(r.tx.vault, FLUID_VAULT, s);
      const native = same(r.collateral.address, NATIVE);
      if (!native) await ensureCollateral(s, r, colAmt, r.tx.vault);
      await send('Deposit + borrow', v, 'operate', [0, colAmt, debt, me], native ? colAmt : 0n);
    }
    await flushBatch('Borrow');
    terminalState.busy = false;
    log(`Done. ${amount} ${r.asset.symbol} is in your wallet.`, 'ok');
    showTab('positions');
  } catch (e) {
    terminalState.batch = null;
    log(userError(e), 'bad');
  } finally {
    terminalState.busy = false;
    render();
    renderPositions();
  }
  await loadPositions();
}

// ---------- positions (wallet's current chain, markets this page lists) ----------
// ponytail: only scans the chain the wallet is on; scan every chain via public RPCs if users lose track of positions
// Loans (with their collateral) for `me` on one chain. p: any ethers provider for that chain, so the
// wallet's own network (My loans) and the public-RPC scan of every chain (Home) share this.
async function scanLoans(p, chainId, me) {
  const rows = data.rates.filter((r) => r.chainId === chainId),
    found = [];
  const bal = (addr) => new ethers.Contract(addr, ERC20, p).balanceOf(me);
  // Aave / Spark: one entry per (pool, borrowed asset); collateral is shared across the pool
  await Promise.all(
    [...new Set(rows.filter((r) => r.tx.kind === 'aave').map((r) => r.tx.pool))].map(async (addr) => {
      const pool = new ethers.Contract(addr, POOL, p),
        acct = await pool.getUserAccountData(me);
      if (acct.totalCollateralBase === 0n && acct.totalDebtBase === 0n) return;
      const pr = rows.filter((r) => r.tx.pool === addr);
      const receipt = (await pool.getReserveData(pr[0].collateral.address)).aToken,
        col = await bal(receipt);
      const owed = (
        await Promise.all(
          pr.map(async (r) => {
            const liability = (await pool.getReserveData(r.asset.address)).variableDebtToken;
            return { r, col, receipt, liability, debt: await bal(liability) };
          }),
        )
      ).filter((x) => x.debt > 0n);
      if (owed.length) found.push(...owed);
      else if (col > 0n) found.push({ r: pr[0], debt: 0n, col, receipt });
    }),
  );
  // Morpho: one position per market
  await Promise.all(
    rows
      .filter((r) => r.tx.kind === 'morpho')
      .map(async (r) => {
        const m = new ethers.Contract(r.tx.morpho, MORPHO, p),
          id = morphoId(r.tx.marketParams);
        const pos = await m.position(id, me);
        if (pos.borrowShares === 0n && pos.collateral === 0n) return;
        const mk = await m.market(id); // shares -> assets, rounded up, with Morpho's virtual shares
        const debt =
          (pos.borrowShares * (mk.totalBorrowAssets + 1n) + mk.totalBorrowShares + 10n ** 6n - 1n) /
          (mk.totalBorrowShares + 10n ** 6n);
        found.push({ r, debt, col: pos.collateral, shares: pos.borrowShares });
      }),
  );
  // Fluid: every position is an NFT
  if (rows.some((r) => r.tx.kind === 'fluid')) {
    const res = new ethers.Contract(fluidResolver(chainId), FLUID_RESOLVER, p);
    await Promise.all(
      (await res.positionsNftIdOfUser(me)).map(async (nft) => {
        const vault = await res.vaultByNftId(nft),
          r = rows.find((r) => r.tx.kind === 'fluid' && same(r.tx.vault, vault));
        if (!r) return; // a Fluid vault this page doesn't list
        const pos = await res.positionByNftId(nft);
        if (pos.supply > 0n || pos.borrow > 0n) found.push({ r, debt: pos.borrow, col: pos.supply, nft });
      }),
    );
  }
  return found;
}

async function loadPositions() {
  const revision = terminalState.walletRevision,
    owner = terminalState.account;
  if (!terminalState.account) {
    terminalState.positions = [];
    return renderPositions();
  }
  try {
    const p = new ethers.BrowserProvider(walletProvider()),
      chainId = ((n) => (n === FORK ? 1 : n))(Number((await p.getNetwork()).chainId));
    if (revision !== terminalState.walletRevision) return;
    terminalState.walletChainId = chainId;
    const chainName = chainLabel(chainId);
    $('posChain').textContent = `on ${chainName}`;
    $('walletChain').innerHTML = img(networkLogo(chainId), '', chainName) + esc(chainName);
    $('walletChain').hidden = false;
    const [loans] = await Promise.all([
      scanLoans(p, chainId, owner),
      loadDeposits(p, chainId),
      loadPT(p, chainId),
    ]);
    if (revision !== terminalState.walletRevision) return;
    terminalState.positions = loans;
    if (document.body.dataset.view !== 'home') features.homeDirty?.();
  } catch (e) {
    log('Could not load positions: ' + userError(e), 'bad');
  }
  renderPositions();
}

function renderPositions() {
  const fmt = (v, d, max) => (+ethers.formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });
  $('positions').innerHTML = !terminalState.account
    ? '<p class="empty">Connect your wallet to see the loans you opened and repay them. <button class="link" data-action="connect">Connect wallet</button></p>'
    : !terminalState.positions.length
      ? '<p class="empty">No open loans on this network. Opened one elsewhere? Switch network in your wallet.</p>'
      : terminalState.positions
          .map(
            (e, i) => `<div class="loan">
        <div><b>${esc(e.r.protocol)}</b><small>${esc(e.r.chain)} · ${esc(e.r.market)}${e.nft ? ' · #' + e.nft : ''}</small></div>
        <div><small>You owe</small><b class="num">${fmt(e.debt, e.r.asset.decimals, 4)} ${esc(e.r.asset.symbol)}</b></div>
        <div><small>Collateral</small><b class="num">${fmt(e.col, e.r.collateral.decimals, 5)} ${esc(e.r.collateral.symbol)}</b></div>
        <button class="btn btn-sm" data-p="${i}" ${terminalState.busy ? 'disabled' : ''}>${e.debt > 0n ? 'Repay & get ETH back' : 'Withdraw ETH'}</button></div>`,
          )
          .join('');
  document
    .querySelectorAll('button[data-p]')
    .forEach((b) => (b.onclick = () => closePosition(terminalState.positions[+b.dataset.p])));
  renderLev();
}

// Undo a borrow: repay the full debt (incl. interest), withdraw all collateral, unwrap WETH back to ETH.
async function closePosition(e) {
  const { r } = e;
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      debtTok = new ethers.Contract(r.asset.address, ERC20, s);
    if (e.debt > 0n) {
      const have = await debtTok.balanceOf(me);
      if (
        have === e.debt &&
        !(await reviewAction(
          'Check repayment balance',
          'Your balance exactly matches the current debt. Even one additional unit of accrued interest can cause repayment to fail. Leave a small buffer for interest.',
          'Continue anyway',
        ))
      ) {
        terminalState.busy = false;
        render();
        renderPositions();
        return;
      }
      if (have < e.debt)
        throw new Error(
          `You owe ${ethers.formatUnits(e.debt, r.asset.decimals)} ${r.asset.symbol} (incl. interest) but hold ${ethers.formatUnits(have, r.asset.decimals)}. Top up ${ethers.formatUnits(e.debt - have, r.asset.decimals)} ${r.asset.symbol} first.`,
        );
    }
    const allow = e.debt + e.debt / 1000n + 1n; // 0.1% headroom for interest accrued until the tx lands
    log(`Closing ${r.protocol} position on ${r.chain}`);
    validateMarket(r);
    await openBatch(r.chainId, s);

    if (r.tx.kind === 'aave') {
      const pool = new ethers.Contract(r.tx.pool, POOL, s);
      // Other debt in this pool (base = USD, 8 decimals; ours are $1 stables) means withdrawing would fail, so only repay.
      const thisDebt = (e.debt * 10n ** 8n) / 10n ** BigInt(r.asset.decimals),
        totalDebt = (await pool.getUserAccountData(me)).totalDebtBase;
      const otherDebt = totalDebt > thisDebt + thisDebt / 50n + 10n ** 6n;
      if (e.debt > 0n) {
        await approve(debtTok, r.tx.pool, allow, r.asset.symbol);
        await send(`Repay ${r.asset.symbol}`, pool, 'repay', [r.asset.address, MAX, 2, me]);
      }
      if (otherDebt)
        log('Collateral left in place: you still owe other assets in this pool. Close those first.', 'warn');
      else if (e.col > 0n) {
        await send(`Withdraw ${r.collateral.symbol}`, pool, 'withdraw', [r.collateral.address, MAX, me]);
        await unwrap(s, r, e.col);
      }
    } else if (r.tx.kind === 'morpho') {
      const m = new ethers.Contract(r.tx.morpho, MORPHO, s);
      if (e.shares > 0n) {
        await approve(debtTok, r.tx.morpho, allow, r.asset.symbol);
        await send(`Repay ${r.asset.symbol}`, m, 'repay', [r.tx.marketParams, 0n, e.shares, me, '0x']);
      }
      if (e.col > 0n) {
        await send(`Withdraw ${r.collateral.symbol}`, m, 'withdrawCollateral', [r.tx.marketParams, e.col, me, me]);
        await unwrap(s, r, e.col);
      }
    } else if (r.tx.kind === 'fluid') {
      if (e.debt > 0n) await approve(debtTok, r.tx.vault, allow, r.asset.symbol);
      await send('Repay + withdraw', new ethers.Contract(r.tx.vault, FLUID_VAULT, s), 'operate', [
        e.nft,
        e.col > 0n ? INT_MIN : 0n,
        e.debt > 0n ? INT_MIN : 0n,
        me,
      ]);
      await unwrap(s, r, e.col);
    }
    await flushBatch('Close');
    terminalState.busy = false;
    log('Position closed. Collateral is back in your wallet.', 'ok');
  } catch (err) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(err.shortMessage || err.reason || err.message, 'bad');
  }
  terminalState.busy = false;
  render();
  await loadPositions();
}

// ---------- leverage: lev.js plans the loops, KyberSwap's keyless API prices each swap ----------
// A fork freezes pool state while prop-AMMs reprice every block from off-chain feeds, so they revert there; fork mode sticks to classic AMMs.
const FORK_SOURCES = '&includedSources=uniswapv3,uniswap,uniswap-v4,curve';
const KYBER = {
  1: 'ethereum',
  10: 'optimism',
  56: 'bsc',
  137: 'polygon',
  143: 'monad',
  8453: 'base',
  9745: 'plasma',
  42161: 'arbitrum',
  59144: 'linea',
};
// Kyber allows 20 requests / 10 s per IP and a big plan needs 2 per swap. Over-limit replies carry no CORS headers,
// so the browser only sees "Failed to fetch": back off and retry, waiting out the 10 s window if needed.
async function kyberFetch(url, opts) {
  for (let i = 0; ; i++) {
    try {
      const r = await venueFetch(url, opts);
      if (r.status !== 429) return r.json();
    } catch {}
    if (i === 4) throw new Error('The swap service (KyberSwap) is busy. Wait ten seconds and try again.');
    if (i === 1) log('Swap service is rate-limiting, waiting a few seconds…');
    await new Promise((r) => setTimeout(r, [1000, 3000, 6000, 10000][i]));
  }
}
async function kyberQuote(chainId, tokenIn, tokenOut, amountIn, me) {
  const started = performance.now();
  const base = `https://aggregator-api.kyberswap.com/${KYBER[chainId]}/api/v1`,
    h = { 'x-client-id': 'vess' };
  // no RFQ sources: market-maker quotes expire in seconds, and a user may take longer than that to confirm
  const q = await kyberFetch(
    `${base}/routes?tokenIn=${tokenIn}&tokenOut=${tokenOut}&amountIn=${amountIn}&excludeRFQSources=true${FORK ? FORK_SOURCES : ''}`,
    { headers: h },
  );
  if (!q.data?.routeSummary) throw new Error(`No swap route: ${q.message || 'unknown error'}`);
  const b = await kyberFetch(`${base}/route/build`, {
    method: 'POST',
    headers: { ...h, 'content-type': 'application/json' },
    body: JSON.stringify({
      routeSummary: q.data.routeSummary,
      sender: me,
      recipient: me,
      slippageTolerance: LEV.SLIP_BPS,
    }),
  });
  if (!b.data?.data) throw new Error(`Swap couldn't be built: ${b.message || 'unknown error'}`);
  validateKyber(q.data.routeSummary, b.data, tokenIn, tokenOut, amountIn, me);
  measure('vess.leverage-quote', started);
  // 1 bp under Kyber's own floor, so what we supply/repay is always covered by what the swap guarantees
  return {
    router: b.data.routerAddress,
    data: b.data.data,
    amountIn: BigInt(amountIn),
    min: (BigInt(b.data.amountOut) * BigInt(1e4 - LEV.SLIP_BPS - 1)) / 10000n,
  };
}

// Fluid is left out: its positions are NFTs whose id isn't known before the batch runs.
const levOk = (r) =>
  (r.tx.kind === 'aave' || r.tx.kind === 'morpho') &&
  KYBER[r.chainId] &&
  (r.liquidityUsd == null || r.liquidityUsd >= 1000);
const mkey = (r) =>
  [r.chainId, r.tx.kind === 'morpho' ? morphoId(r.tx.marketParams) : (r.tx.pool ?? r.tx.vault), r.asset.address]
    .join(':')
    .toLowerCase();
const netAt = (r, L) => (r.colApy || 0) * L - r.apy * (L - 1);
const lx = (L) => (isFinite(L) ? L.toFixed(2) + '×' : '—');
const eth = (x) => (+x).toLocaleString(undefined, { maximumFractionDigits: x < 10 ? 4 : 2 });
let lev = { key: null, L: 2, tab: 'adjust', seq: 0 };

const levMarkets = () => data.rates.filter(levOk).sort((a, b) => netAt(b, lev.L) - netAt(a, lev.L));
const levMarket = () => {
  const ms = levMarkets();
  return (
    ms.find((r) => mkey(r) === lev.key) || ms.find((r) => r.liquidityUsd == null || r.liquidityUsd > 1e5) || ms[0]
  );
};
const levPos = (r) =>
  r && terminalState.positions.find((e) => mkey(e.r) === mkey(r) && (e.col > 0n || e.debt > 0n));
const posState = (r, e) => ({
  col: e ? +ethers.formatUnits(e.col, r.collateral.decimals) : 0,
  debt: e ? +ethers.formatUnits(e.debt, r.asset.decimals) : 0,
});
const statsOf = (r, s) => levStats({ ...s, P: data.ethUsd, lt: r.lt || r.ltv, colApy: r.colApy || 0, apy: r.apy });
const estSwap = (d, x) =>
  d === 'buy' ? (x / data.ethUsd) * (1 - LEV.SLIP_BPS / 1e4) : x * data.ethUsd * (1 - LEV.SLIP_BPS / 1e4);
const levelOf = (used) => (used > 1 ? 'over' : used > SAFE ? 'risky' : used > 0.6 ? 'ok' : 'safe');

async function renderLev() {
  if (document.body.dataset.view !== 'lev' || !data.ethUsd) return;
  const seq = ++lev.seq,
    r = levMarket(),
    ms = levMarkets();
  $('levStatMkts').textContent = ms.length || '—';
  $('levStatNet').textContent = ms.length ? pct(Math.max(...ms.map((m) => netAt(m, 2)))) : '—';
  $('levStatMax').textContent = ms.length ? lx(Math.max(...ms.map((m) => maxLeverage(m.ltv)))) : '—';
  if (!r) {
    $('levOv').innerHTML = '<p class="ov-empty empty" style="padding:24px">No leverage markets right now.</p>';
    return;
  }
  lev.key = mkey(r);
  const e = levPos(r),
    has = !!e,
    cur = posState(r, e),
    cs = statsOf(r, cur),
    maxL = maxLeverage(r.ltv);
  const mode = !has ? 'open' : lev.tab;

  // slider: open starts at 1.1×, adjust can go down to 1× (repays all debt, keeps the ETH)
  const sl = $('levL');
  sl.min = has ? 1 : 1.1;
  sl.max = Math.floor(maxL * 20) / 20;
  lev.L = Math.min(Math.max(lev.L, +sl.min), +sl.max);
  sl.value = lev.L;
  sl.style.setProperty('--p', ((lev.L - sl.min) / (sl.max - sl.min)) * 100 + '%');
  $('levLx').textContent = lx(lev.L);
  $('levChips').innerHTML = [...new Set([has ? 1 : 1.5, 2, 2.5, 3].filter((x) => x <= +sl.max).concat(+sl.max))]
    .map(
      (x) =>
        `<button type="button" data-l="${x}" class="${Math.abs(x - lev.L) < 1e-9 ? 'on' : ''}">${x === +sl.max ? 'Max' : x === 1 ? 'No debt' : x + '×'}</button>`,
    )
    .join('');

  // Estimate one collateral swap with an Aave adapter or use the loop planner.
  const dep = mode === 'open' ? +$('levDep').value || 0 : 0,
    s0 = { col: cur.col + dep, debt: cur.debt },
    target = mode === 'close' ? 0 : targetDebt(s0.col, s0.debt, data.ethUsd, lev.L),
    reducing = target < cur.debt,
    direct = reducing && repayAdapter(r),
    payout = reducing ? esc(r.collateral.symbol) : 'ETH';
  let plan = null,
    err = '';
  try {
    if (direct) {
      const withdraw = (cur.debt - target) / estSwap('sell', 1);
      plan = { col: cur.col - withdraw, debt: target, legs: [{ withdraw }] };
    } else if (mode === 'close')
      plan = has ? await planLegs({ ...s0, P: data.ethUsd, ltv: r.ltv, target: 0, close: true }, estSwap) : null;
    else if (s0.col > 0) plan = await planLegs({ ...s0, P: data.ethUsd, ltv: r.ltv, target }, estSwap);
  } catch (x) {
    err = x.message;
  }
  if (seq !== lev.seq) return; // a newer render started while this one awaited
  const nx = plan ? { col: mode === 'close' ? 0 : plan.col, debt: plan.debt } : s0,
    ns = statsOf(r, nx),
    changed = plan && plan.legs.length;
  const arrow = (a, b, f) =>
    !changed || !has || f(a) === f(b) ? f(b) : `${f(a)} <span class="to">→ ${f(b)}</span>`;

  // overview (DeFi Saver-style: limit gauge, supplied/borrowed bars, facts)
  const show = has || changed ? ns : cs,
    scale = Math.max(cs.value, ns.value) || 1,
    lv = levelOf(show.used);
  $('levOv').innerHTML = `
    <div class="panel-h"><h2>${has ? 'Your position' : 'Position preview'} <span class="muted">· ${esc(r.protocol)} · ${esc(r.chain)} · ${esc(r.asset.symbol)}</span></h2>${has ? `<span class="lev-badge">${lx(cs.lev)}</span>` : ''}</div>
    <div class="ov"><div class="ov-l">
      <div class="ov-ratio"><span>Liquidation limit used</span><b class="num lv-${lv}">${Math.round(show.used * 100)}%</b>${changed && has ? `<span class="to">was ${Math.round(cs.used * 100)}%</span>` : ''}</div>
      <div class="gauge" aria-hidden="true">${gauge(show.used, 28, true)}</div>
      <div class="gauge-scale" aria-hidden="true"><span>Safe</span><span>80%</span><span>Limit</span></div>
      <div class="ov-bar"><div class="hd"><span>Supplying</span><b class="num">${arrow(cs.value, ns.value, money)}</b></div>
        <div class="bar"><i style="width:${(ns.value / scale) * 100}%"></i>${has && changed ? `<u style="left:${(cs.value / scale) * 100}%"></u>` : ''}</div>
        <small>${eth(nx.col)} ${esc(r.collateral.symbol)} · earns ${pct(r.colApy || 0)}</small></div>
      <div class="ov-bar"><div class="hd"><span>Borrowing</span><b class="num">${arrow(cur.debt, nx.debt, money)}</b></div>
        <div class="bar debt"><i style="width:${(nx.debt / scale) * 100}%"></i>${has && changed ? `<u style="left:${(cur.debt / scale) * 100}%"></u>` : ''}</div>
        <small>${Math.round(nx.debt).toLocaleString()} ${esc(r.asset.symbol)} · costs ${pct(r.apy)}</small></div>
    </div>
    <dl class="ov-facts">
      <div><dt>Leverage</dt><dd>${arrow(cs.lev, ns.lev, (x) => (x === Infinity || (!nx.col && !cur.col) ? '—' : lx(x)))}</dd></div>
      <div><dt>Liquidated if ETH hits</dt><dd class="lv-${lv}">${arrow(cs.liqPrice, ns.liqPrice, (x) => (x ? money(x) : '—'))}</dd></div>
      <div><dt>ETH can fall</dt><dd>${arrow(cs.liqPrice, ns.liqPrice, (x) => (x ? Math.max(0, Math.round((1 - x / data.ethUsd) * 100)) + '%' : '—'))}</dd></div>
      <div><dt>ETH exposure</dt><dd>${arrow(cur.col, nx.col, (x) => eth(x) + ' ETH')}</dd></div>
      <div><dt>Your equity</dt><dd>${arrow(cs.equity, ns.equity, (x) => money(Math.max(0, x)))}</dd></div>
      <div><dt>Net APY</dt><dd class="${show.netApy >= 0 ? 'pos' : 'neg'}">${arrow(cs.netApy, ns.netApy, (x) => (x >= 0 ? '+' : '') + pct(x))}</dd></div>
      <div><dt>Left to borrow</dt><dd>${arrow(cs.value * r.ltv - cur.debt, ns.value * r.ltv - nx.debt, (x) => money(Math.max(0, x)))}</dd></div>
    </dl></div>
    ${
      terminalState.account && terminalState.walletChainId && terminalState.walletChainId !== r.chainId
        ? `<p class="ov-note">Your wallet is on another network, so a position on ${esc(r.chain)} wouldn't show here yet. <button class="link" data-action="switch" data-chain="${r.chainId}">Switch to ${esc(r.chain)}</button></p>`
        : !terminalState.account
          ? `<p class="ov-note">Connect your wallet to see and manage your position. <button class="link" data-action="connect">Connect wallet</button></p>`
          : ''
    }`;

  // ticket
  $('levTabs').hidden = !has;
  document.querySelectorAll('#levTabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === lev.tab));
  $('levTitle').textContent = has ? 'Manage' : 'Open position';
  $('levMkt').innerHTML =
    `<span><b>${esc(r.protocol)} · ${esc(r.chain)}</b><small>${esc(r.market)} · ETH → ${esc(r.asset.symbol)}</small></span><span class="num">borrow ${pct(r.apy)}<br>ETH earns ${pct(r.colApy || 0)}</span>`;
  $('levFund').hidden = mode !== 'open';
  $('levDepF').hidden = mode !== 'open';
  $('levLF').hidden = mode === 'close';
  $('levDepHint').textContent = dep
    ? `≈ ${money(dep * data.ethUsd)} at ${money(data.ethUsd)} per ETH`
    : 'How much ETH to put in.';
  const n = plan?.legs.length || 0,
    up = plan?.legs[0]?.borrow != null;
  $('levRoute').innerHTML = direct
    ? `<b>Swap ${payout}</b><i>→</i><b>Repay ${esc(r.asset.symbol)}</b>`
    : !n
      ? ''
      : up
        ? `<b>Borrow ${esc(r.asset.symbol)}</b><i>→</i><b>Swap</b><i>→</i><b>Supply ETH</b><span class="x">×${n}</span>`
        : `<b>Withdraw ETH</b><i>→</i><b>Swap</b><i>→</i><b>Repay ${esc(r.asset.symbol)}</b><span class="x">×${n}</span>`;
  const moved = plan ? Math.abs(nx.debt - cur.debt) : 0,
    ethMoved = plan ? plan.legs.reduce((a, l) => a + (l.supply || l.withdraw || 0), 0) : 0;
  $('levSum').innerHTML =
    mode === 'close'
      ? `
      <div><dt>Repay</dt><dd class="num">${money(cur.debt)}</dd></div><div><dt>Sell for it</dt><dd class="num">≈ ${eth(ethMoved)} ETH</dd></div>
      <div><dt>${payout} back to you</dt><dd class="num">≈ ${eth(plan ? plan.col : 0)}</dd></div><div><dt>Swaps</dt><dd class="num">${n}</dd></div>`
      : `<div><dt>${up || mode === 'open' ? 'You borrow' : 'You repay'}</dt><dd class="num">${money(moved)}</dd></div>
       <div><dt>${up || mode === 'open' ? 'ETH bought' : 'ETH sold'}</dt><dd class="num">${eth(ethMoved)}</dd></div>
       <div><dt>Liquidated if ETH hits</dt><dd class="num lv-${levelOf(ns.used)}">${ns.liqPrice ? money(ns.liqPrice) : '—'}</dd></div>
       <div><dt>Net APY</dt><dd class="num ${ns.netApy >= 0 ? 'pos' : 'neg'}">${(ns.netApy >= 0 ? '+' : '') + pct(ns.netApy)}</dd></div>`;
  const go = $('levGo'),
    noop = mode !== 'close' && !n && !(mode === 'open' && dep > 0);
  go.className = 'cta' + (levelOf(ns.used) === 'risky' && mode !== 'close' ? ' warn' : '');
  go.disabled = terminalState.busy || !!err || noop || (mode === 'open' && !(dep > 0));
  go.textContent = terminalState.busy
    ? 'Waiting for your wallet…'
    : err
      ? err
      : mode === 'close'
        ? `Close and get ≈ ${eth(plan?.col || 0)} ${reducing ? r.collateral.symbol : 'ETH'} back`
        : mode === 'open'
          ? dep > 0
            ? `Open ${lx(lev.L)} long on ${r.protocol}`
            : 'Enter how much ETH to deposit'
          : noop
            ? 'Move the slider to change leverage'
            : lev.L > cs.lev
              ? `Boost to ${lx(lev.L)}`
              : lev.L <= 1
                ? 'Repay all debt'
                : `Reduce to ${lx(lev.L)}`;
  $('levFine').textContent = reducing
    ? `${direct ? 'Aave uses one swap when a direct quote is available. ' : ''}Up to 3 transactions. Without a direct route or wallet batching, you’ll review a one-use contract and its permissions before signing.`
    : `${n ? n + ' swap' + (n > 1 ? 's' : '') + ' via KyberSwap, max 0.5% slippage each. ' : ''}Wallets with batching can confirm once. Others confirm each step.`;

  // markets table
  $('levCount').textContent = ms.length ? `· ${ms.length}` : '';
  $('levNetTh').textContent = `Net APY at ${lx(lev.L)}`;
  $('levDropTh').textContent = `ETH can fall at ${lx(lev.L)}`;
  $('levRows').innerHTML = ms
    .map((m, i) => {
      const L = Math.min(lev.L, maxLeverage(m.ltv)),
        net = netAt(m, L),
        drop = 1 - (L - 1) / L / (m.lt || m.ltv);
      return `<tr class="${mkey(m) === lev.key ? 'sel' : ''}">
      <td class="proto"><b>${esc(m.protocol)}</b><span><span class="show-sm">${esc(m.chain)} · </span><span class="hide-sm">${esc(m.market)} · </span>${esc(m.asset.symbol)}</span></td>
      <td class="hide-sm">${esc(m.chain)}</td><td class="r num hide-sm hide-md">${pct(m.colApy || 0)}</td><td class="r num">${pct(m.apy)}${merklRate(m)}</td>
      <td class="r num hide-sm hide-md">${lx(maxLeverage(m.ltv))}</td><td class="r num ${net >= 0 ? 'pos' : 'neg'}"><b>${(net >= 0 ? '+' : '') + pct(net)}</b></td>
      <td class="r num hide-sm hide-md">${Math.round(drop * 100)}%</td>
      <td class="r"><button class="btn btn-sm" data-m="${i}">${mkey(m) === lev.key ? 'Selected' : 'Select'}</button></td></tr>`;
    })
    .join('');
  document.querySelectorAll('button[data-m]').forEach(
    (b) =>
      (b.onclick = () => {
        lev.key = mkey(ms[+b.dataset.m]);
        lev.tab = 'adjust';
        renderLev();
        $('levGrid').scrollIntoView({ behavior: 'smooth' });
      }),
  );
  document.querySelectorAll('#levChips button').forEach(
    (b) =>
      (b.onclick = () => {
        lev.L = +b.dataset.l;
        renderLev();
      }),
  );
}
$('levL').oninput = (e) => {
  lev.L = +e.target.value;
  renderLev();
};
$('levDep').oninput = () => renderLev();
$('levChange').onclick = $('levMkt').onclick = () => $('levMarketsP').scrollIntoView({ behavior: 'smooth' });
document.querySelectorAll('#levTabs button').forEach(
  (b) =>
    (b.onclick = () => {
      lev.tab = b.dataset.t;
      renderLev();
    }),
);
$('levGo').onclick = () => {
  const r = levMarket();
  if (r) runLev(r, levPos(r) ? lev.tab : 'open');
};

// mode: 'open' (deposit + lever up) | 'adjust' (to lev.L, either way) | 'close' (withdraw remaining collateral)
async function runLev(r, mode) {
  if (!terminalState.account) return connect();
  const e = levPos(r),
    L = lev.L,
    P = data.ethUsd;
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    if (!e && mode !== 'open') throw new Error(`No ${r.protocol} position on ${r.chain} to change.`);
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      cd = r.collateral.decimals,
      dd = r.asset.decimals;
    const units = (x, d) => ethers.parseUnits(x.toFixed(d), d);
    if (
      r.tx.kind === 'aave' &&
      terminalState.positions.filter((p) => p.r.tx.pool === r.tx.pool && p.debt > 0n && mkey(p.r) !== mkey(r))
        .length
    )
      throw new Error(
        `You also owe another asset in this ${r.protocol} market. Repay it in My loans first; leverage maths assumes one debt.`,
      );
    const dep = mode === 'open' ? ethers.parseUnits($('levDep').value || '0', cd) : 0n,
      cur = posState(r, e);
    const s0 = { col: cur.col + +ethers.formatUnits(dep, cd), debt: cur.debt };
    const target = mode === 'close' ? 0 : targetDebt(s0.col, s0.debt, P, L);
    const reducing = target < cur.debt;
    let helper;
    if (reducing) {
      validateMarket(r);
      await openBatch(r.chainId, s);
      if (repayAdapter(r) && (await repayAave(r, s, me, units(target, dd), mode === 'close'))) {
        terminalState.busy = false;
        log(mode === 'close' ? 'Debt repaid and collateral withdrawn.' : 'Repayment confirmed.', 'ok');
        return;
      }
      if (!terminalState.batch.atomic) helper = await prepareRepayment(r, s, me, target === 0, mode === 'close');
    }
    log(`Pricing swaps for ${r.protocol} on ${r.chain}…`);
    const quotes = [];
    const swap = async (dir, x) => {
      log('Pricing leverage swap ' + (quotes.length + 1) + '…');
      const buy = dir === 'buy',
        q = await kyberQuote(
          r.chainId,
          buy ? r.asset.address : r.collateral.address,
          buy ? r.collateral.address : r.asset.address,
          units(x, buy ? dd : cd),
          helper?.address || me,
        );
      quotes.push(q);
      return +ethers.formatUnits(q.min, buy ? cd : dd);
    };
    const plan = await planLegs(
      {
        ...s0,
        P,
        ltv: r.ltv,
        target,
        close: mode === 'close',
      },
      swap,
    );
    const router = quotes[0]?.router;
    if (quotes.some((q) => !same(q.router, router)))
      throw new Error('Swap router changed between quotes. Try again.');
    if (helper) {
      await runRepayment(r, s, e, helper, quotes, mode === 'close');
      terminalState.busy = false;
      log('Repayment confirmed.', 'ok');
      return;
    }
    const pool = r.tx.kind === 'aave' ? new ethers.Contract(r.tx.pool, POOL, s) : null,
      m = pool ? null : new ethers.Contract(r.tx.morpho, MORPHO, s),
      mp = r.tx.marketParams;
    const spender = pool ? r.tx.pool : r.tx.morpho,
      sum = (f) => quotes.reduce((a, q) => a + f(q), 0n),
      up = plan.legs[0]?.borrow != null;
    const supply = (amt, label) =>
      pool
        ? send(label, pool, 'supply', [r.collateral.address, amt, me, 0])
        : send(label, m, 'supplyCollateral', [mp, amt, me, '0x']);
    const swapTx = (q, label) => sendTx(label, s, { to: q.router, data: q.data, value: 0n });
    const what = mode === 'open' ? `Open ${lx(L)}` : mode === 'close' ? 'Close' : `Leverage to ${lx(L)}`;
    log(`${what}: ${plan.legs.length} swap${plan.legs.length === 1 ? '' : 's'} priced.`);

    validateMarket(r);
    if (!reducing) await openBatch(r.chainId, s);
    if (dep > 0n || up) await ensureCollateral(s, r, dep, spender, dep + (up ? sum((q) => q.min) : 0n));
    if (dep > 0n) await supply(dep, `Supply ${ethers.formatUnits(dep, cd)} ETH`);
    if (up) {
      await approve(
        new ethers.Contract(r.asset.address, ERC20, s),
        router,
        sum((q) => q.amountIn),
        r.asset.symbol,
      );
      for (const q of quotes) {
        await (pool
          ? send(`Borrow ${r.asset.symbol}`, pool, 'borrow', [r.asset.address, q.amountIn, 2, 0, me])
          : send(`Borrow ${r.asset.symbol}`, m, 'borrow', [mp, q.amountIn, 0, me, me]));
        await swapTx(q, `Swap ${r.asset.symbol} → ETH`);
        await supply(q.min, 'Supply ETH');
      }
    } else if (plan.legs.length) {
      await approve(
        new ethers.Contract(r.collateral.address, ERC20, s),
        router,
        sum((q) => q.amountIn),
        r.collateral.symbol,
      );
      await approve(
        new ethers.Contract(r.asset.address, ERC20, s),
        spender,
        sum((q) => q.min),
        r.asset.symbol,
      );
      // Morpho repays by shares so the last leg can repay exactly what's left (asset repays would leave it unknown).
      // Shares for a partial repay use 99.9% of the swap's floor, which absorbs interest accrued before the batch lands.
      const mk = m && (await m.market(morphoId(mp)));
      let sharesLeft = e?.shares ?? 0n;
      const sharesFor = (a) =>
        (((a * 999n) / 1000n) * (mk.totalBorrowShares + 10n ** 6n)) / (mk.totalBorrowAssets + 1n);
      for (const [i, q] of quotes.entries()) {
        await (pool
          ? send('Withdraw ETH', pool, 'withdraw', [r.collateral.address, q.amountIn, me])
          : send('Withdraw ETH', m, 'withdrawCollateral', [mp, q.amountIn, me, me]));
        await swapTx(q, `Swap ETH → ${r.asset.symbol}`);
        const all = plan.legs[i].repay === 'all';
        const shares = m && (all ? sharesLeft : sharesFor(q.min));
        if (m) sharesLeft -= shares;
        await (pool
          ? send(all ? 'Repay all' : `Repay ${r.asset.symbol}`, pool, 'repay', [
              r.asset.address,
              all ? MAX : q.min,
              2,
              me,
            ])
          : send(all ? 'Repay all' : `Repay ${r.asset.symbol}`, m, 'repay', [mp, 0n, shares, me, '0x']));
      }
    }
    if (mode === 'close') {
      // the rest of the collateral comes home as ETH
      const left = e.col - sum((q) => q.amountIn);
      await (pool
        ? send('Withdraw the rest', pool, 'withdraw', [r.collateral.address, MAX, me])
        : send('Withdraw the rest', m, 'withdrawCollateral', [mp, left, me, me]));
      if (!reducing) await unwrap(s, r, left);
    }
    await flushBatch(what);
    terminalState.busy = false;
    log(`${what} done.`, 'ok');
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  } finally {
    render();
    await loadPositions();
  }
}

function activateView(v, changed) {
  sourceStatus();
  if (changed && v !== 'perps' && pp.timer) renderPerps();
  if (changed && v !== 'options' && op.timer) renderOptions();
  renderActive(v);
}
let ratesUnavailable = false;
function sourceStatus() {
  const view = document.body.dataset.view;
  const messages = [];
  if (['borrow', 'lend', 'pt', 'fixed', 'lev', 'home'].includes(view)) {
    if (ratesUnavailable) messages.push('Rates unavailable. Check current terms before signing.');
    if (data.stale) messages.push('Showing rates from ' + Math.ceil(data.ageMs / 60000) + ' min ago.');
    for (const key of Object.keys(data.errors || {})) {
      const section = key === 'Pendle PT' ? 'pt' : key === 'Tenor fixed' ? 'fixed' : 'core';
      if (view === 'home' || view === section || (['borrow', 'lend', 'lev'].includes(view) && section === 'core'))
        messages.push(key + ' unavailable. Previous data may still appear.');
    }
  }
  if (view === 'perps') {
    for (const key of Object.keys(pp.agg?.errors || {}))
      messages.push((VENUES[key]?.name || key) + ' unavailable. Previous quotes may still appear.');
  }
  statusStore.set(messages.join(' '));
}

function renderActive(view) {
  const draw = {
    home: renderHome,
    borrow: render,
    lend: renderLend,
    lev: renderLev,
    pt: renderPT,
    fixed: renderFixed,
    swap: renderSwap,
    options: renderOptions,
    perps: renderPerps,
  }[view];
  draw?.();
}

export {
  useSuggested,
  switchChain,
  loadPositions,
  log,
  render,
  renderPositions,
  load,
  activateView,
  data,
  pct,
  esc,
  gauge,
  money,
  levelOf,
  same,
  sendTx,
  POOL,
  FORK,
  ERC20,
  chainLabel,
  levMarket,
  scanLoans,
  fmtUsd,
  candidates,
  eth,
  levOk,
  lev,
  mkey,
  isUsdt,
  levMarkets,
  netAt,
  approve,
  send,
  MAX,
  MP,
  sourceStatus,
  morphoId,
  MORPHO,
  lx,
  renderActive,
  recordTransaction,
};
