import { acted, spoken } from './activity.js';
import { setPicker } from './picker.js';
import { hasMerkl } from './merkl.js';
import { depositsStore, lendStore } from './stores.js';
import { readFunds, totalHeld } from './funds.js';
import { ethers } from 'ethers';
import { terminalState } from './state.js';
import {
  mkey,
  data,
  pct,
  log,
  switchChain,
  ERC20,
  approve,
  send,
  unwrap,
  loadPositions,
  POOL,
  FORK,
  chainLabel,
  MAX,
} from './app.js';
import { $ } from './shared.js';
import { openFunding, Funding } from './funding.js';
import { bring, needOf, owned } from './need.js';
import { after, most, readGas, roomy, STEPS } from './costs.js';
import { chosenTerm, fixedQuote, fixedRows, inTerm, openFixed, readFixed, termsOf } from './fixed.js';
import { connect, signer, walletProvider } from './wallet.js';
import { validateMarket } from './safety.js';
import { dropFound, elsewhere, scanEverywhere, scanning } from './home.js';
import {
  assetOf,
  assetOptions,
  exampleOf,
  floorTo,
  heldIn,
  noDust,
  priceOf,
  spendable,
  wrapsEth,
} from './assets.js';
import { openBatch, flushBatch } from './transactions.js';
import { userError } from './runtime.js';
import { batched } from './multicall.js';
import { COMET, SPOKE, targetOf, VENUS, VTOKEN } from './lenders.js';
import { buyHold, holding, holdMarkets, holdRows, previewHold, sellHold } from './hold.js';

// Lending screen: deposit what you hold where they earn the most, withdraw any time.
// Aave + Spark: Pool.supply / Pool.withdraw. Morpho vaults + Fluid fTokens: ERC-4626 deposit / redeem.
// Loaded after the main script and uses its helpers ($, esc, send, approve, openBatch, flushBatch, switchChain…).
const VAULT = [
  'function deposit(uint256,address) returns (uint256)',
  'function withdraw(uint256,address,address) returns (uint256)',
  'function redeem(uint256,address,address) returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function convertToAssets(uint256) view returns (uint256)',
  'function maxWithdraw(address) view returns (uint256)',
  'function maxRedeem(address) view returns (uint256)',
];

const assets = () =>
  assetOptions(
    (data.lend || []).filter((r) => fits(r, 0)),
    (r) => r.asset,
    (a, b) => a > b,
  );
// The biggest holding that can earn something, until another asset is picked.
const want = () => {
  const all = assets();
  return terminalState.lendWant || (all[0]?.usd > 0 ? all[0].value : 'USDC');
};
const isWant = (r, asset = want()) => assetOf(r.asset.symbol) === asset;
// Small or illiquid markets can post huge APYs; only list ones with $1M+ deposited that could pay your amount back right now.
const MIN_TVL = 1e6;
const fits = (r, usd) =>
  (r.roomUsd == null || r.roomUsd >= usd) &&
  (r.liquidityUsd == null || r.liquidityUsd >= usd) &&
  (r.tvlUsd == null || r.tvlUsd >= MIN_TVL);
const lendList = () => {
  const usd = (+$('lendAmt').value || 0) * (priceOf({ symbol: want() }) || 1),
    asset = want();
  return (data.lend || []).filter(
    (r) =>
      isWant(r, asset) &&
      (!terminalState.lendChain || String(r.chainId) === terminalState.lendChain) &&
      fits(r, usd),
  );
};
const units = (v, d, max = 2) =>
  (+ethers.formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });

// Buying a PT has a price that moves with the amount, so the figure on screen comes from a real quote.
const PREVIEW_AS = '0x1111111111111111111111111111111111111111';
let ptQuote = {},
  ptTimer = null;
