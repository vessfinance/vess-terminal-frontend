import { balanceUsd } from './format.js';
import { networkBalance } from './balances.js';
import { merklRewards, renderMerkl } from './merkl.js';
import { setPicker } from './picker.js';
import { ethers } from 'ethers';
import {
  data,
  isUsdt,
  FORK,
  scanLoans,
  same,
  chainLabel,
  esc,
  pct,
  fmtUsd,
  candidates,
  selectBorrowMarket,
  levelOf,
  money,
  eth,
  gauge,
  levOk,
  switchChain,
  loadPositions,
  log,
  lev,
  mkey,
} from './app.js';
import { RPCS, rpcProvider, measure } from './runtime.js';
import { scanDeposits, fits, lendList } from './lend.js';
import { scanPT, ptState, ptStats, ptS, ptKey } from './pt.js';
import { Portfolio } from './portfolio.js';
import { walletProvider, connect } from './wallet.js';
import { terminalState } from './state.js';
import { loadAgg } from './perps.js';
import { fxFetchPositions, fxTok, fxAmtOf, TENOR_NAME, fxDate } from './fixed.js';
import { marketJson } from './options.js';
import { $, features } from './shared.js';
import { levStats } from './lev.js';
import { fmtAmt } from './swap.js';
import { holdingsStore } from './stores.js';

const isStable = (sym) => /^USD/.test(sym);
const usdOf = (sym, amt) => (isStable(sym) ? amt : /ETH$/.test(sym) ? amt * (data.ethUsd || 0) : 0);
const emptyHome = (owner) => ({
  owner,
  chains: {},
  index: [],
  exchanges: [],
  fixed: [],
  vaults: [],
  issues: new Set(),
  tab: 'all',
  ids: [],
  loading: false,
});
let home = emptyHome(null);
function homeDirty() {
  home.dirty = true;
}
const portfolioMoney = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function scanChain(id, owner, catalog) {
  const urls = FORK ? ['wallet'] : RPCS[id] || [];
  const c = { loans: [], deposits: [], tokens: [], pt: [] };
  const sources = {
    loans: (p) => scanLoans(p, id, owner),
    deposits: (p) => scanDeposits(p, id, owner),
    pt: async (p) => (await scanPT(p, id, owner)).pos,
    tokens: async (p) => Portfolio.wallet(p, id, owner, (await catalog)[id] || []),
  };
  // Retry only failed sources. A failed market call must not erase this chain's wallet.
  for (const url of urls) {
    const p = url === 'wallet' ? new ethers.BrowserProvider(walletProvider()) : rpcProvider(url, id);
    try {
      await Promise.all(
        Object.entries(sources).map(async ([key, read]) => {
          try {
            if (key === 'tokens') await catalog;
            const result = await Portfolio.timeout(read(p), 11000);
            c[key] = key === 'tokens' ? result.list : result;
            if (!result.partial) delete sources[key];
          } catch {
            /* retry on the next endpoint */
          }
        }),
      );
    } finally {
      p.destroy?.();
    }
    if (!Object.keys(sources).length) break;
  }
  c.missing = Object.keys(sources);
  return c;
}

// Lockstep vaults: shares at the current mark, plus USDC on its way in or out.
async function scanVaults(owner, add, warn) {
  const { vaults } = await marketJson('/api/yield/lockstep');
  if (!vaults) throw Error('Vaults unavailable');
  if (vaults.partial) warn('some Lockstep vaults');
  const { vaultBalance } = await import('./yieldVaults.js');
  await Promise.all(
    vaults.rows.map(async (v) => {
      try {
        const b = await Portfolio.timeout(vaultBalance(v, owner), 11000);
        const shares = +b.shares + +b.pendingRedeem + +b.claimShares;
        const usdc = +b.pendingDeposit + +b.claimAssets;
        if (shares || usdc) add({ v, b, shares, usd: shares * v.price + usdc });
      } catch {
        warn(v.name + ' vault');
      }
    }),
  );
}

