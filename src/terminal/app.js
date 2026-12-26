import { acted, spoken } from './activity.js';
import { setPicker } from './picker.js';
import { fmtUsd, money, pct, heat } from './format.js';
import { borrowStore, loansStore } from './stores.js';
import { readFunds, totalHeld } from './funds.js';
import {
  assetOf,
  assetOptions,
  ETH_GAS,
  exampleOf,
  noDust,
  figure,
  floorTo,
  heldIn,
  isNativeToken,
  kindOf,
  priceOf,
  spendable,
  wrapsEth,
} from './assets.js';
import { ethers } from 'ethers';
import { terminalState } from './state.js';
import { features, $ } from './shared.js';
import { activityStore, statusStore } from './stores.js';
import { Funding } from './funding.js';
import { apiJson, withRpc, measure, userError, deadline, timing, reviewAction } from './runtime.js';
import { walletProvider, connect, signer } from './wallet.js';
import { checkWallet, openBatch, flushBatch } from './transactions.js';
import { isPinned, validateMarket } from './safety.js';
import { loadDeposits, renderLend } from './lend.js';
import { loadPT, ptS, renderPT } from './pt.js';
import {
  asLoan,
  COMET,
  isNativeAsset,
  lender,
  payable,
  pooled,
  SPOKE,
  targetOf,
  VTOKEN,
  VENUS,
  EVAULT,
  EVC,
  EVC_AT,
  CURVE,
  TROVES,
  trovesOf,
} from './lenders.js';
import { renderLev } from './leverage.js';
import { pp, renderPerps } from './perps.js';
import { op, renderOptions } from './options.js';
import { VENUES } from './venues.js';
import { batched } from './multicall.js';
import { dropFound, elsewhere, noteRead, renderHome, scanEverywhere, scanning } from './home.js';
import { after, most as topOf, readGas, roomy, STEPS } from './costs.js';
import { chosenTerm, fixedQuote, fixedRows, inTerm, openFixed, readFixed, termsOf } from './fixed.js';
import { bring, needOf, owned } from './need.js';
import { renderSwap, img, networkLogo } from './swap.js';

const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const SAFE = 0.8; // warn above 80% of the protocol limit (Morpho's limit is its liquidation LTV)
let data = { rates: [], loans: [] };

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
  // Only a plain message is a step still running. A result says how it ended, so it has no spinner and goes away,
  // also when the page is still finishing up behind it.
  const running = terminalState.busy && !cls;
  const text = running ? msg.replace(/: confirm in wallet…$/, ': confirm in your wallet') : msg;
  t.className = 'show ' + cls;
  t.innerHTML = (running ? '<span class="spin"></span>' : '') + `<span>${esc(text)}</span>`;
  if (!running) stepTimer = setTimeout(() => (t.className = cls), cls === 'bad' ? 9000 : 4000);
};
const MIN_LOAN_LIQUIDITY = 25_000;
// The pair on the Borrow screen: what you lock, and what you take out against it.
const borrowPair = () => {
  const open = data.loans.filter((r) => !r.full);
  const collaterals = assetOptions(
    open.filter((r) => !(r.liquidityUsd < MIN_LOAN_LIQUIDITY)),
    (r) => r.collateral,
    (a, b) => a < b,
  );
  const lock =
    terminalState.lockWant ||
    (collaterals[0]?.usd > 0 && collaterals[0].value) ||
    (collaterals.some((c) => c.value === 'ETH') ? 'ETH' : collaterals[0]?.value) ||
    'ETH';
  const rows = open.filter((r) => assetOf(r.collateral.symbol) === lock);
  const assets = assetOptions(
    rows.filter((r) => !(r.liquidityUsd < MIN_LOAN_LIQUIDITY)),
    (r) => r.asset,
    (a, b) => a < b,
  );
  const debt = assets.some((a) => a.value === terminalState.debtWant)
    ? terminalState.debtWant
    : assets.find((a) => a.value === 'USDC')?.value || assets[0]?.value || 'USDC';
  // The same pair with the rate locked until a date.
  const dated = fixedRows('borrow', debt, lock),
    terms = termsOf(dated, (list) => list.reduce((a, b) => (b.apy < a.apy ? b : a)));
  if (!terms.some((t) => t.key === terminalState.borrowTerm)) terminalState.borrowTerm = null;
  return { collaterals, assets, lock, debt, rows, dated, terms };
};
const num = (id) => +$(id).value || 0;
// Worth of the collateral, and the loan as a share of it.
const colUsd = (r) => num('collateral') * priceOf(r.collateral);
const yourLtv = (r) => {
  const c = colUsd(r);
  return c ? (num('amount') * priceOf(r.asset)) / c : Infinity;
};
const debtFor = (r) => {
  const worth = (colUsd(r) * targetLtv(r)) / (priceOf(r.asset) || 1);
  if (priceOf(r.asset) > 100) return floorTo(worth, 4);
  return worth >= 1000 ? Math.floor(worth) : Math.floor(worth * 100) / 100;
};
// Lenders for the pair that can pay out this much, cheapest first. Tiny markets quote rates nobody can use.
function candidates(term = terminalState.borrowTerm) {
  const pair = borrowPair(),
    { debt } = pair,
    rows = term ? pair.dated.filter(inTerm(term)).sort((a, b) => a.apy - b.apy) : pair.rows,
    chain = $('chain').value;
  return rows.filter((r) => {
    if (assetOf(r.asset.symbol) !== debt || (chain && String(r.chainId) !== chain)) return false;
    const amount = terminalState.debtAuto ? debtFor(r) : num('amount');
    return r.liquidityUsd == null || r.liquidityUsd >= Math.max(amount * priceOf(r.asset), MIN_LOAN_LIQUIDITY);
  });
}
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