function quoteHold(r, amount) {
  const key = [mkey(r), amount].join();
  if (key === ptQuote.key) return ptQuote;
  clearTimeout(ptTimer);
  ptQuote = { key, busy: true };
  const mine = ptQuote;
  ptTimer = setTimeout(async () => {
    try {
      mine.out = await previewHold(r, amount, terminalState.account || PREVIEW_AS);
    } catch (e) {
      mine.error = userError(e);
    }
    mine.busy = false;
    if (mine === ptQuote) renderLend();
    // Prices age. Ask again if the same amount is still here in a minute.
    setTimeout(() => mine === ptQuote && ((ptQuote = {}), renderLend()), 60000);
  }, 500);
  return ptQuote;
}

function renderLend() {
  if (document.body.dataset.view !== 'lend') return;
  readFunds(renderLend);
  readGas(renderLend);
  readFixed();
  scanEverywhere();
  const all = data.lend || [],
    options = assets(),
    sym = want(),
    mine = all.filter((r) => isWant(r, sym)),
    price = priceOf({ symbol: sym }) || 1,
    wide = [...mine, ...holdRows(sym, 0)];
  const held = heldIn(wide, (r) => r.asset),
    total = Math.max(totalHeld(held), held ? owned(sym) : 0),
    where = held && Object.keys(held).sort((a, b) => held[b] - held[a])[0],
    // On a network without a market it can still be brought over, for a little.
    max = floorTo(where ? spendable(wide, (r) => r.asset, where) : total * 0.97);
  // Start from what the wallet holds. An edited amount stays.
  if (!terminalState.lendTouched && all.length) $('lendAmt').value = noDust(max, sym) || exampleOf(sym);
  const matches = lendList(),
    incentives = matches.filter(hasMerkl),
    amt = +$('lendAmt').value || 0,
    onChain = (r) => !terminalState.lendChain || String(r.chainId) === terminalState.lendChain;
  // Fixed until a date: a PT held to its end, or a loan to someone on Morpho Midnight.
  const dated = [
      ...holdRows(sym, amt * price),
      ...fixedRows('lend', sym).filter((r) => r.liquidityUsd >= amt * price),
    ].filter(onChain),
    terms = termsOf(dated, (rows) => suggest(rows, amt, price));
  if (!terms.some((t) => t.key === terminalState.lendTerm)) terminalState.lendTerm = null;
  const { lendTerm: term } = terminalState,
    list = term
      ? dated.filter(inTerm(term)).sort((a, b) => b.apy - a.apy)
      : terminalState.merklOnly
        ? incentives
        : matches;
  // Suggest what leaves the most where the money already is, and offer the better one elsewhere as a choice.
  const top = suggest(list, amt, price),
    near =
      !term && amt > 0 && held
        ? suggest(
            list.filter((r) => held[r.chainId] >= amt),
            amt,
            price,
          )
        : null,
    picked = terminalState.lendKey ? list.find((r) => mkey(r) === terminalState.lendKey) : null,
    selected = terminalState.lendKey ? picked : near || top,
    keeps = selected && amt > 0 ? leaves(selected, amt, price) : null;
  const better = !terminalState.lendKey && near && top !== near ? leaves(top, amt, price).keeps - keeps.keeps : 0;
  lendStore.set({
    list,
    all: all.length,
    pending: !all.length,
    selected,
    top,
    picked: !!terminalState.lendKey,
    better: better > 5 ? better : 0,
    amount: amt,
    symbol: sym,
    price,
    options,
    max,
    held,
    total,
    need: selected && amt > 0 ? needOf({ chainId: selected.chainId, token: selected.asset, amount: amt }) : null,
    keeps,
    terms: chosenTerm(terms, term, selected),
    term,
    any: (term ? suggest(held ? nearby(matches, held, amt) : matches, amt, price) : selected)?.apy,
    merkl: terminalState.merklOnly,
    incentives: incentives.length,
    network: !!terminalState.lendChain,
    busy: terminalState.busy,
    fork: FORK,
    quote: !(amt > 0)
      ? null
      : selected?.pt
        ? quoteHold(selected, amt)
        : selected?.fixed
          ? fixedQuote(selected, 'lend', amt, renderLend)
          : null,
  });

  // network picker: each network's best rate for this stablecoin and amount, best first
  const ids = [...new Map(all.map((r) => [String(r.chainId), r.chain])).entries()];
  const bestOn = (id) => {
    if (term) {
      const own = dated.filter((r) => inTerm(term)(r) && (!id || String(r.chainId) === id));
      return own.length ? Math.max(...own.map((r) => r.apy)) : null;
    }
    const rs = (terminalState.merklOnly ? all.filter(hasMerkl) : all).filter(
      (r) => isWant(r, sym) && (!id || String(r.chainId) === id) && fits(r, amt * price),
    );
    return rs.length ? Math.max(...rs.map((r) => r.apy)) : null;
  };
  const opts = [
    { v: '', t: 'All networks', rate: bestOn('') },
    ...ids.map(([v, t]) => ({ v, t, rate: bestOn(v) })).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1)),
  ];
  const cur = opts.find((o) => o.v === terminalState.lendChain) || opts[0];
  setPicker(
    $('lendDD'),
    opts.map((o) => ({
      value: o.v,
      label: o.t,
      network: +o.v,
      rate: o.rate != null ? (o.v ? 'up to ' : 'best ') + pct(o.rate) : data.rates.length ? 'No market' : '',
    })),
    cur.v,
  );
  renderDeposits();
}