async function loadHome() {
  const owner = terminalState.account;
  if (!owner) return;
  const started = performance.now();
  const run = emptyHome(owner);
  run.tab = home.tab;
  run.scope = home.scope;
  run.loading = true;
  run.ids = FORK ? [1] : Object.keys(RPCS).map(Number);
  home = run;
  // Ignore late responses from previous refreshes and wallets.
  const paint = () => {
    if (run !== home || terminalState.account !== owner || run.frame) return;
    if (
      !run.firstPosition &&
      (run.exchanges.length ||
        run.fixed.length ||
        run.vaults.length ||
        Object.values(run.chains).some((c) => c.loans.length || c.deposits.length || c.pt.length))
    ) {
      run.firstPosition = true;
      measure('vess.first-position', started);
    }
    run.frame = requestAnimationFrame(() => {
      run.frame = null;
      if (run === home && terminalState.account === owner) renderHome();
    });
  };
  const warn = (name) => run.issues.add(name);
  const add = (row) => {
    run.exchanges.push(row);
    paint();
  };
  const tasks = [features.initialRates];
  if (!FORK) {
    merklRewards(owner)
      .catch(() => null)
      .then((rows) => {
        run.rewards = rows;
        paint();
      });
    run.discovery = Portfolio.discover(
      owner,
      (t) => {
        run.index.push(t);
        paint();
      },
      warn,
    );
    const markets = loadAgg();
    tasks.push(
      Portfolio.earlyBalances(owner, (t) => {
        if (!run.index.some((v) => v.chainId === t.chainId && same(v.address, t.address))) run.index.push(t);
        paint();
      }).catch(() => warn('Initial token balances')),
      scanVaults(
        owner,
        (row) => {
          run.vaults.push(row);
          paint();
        },
        warn,
      ).catch(() => warn('Lockstep vaults')),
      Portfolio.derive(owner, add, warn).catch(() => warn('Derive')),
      Portfolio.hyper(owner, add, warn, markets).catch(() => warn('Hyperliquid')),
      Portfolio.pools(owner, add, warn, markets).catch(() => warn('GMX and gTrade')),
      run.discovery
        .then(() => Portfolio.priceMissing(run.index))
        .then(paint)
        .catch(() => warn('Token index')),
      Portfolio.timeout(
        fxFetchPositions(owner, (name) => warn('Fixed rates on ' + name)),
        95000,
      )
        .then((rows) => {
          run.fixed = rows;
          paint();
        })
        .catch(() => warn('Fixed rates')),
    );
  }
  const catalog = FORK
    ? {}
    : marketJson('/api/portfolio/tokens').catch(() => {
        warn('Token prices and discovery');
        return {};
      });
  if (run !== home || terminalState.account !== owner) return;
  for (const id of run.ids)
    tasks.push(
      scanChain(id, owner, catalog)
        .then(async (c) => {
          run.chains[id] = c;
          if (c.missing.length) warn(chainLabel(id) + ' (' + c.missing.join(', ') + ')');
          paint();
          if (!FORK && run === home && terminalState.account === owner && c.tokens.length) {
            await Portfolio.priceMissing(c.tokens);
            paint();
          }
        })
        .catch(() => warn(chainLabel(id))),
    );
  run.ready = Promise.all(tasks);
  await run.ready;
  run.catalog = await catalog;
  if (run === home) measure('vess.home-scan', started);
  run.loading = false;
  run.at = new Date();
  paint();
}