// What a loan costs in a year, or until its date: the interest, and getting in and out.
const loanUsd = (r) => (terminalState.debtAuto ? debtFor(r) : num('amount')) * priceOf(r.asset);
const loanCost = (r, col) => {
  const usd = loanUsd(r);
  return -after({
    chainId: r.chainId,
    token: r.collateral,
    amount: col,
    usd,
    gain: -usd * r.apy * (r.years ?? 1),
    units: STEPS.loan,
  }).keeps;
};
// The cheapest for this amount, among lenders where the loan is a small part of what is left.
function cheapest(list, col) {
  const wide = list.filter((r) => roomy(r.liquidityUsd, loanUsd(r), MIN_LOAN_LIQUIDITY));
  return topOf(wide.length ? wide : list, (r) => -loanCost(r, col));
}
const nearby = (list, held, col) => {
  const here = list.filter((r) => held[r.chainId] >= col);
  return here.length ? here : list;
};

// Until the slider or the amount is touched, the loan uses about half of what the market allows.
const TARGET = 0.5;
const targetLtv = (r) => Math.min(terminalState.ltv ?? r.ltv * TARGET, r.ltv - 0.01);

function render() {
  if (document.body.dataset.view === 'borrow') {
    readFunds(render);
    readGas(render);
    readFixed();
    scanEverywhere();
  }
  const pair = borrowPair(),
    both = [...pair.rows, ...pair.dated],
    held = heldIn(both, (r) => r.collateral),
    most = held && Object.keys(held).sort((a, b) => held[b] - held[a])[0],
    total = Math.max(totalHeld(held), held ? owned(pair.lock) : 0),
    max = floorTo(most ? spendable(both, (r) => r.collateral, most) : total * 0.97);
  // Start from what the wallet holds. An edited amount stays.
  if (!terminalState.lockTouched && data.loans.length)
    $('collateral').value = noDust(max, pair.lock) || exampleOf(pair.lock);
  const list = candidates(),
    col = num('collateral'),
    // A lender whose smallest loan is larger than this one is not suggested.
    works = (r) =>
      (terminalState.debtAuto || yourLtv(r) <= r.ltv) &&
      !(r.min > (terminalState.debtAuto ? debtFor(r) : num('amount'))),
    top = cheapest(list.filter(works), col) || list[0],
    near =
      held && col > 0
        ? cheapest(
            list.filter((r) => works(r) && held[r.chainId] >= col),
            col,
          )
        : null,
    picked = terminalState.borrowKey ? list.find((r) => mkey(r) === terminalState.borrowKey) : null,
    best = terminalState.borrowKey ? picked : near || top;
  // What the same loan costs without a date, for comparing the two.
  const free = terminalState.borrowTerm ? candidates(null) : list,
    any = terminalState.borrowTerm ? cheapest(held && col > 0 ? nearby(free, held, col) : free, col) : best;
  if (terminalState.debtAuto && best) $('amount').value = debtFor(best);
  const amt = num('amount'),
    usd = best ? amt * priceOf(best.asset) : amt,
    c = best ? colUsd(best) : 0,
    k = best ? risk(best) : null,
    fits = k && isFinite(k.used) && amt > 0;
  const better = !terminalState.borrowKey && near && top !== near ? loanCost(near, col) - loanCost(top, col) : 0;
  borrowStore.set({
    list,
    pending: !data.loans.length,
    selected: best,
    top,
    picked: !!terminalState.borrowKey,
    better: better > 5 ? better : 0,
    amount: amt,
    amountUsd: usd,
    symbol: pair.debt,
    lock: pair.lock,
    collaterals: pair.collaterals,
    assets: pair.assets,
    collateral: col,
    collateralUsd: c,
    price: best ? priceOf(best.collateral) : 0,
    ltv: best && isFinite(yourLtv(best)) ? yourLtv(best) : 0,
    risk: k,
    liquidation: fits && k.used < 1 ? usd / (col * (best.lt || best.ltv)) : null,
    against: best && !dollarRisk(best) ? pair.debt : '',
    held,
    total,
    max,
    need: best && col > 0 ? needOf({ chainId: best.chainId, token: best.collateral, amount: col }) : null,
    network: !!$('chain').value,
    busy: terminalState.busy,
    terms: chosenTerm(pair.terms, terminalState.borrowTerm, best),
    term: terminalState.borrowTerm,
    any: any?.apy,
    quote: best?.fixed && amt > 0 ? fixedQuote(best, 'borrow', amt, render) : null,
  });
  renderChainPicker();
  if (document.body.dataset.view === 'lev') renderLev();
}
export const borrowActions = {
  asset(symbol) {
    terminalState.borrowKey = null;
    terminalState.debtWant = symbol;
    render();
  },
  lock(symbol) {
    Object.assign(terminalState, { borrowKey: null, lockWant: symbol, lockTouched: false, debtAuto: true });
    render();
  },
  ltv(value) {
    terminalState.ltv = value;
    terminalState.debtAuto = true;
    render();
  },
  term(key) {
    Object.assign(terminalState, { borrowKey: null, borrowTerm: key });
    render();
  },
  select(market) {
    if (terminalState.busy) return;
    terminalState.borrowKey = market ? mkey(market) : null;
    render();
  },
  borrow: () => borrow(borrowStore.get().selected),
  // The loan on screen comes back for review once the money has arrived.
  fund() {
    const { need, selected: r } = borrowStore.get();
    if (need)
      bring(
        need,
        returnTo(r, ethers.parseUnits(need.missing.toFixed(r.collateral.decimals), r.collateral.decimals)),
      );
  },
  close: (e) => closePosition(e),
  after: loanAfter,
  keyOf: (r) => mkey(r),
  manage: (e, action, text) => manageLoan(e, action, text),
  refresh: () => loadPositions(),
};