// What this amount leaves in a market after a year, or by its date.
const leaves = (r, amount, price) => {
  const usd = amount * price;
  return after({
    chainId: r.chainId,
    token: r.asset,
    amount,
    usd,
    gain: usd * (r.pt ? (1 + r.apy) ** r.years - 1 : r.apy * (r.years ?? 1)),
    units: r.pt ? STEPS.pt : STEPS.earn,
    trade: r.pt ? 0.002 : 0,
  });
};
const nearby = (list, held, amount) => {
  const here = list.filter((r) => amount > 0 && held[r.chainId] >= amount);
  return here.length ? here : list;
};
// The one that leaves the most for this amount, among those where it is a small part of the market.
function suggest(list, amount, price) {
  const usd = amount * price,
    // Nothing that pays out in a dollar trading under a dollar.
    sound = list.filter((r) => !(r.end < 0.985 && r.pt.usd > 0.5 && r.pt.usd < 1.2)),
    wide = sound.filter((r) => (r.years ? roomy(r.liquidityUsd, usd, 250_000) : roomy(r.tvlUsd, usd))),
    from = wide.length ? wide : sound.length ? sound : list;
  return amount > 0 ? most(from, (r) => leaves(r, amount, price).keeps) : most(from, (r) => r.apy);
}
// What the Credit screen can do. The screen itself only draws the store.
export const lendActions = {
  asset(symbol) {
    Object.assign(terminalState, { lendWant: symbol, lendKey: null, lendTouched: false });
    renderLend();
  },
  merkl() {
    terminalState.merklOnly = !terminalState.merklOnly;
    if (terminalState.merklOnly && !lendList().some((r) => mkey(r) === terminalState.lendKey && hasMerkl(r)))
      terminalState.lendKey = null;
    renderLend();
  },
  select(market) {
    if (terminalState.busy) return;
    terminalState.lendKey = market ? mkey(market) : null;
    renderLend();
  },
  term(key) {
    Object.assign(terminalState, { lendKey: null, lendTerm: key });
    renderLend();
  },
  deposit: () => deposit(lendStore.get().selected),
  fund() {
    const { selected: r, need } = lendStore.get();
    if (!need) return;
    // Only pools and vaults with a share token can take another token straight in. From another network that costs
    // dollars more than moving the token first, so then it goes in two steps.
    const direct = need.how === 'swap' && (r.tx.kind === 'aave' || r.tx.kind === 'vault');
    if (!direct || need.have > 0) return void bring(need);
    openFunding({ ...Funding.lend(r), wantUsd: need.worth, from: need.from });
  },
  withdraw: (d, text) => withdrawDeposit(d, text),
  refresh: () => loadDeposits(),
};
$('lendAmt').oninput = () => {
  terminalState.lendTouched = true;
  renderLend();
};
$('lendDD').onchange = () => {
  terminalState.lendKey = null;
  terminalState.lendChain = $('lendDD').value;
  renderLend();
};

