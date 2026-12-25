import { ethers } from 'ethers';
import { RPCS, venueFetch } from './runtime.js';
import { ERC20, same, data, chainLabel } from './app.js';
import { OPTV } from './optvenues.js';
import { fmtAmt, isNative, trustedLogo } from './swap.js';
import { HL } from './hl.js';
import { gmxPositions, gnsPositions } from './venues.js';
import { usdOf } from './home.js';
import { targetOf } from './lenders.js';

// Read-only portfolio sources. Keep exchange equity separate from wallet tokens and credit positions.
const Portfolio = (() => {
  // Start these direct wallet reads even if the token catalog or the index is down.
  const fluid = '0x61e030a56d33e8260fdd81f03b162a79fe3449cd';
  const core = {
    1: { USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', FLUID: '0x6f40d4a6237c257fff2db00fa0510deeecd303eb' },
    10: { USDC: '0x0b2c639c533813f4aa9d7837caf62653d097ff85' },
    56: { USDC: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', FLUID: fluid },
    137: { USDC: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359' },
    8453: { USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', FLUID: fluid },
    9745: { FLUID: fluid },
    42161: { USDC: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', FLUID: fluid },
  };
  function coreTokens(chainId) {
    return Object.entries(core[chainId] || {}).map(([symbol, address]) => ({
      symbol,
      address,
      chainId,
      decimals: symbol === 'USDC' && chainId !== 56 ? 6 : 18,
    }));
  }
  const trustChains = {
    1: 'ethereum',
    10: 'optimism',
    56: 'smartchain',
    137: 'polygon',
    8453: 'base',
    42161: 'arbitrum',
    42220: 'celo',
    43114: 'avalanchec',
    59144: 'linea',
  };
  function icon(t, catalog) {
    if (t.symbol === 'ETH' && t.address === ethers.ZeroAddress) return '/coin-eth.png';
    const contract = core[t.chainId]?.[t.symbol];
    if (typeof contract === 'string' && t.address?.toLowerCase() === contract)
      return '/coin-' + t.symbol.toLowerCase() + '.png';
    const address = t.address?.toLowerCase();
    const token = catalog?.[t.chainId]?.find((x) => x.address.toLowerCase() === address);
    if (!token) return null;
    if (trustedLogo(token.logoURI)) return token.logoURI;
    const chain = trustChains[t.chainId];
    if (!chain || address === ethers.ZeroAddress || !ethers.isAddress(address)) return null;
    return (
      'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/' +
      chain +
      '/assets/' +
      ethers.getAddress(address) +
      '/logo.png'
    );
  }
  async function earlyBalances(owner, add) {
    await Promise.all(
      Object.keys(core).map(async (key) => {
        const id = Number(key);
        const p = new ethers.JsonRpcProvider(RPCS[id][0], id, { staticNetwork: true });
        try {
          await Promise.allSettled(
            coreTokens(id).map(async (t) => {
              const raw = await timeout(new ethers.Contract(t.address, ERC20, p).balanceOf(owner), 4800);
              if (raw > 0n) {
                const exact = ethers.formatUnits(raw, t.decimals),
                  amt = +exact;
                add({ ...t, exact, amt, usd: t.symbol === 'USDC' ? amt : null });
              }
            }),
          );
        } finally {
          p.destroy();
        }
      }),
    );
  }
  function number(value) {
    if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value)))
      throw Error('Missing value');
    return Number(value);
  }
  async function timeout(promise, ms = 15000) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Timed out')), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function parallel(list, limit, read) {
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(limit, list.length) }, async () => {
        while (i < list.length) await read(list[i++]);
      }),
    );
  }

  async function derive(owner, add, warn) {
    const result = await timeout(OPTV.deriveCall('public/get_subaccounts', { wallet: owner }));
    if (!same(result.wallet, owner) || !Array.isArray(result.subaccount_ids)) throw Error('Wrong wallet');
    await parallel([...new Set(result.subaccount_ids)], 4, async (id) => {
      try {
        const sub = await timeout(OPTV.deriveCall('public/margin_watch', { subaccount_id: id }));
        if (id !== sub.subaccount_id) throw Error('Wrong subaccount');
        const usd = number(sub.subaccount_value);
        const tokens = sub.collaterals
          .filter((t) => +t.amount)
          .map((t) => ({
            symbol: t.asset_name,
            amt: +t.amount,
            usd: t.mark_value == null ? null : number(t.mark_value),
          }));
        const details = tokens.map((t) => fmtAmt(t.amt) + ' ' + t.symbol);
        if (sub.positions.length)
          details.push(sub.positions.length + ' open position' + (sub.positions.length === 1 ? '' : 's'));
        if (usd || details.length)
          add({ name: 'Derive · #' + id, detail: details.join(' · '), usd, tokens, positions: sub.positions });
      } catch {
        warn('Derive #' + id);
      }
    });
  }

  async function hyper(owner, add, warn, markets) {
    const user = owner.toLowerCase();
    const info = (type) => timeout(HL.info({ type, user }));
    const [mode, spot, vaults] = await Promise.allSettled([
      info('userAbstraction'),
      info('spotClearinghouseState'),
      info('userVaultEquities'),
    ]);
    try {
      const usd = vaults.value.reduce((a, v) => a + number(v.equity), 0);
      if (usd) add({ name: 'Hyperliquid', detail: 'Vault equity', usd });
    } catch {
      warn('Hyperliquid vaults');
    }
    const unified = typeof mode.value === 'string' && /unified|portfolio/i.test(mode.value);
    const open = (state) =>
      (state.assetPositions || []).map(({ position: p }) => ({
        id: p.coin,
        name: p.coin.split(':').pop(),
        size: +p.szi,
        leverage: +p.leverage?.value || null,
        margin: +p.marginUsed || 0,
        pnl: Number.isFinite(+p.unrealizedPnl) ? +p.unrealizedPnl : null,
      }));
    const dexList = async () => {
      const dexes = new Set(['']);
      try {
        const { rows, errors } = await markets;
        if (errors?.hl) warn('Hyperliquid HIP-3');
        for (const r of rows) if (r.v === 'hl' && r.dex) dexes.add(r.dex);
      } catch {
        warn('Hyperliquid HIP-3');
      }
      return [...dexes];
    };
    const stateOf = (dex) => timeout(HL.info({ type: 'clearinghouseState', user, ...(dex ? { dex } : {}) }));
    async function positionsOf() {
      const found = [];
      await parallel(await dexList(), 3, async (dex) => {
        try {
          found.push(...open(await stateOf(dex)));
        } catch {
          warn('Hyperliquid perps');
        }
      });
      return found;
    }
    const spotRead = (async () => {
      try {
        const balances = spot.value.balances.filter((t) => number(t.total));
        // Unified accounts keep all margin in spot. Show each position with its margin and the rest as free.
        const perps = unified ? await positionsOf() : [];
        const prices = new Map([[0, 1]]);
        if (balances.some((t) => t.token !== 0)) {
          try {
            const [meta, ctx] = await timeout(HL.info({ type: 'spotMetaAndAssetCtxs' }));
            for (const [i, pair] of meta.universe.entries()) {
              if (pair.tokens[1] === 0 && +ctx[i]?.markPx > 0) prices.set(pair.tokens[0], +ctx[i].markPx);
            }
          } catch {
            warn('Hyperliquid prices');
          }
        }
        for (const b of balances) {
          const price = prices.get(b.token);
          if (!price) warn('Hyperliquid prices');
          add({
            name: 'Hyperliquid',
            detail: fmtAmt(+b.total) + ' ' + b.coin,
            symbol: b.coin,
            amt: +b.total,
            usd: price ? price * +b.total : null,
            ...(b.token === 0 && perps.length ? { perps, unified: true } : {}),
          });
        }
      } catch {
        warn('Hyperliquid balances');
      }
    })();
    const perpsRead = (async () => {
      // Unified and portfolio margin already hold collateral in spot, shared across all DEXs.
      if (typeof mode.value !== 'string') return warn('Hyperliquid account mode');
      if (unified) return;
      await parallel(await dexList(), 3, async (dex) => {
        try {
          const state = await stateOf(dex);
          const usd = number(state.marginSummary.accountValue);
          if (usd)
            add({
              name: 'Hyperliquid',
              detail: (dex ? dex + ' · ' : '') + 'Perps equity',
              usd,
              perps: open(state),
            });
        } catch {
          warn('Hyperliquid perps');
        }
      });
    })();
    await Promise.all([spotRead, perpsRead]);
  }

  async function pools(owner, add, warn, markets) {
    const { rows, gmxAll, errors } = await markets;
    const pairs = Object.fromEntries(rows.filter((r) => r.v === 'gtrade').map((r) => [r.id, r]));
    const price = (s) => rows.find((r) => r.v === 'gmx' && r.s === s)?.px || rows.find((r) => r.s === s)?.px;
    await Promise.all(
      ['GMX', 'gTrade'].map(async (name) => {
        try {
          if (name === 'GMX' ? !gmxAll || errors?.gmx : !Object.keys(pairs).length) throw Error('No markets');
          const { pos } = await timeout(
            name === 'GMX' ? gmxPositions(owner, gmxAll, price) : gnsPositions(owner, pairs, (_, p) => p.px),
          );
          for (const p of pos) {
            if (p.col == null || !p.px || (p.colSym && !['DAI', 'USDC'].includes(p.colSym))) {
              warn(name);
              continue;
            }
            const collateral = { symbol: p.colSym || 'USDC', amt: number(p.col), usd: number(p.col) };
            const market = p.n + (p.long ? ' long' : ' short');
            add({
              name,
              market,
              detail: market + ' · ' + fmtAmt(collateral.amt) + ' ' + collateral.symbol + ' · est. before fees',
              usd: collateral.usd + number(p.pnl),
              pnl: number(p.pnl),
              tokens: [collateral],
            });
          }
        } catch {
          warn(name);
        }
      }),
    );
  }

  // The index also discovers tokens outside the app's market lists. Follow only the opaque cursor.
  async function discover(owner, add, warn) {
    const base =
      'https://api.routescan.io/v2/network/mainnet/evm/all/address/' + owner + '/erc20-holdings?limit=100';
    const signal = AbortSignal.timeout(18000);
    let next;
    for (let page = 0; page < 20; page++) {
      const res = await venueFetch(base + (next ? '&next=' + encodeURIComponent(next) : ''), { signal });
      if (!res.ok) throw Error('Token index unavailable');
      const result = await res.json();
      for (const row of result.items) {
        const id = Number(row.chainId),
          decimals = Number(row.tokenDecimals);
        if (
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          !/^0x[a-f0-9]{40}$/i.test(row.tokenAddress) ||
          row.tokenDecimals == null ||
          !Number.isInteger(decimals) ||
          decimals < 0 ||
          decimals > 80 ||
          !/^\d+$/.test(row.tokenQuantity)
        )
          continue;
        const exact = ethers.formatUnits(row.tokenQuantity, decimals),
          amt = +exact;
        if (!amt) continue;
        const usd = amt * Number(row.tokenPrice);
        add({
          chainId: id,
          address: row.tokenAddress,
          symbol: String(row.tokenSymbol || 'ERC-20').slice(0, 32),
          amt,
          exact,
          decimals,
          usd: Number.isFinite(usd) && usd > 0 ? usd : null,
        });
      }
      next = result.link?.nextToken;
      if (!next) return;
    }
    warn('Token index truncated');
  }

  // Query prices by contract, never by symbol. This endpoint only receives token addresses.
  async function priceMissing(tokens) {
    const names = {
      1: 'ethereum',
      10: 'optimism',
      56: 'bsc',
      137: 'polygon',
      143: 'monad',
      196: 'xlayer',
      999: 'hyperliquid',
      5000: 'mantle',
      5042: 'arc',
      8453: 'base',
      9745: 'plasma',
      42161: 'arbitrum',
      42220: 'celo',
      43114: 'avax',
      57073: 'ink',
      59144: 'linea',
    };
    const missing = new Map();
    for (const t of tokens) {
      if (t.usd != null || !t.amt || !names[t.chainId]) continue;
      const key = names[t.chainId] + ':' + t.address.toLowerCase();
      if (!missing.has(key)) missing.set(key, []);
      missing.get(key).push(t);
    }
    const keys = [...missing.keys()],
      batches = [];
    for (let i = 0; i < keys.length; i += 30) batches.push(keys.slice(i, i + 30));
    const signal = AbortSignal.timeout(5500);
    await parallel(batches, 3, async (batch) => {
      try {
        const res = await venueFetch('https://coins.llama.fi/prices/current/' + batch.join(','), { signal });
        if (!res.ok) return;
        const { coins } = await res.json();
        for (const key of batch) {
          const coin = coins[key];
          if (!(coin?.confidence >= 0.9 && coin.price > 0 && Number.isFinite(coin.price))) continue;
          for (const t of missing.get(key)) {
            if (coin.decimals != null && t.decimals != null && Number(coin.decimals) !== t.decimals) continue;
            t.usd = t.amt * coin.price;
          }
        }
      } catch {
        /* the UI marks remaining tokens as unpriced */
      }
    });
  }

  // One multicall per group, with individual calls as a fallback for chains without Multicall3.
  async function balances(provider, tokens, owner) {
    const erc = new ethers.Interface(['function balanceOf(address) view returns (uint256)']);
    const multi = new ethers.Contract(
      '0xca11bde05977b3631167028862be2a173976ca11',
      ['function tryAggregate(bool,(address,bytes)[]) view returns ((bool,bytes)[])'],
      provider,
    );
    const input = erc.encodeFunctionData('balanceOf', [owner]);
    const values = [];
    await parallel(
      Array.from({ length: Math.ceil(tokens.length / 100) }, (_, n) => 100 * n),
      3,
      async (i) => {
        const group = tokens.slice(i, i + 100);
        let result;
        try {
          result = await multi.tryAggregate(
            false,
            group.map((t) => [t.address, input]),
          );
        } catch {
          if (tokens.length > 100) throw Error('Multicall unavailable');
          result = await Promise.all(
            group.map((t) =>
              provider.call({ to: t.address, data: input }).then(
                (v) => [true, v],
                () => [false, '0x'],
              ),
            ),
          );
        }
        group.forEach((t, j) => {
          const [ok, hex] = result[j];
          if (ok && /^0x[a-f0-9]{64}$/i.test(hex)) {
            const exact = ethers.formatUnits(hex, t.decimals);
            values.push({ ...t, exact, amt: +exact });
          }
        });
      },
    );
    if (tokens.length && !values.length) throw Error('No readable tokens');
    return values;
  }

  const gas = {
    56: 'BNB',
    137: 'POL',
    143: 'MON',
    196: 'OKB',
    999: 'HYPE',
    5000: 'MNT',
    5042: 'USDC',
    9745: 'XPL',
    42220: 'CELO',
    43114: 'AVAX',
  };
  async function wallet(p, id, owner, catalog) {
    const byAddress = new Map(coreTokens(id).map((t) => [t.address, t]));
    const native = catalog.find((t) => isNative(t));
    const symbol = native?.symbol || gas[id] || 'ETH';
    for (const t of catalog) if (!isNative(t)) byAddress.set(t.address.toLowerCase(), t);
    for (const r of [...(data.loans || data.rates), ...(data.lend || []), ...(data.pt || [])]) {
      if (r.chainId !== id) continue;
      for (const t of [r.asset, r.collateral]) {
        if (!t || isNative(t)) continue;
        const addr = t.address.toLowerCase();
        const price =
          byAddress.get(addr)?.price || (t === r.collateral && r.oraclePx ? r.oraclePx : usdOf(t.symbol, 1));
        byAddress.set(addr, { ...t, price });
      }
    }
    const [base, tokens] = await Promise.allSettled([
      p.getBalance(owner),
      balances(p, [...byAddress.values()], owner),
    ]);
    if (base.status === 'rejected' && tokens.status === 'rejected') throw Error('Wallet unavailable');
    const list = tokens.value || [];
    if (base.status === 'fulfilled')
      list.push({
        address: ethers.ZeroAddress,
        symbol,
        exact: ethers.formatEther(base.value),
        amt: +ethers.formatEther(base.value),
        price: native?.price || usdOf(symbol, 1),
      });
    return {
      partial: base.status === 'rejected' || tokens.status === 'rejected',
      list: list.map((t) => ({ ...t, chainId: id, usd: t.price ? t.amt * t.price : null })),
    };
  }

  function merge(index, chains) {
    const key = (id, address) => id + ':' + address.toLowerCase();
    const map = new Map(index.map((t) => [key(t.chainId, t.address), t]));
    for (const [id, c] of Object.entries(chains)) {
      for (const t of c.tokens || []) {
        const k = key(id, t.address),
          old = map.get(k);
        if (!t.amt) map.delete(k);
        else map.set(k, { ...t, usd: t.usd ?? (old?.usd && old.amt ? (old.usd * t.amt) / old.amt : null) });
      }
      for (const p of [...c.loans, ...c.deposits]) {
        for (const addr of [p.receipt, p.liability]) if (addr) map.delete(key(id, addr));
      }
      // Native balance aliases exposed as ERC-20s on some networks.
      if (map.has(key(id, ethers.ZeroAddress))) {
        const alias = {
          137: '0x0000000000000000000000000000000000001010',
          42220: '0x471ece3750da237f93b8e339c536989b8978a438',
          5042: '0x3600000000000000000000000000000000000000',
        }[id];
        if (alias) map.delete(key(id, alias));
      }
    }
    return [...map.values()].sort((a, b) => (b.usd || 0) - (a.usd || 0));
  }

  // Keep different networks, contracts and subaccounts distinct even if the ticker matches.
  function breakdown(toks, venues, items) {
    const rows = [];
    const add = (kind, source, symbol, amt, usd, address, chainId, exact) => {
      if (amt || usd) rows.push({ kind, source, symbol, amt, usd, address, chainId, exact });
    };
    for (const t of toks)
      add('w', 'Wallet · ' + chainLabel(t.chainId), t.symbol, t.amt, t.usd, t.address, t.chainId, t.exact);
    for (const v of venues) {
      if (!v.tokens) {
        add('x', v.name, v.symbol || v.detail, v.amt, v.usd);
        continue;
      }
      const source = v.market ? v.name + ' · ' + v.market : v.name;
      let residual = v.usd;
      for (const t of v.tokens) {
        add('x', source, t.symbol, t.amt, t.usd);
        residual -= t.usd ?? 0;
      }
      // Exchange equity includes the marked collateral. Only add the remaining value once.
      if (Math.abs(residual) > 1e-9) {
        const label = v.tokens.some((t) => t.usd == null)
          ? 'Remaining equity'
          : v.market
            ? 'Position P&L'
            : 'Position value';
        add('x', source, label, null, residual);
      }
    }
    const seen = new Set();
    for (const x of items) {
      const fixed = x.kind === 'fixed';
      const chainId = fixed ? x.p.chain_id : x.r.chainId;
      const source = (fixed ? 'Fixed rates' : x.r.protocol) + ' · ' + chainLabel(chainId);
      if (!x.colKey || !seen.has(x.colKey)) {
        if (x.colKey) seen.add(x.colKey);
        if (fixed && !x.lend) {
          for (const t of x.collateral) add('s', source, t.symbol, t.amt, t.usd, t.address, chainId);
        } else if (fixed) add('s', source, x.t.symbol, x.now, x.supplied, x.t.address, chainId);
        else if (x.kind === 'deposit')
          add('s', source, x.r.asset.symbol, x.supplied, x.supplied, x.r.asset.address, chainId);
        else add('s', source, x.r.collateral.symbol, x.col, x.supplied, x.r.collateral.address, chainId);
      }
      const debt = fixed ? x.t : x.r.asset;
      if (fixed ? !x.lend : x.debt)
        add('d', source, debt.symbol, -(fixed ? x.now : x.debt), -x.debt, debt.address, chainId);
    }
    return rows.sort((a, b) => (b.usd == null ? -1 : Math.abs(b.usd)) - (a.usd == null ? -1 : Math.abs(a.usd)));
  }

  // Compare only like-for-like variable positions. A shared collateral balance
  // cannot be attributed to either loan independently.
  function comparisons(items, markets, eligibleDeposit) {
    const token = (a, b) => a?.address && b?.address && same(a.address, b.address);
    const ideas = [];
    for (const x of items) {
      const loan = x.kind === 'loan';
      if (!loan && x.kind !== 'deposit') continue;
      const amount = loan ? x.debt : x.supplied;
      if (!(amount > 0) || (loan && !(x.supplied > 0))) continue;
      if (x.colKey && items.some((other) => other !== x && other.colKey === x.colKey)) continue;
      const rows = (loan ? markets.rates : markets.lend) || [];
      const group = rows.filter(
        (r) =>
          r.chainId === x.r.chainId &&
          token(r.asset, x.r.asset) &&
          (loan ? token(r.collateral, x.r.collateral) : r.tx.kind === x.r.tx.kind),
      );
      // Scans can outlive a rates refresh. Match the original pool/vault against the current feed.
      const current = group.find(
        (r) => r.protocol === x.r.protocol && r.market === x.r.market && targetOf(r.tx) === targetOf(x.r.tx),
      );
      if (!(current?.liquidityUsd > 0) || !Number.isFinite(current.apy)) continue;
      let best;
      for (const r of group) {
        if (r.protocol === current.protocol || r.full || !Number.isFinite(r.apy)) continue;
        if (
          !(
            r.liquidityUsd >= Math.max(amount, current.liquidityUsd / 2) &&
            r.liquidityUsd <= current.liquidityUsd * 2
          )
        )
          continue;
        let saving;
        if (loan) {
          if (
            !(
              r.apy < current.apy &&
              r.lt >= current.lt &&
              r.lt - current.lt <= 0.050001 &&
              Math.abs(r.ltv - current.ltv) <= 0.050001 &&
              amount < x.supplied * Math.min(r.ltv, r.lt)
            )
          )
            continue;
          saving = amount * (current.apy - r.apy) + x.supplied * (r.colApy - current.colApy);
        } else {
          if (!eligibleDeposit(r, amount)) continue;
          saving = amount * (r.apy - current.apy);
        }
        if (Number.isFinite(saving) && saving >= 0.01 && (!best || saving > best.saving))
          best = { loan, amount, col: x.col, current, target: r, saving };
      }
      if (best) ideas.push(best);
    }
    return ideas.sort((a, b) => b.saving - a.saving);
  }

  return {
    timeout,
    derive,
    hyper,
    pools,
    discover,
    wallet,
    merge,
    priceMissing,
    breakdown,
    earlyBalances,
    icon,
    comparisons,
  };
})();

export { Portfolio };
