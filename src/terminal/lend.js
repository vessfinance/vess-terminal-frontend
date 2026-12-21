import { setPicker } from './picker.js';
import { merklRate, hasMerkl } from './merkl.js';
import { lendStore } from './stores.js';
import { ethers } from 'ethers';
import { terminalState } from './state.js';
import {
  isUsdt,
  mkey,
  data,
  pct,
  esc,
  money,
  fmtUsd,
  log,
  switchChain,
  ERC20,
  approve,
  send,
  POOL,
  FORK,
  chainLabel,
  MAX,
} from './app.js';
import { $ } from './shared.js';
import { openFunding, Funding } from './funding.js';
import { connect, signer, walletProvider } from './wallet.js';
import { validateMarket } from './safety.js';
import { openBatch, flushBatch } from './transactions.js';
import { userError } from './runtime.js';

// Lending screen: deposit stablecoins where they earn the most, withdraw any time.
// Aave + Spark: Pool.supply / Pool.withdraw. Morpho vaults + Fluid fTokens: ERC-4626 deposit / redeem.
// Loaded after the main script and uses its helpers ($, esc, send, approve, openBatch, flushBatch, switchChain…).
const VAULT = [
  'function deposit(uint256,address) returns (uint256)',
  'function redeem(uint256,address,address) returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function convertToAssets(uint256) view returns (uint256)',
  'function maxRedeem(address) view returns (uint256)',
];

const isWant = (r) =>
  terminalState.lendWant === 'USDT' ? isUsdt(r.asset.symbol) : r.asset.symbol === terminalState.lendWant;
// Small or illiquid markets can post huge APYs; only list ones with $1M+ deposited that could pay your amount back right now.
const MIN_TVL = 1e6;
const fits = (r, amt) =>
  (r.roomUsd == null || r.roomUsd >= amt) &&
  (r.liquidityUsd == null || r.liquidityUsd >= amt) &&
  (r.tvlUsd == null || r.tvlUsd >= MIN_TVL);
const lendList = () => {
  const amt = +$('lendAmt').value || 0;
  return (data.lend || []).filter(
    (r) =>
      isWant(r) && (!terminalState.lendChain || String(r.chainId) === terminalState.lendChain) && fits(r, amt),
  );
};
const units = (v, d, max = 2) =>
  (+ethers.formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });

function renderLend() {
  if (document.body.dataset.view !== 'lend') return;
  const all = data.lend || [],
    matches = lendList(),
    incentives = matches.filter(hasMerkl),
    list = terminalState.merklOnly ? incentives : matches,
    selected = terminalState.lendKey ? list.find((r) => mkey(r) === terminalState.lendKey) : list[0],
    amt = +$('lendAmt').value || 0,
    sym = terminalState.lendWant;
  $('lendStatRate').textContent = list.length ? pct(list[0].apy) : '—';
  $('lendStatMkts').textContent = all.length || '—';
  $('lendStatNets').textContent = new Set(all.map((r) => r.chainId)).size || '—';

  const filter = $('lendMerkl');
  filter.hidden = FORK;
  filter.disabled = terminalState.busy;
  filter.setAttribute('aria-pressed', String(terminalState.merklOnly));
  filter.textContent = 'Merkl rewards · ' + incentives.length;
  const empty =
    terminalState.merklOnly && !incentives.length
      ? 'No matching Merkl campaigns. Change the filters or turn off Merkl rewards.'
      : '';
  $('lendBest').innerHTML = empty
    ? '<p class="empty">' + empty + '</p>'
    : selected
      ? `
    <div class="q-top"><span>${terminalState.lendKey ? 'Selected market' : 'Best rate'}</span><span>${esc(amt.toLocaleString())} ${esc(selected.asset.symbol)}</span></div>
    <div class="q-main"><div class="q-apy num fire">${pct(selected.apy)}</div>
      <div class="q-who"><b>${esc(selected.protocol)}</b><span>${esc(selected.market)} · ${esc(selected.chain)}</span></div></div>
    ${merklRate(selected)}
    <dl class="facts">
      <div><dt>Base earnings per year</dt><dd class="num">${money(amt * selected.apy)}</dd></div>
      <div><dt>Per month</dt><dd class="num">${money((amt * selected.apy) / 12)}</dd></div>
      <div><dt>Total deposits</dt><dd class="num">${fmtUsd(selected.tvlUsd)}</dd></div>
      <div><dt>Withdrawable now</dt><dd class="num">${fmtUsd(selected.liquidityUsd)}</dd></div>
    </dl>
    ${selected.protocol === 'Morpho' ? `<p class="note">A curated Morpho vault: the curator picks which loans it funds. Higher yields usually mean riskier loans.</p>` : ''}
    <button class="cta" ${terminalState.busy || !(amt > 0) ? 'disabled' : ''}>${terminalState.busy ? 'Waiting for your wallet…' : !(amt > 0) ? 'Enter an amount' : `Deposit ${esc(amt.toLocaleString())} ${esc(selected.asset.symbol)} on ${esc(selected.protocol)}`}</button>
    <button type="button" class="link fund-link" ${terminalState.busy ? 'disabled' : ''}>Deposit from another network</button>
    <p class="fine">One confirmation in wallets that batch, two otherwise (approve, deposit). Withdraw any time the market has liquidity.</p>`
      : terminalState.lendKey
        ? '<p class="empty">The selected market is unavailable for this amount. Change the amount or select another market.</p>'
        : `<p class="empty">${all.length ? `No market takes ${esc(amt.toLocaleString())} ${esc(sym)}${terminalState.lendChain ? ' on this network' : ''}. Try a smaller amount${terminalState.lendChain ? ' or all networks' : ''}.` : 'Checking every market for the best rate…'}</p>`;

  if (selected) {
    $('lendBest').querySelector('.cta').onclick = () => deposit(selected);
    $('lendBest').querySelector('.fund-link').onclick = () =>
      openFunding(Funding.lend(selected), $('lendAmt').value);
  }

  $('lendCount').textContent = list.length ? `· ${list.length}` : '';
  const select = (market) => {
    if (terminalState.busy) return;
    terminalState.lendKey = mkey(market);
    renderLend();
    $('lendBest').focus({ preventScroll: true });
    $('lendBest').scrollIntoView({ block: 'nearest' });
  };
  lendStore.set({ list, selected, empty, amount: amt, busy: terminalState.busy, select, merklRate });

  // network picker: each network's best rate for this stablecoin and amount, best first
  const ids = [...new Map(all.map((r) => [String(r.chainId), r.chain])).entries()];
  const bestOn = (id) => {
    const rs = (terminalState.merklOnly ? all.filter(hasMerkl) : all).filter(
      (r) => isWant(r) && (!id || String(r.chainId) === id) && fits(r, amt),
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
      rate: o.rate != null ? (o.v ? 'up to ' : 'best ') + pct(o.rate) : 'No market',
    })),
    cur.v,
  );
  $('lendStatus').innerHTML =
    `Updated ${data.updatedAt ? new Date(data.updatedAt).toLocaleTimeString() : '—'} · refreshes every minute`;
  renderDeposits();
}

$('lendMerkl').onclick = () => {
  terminalState.merklOnly = !terminalState.merklOnly;
  if (terminalState.merklOnly && !lendList().some((r) => mkey(r) === terminalState.lendKey && hasMerkl(r)))
    terminalState.lendKey = null;
  renderLend();
};
$('lendAmt').oninput = renderLend;
document.querySelectorAll('#lendSeg button').forEach(
  (b) =>
    (b.onclick = () => {
      if (terminalState.lendWant !== b.dataset.v) terminalState.lendKey = null;
      terminalState.lendWant = b.dataset.v;
      document.querySelectorAll('#lendSeg button').forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-checked', x === b);
      });
      renderLend();
    }),
);
$('lendDD').onchange = () => {
  terminalState.lendKey = null;
  terminalState.lendChain = $('lendDD').value;
  renderLend();
};
$('refreshDep').onclick = () => loadDeposits();

async function deposit(r) {
  if (!terminalState.account) return connect();
  const amtStr = $('lendAmt').value,
    sym = r.asset.symbol;
  if (!(+amtStr > 0)) return log('Enter an amount to deposit.', 'bad');
  terminalState.busy = true;
  renderLend();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress(),
      amt = ethers.parseUnits(amtStr, r.asset.decimals),
      tok = new ethers.Contract(r.asset.address, ERC20, s);
    const have = await tok.balanceOf(me);
    if (have < amt)
      throw new Error(`You have ${units(have, r.asset.decimals)} ${sym} on ${r.chain}, not ${amtStr}.`);
    log(`Depositing ${amtStr} ${sym} into ${r.protocol} ${r.market} on ${r.chain}`);
    validateMarket(r);
    await openBatch(r.chainId, s);
    const to = r.tx.kind === 'aave' ? r.tx.pool : r.tx.vault;
    await approve(tok, to, amt, sym);
    await (r.tx.kind === 'aave'
      ? send(`Deposit ${sym}`, new ethers.Contract(to, POOL, s), 'supply', [r.asset.address, amt, me, 0])
      : send(`Deposit ${sym}`, new ethers.Contract(to, VAULT, s), 'deposit', [amt, me]));
    await flushBatch('Deposit');
    terminalState.busy = false;
    log(`Done. ${amtStr} ${sym} is earning ${pct(r.apy)} on ${r.protocol}.`, 'ok');
    $('tab-deposits').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderLend();
  await loadDeposits();
}