async function deposit(r) {
  if (!terminalState.account) return connect();
  const amtStr = $('lendAmt').value,
    sym = r.asset.symbol;
  if (!(+amtStr > 0)) return log('Enter an amount to deposit.', 'bad');
  if (r.fixed) return void (await openFixed(r, 'lend', amtStr));
  terminalState.busy = true;
  renderLend();
  if (r.pt) {
    try {
      await buyHold(r, amtStr);
      terminalState.busy = false;
      acted('Pendle', `Bought ${r.market} with ${spoken(amtStr)} ${assetOf(sym)}`, r);
      log(`Done. Your ${r.market} is under Your deposits.`, 'ok');
    } catch (e) {
      terminalState.batch = null;
      terminalState.busy = false;
      log(userError(e), 'bad');
    }
    ptQuote = {};
    renderLend();
    return loadPositions();
  }
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      amt = ethers.parseUnits(amtStr, r.asset.decimals),
      tok = new ethers.Contract(r.asset.address, ERC20, s);
    const have = await tok.balanceOf(me);
    // ETH can be wrapped for a WETH vault as part of the deposit.
    const wrap = have < amt && wrapsEth(r.chainId, r.asset) ? amt - have : 0n;
    if (have < amt && (!wrap || (await s.provider.getBalance(me)) <= wrap))
      throw new Error(`You do not have ${amtStr} ${assetOf(sym)} on ${r.chain}.`);
    log(`Depositing ${amtStr} ${assetOf(sym)} into ${r.protocol} ${r.market} on ${r.chain}`);
    validateMarket(r);
    await openBatch(r.chainId, s);
    const { kind } = r.tx,
      to = kind === 'venus' ? r.tx.vault : targetOf(r.tx);
    // On Compound the same call pays back a loan of this asset first.
    if (kind === 'compound' && (await new ethers.Contract(to, COMET, s).borrowBalanceOf(me)) > 0n)
      throw new Error(
        `You owe ${assetOf(sym)} in this market, so a deposit would pay that back. Use Borrow for that.`,
      );
    if (wrap) await send(`Wrap ${ethers.formatEther(wrap)} ETH`, tok, 'deposit', [], wrap);
    await approve(tok, to, amt, sym);
    const [abi, fn, args] = {
      aave: [POOL, 'supply', [r.asset.address, amt, me, 0]],
      aave4: [SPOKE, 'supply', [r.tx.reserve, amt, me]],
      compound: [COMET, 'supply', [r.asset.address, amt]],
      vault: [VAULT, 'deposit', [amt, me]],
      venus: [VTOKEN, 'mint', [amt]],
    }[kind];
    await send(`Deposit ${sym}`, new ethers.Contract(to, abi, s), fn, args);
    await flushBatch('Deposit');
    terminalState.busy = false;
    acted(r.protocol, `Deposited ${spoken(amtStr)} ${assetOf(sym)}`, r);
    log(`Done. ${amtStr} ${assetOf(sym)} is earning ${pct(r.apy)} on ${r.protocol}.`, 'ok');
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderLend();
  await loadPositions();
}

// Withdrawing everything can leave a few wei behind, because vaults round down. That is not a deposit.
const isDust = (r, assets) => (Number(assets) / 10 ** r.asset.decimals) * (priceOf(r.asset) || 1) < 0.01;