// Network picker: drives the hidden #chain select; lists each network's cheapest rate for this amount, cheapest first
function renderChainPicker() {
  const sel = $('chain'),
    pair = borrowPair(),
    { debt } = pair,
    rows = terminalState.borrowTerm ? pair.dated.filter(inTerm(terminalState.borrowTerm)) : pair.rows,
    usd = num('amount');
  const cheapest = (id) => {
    const rs = rows.filter(
      (r) =>
        assetOf(r.asset.symbol) === debt &&
        (!id || String(r.chainId) === id) &&
        (r.liquidityUsd == null || r.liquidityUsd >= Math.max(usd, MIN_LOAN_LIQUIDITY)),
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
      rate: o.rate != null ? (o.v ? 'from ' : 'cheapest ') + pct(o.rate) : data.loans.length ? 'No market' : '',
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
    if (!Array.isArray(next.rates)) throw new Error(next.error?.message || 'Invalid rates response');
    ratesUnavailable = false;
    ratesAt = Date.now();
    const ptArrived = (!data.pt?.length && next.pt?.length) || (!data.pts?.length && next.pts?.length);
    if (terminalState.account && !data.rates.length && next.rates.length) features.homeDirty?.();
    // Only markets whose contracts this build knows can be used, so only those are listed.
    next.loans = (next.loans || next.rates).filter(isPinned);
    next.lend = (next.lend || []).filter(isPinned);
    // Sources name networks differently.
    for (const r of [
      ...next.rates,
      ...next.loans,
      ...next.lend,
      ...(next.pt || []),
      ...(next.pts || []),
      ...(next.fixed || []),
    ])
      r.chain = CHAINS[r.chainId] || r.chain;
    data = next;
    if (FORK) {
      data.rates = data.rates.filter((r) => r.chainId === 1);
      data.loans = data.loans.filter((r) => r.chainId === 1);
      data.lend = data.lend.filter((r) => r.chainId === 1);
      data.pt = (data.pt || []).filter((r) => r.chainId === 1);
      data.pts = (data.pts || []).filter((r) => r.chainId === 1);
      data.fixed = (data.fixed || []).filter((r) => r.chainId === 1);
    } // the fork only copies Ethereum
    const sel = $('chain'),
      cur = sel.value;
    const chains = [...new Map(data.loans.map((r) => [r.chainId, r.chain])).entries()].sort((a, b) =>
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
  } finally {
    loadingRates = false;
    // A server that restarts is back within seconds.
    const delay = ratesUnavailable ? 5000 : data.pending?.length ? 3000 : 60_000;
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
    throw new Error(`Switch your wallet to ${chainLabel(id)} first.`);
  }
}

// Gas = estimate +30% +60k. Estimates run at the previous block's timestamp, so they skip interest accrual
// (Morpho skips it when 0s elapsed; the mined tx then pays ~30k more for the IRM call). Seen OOG on Spark borrow
// and Morpho withdrawCollateral on a fork. Unused gas is refunded, so the extra only costs headroom.
const send = (label, c, fn, args, value = 0n) =>
  sendTx(label, c.runner, { to: c.target, data: c.interface.encodeFunctionData(fn, args), value });
// raw calldata (aggregator swaps) and contract calls share this path
const ETHER = { symbol: 'ETH', decimals: 18 };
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
        tx.value > bal
          ? `You have ${figure(bal, ETHER)}. This needs ${figure(tx.value, ETHER, true)} and a little more for the network fee.`
          : 'Keep a little ETH for the network fee.',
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
    if (!wrapsEth(r.chainId, r.collateral))
      throw new Error(`You need ${figure(amt - bal, r.collateral, true)} more on ${r.chain}.`);
    await send(`Wrap ${ethers.formatEther(amt - bal)} ETH`, t, 'deposit', [], amt - bal);
  }
  await approve(t, spender, approveAmt, r.collateral.symbol);
}
// Undo the wrap: WETH -> ETH, on chains where ETH is the gas token
async function unwrap(s, r, amt) {
  if (!wrapsEth(r.chainId, r.collateral) || amt === 0n) return;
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
    if (missing <= 0n || !wrapsEth(r.chainId, r.collateral)) return missing;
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
    throw Error('Check your wallet and try again.');
  return read(provider);
}

// Only restore display inputs. Borrowing always requires a new click and fresh checks.
export function reviewBorrow(job) {
  const { key, amount, col } = job.borrow;
  const market = data.loans.find(
    (r) =>
      mkey(r) === key &&
      r.chainId === job.target?.chainId &&
      (Funding.matches(r.collateral.address, job.target.address) ||
        (wrapsEth(r.chainId, r.collateral) && isNativeToken(job.target))),
  );
  if (
    !market ||
    ![amount, col].every((v) => typeof v === 'string' && v.length <= 78 && /^\d*\.?\d+$/.test(v) && +v > 0)
  ) {
    log('The loan you picked is gone. Choose another one.', 'bad');
    return false;
  }
  selectBorrowMarket(market, amount, col);
  location.hash = 'borrow';
  render();
  return true;
}