function homeItems(want) {
  const P = data.ethUsd || 0,
    items = [];
  for (const [id, c] of Object.entries(home.chains)) {
    if (c.err || (want && want !== id)) continue;
    for (const e of c.loans) {
      const r = e.r,
        col = +ethers.formatUnits(e.col, r.collateral.decimals),
        debt = +ethers.formatUnits(e.debt, r.asset.decimals);
      const st = levStats({ col, debt, P, lt: r.lt || r.ltv, colApy: r.colApy || 0, apy: r.apy });
      items.push({
        kind: 'loan',
        e,
        r,
        col,
        debt,
        st,
        supplied: col * P,
        colKey: r.tx.kind === 'aave' ? id + r.tx.pool : null,
        type: debt ? ['Loan', 'loan'] : ['Supply', 'dep'],
      }); // a plain borrow and a looped one look the same on-chain
    }
    for (const e of c.pt || []) {
      // PT loops: PT collateral valued by Morpho's oracle
      const r = e.r,
        s0 = ptState(r, e),
        st = ptStats(r, s0);
      items.push({
        kind: 'pt',
        e,
        r,
        col: s0.col,
        debt: s0.debt,
        st,
        supplied: s0.col * r.oraclePx,
        type: ['PT loop', 'lev'],
      });
    }
    for (const d of c.deposits)
      items.push({
        kind: 'deposit',
        e: d,
        r: d.r,
        supplied: +ethers.formatUnits(d.assets, d.r.asset.decimals),
        debt: 0,
        type: ['Deposit', 'dep'],
      });
  }
  for (const p of home.fixed.filter((p) => !want || String(p.chain_id) === want)) {
    // fixed-rate positions: values in the loan token
    const t = fxTok(p.token, p.chain_id),
      now = fxAmtOf(p.balance?.current_value, t),
      lend = p.side === 'lend';
    const collateral = (p.collateral || []).map((c) => {
      const token = fxTok(c.token, p.chain_id);
      return { ...token, amt: fxAmtOf(c.amount, token), usd: usdOf(t.symbol, fxAmtOf(c.value_in_loan, t)) };
    });
    const supplied = lend ? usdOf(t.symbol, now) : collateral.reduce((a, c) => a + c.usd, 0);
    items.push({
      kind: 'fixed',
      p,
      t,
      lend,
      now,
      collateral,
      supplied,
      debt: lend ? 0 : usdOf(t.symbol, now),
      type: [lend ? 'Fixed lend' : 'Fixed borrow', lend ? 'dep' : 'loan'],
    });
  }
  for (const { v, b, shares, usd } of home.vaults) {
    const chainId = v.chain === 'Ethereum' ? 1 : 42161;
    if (want && want !== String(chainId)) continue;
    const symbol = v.slug === 'orchard' ? 'orchardUSDC' : 'lockstepUSDC';
    items.push({
      kind: 'vault',
      v,
      b,
      r: { chainId, protocol: 'Lockstep ' + v.name, collateral: { symbol, address: v.contract } },
      col: shares || null,
      debt: 0,
      supplied: usd,
      type: ['Vault', 'dep'],
    });
  }
  return items;
}

function renderComparisons(items) {
  const ideas = Portfolio.comparisons(items, data, fits);
  $('hIdeas').hidden = !ideas.length;
  $('hMatches').innerHTML = ideas
    .map(
      ({ loan, amount, current: a, target: b, saving }, i) =>
        `<div class="comparison">
      <div><small>${esc(a.chain)} · ${esc(fmtAmt(amount))} ${esc(a.asset.symbol)} ${loan ? 'borrowed' : 'supplied'}</small>
        <b>${esc(a.protocol)} ${pct(a.apy)} → ${esc(b.protocol)} ${pct(b.apy)} APY</b>
        <small>${esc(b.market)} · Liquidity ${fmtUsd(a.liquidityUsd)} → ${fmtUsd(b.liquidityUsd)}</small>
        ${loan ? `<small>Liquidation threshold ${pct(a.lt)} → ${pct(b.lt)} · Collateral yield ${pct(a.colApy)} → ${pct(b.colApy)}</small>` : ''}
      </div>
      <div><small>${loan ? 'Estimated savings' : 'Additional yield'}</small><b class="saving num">${portfolioMoney(saving)}/yr</b></div>
      <button type="button" class="btn btn-sm" data-review="${i}">Review ${esc(b.protocol)}</button>
    </div>`,
    )
    .join('');
  $('hMatches')
    .querySelectorAll('[data-review]')
    .forEach(
      (button) =>
        (button.onclick = () => {
          const { loan, target, amount, col } = ideas[+button.dataset.review];
          const symbol = isUsdt(target.asset.symbol) ? 'USDT' : 'USDC';
          if (loan) {
            selectBorrowMarket(target, amount, col);
          } else {
            $('lendAmt').value = amount;
            terminalState.lendWant = symbol;
            terminalState.lendChain = String(target.chainId);
            terminalState.lendKey = mkey(target);
            terminalState.merklOnly = false;
            document.querySelectorAll('#lendSeg button').forEach((b) => {
              b.classList.toggle('on', b.dataset.v === symbol);
              b.setAttribute('aria-checked', String(b.dataset.v === symbol));
            });
          }
          location.hash = loan ? '#borrow' : '#lend';
          // Point to this exact market, even if another row tops the unfiltered APY list.
          requestAnimationFrame(() => {
            const index = (loan ? candidates() : lendList()).indexOf(target);
            const row = $(loan ? 'rows' : 'lendRows').children[index];
            if (!row) return;
            row.scrollIntoView({ block: 'center' });
            row.animate([{ backgroundColor: 'rgba(135,203,170,.34)' }, { backgroundColor: 'transparent' }], 3500);
          });
        }),
    );
}