// Deposits for `me` on one chain; p is any provider for that chain (wallet for My deposits, public RPC for Home).
async function scanDeposits(provider, chainId, me) {
  const p = batched(provider);
  const found = [],
    owing = new Map();
  // On Aave a deposit that backs a loan is that loan's collateral. Borrow lists it, so it is not counted twice.
  const backsLoan = async (r) => {
    if (!(data.loans || []).some((l) => l.tx.pool === r.tx.pool && l.collateral.address === r.asset.address))
      return false;
    if (!owing.has(r.tx.pool))
      owing.set(r.tx.pool, new ethers.Contract(r.tx.pool, POOL, p).getUserAccountData(me));
    return (await owing.get(r.tx.pool)).totalDebtBase > 0n;
  };
  await Promise.all([
    // Only the wallet's own PT counts here. One that backs a loan sits in that market.
    ...holdMarkets(chainId).map(async (m) => {
      const bal = await new ethers.Contract(m.pt.address, ERC20, p).balanceOf(me);
      const d = holding(m, bal);
      if (!isDust(d.r, bal)) found.push(d);
    }),
    ...(data.lend || [])
      .filter((r) => r.chainId === chainId)
      .map(async (r) => {
        if (r.tx.kind === 'aave') {
          const a = (await new ethers.Contract(r.tx.pool, POOL, p).getReserveData(r.asset.address)).aToken;
          const assets = await new ethers.Contract(a, ERC20, p).balanceOf(me);
          if (!isDust(r, assets) && !(await backsLoan(r))) found.push({ r, assets, receipt: a });
        } else if (r.tx.kind === 'compound') {
          const assets = await new ethers.Contract(r.tx.comet, COMET, p).balanceOf(me);
          if (!isDust(r, assets)) found.push({ r, assets, receipt: r.tx.comet });
        } else if (r.tx.kind === 'venus') {
          const v = new ethers.Contract(r.tx.vault, VTOKEN, p),
            shares = await v.balanceOf(me),
            assets = shares > 0n ? (shares * (await v.exchangeRateStored())) / 10n ** 18n : 0n;
          // Switched on as collateral it belongs to Borrow.
          if (
            !isDust(r, assets) &&
            !(await new ethers.Contract(r.tx.pool, VENUS, p).checkMembership(me, r.tx.vault))
          )
            found.push({ r, shares, assets, receipt: r.tx.vault });
        } else if (r.tx.kind === 'aave4') {
          const spoke = new ethers.Contract(r.tx.spoke, SPOKE, p),
            assets = await spoke.getUserSuppliedAssets(r.tx.reserve, me);
          // What counts as collateral belongs to a loan, and Borrow lists that.
          if (!isDust(r, assets) && !(await spoke.getUserReserveStatus(r.tx.reserve, me)).collateral)
            found.push({ r, assets });
        } else {
          const v = new ethers.Contract(r.tx.vault, VAULT, p),
            shares = await v.balanceOf(me);
          const assets = shares > 0n ? await v.convertToAssets(shares) : 0n;
          if (!isDust(r, assets)) found.push({ r, shares, assets, receipt: r.tx.vault });
        }
      }),
  ]);
  return found.sort((a, b) => b.r.apy - a.r.apy);
}

async function loadDeposits(provider, network) {
  const revision = terminalState.walletRevision,
    owner = terminalState.account;
  if (!terminalState.account) {
    terminalState.deposits = [];
    return renderDeposits();
  }
  try {
    const p = provider || new ethers.BrowserProvider(walletProvider()),
      chainId = network ?? ((n) => (n === FORK ? 1 : n))(Number((await p.getNetwork()).chainId));
    if (revision !== terminalState.walletRevision) return;
    depositsStore.set({ ...depositsStore.get(), network: chainLabel(chainId) });
    const found = await scanDeposits(p, chainId, owner);
    if (revision !== terminalState.walletRevision) return;
    terminalState.deposits = found;
  } catch (e) {
    log('Could not load deposits: ' + userError(e), 'bad');
  }
  renderDeposits();
}

function renderDeposits() {
  depositsStore.set({
    ...depositsStore.get(),
    list: [...terminalState.deposits, ...elsewhere('deposits')],
    busy: terminalState.busy,
    scanning: scanning(),
  });
}