export function selectBorrowMarket(market, amount, col) {
  $('amount').value = amount;
  $('collateral').value = col;
  $('chain').value = String(market.chainId);
  Object.assign(terminalState, {
    lockTouched: true,
    debtAuto: false,
    lockWant: assetOf(market.collateral.symbol),
    debtWant: assetOf(market.asset.symbol),
    borrowKey: mkey(market),
  });
}

const returnTo = (r, missing) => ({
  min: String(missing),
  ...(!r.fixed && {
    borrow: { key: mkey(r), amount: $('amount').value, col: $('collateral').value, symbol: r.asset.symbol },
  }),
});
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
  if (!(+amount > 0) || !(+col > 0)) return log('Enter what you lock and what you borrow.', 'bad');
  const l = yourLtv(r);
  if (l > r.ltv)
    return log(`${r.protocol} lends up to ${pct(r.ltv)} of what you lock. Lock more or borrow less.`, 'bad');
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    if (!r.fixed) validateMarket(r);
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
        throw Error('Something changed. Check the loan again.');
    };
    checkRequest();
    if (missing > 0n) {
      if (FORK) throw Error('Insufficient collateral on the local fork.');
      // The wallet's own answer, which can be fresher than what the page shows.
      const need = {
        chainId: r.chainId,
        chain: r.chain,
        token: r.collateral,
        name: assetOf(r.collateral.symbol),
        worth: +ethers.formatUnits(missing, r.collateral.decimals) * priceOf(r.collateral),
        from: borrowStore.get().need?.from,
      };
      return bring(need, returnTo(r, missing));
    }
    if (l > r.ltv * SAFE) {
      const factor = (r.lt || r.ltv) / l,
        message =
          assetOf(r.collateral.symbol) +
          ' only has to fall ' +
          pct(1 - 1 / factor) +
          ', to ' +
          money(priceOf(r.collateral) / factor) +
          ', and ' +
          r.protocol +
          ' starts to sell what you locked to pay back the loan.';
      if (!(await reviewAction('This loan is close to its limit', message, 'Borrow anyway'))) return;
      checkRequest();
    }

    if (r.fixed) {
      terminalState.busy = false;
      return void (await openFixed(r, 'borrow', amount, col));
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
    const to = lender(r, s, me);
    if (!isNativeAsset(r.collateral)) await ensureCollateral(s, r, colAmt, to.to);
    if (to.open) await to.open(colAmt, debt);
    else {
      await to.prepare();
      await to.supply(colAmt);
      await to.enable();
      await to.borrow(debt);
    }
    // ETH is lent as WETH. It arrives as ETH.
    await unwrap(s, asLoan(r), debt);
    await flushBatch('Borrow');
    if (to.settled && !(await to.settled()))
      throw Error(
        r.protocol + ' did not give the loan. Your ' + assetOf(r.collateral.symbol) + ' is deposited there.',
      );
    terminalState.busy = false;
    acted(r.protocol, `Borrowed ${spoken(amount)} ${assetOf(r.asset.symbol)}`, r);
    log(`Done. ${amount} ${r.asset.symbol} is in your wallet.`, 'ok');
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
async function scanLoans(provider, chainId, me) {
  const p = batched(provider);
  const rows = data.loans.filter((r) => r.chainId === chainId),
    found = [];
  const bal = (addr) => new ethers.Contract(addr, ERC20, p).balanceOf(me);
  // Lenders that count one account together: the biggest collateral names each loan, the rest is kept beside it.
  const account = (cols, debts, rowOf) => {
    const usd = (token, amount) => +ethers.formatUnits(amount, token.decimals) * priceOf(token);
    const locked = cols
      .filter((c) => c.amount > 0n)
      .sort((a, b) => usd(b.token, b.amount) - usd(a.token, a.amount));
    if (!locked.length) return;
    const [main, ...others] = locked,
      owed = debts.filter((d) => d.debt > 0n);
    const sum = (list, amount) => list.reduce((all, x) => all + usd(x.token, x[amount]), 0);
    for (const d of owed.length ? owed : [debts[0]]) {
      const r = rowOf(main, d);
      if (r)
        found.push({
          r,
          debt: d.debt,
          col: main.amount,
          others,
          otherCol: sum(others, 'amount'),
          otherDebt: sum(
            owed.filter((x) => x !== d),
            'debt',
          ),
        });
    }
  };
  // Aave / Spark: one entry per (pool, borrowed asset). Everything supplied to the pool backs every loan in it.
  await Promise.all(
    [...new Set(rows.filter((r) => r.tx.kind === 'aave').map((r) => r.tx.pool))].map(async (addr) => {
      const pool = new ethers.Contract(
          addr,
          [...POOL, 'function getUserEMode(address) view returns (uint256)'],
          p,
        ),
        acct = await pool.getUserAccountData(me);
      if (acct.totalCollateralBase === 0n && acct.totalDebtBase === 0n) return;
      const mode = Number(await pool.getUserEMode(me).catch(() => 0));
      // Without the pair's own mode the lower limit counts.
      const pr = rows
        .filter((r) => r.tx.pool === addr)
        .map((r) => (r.tx.emode && r.tx.emode !== mode ? { ...r, ...r.tx.base } : r));
      const tokens = (key) => [...new Map(pr.map((r) => [r[key].address.toLowerCase(), r[key]])).values()];
      const worth = (c) => +ethers.formatUnits(c.amount, c.token.decimals) * priceOf(c.token);
      const [cols, debts] = await Promise.all([
        Promise.all(
          tokens('collateral').map(async (token) => {
            const receipt = (await pool.getReserveData(token.address)).aToken;
            return { token, receipt, amount: await bal(receipt) };
          }),
        ),
        Promise.all(
          tokens('asset').map(async (token) => {
            const liability = (await pool.getReserveData(token.address)).variableDebtToken;
            return { token, liability, debt: await bal(liability) };
          }),
        ),
      ]);
      const locked = cols.filter((c) => c.amount > 0n).sort((a, b) => worth(b) - worth(a)),
        owed = debts.filter((d) => d.debt > 0n);
      const rowOf = (token, asset) =>
        pr.find(
          (r) => same(r.collateral.address, token.address) && (!asset || same(r.asset.address, asset.address)),
        );
      if (!locked.length) return;
      const [main] = locked;
      for (const d of owed) {
        const r = rowOf(main.token, d.token);
        if (r)
          found.push({
            r,
            debt: d.debt,
            col: main.amount,
            receipt: main.receipt,
            liability: d.liability,
            others: locked.slice(1),
            // The rest of the pool account, in dollars: other collateral and other loans.
            otherCol: Math.max(0, Number(acct.totalCollateralBase) / 1e8 - worth(main)),
            otherDebt: Math.max(
              0,
              Number(acct.totalDebtBase) / 1e8 - +ethers.formatUnits(d.debt, d.token.decimals) * priceOf(d.token),
            ),
          });
      }
      // Without a loan it is a plain deposit. Earn lists it, unless Earn has no such market.
      if (!owed.length && acct.totalDebtBase === 0n)
        for (const c of locked)
          if (!data.lend.some((l) => l.tx.pool && same(l.tx.pool, addr) && same(l.asset.address, c.token.address)))
            found.push({ r: rowOf(c.token), debt: 0n, col: c.amount, receipt: c.receipt });
    }),
  );
  // Compound: one loan per market, backed by everything supplied to it.
  await Promise.all(
    [...new Set(rows.filter((r) => r.tx.kind === 'compound').map((r) => r.tx.comet))].map(async (addr) => {
      const comet = new ethers.Contract(addr, COMET, p),
        pr = rows.filter((r) => r.tx.comet === addr);
      const [debt, ...held] = await Promise.all([
        comet.borrowBalanceOf(me),
        ...pr.map((r) => comet.userCollateral(me, r.collateral.address)),
      ]);
      account(
        pr.map((r, i) => ({ r, token: r.collateral, amount: held[i].balance })),
        [{ token: pr[0].asset, debt }],
        (main) => main.r,
      );
    }),
  );
  // Aave v4: one account per spoke, with numbered reserves.
  await Promise.all(
    [...new Set(rows.filter((r) => r.tx.kind === 'aave4').map((r) => r.tx.spoke))].map(async (addr) => {
      const spoke = new ethers.Contract(addr, SPOKE, p),
        pr = rows.filter((r) => r.tx.spoke === addr),
        one = (key) => [...new Map(pr.map((r) => [r.tx[key], r])).values()];
      const [cols, debts] = await Promise.all([
        Promise.all(
          one('back').map(async (r) => {
            const amount = await spoke.getUserSuppliedAssets(r.tx.back, me);
            const counts = amount > 0n && (await spoke.getUserReserveStatus(r.tx.back, me)).collateral;
            return { r, token: r.collateral, amount: counts ? amount : 0n };
          }),
        ),
        Promise.all(
          one('reserve').map(async (r) => ({
            reserve: r.tx.reserve,
            token: r.asset,
            debt: await spoke.getUserTotalDebt(r.tx.reserve, me),
          })),
        ),
      ]);
      account(cols, debts, (main, d) =>
        pr.find((r) => r.tx.back === main.r.tx.back && r.tx.reserve === d.reserve),
      );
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
  // Venus and Euler: each asset has its own contract. The collateral counts once it is switched on.
  const byContract = (pr, key) => [...new Map(pr.map((r) => [r.tx[key].toLowerCase(), r])).values()];
  const venus = rows.filter((r) => r.tx.kind === 'venus');
  if (venus.length) {
    const pool = new ethers.Contract(venus[0].tx.pool, VENUS, p);
    const [cols, debts] = await Promise.all([
      Promise.all(
        byContract(venus, 'back').map(async (r) => {
          const v = new ethers.Contract(r.tx.back, VTOKEN, p),
            shares = await v.balanceOf(me);
          if (!shares || !(await pool.checkMembership(me, r.tx.back)))
            return { r, token: r.collateral, amount: 0n };
          return {
            r,
            token: r.collateral,
            shares,
            amount: (shares * (await v.exchangeRateStored())) / 10n ** 18n,
          };
        }),
      ),
      Promise.all(
        byContract(venus, 'vault').map(async (r) => ({
          vault: r.tx.vault,
          token: r.asset,
          debt: await new ethers.Contract(r.tx.vault, VTOKEN, p).borrowBalanceStored(me),
        })),
      ),
    ]);
    const before = found.length;
    account(cols, debts, (main, d) => venus.find((r) => r.tx.back === main.r.tx.back && r.tx.vault === d.vault));
    const main = cols.filter((c) => c.shares);
    for (const e of found.slice(before)) e.shares = main.find((c) => c.r.tx.back === e.r.tx.back)?.shares;
  }
  const euler = rows.filter((r) => r.tx.kind === 'euler');
  if (euler.length) {
    const evc = new ethers.Contract(EVC_AT[chainId], EVC, p),
      [from] = await evc.getControllers(me);
    // Without a lender switched on there is no loan, and a deposit belongs to Earn.
    const pr = from ? euler.filter((r) => same(r.tx.vault, from)) : [];
    if (pr.length) {
      const cols = await Promise.all(
        byContract(pr, 'back').map(async (r) => {
          const v = new ethers.Contract(r.tx.back, EVAULT, p),
            shares = (await evc.isCollateralEnabled(me, r.tx.back)) ? await v.balanceOf(me) : 0n;
          return { r, token: r.collateral, amount: shares ? await v.convertToAssets(shares) : 0n };
        }),
      );
      const debt = await new ethers.Contract(from, EVAULT, p).debtOf(me);
      account(cols, [{ token: pr[0].asset, debt }], (main) => main.r);
    }
  }
  // Curve: one loan per collateral. In a falling market part of it is crvUSD already.
  await Promise.all(
    rows
      .filter((r) => r.tx.kind === 'curve')
      .map(async (r) => {
        const [col, swapped, debt] = await new ethers.Contract(r.tx.vault, CURVE, p).user_state(me);
        if (debt > 0n) found.push({ r, debt, col, swapped });
      }),
  );
  await Promise.all(
    rows
      .filter((r) => r.tx.kind === 'liquity')
      .map(async (r) => {
        const troves = new ethers.Contract(r.tx.manager, TROVES, p),
          ids = trovesOf(me),
          status = await Promise.all(ids.map((id) => troves.getTroveStatus(id)));
        await Promise.all(
          ids
            .filter((_, i) => [1n, 4n].includes(status[i]))
            .map(async (nft) => {
              const t = await troves.getLatestTroveData(nft);
              found.push({ r: { ...r, apy: Number(t.rate) / 1e18 }, debt: t.entireDebt, col: t.entireColl, nft });
            }),
        );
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

// The list can be a moment old. A plan that uses the exact amounts reads them again first.
async function freshLoan(e, provider, me) {
  const now = (await scanLoans(provider, e.r.chainId, me)).find((x) => mkey(x.r) === mkey(e.r) && x.nft === e.nft);
  if (!now) throw Error('This loan has changed. Check it and try again.');
  return now;
}
async function loadPositions() {
  const revision = terminalState.walletRevision,
    owner = terminalState.account;
  if (!terminalState.account) {
    terminalState.positions = [];
    return renderPositions();
  }
  try {
    const p = batched(new ethers.BrowserProvider(walletProvider())),
      chainId = ((n) => (n === FORK ? 1 : n))(Number((await p.getNetwork()).chainId));
    if (revision !== terminalState.walletRevision) return;
    terminalState.walletChainId = chainId;
    const chainName = chainLabel(chainId);
    loansStore.set({ ...loansStore.get(), network: chainName });
    $('walletChain').innerHTML = img(networkLogo(chainId), '', chainName) + esc(chainName);
    $('walletChain').hidden = false;
    const [loans] = await Promise.all([
      scanLoans(p, chainId, owner),
      loadDeposits(p, chainId),
      loadPT(p, chainId),
    ]);
    if (revision !== terminalState.walletRevision) return;
    terminalState.positions = loans;
    terminalState.readChainId = chainId;
    noteRead(chainId, { loans, deposits: terminalState.deposits, pt: ptS.positions });
    features.renderDeposits?.();
    renderActive(document.body.dataset.view);
    if (document.body.dataset.view !== 'home') features.homeDirty?.();
  } catch (e) {
    log('Could not load positions: ' + userError(e), 'bad');
  }
  renderPositions();
}

// The wallet's own network is read through the wallet. The Home scan covers every other one.
const allLoans = () => [...terminalState.positions, ...elsewhere('loans')];
function renderPositions() {
  loansStore.set({ ...loansStore.get(), list: allLoans(), busy: terminalState.busy, scanning: scanning() });
  renderLev();
}

// Undo a borrow: repay the full debt (incl. interest), withdraw all collateral, unwrap WETH back to ETH.
async function closePosition(shown) {
  const { r } = shown;
  terminalState.busy = true;
  render();
  renderPositions();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      e = await freshLoan(shown, s.provider, me),
      debtTok = new ethers.Contract(r.asset.address, ERC20, s),
      native = isNativeAsset(r.asset);
    if (e.debt > 0n) {
      const have = await payable(s.provider, r.chainId, r.asset, me);
      if (
        !native &&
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
          `You owe ${figure(e.debt, r.asset, true)} and have ${figure(have, r.asset)}. You need ${figure(e.debt - have, r.asset, true)} more to close it.`,
        );
    }
    const allow = e.debt + e.debt / 1000n + 1n; // 0.1% headroom for interest accrued until the tx lands
    log(`Closing ${r.protocol} position on ${r.chain}`);
    validateMarket(r);
    await openBatch(r.chainId, s);
    const to = lender(r, s, me, e);
    if (e.debt > 0n && !native && to.owe !== null) {
      if (wrapsEth(r.chainId, r.asset)) await ensureCollateral(s, asLoan(r), allow, to.owe ?? to.to);
      else await approve(debtTok, to.owe ?? to.to, allow, r.asset.symbol);
    }
    let kept = false;
    if (to.close) await to.close(e.col > 0n, e.debt > 0n, allow);
    else {
      // Another loan in the same account needs the collateral, so then this one is only paid back.
      let otherDebt = pooled(r.tx) && e.otherDebt > 0.01;
      if (r.tx.kind === 'aave') {
        const pool = new ethers.Contract(r.tx.pool, POOL, s);
        const thisDebt = BigInt(
            Math.round(+ethers.formatUnits(e.debt, r.asset.decimals) * (priceOf(r.asset) || 1) * 1e8),
          ),
          totalDebt = (await pool.getUserAccountData(me)).totalDebtBase;
        otherDebt = totalDebt > thisDebt + thisDebt / 50n + 10n ** 6n;
      }
      if (e.debt > 0n) await to.repayAll(allow);
      kept = otherDebt;
      if (otherDebt)
        log('What you locked stays there, because you still owe something else in this pool.', 'warn');
      else if (e.col > 0n)
        for (const o of [{ r, token: r.collateral, amount: e.col }, ...(e.others || [])])
          await lender(
            { ...r, collateral: o.token, tx: o.r?.tx ?? r.tx },
            s,
            me,
            o.shares ? { ...e, shares: o.shares } : e,
          ).withdrawAll(o.amount);
    }
    if (e.col > 0n && !kept) await unwrap(s, r, e.col);
    await flushBatch('Close');
    // Gone right away. The next read confirms it.
    terminalState.positions = terminalState.positions.filter((x) => x !== shown);
    dropFound('loans', shown);
    terminalState.busy = false;
    acted(r.protocol, `Paid back the ${assetOf(r.asset.symbol)} loan`, r);
    log('Loan closed. What you locked is back in your wallet.', 'ok');
  } catch (err) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(err.shortMessage || err.reason || err.message, 'bad');
  }
  terminalState.busy = false;
  render();
  await loadPositions();
}

// One change to an open loan: add collateral, borrow more, repay a part, or take some collateral back.
async function manageLoan(e, action, text) {
  const { r } = e;
  if (terminalState.busy || terminalState.batch) return;
  const debtToken = action === 'repay' || action === 'borrow',
    token = debtToken ? r.asset : r.collateral;
  terminalState.busy = true;
  renderPositions();
  let done = false;
  try {
    let amt = ethers.parseUnits(String(text), token.decimals);
    if (action === 'withdraw' && amt > e.col && amt <= e.col + e.col / 1000000n) amt = e.col;
    if (amt <= 0n) throw Error('Enter an amount.');
    // Interest keeps running, so the last bit can only be cleared by paying back everything.
    if (action === 'repay' && amt > (e.debt * 999n) / 1000n) throw Error('Use Pay back all to clear this loan.');
    if (action === 'withdraw' && amt > e.col) throw Error('That is more than you locked.');
    validateMarket(r);
    const next = loanAfter(e, action, +text);
    if ((action === 'borrow' || action === 'withdraw') && next.ltv > r.ltv)
      throw Error(`${r.protocol} allows a loan of up to ${pct(r.ltv)} of the collateral here.`);
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress();
    if (action === 'repay' && (await payable(s.provider, r.chainId, token, me)) < amt)
      throw Error(`You do not have ${text} ${assetOf(token.symbol)} on ${r.chain}.`);
    if (action === 'add') {
      const missing = await collateralShortfall(r, amt, me);
      if (missing > 0n) throw Error(`You need ${figure(missing, token, true)} more on ${r.chain}.`);
    }
    await openBatch(r.chainId, s);
    const label =
      { add: 'Add', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw' }[action] + ' ' + token.symbol;
    const to = lender(r, s, me, e);
    if ((action === 'repay' || action === 'add') && !isNativeAsset(token) && !(debtToken && to.owe === null))
      await ensureCollateral(s, debtToken ? asLoan(r) : r, amt, (debtToken && to.owe) || to.to);
    if (action === 'add') {
      await to.supply(amt);
      await to.enable();
    }
    if (action === 'borrow') await to.borrow(amt);
    if (action === 'repay') await to.repay(amt, true);
    if (action === 'withdraw') await to.withdraw(amt);
    // What comes out as WETH arrives as ETH.
    if (action === 'withdraw') await unwrap(s, r, amt);
    if (action === 'borrow') await unwrap(s, asLoan(r), amt);
    await flushBatch(label);
    terminalState.busy = false;
    const did = { add: 'Added', borrow: 'Borrowed', repay: 'Paid back', withdraw: 'Took out' }[action];
    acted(r.protocol, `${did} ${spoken(text)} ${assetOf(token.symbol)}`, r);
    log('Done. Your loan is updated.', 'ok');
    done = true;
  } catch (err) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(err), 'bad');
  }
  renderPositions();
  await loadPositions();
  return done;
}
const dollarRisk = (r) => kindOf(r.asset.symbol) === 'USD' && kindOf(r.collateral.symbol) !== 'USD';
const LOAN_CHANGE = { add: [1, 0], withdraw: [-1, 0], borrow: [0, 1], repay: [0, -1] };
// Where a loan stands in dollars, before or after one of the changes above.
export function loanAfter(e, action, amount = 0) {
  const { r } = e,
    [dc, dd] = LOAN_CHANGE[action] || [0, 0],
    price = priceOf(r.collateral);
  const col = +ethers.formatUnits(e.col, r.collateral.decimals) + dc * amount,
    debt = +ethers.formatUnits(e.debt, r.asset.decimals) + dd * amount,
    // A few cents either way is rounding between price feeds, not another position.
    others = e.otherCol > 1 ? e.otherCol : 0;
  const colUsd = col * price,
    debtUsd = debt * priceOf(r.asset) + (e.otherDebt > 1 ? e.otherDebt : 0),
    lt = r.lt || r.ltv,
    room = (colUsd + others) * r.ltv - debtUsd;
  const at = debtUsd > 0 && col > 0 ? (debtUsd - others * lt) / (col * lt) : 0;
  return {
    col,
    debt,
    colUsd,
    debtUsd,
    price,
    ltv: colUsd + others > 0 ? debtUsd / (colUsd + others) : debtUsd > 0 ? Infinity : 0,
    health: debtUsd > 0 ? ((colUsd + others) * lt) / debtUsd : Infinity,
    liquidation: at > 0 ? at : null,
    // Against a loan that is not in dollars, or one that follows the same price, only the distance means something.
    drop: at > 0 && !dollarRisk(r) ? Math.max(0, 1 - at / price) : null,
    canBorrow: Math.max(0, room / (priceOf(r.asset) || 1)),
    canWithdraw: Math.max(0, Math.min(col, debtUsd > 0 ? room / r.ltv / price : col)),
  };
}

// A market's own name: network, lender, and the pair inside it. ETH was Aave's only collateral for a long time and saved
// keys leave it out.
const mkey = ({ chainId, tx, asset, collateral }) =>
  [
    chainId,
    tx.kind === 'morpho' ? morphoId(tx.marketParams) : targetOf(tx),
    ...(tx.kind === 'aave4' ? ['r' + tx.reserve, ...(tx.back == null ? [] : ['c' + tx.back])] : [asset.address]),
    ...(typeof tx.back === 'string' ? [tx.back] : []),
    ...(collateral && (tx.kind === 'compound' || (tx.kind === 'aave' && assetOf(collateral.symbol) !== 'ETH'))
      ? [collateral.address]
      : []),
  ]
    .join(':')
    .toLowerCase();
const lx = (L) => (isFinite(L) ? L.toFixed(2) + '×' : '—');
const eth = (x) => (+x).toLocaleString(undefined, { maximumFractionDigits: x < 10 ? 4 : 2 });
const levelOf = (used) => (used > 1 ? 'over' : used > SAFE ? 'risky' : used > 0.6 ? 'ok' : 'safe');

function activateView(v, changed) {
  sourceStatus();
  if (changed && v !== 'perps' && pp.timer) renderPerps();
  if (changed && v !== 'options' && op.timer) renderOptions();
  renderActive(v);
}
let ratesUnavailable = false,
  ratesAt = 0;
const TOO_OLD = 10 * 60_000;
// What each source feeds, and how the page calls it.
const FEEDS = {
  'Tenor fixed': ['Tenor', ['borrow', 'lend']],
  'Pendle PT': ['Pendle', ['pt']],
  'Pendle markets': ['Pendle', ['pt']],
  'Morpho vaults': ['Morpho', ['lend']],
  Merkl: [],
};
const listed = (names) => new Intl.ListFormat('en', { type: 'conjunction' }).format(new Set(names));
// Only what changes a decision on this page: missing data, or data too old to rely on. The rest is in the log.
function sourceStatus() {
  const view = document.body.dataset.view;
  const messages = [];
  if (['borrow', 'lend', 'pt', 'lev'].includes(view)) {
    const age = (data.ageMs || 0) + (ratesAt && Date.now() - ratesAt);
    if (ratesUnavailable && !data.rates.length) messages.push('Rates could not be loaded. Trying again.');
    else if (data.rates.length && age > TOO_OLD && !data.pending?.includes('rates'))
      messages.push('These rates are ' + Math.round(age / 60000) + ' min old. Check them again before you sign.');
    const silent = Object.keys(data.errors || {}).flatMap((key) => {
      const [name, views] = FEEDS[key] || [key, ['borrow', 'lend', 'lev']];
      return views?.includes(view) ? [name] : [];
    });
    if (silent.length)
      messages.push(listed(silent) + ' did not answer for a while. Those rates may be old or missing.');
  }
  if (view === 'perps') {
    const silent = Object.keys(pp.agg?.errors || {}).map((key) => VENUES[key]?.name || key);
    if (silent.length) messages.push(listed(silent) + ' did not answer for a while. Those prices may be old.');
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
    swap: renderSwap,
    options: renderOptions,
    perps: renderPerps,
  }[view];
  draw?.();
}

export {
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
  scanLoans,
  freshLoan,
  fmtUsd,
  candidates,
  num,
  eth,
  mkey,
  isUsdt,
  approve,
  send,
  unwrap,
  MAX,
  INT_MIN,
  NATIVE,
  FLUID_VAULT,
  allLoans,
  ensureCollateral,
  MP,
  sourceStatus,
  morphoId,
  MORPHO,
  lx,
  renderActive,
  recordTransaction,
};