function renderHome() {
  if (home.owner !== terminalState.account) {
    home = emptyHome(terminalState.account);
    $('hChain').value = '';
    $('hChain').disabled = !terminalState.account;
    $('hChain').textContent = 'All networks & exchanges';
  }
  const view = document.body.dataset.view;
  if (view !== 'home' || !terminalState.account) return;
  const panel = $('homeView');
  if (!home.loading && (!home.at || home.dirty)) loadHome();
  $('hRefresh').disabled = home.loading;
  $('hRewards').hidden = !!FORK || $('hChain').value === 'exchanges';
  if (!$('hRewards').hidden) renderMerkl(terminalState.account, home.rewards, $('hChain').value);
  if (home.loading) {
    $('hState').textContent = 'Reading balances… ' + Object.keys(home.chains).length + '/' + home.ids.length;
    $('hIdeas').hidden = true;
    $('hTabs').replaceChildren();
    $('hRows').innerHTML = '<tr><td colspan="7"><span class="pf-shimmer"></span></td></tr>';
    holdingsStore.set(null);
    return;
  }
  $('hState').textContent = 'Updated ' + home.at.toLocaleTimeString();
  // vault shares count as positions, not as wallet tokens
  const all = Portfolio.merge(home.index, home.chains).filter(
    (t) => !home.vaults.some(({ v }) => t.address && same(t.address, v.contract)),
  );
  const sel = $('hChain'),
    cur = sel.value;
  const nets = new Set([
    ...home.ids.map(String),
    ...(home.rewards || []).map((r) => String(r.chainId)),
    ...all.map((t) => String(t.chainId)),
    ...home.fixed.map((p) => String(p.chain_id)),
  ]);
  const positions = homeItems('');
  const breakdown = Portfolio.breakdown(all, [], positions);
  const choices = [...nets]
    .sort((a, b) => chainLabel(+a).localeCompare(chainLabel(+b)))
    .map((id) => {
      const rows = breakdown.filter((t) => String(t.chainId) === id);
      const summary = networkBalance(rows);
      return { value: id, network: +id, label: chainLabel(+id), ...summary };
    });
  const exchangeTotal = home.exchanges.reduce((s, t) => s + (t.usd ?? 0), 0);
  const total = breakdown.reduce((s, t) => s + (t.usd ?? 0), exchangeTotal);
  choices.unshift({ value: '', label: 'All networks & exchanges', hint: balanceUsd(total) });
  if (!FORK) choices.push({ value: 'exchanges', label: 'Exchanges only', hint: balanceUsd(exchangeTotal) });
  sel.disabled = false;
  setPicker(sel, choices, cur, new Map());
  const want = sel.value,
    items = positions.filter((x) => !want || String(x.p?.chain_id ?? x.r.chainId) === want);
  const toks = all.filter((t) => !want || String(t.chainId) === want);
  const venues =
    !want || want === 'exchanges' ? home.exchanges.slice().sort((a, b) => (b.usd || 0) - (a.usd || 0)) : [];
  const balances = Portfolio.breakdown(toks, venues, items);

  renderComparisons(items);
  const sum = (rows) => rows.reduce((a, t) => a + (t.usd ?? 0), 0);
  const supplied = sum(balances.filter((t) => t.kind === 's'));
  const borrowed = items.reduce((a, x) => a + x.debt, 0),
    wallet = sum(toks),
    exchange = sum(venues);
  const net = wallet + exchange + supplied - borrowed;
  const missing = [...toks, ...venues].filter((t) => t.usd == null).length;
  const notes = [];
  if (home.issues.size) notes.push('Incomplete data for ' + [...home.issues].join(', ') + '. Refresh to retry.');
  if (missing)
    notes.push(missing + ' unpriced balance' + (missing === 1 ? '' : 's') + ' excluded from net worth.');
  if (terminalState.account && want !== 'exchanges' && !data.rates.length) notes.push('Credit markets pending.');
  const showExchanges = !FORK && (!want || want === 'exchanges');
  holdingsStore.set({
    balances: balances.map((t) => ({ ...t, icon: Portfolio.icon(t, home.catalog) })),
    want,
    venues,
    notes,
    wallet,
    exchange,
    supplied,
    borrowed,
    net,
    showExchanges,
    issues: home.issues.size,
  });
  $('hRows').closest('section').hidden = want === 'exchanges';
  panel.classList.toggle('no-exchanges', !showExchanges);

  // positions
  const tabs = [
    ['all', 'All', items],
    ['loan', 'Loans', items.filter((x) => x.type[1] !== 'dep')],
    ['deposit', 'Deposits', items.filter((x) => x.type[1] === 'dep')],
  ];
  $('hTabs').innerHTML = tabs
    .map(
      ([k, t, l]) =>
        `<button role="tab" aria-controls="homePositions" aria-selected="${home.tab === k}" tabindex="${home.tab === k ? 0 : -1}" type="button" data-t="${k}" class="${home.tab === k ? 'on' : ''}">${t}<em>${l.length}</em></button>`,
    )
    .join('');
  const shown = tabs.find((t) => t[0] === home.tab)[2];
  $('hRows').innerHTML = !shown.length
    ? `<tr><td colspan="7" class="empty">No ${home.tab === 'all' ? 'loans or deposits' : home.tab === 'loan' ? 'loans' : 'deposits'} yet${want ? ' on this network' : ''}. <a class="link" href="#lend">Earn on stablecoins</a> or <a class="link" href="#borrow">borrow against ETH</a>.</td></tr>`
    : shown
        .map((x, i) => {
          const r = x.r,
            lv = x.st && x.debt ? levelOf(x.st.used) : null;
          if (x.kind === 'fixed')
            return `<tr>
          <td class="proto"><b>Morpho Midnight</b><span>${esc(TENOR_NAME[x.p.chain_id] || x.p.chain_id)} · matures ${x.p.matures_at ? fxDate(x.p.matures_at) : '—'}</span></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${money(x.supplied)}<br><small class="muted">${x.lend ? esc(x.t.symbol) : esc(x.collateral.map((t) => t.symbol).join(' + ') || 'collateral')}</small></td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(x.t.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${x.p.health ? `<span class="num lv-${x.p.health.is_healthy ? 'safe' : 'over'}">${x.p.health.is_healthy ? 'healthy' : 'at risk'}</span>` : '—'}</td>
          <td class="r num hide-sm">fixed</td>
          <td class="r"><span class="acts"><button class="btn btn-sm" data-h="${i}" data-go="fixed">Manage</button></span></td></tr>`;
          if (x.kind === 'vault') {
            const { v, b } = x;
            const state =
              +b.claimShares || +b.claimAssets
                ? 'Ready to claim'
                : +b.pendingDeposit
                  ? 'Deposit waiting to settle'
                  : +b.pendingRedeem
                    ? 'Withdrawal waiting to settle'
                    : 'USDC vault';
            return `<tr>
          <td class="proto"><b>${esc(r.protocol)}</b><span>${esc(v.chain)} · ${state}</span></td>
          <td class="hide-sm"><span class="type dep">VAULT</span></td>
          <td class="r num">${money(x.supplied)}<br><small class="muted">${x.col ? fmtAmt(x.col) + ' ' + esc(r.collateral.symbol) : 'USDC'}</small></td>
          <td class="r num hide-sm">—</td>
          <td class="hide-sm hide-md used">—</td>
          <td class="r num hide-sm" title="Annualized at recent average funding, before fees">${v.estApy30 == null ? '—' : pct(v.estApy30)}</td>
          <td class="r"><span class="acts"><a class="btn btn-sm" href="#yield/vaults/${esc(v.slug)}">Manage</a></span></td></tr>`;
          }
          return `<tr>
          <td class="proto"><b>${esc(r.protocol)}</b><span>${esc(chainLabel(r.chainId))} · ${esc(r.market)}</span></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${x.kind !== 'deposit' ? `${x.kind === 'pt' ? fmtAmt(x.col) : eth(x.col)} ${esc(r.collateral.symbol)}<br><small class="muted">${money(x.supplied)}</small>` : `${money(x.supplied)}<br><small class="muted">${esc(r.asset.symbol)}</small>`}</td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(r.asset.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${lv ? `<span class="mini" aria-hidden="true">${gauge(x.st.used, 5)}</span><span class="num lv-${lv}">${Math.round(x.st.used * 100)}%</span>` : '—'}</td>
          <td class="r num hide-sm ${x.kind !== 'deposit' && x.debt && x.st.netApy < 0 ? 'neg' : 'pos'}">${x.kind !== 'deposit' ? (x.debt ? (x.st.netApy >= 0 ? '+' : '') + pct(x.st.netApy) : '+' + pct(r.colApy || 0)) : '+' + pct(r.apy)}</td>
          <td class="r"><span class="acts">${
            x.kind === 'pt'
              ? `<button class="btn btn-sm" data-h="${i}" data-go="pt">${x.r.expired ? 'Redeem' : 'Manage'}</button>`
              : x.kind === 'deposit'
                ? `<button class="btn btn-sm" data-h="${i}" data-go="lend">Withdraw</button>`
                : `<button class="btn btn-sm" data-h="${i}" data-go="borrow">${x.debt ? 'Repay' : 'Withdraw'}</button>${levOk(r) ? `<button class="btn btn-sm" data-h="${i}" data-go="lev">Leverage</button>` : ''}`
          }</span></td></tr>`;
        })
        .join('');
  document.querySelectorAll('#hTabs button').forEach(
    (b) =>
      (b.onclick = () => {
        home.tab = b.dataset.t;
        renderHome();
        $('hTabs').querySelector('[aria-selected=true]').focus();
      }),
  );
  document
    .querySelectorAll('button[data-h]')
    .forEach((b) => (b.onclick = () => homeManage(shown[+b.dataset.h], b.dataset.go)));
}