// text: how much to take out. Empty, or all but a rounding error, takes everything.
async function withdrawDeposit(d, text) {
  const { r } = d,
    sym = r.asset.symbol;
  let part = null;
  if (text) {
    part = ethers.parseUnits(String(text), r.asset.decimals);
    if (part <= 0n) return;
    // "Max" passes through a decimal number, so it can land a hair over the balance.
    if (part > d.assets + d.assets / 1000000n)
      return log(`You have ${units(d.assets, r.asset.decimals, 6)} ${assetOf(sym)} in this vault.`, 'bad');
    if (part > d.assets - d.assets / 10000n) part = null;
  }
  terminalState.busy = true;
  renderLend();
  renderDeposits();
  if (r.pt) {
    try {
      const got = await sellHold(r, part ?? d.assets);
      if (!part) {
        terminalState.deposits = terminalState.deposits.filter((x) => x !== d);
        dropFound('deposits', d);
      }
      terminalState.busy = false;
      acted('Pendle', `${r.expired ? 'Redeemed' : 'Sold'} ${r.market}`, r);
      log(`${r.expired ? 'Redeemed' : 'Sold'} for about ${+got.toPrecision(6)} ${assetOf(r.pays.symbol)}.`, 'ok');
    } catch (e) {
      terminalState.batch = null;
      terminalState.busy = false;
      log(userError(e), 'bad');
    }
    renderLend();
    return loadPositions();
  }
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress();
    log(
      `Withdrawing ${units(part ?? d.assets, r.asset.decimals, 6)} ${assetOf(sym)} from ${r.protocol} ${r.market}`,
    );
    validateMarket(r);
    await openBatch(r.chainId, s);
    let out = part ?? d.assets;
    if (r.tx.kind === 'aave')
      await send(`Withdraw ${sym}`, new ethers.Contract(r.tx.pool, POOL, s), 'withdraw', [
        r.asset.address,
        part ?? MAX,
        me,
      ]);
    else if (r.tx.kind === 'aave4')
      await send(`Withdraw ${sym}`, new ethers.Contract(r.tx.spoke, SPOKE, s), 'withdraw', [
        r.tx.reserve,
        part ?? MAX,
        me,
      ]);
    else if (r.tx.kind === 'compound')
      await send(`Withdraw ${sym}`, new ethers.Contract(r.tx.comet, COMET, s), 'withdraw', [
        r.asset.address,
        part ?? MAX,
      ]);
    else if (r.tx.kind === 'venus')
      await send(
        `Withdraw ${sym}`,
        new ethers.Contract(r.tx.vault, VTOKEN, s),
        part ? 'redeemUnderlying' : 'redeem',
        [part ?? d.shares],
      );
    else if (part) {
      const v = new ethers.Contract(r.tx.vault, VAULT, s),
        max = await v.maxWithdraw(me);
      if (max < part)
        throw new Error(
          `${r.market} can only pay out ${units(max, r.asset.decimals, 6)} ${assetOf(sym)} right now.`,
        );
      await send(`Withdraw ${sym}`, v, 'withdraw', [part, me, me]);
    } else {
      const v = new ethers.Contract(r.tx.vault, VAULT, s),
        max = await v.maxRedeem(me);
      // maxRedeem rounds down (Morpho vaults report a few wei under the balance), so within 0.01% take it as "all".
      // Further below means the vault lent the rest out and can't pay it back right now.
      if (max < d.shares - d.shares / 10000n)
        throw new Error(
          `${r.market} can only pay out ${units(await v.convertToAssets(max), r.asset.decimals)} ${sym} right now (the rest is lent out). Try again later.`,
        );
      const shares = max < d.shares ? max : d.shares;
      out = await v.convertToAssets(shares);
      await send(`Withdraw ${sym}`, v, 'redeem', [shares, me, me]);
    }
    // ETH went in as ETH, so it comes back as ETH.
    await unwrap(s, { chainId: r.chainId, collateral: r.asset }, out);
    await flushBatch('Withdraw');
    if (!part) {
      terminalState.deposits = terminalState.deposits.filter((x) => x !== d);
      dropFound('deposits', d);
    }
    terminalState.busy = false;
    acted(r.protocol, `Withdrew ${text ? spoken(text) + ' ' : 'all '}${assetOf(sym)}`, r);
    log(`Withdrawn. ${assetOf(sym)} is back in your wallet.`, 'ok');
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderLend();
  await loadPositions();
}

export { units, loadDeposits, renderLend, renderDeposits, scanDeposits, fits, lendList };