// Deposits for `me` on one chain; p is any provider for that chain (wallet for My deposits, public RPC for Home).
async function scanDeposits(p, chainId, me) {
  const found = [];
  await Promise.all(
    (data.lend || [])
      .filter((r) => r.chainId === chainId)
      .map(async (r) => {
        if (r.tx.kind === 'aave') {
          const a = (await new ethers.Contract(r.tx.pool, POOL, p).getReserveData(r.asset.address)).aToken;
          const assets = await new ethers.Contract(a, ERC20, p).balanceOf(me);
          if (assets > 0n) found.push({ r, assets, receipt: a });
        } else {
          const v = new ethers.Contract(r.tx.vault, VAULT, p),
            shares = await v.balanceOf(me);
          const assets = shares > 0n ? await v.convertToAssets(shares) : 0n;
          if (assets > 0n) found.push({ r, shares, assets, receipt: r.tx.vault });
        }
      }),
  );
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
    $('depChain').textContent = `on ${chainLabel(chainId)}`;
    const found = await scanDeposits(p, chainId, owner);
    if (revision !== terminalState.walletRevision) return;
    terminalState.deposits = found;
  } catch (e) {
    log('Could not load deposits: ' + userError(e), 'bad');
  }
  renderDeposits();
}

function renderDeposits() {
  $('deposits').innerHTML = !terminalState.account
    ? '<p class="empty">Connect your wallet to see your deposits and withdraw them. <button class="link" data-action="connect">Connect wallet</button></p>'
    : !terminalState.deposits.length
      ? '<p class="empty">No deposits on this network. Deposited elsewhere? Switch network in your wallet.</p>'
      : terminalState.deposits
          .map(
            (d, i) => `<div class="loan">
        <div><b>${esc(d.r.protocol)}</b><small>${esc(d.r.chain)} · ${esc(d.r.market)}</small></div>
        <div><small>Deposited, with interest</small><b class="num">${units(d.assets, d.r.asset.decimals, 4)} ${esc(d.r.asset.symbol)}</b></div>
        <div><small>Earning</small><b class="num">${pct(d.r.apy)}</b></div>
        <button class="btn btn-sm" data-w="${i}" ${terminalState.busy ? 'disabled' : ''}>Withdraw all</button></div>`,
          )
          .join('');
  document
    .querySelectorAll('button[data-w]')
    .forEach((b) => (b.onclick = () => withdrawDeposit(terminalState.deposits[+b.dataset.w])));
}

async function withdrawDeposit(d) {
  const { r } = d,
    sym = r.asset.symbol;
  terminalState.busy = true;
  renderLend();
  renderDeposits();
  try {
    await switchChain(r.chainId);
    const s = await signer(),
      me = await s.getAddress();
    log(`Withdrawing ${units(d.assets, r.asset.decimals, 4)} ${sym} from ${r.protocol} ${r.market}`);
    validateMarket(r);
    await openBatch(r.chainId, s);
    if (r.tx.kind === 'aave')
      await send(`Withdraw ${sym}`, new ethers.Contract(r.tx.pool, POOL, s), 'withdraw', [
        r.asset.address,
        MAX,
        me,
      ]);
    else {
      const v = new ethers.Contract(r.tx.vault, VAULT, s),
        max = await v.maxRedeem(me);
      // maxRedeem rounds down (Morpho vaults report a few wei under the balance), so within 0.01% take it as "all".
      // Further below means the vault lent the rest out and can't pay it back right now.
      if (max < d.shares - d.shares / 10000n)
        throw new Error(
          `${r.market} can only pay out ${units(await v.convertToAssets(max), r.asset.decimals)} ${sym} right now (the rest is lent out). Try again later.`,
        );
      await send(`Withdraw ${sym}`, v, 'redeem', [max < d.shares ? max : d.shares, me, me]);
    }
    await flushBatch('Withdraw');
    terminalState.busy = false;
    log(`Withdrawn. ${sym} is back in your wallet.`, 'ok');
  } catch (e) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(e), 'bad');
  }
  terminalState.busy = false;
  renderLend();
  await loadDeposits();
}

export { loadDeposits, renderLend, renderDeposits, scanDeposits, fits, lendList };