// Manage from Home: put the wallet on the position's network, then open the screen that changes it.
async function homeManage(x, go) {
  if (go === 'fixed') {
    location.hash = '#fixed';
    return;
  } // fixed-rate actions switch network themselves
  try {
    if (terminalState.account && x.r.chainId !== terminalState.walletChainId) {
      await switchChain(x.r.chainId);
      await loadPositions();
    }
  } catch (e) {
    return log(e.message, 'bad');
  }
  if (go === 'pt') {
    ptS.key = ptKey(x.r);
    ptS.tab = 'adjust';
    location.hash = '#pt';
  } else if (go === 'lev') {
    lev.key = mkey(x.r);
    lev.tab = 'adjust';
    location.hash = '#leverage';
  } else if (go === 'lend') {
    location.hash = '#lend';
    setTimeout(() => $('tab-deposits').scrollIntoView({ behavior: 'smooth' }), 50);
  } else {
    location.hash = '#borrow';
    setTimeout(() => $('tab-positions').scrollIntoView({ behavior: 'smooth' }), 50);
  }
}

$('hChain').onchange = () => {
  $('hBalances').scrollTop = 0;
  renderHome();
};
$('hRefresh').onclick = () => {
  if (terminalState.account) {
    homeDirty();
    renderHome();
  } else connect();
};

export { renderHome, homeDirty, usdOf, home, portfolioMoney };
