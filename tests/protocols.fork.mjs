// Run with npm run test:fork and Vess API on port 3000. No keys or browser wallet.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ethers } from 'ethers';
import { terminalState } from '../src/terminal/state.js';
import { LIFI_ROUTERS, TENOR_DEPLOYMENTS } from '../src/terminal/contracts.js';

const exec = promisify(execFile);
const chains = [
  {
    id: 1,
    name: 'Ethereum',
    rpc: process.env.ETH_FORK_URL || 'https://ethereum-rpc.publicnode.com',
    usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    weth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    vaults: ['lagoon-usdc'],
  },
  {
    id: 42161,
    name: 'Arbitrum',
    rpc: process.env.ARB_FORK_URL || 'https://arb1.arbitrum.io/rpc',
    usdc: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    weth: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
    vaults: ['orchard', 't3tris'],
  },
];
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const amount = 100_000_000n;
let chain, provider, owner, url, anvil;
let passes = 0,
  failures = 0;

async function fork() {
  const upstream = new ethers.JsonRpcProvider(chain.rpc, undefined, { staticNetwork: true });
  try {
    assert.equal(Number(await upstream.send('eth_chainId', [])), chain.id, 'Unexpected source network');
  } finally {
    upstream.destroy();
  }
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = String(probe.address().port);
  await new Promise((resolve) => probe.close(resolve));
  url = 'http://127.0.0.1:' + port;
  anvil = spawn(
    'anvil',
    ['--silent', '--host', '127.0.0.1', '--port', port, '--chain-id', '31337', '--fork-url', chain.rpc],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let detail = '';
  anvil.stderr.on('data', (buf) => {
    detail += buf.toString().replaceAll(chain.rpc, '[RPC]');
  });
  provider = new ethers.JsonRpcProvider(url, 31337, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
  for (let i = 0; i < 150; i++) {
    assert.equal(anvil.exitCode, null, 'Anvil could not start the fork ' + detail.slice(-400));
    if (await provider.send('eth_chainId', []).catch(() => null)) break;
    await wait(200);
  }
  assert.equal(await provider.send('eth_chainId', []), '0x7a69');
  assert.match(await provider.send('web3_clientVersion', []), /anvil/i);
  assert.ok((await provider.getBlockNumber()) > 0, 'Expected a forked network');
  owner = (await provider.send('eth_accounts', []))[0];
  console.log(chain.name, 'fork block', await provider.getBlockNumber());
  await provider.send('anvil_setBlockTimestampInterval', [1]);
}

async function cast(cmd, ...args) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(anvil.exitCode, null);
  const { stdout } = await exec('cast', [cmd, '--rpc-url', url, ...args], { timeout: 90000 });
  return stdout.trim();
}
async function sendData(to, data, value = 0n, from = owner) {
  assert.ok(ethers.isAddress(to) && ethers.isAddress(from) && ethers.isHexString(data));
  const result = await cast(
    'send',
    '--json',
    '--unlocked',
    '--from',
    from,
    '--gas-limit',
    '7500000',
    '--gas-price',
    '100gwei',
    '--legacy',
    '--value',
    String(value),
    to,
    data,
  );
  const receipt = JSON.parse(result);
  assert.equal(Number(receipt.status), 1, 'Reverted ' + data.slice(0, 10) + ' at ' + to);
  return receipt;
}
const send = (to, sig, args = [], value = 0n, from = owner) => {
  const iface = new ethers.Interface(['function ' + sig]);
  return sendData(to, iface.encodeFunctionData(iface.fragments[0], args), value, from);
};
const read = (to, sig, ...args) => {
  const c = new ethers.Contract(to, ['function ' + sig], provider);
  return c.getFunction(sig.split('(')[0]).staticCall(...args);
};
const balance = (asset = chain.usdc, user = owner) =>
  read(asset, 'balanceOf(address) view returns(uint256)', user);
const approve = (asset, to, n) => send(asset, 'approve(address,uint256)', [to, n]);
async function fund() {
  // Source test USDC from a Uniswap pool on the disposable copy.
  const pool = await read(
    '0x1f98431c8ad98523631ae4a59f267346ea31f984',
    'getPool(address,address,uint24) view returns(address)',
    chain.weth,
    chain.usdc,
    500,
  );
  assert.ok((await balance(chain.usdc, pool)) >= amount, 'Insufficient USDC for fork setup');
  await seed(chain.usdc, pool, amount);
  assert.ok((await balance()) >= amount);
}
async function seed(token, pool, n) {
  await provider.send('anvil_setBalance', [pool, ethers.toQuantity(ethers.parseEther('2'))]);
  await provider.send('anvil_impersonateAccount', [pool]);
  try {
    await send(token, 'transfer(address,uint256)', [owner, n], 0n, pool);
  } finally {
    await provider.send('anvil_stopImpersonatingAccount', [pool]);
  }
}

// Exercise the actual Vess read, validation and calldata paths. Replace wallet and UI boundaries only.
const moduleStub = (file, namedExports) => mock.module('../src/terminal/' + file + '.js', { namedExports });
moduleStub('wallet', { signer: () => provider.getSigner(owner), walletProvider: () => provider });
moduleStub('runtime', {
  withRpc: (id, fn) => {
    assert.equal(id, chain.id);
    return fn(provider);
  },
  reviewAction: () => true,
});
moduleStub('transactions', {
  prepareBatch: () => {},
  flushBatch: () => assert.fail('Unexpected batch'),
  checkWallet: (plan) => {
    assert.equal(plan.chain, chain.id);
    assert.equal(plan.owner, owner);
    assert.equal(plan.provider, provider);
  },
});
moduleStub('app', {
  same,
  switchChain: (id) => assert.equal(id, chain.id),
  sendTx: async (label, signer, tx) => {
    assert.equal(signer.provider, provider);
    console.log('   ', label, tx.data.slice(0, 10));
    return sendData(tx.to, tx.data, tx.value);
  },
});
const { vaultBalance, vaultAction } = await import('../src/terminal/yieldVaults.js');
const { validateMarket, validatePendle, validateTenor } = await import('../src/terminal/safety.js');

async function lockstep(slug) {
  const row = feed.vaults.rows.find((v) => v.slug === slug);
  assert.ok(row, 'Vault missing from Vess feed');
  const state = () => vaultBalance(row, owner);
  const act = (action, text) => vaultAction(row, owner, action, text, new AbortController().signal);
  const before = await state();
  console.log(
    '   ',
    slug,
    row.contract,
    'instant',
    before.instant,
    'enabled',
    before.enabled,
    'paused',
    before.paused,
  );
  assert.ok(same(await cast('call', row.contract, 'asset()(address)'), chain.usdc));
  assert.equal(before.pendingDeposit, '0');
  await act('deposit', '100');
  const after = await state();
  assert.equal(ethers.parseUnits(before.usdc, 6) - ethers.parseUnits(after.usdc, 6), amount);
  assert.equal(
    await read(chain.usdc, 'allowance(address,address) view returns(uint256)', owner, row.contract),
    0n,
  );
  if (!before.instant) {
    console.log('    queued USDC', after.pendingDeposit);
    assert.equal(after.pendingDeposit, '100');
    let expected = amount;
    if (chain.id === 42161) {
      const preview = await read(
        row.contract,
        'previewDecreaseDepositRequest(address,uint256) view returns(uint256,uint256)',
        owner,
        amount,
      );
      expected = preview[0];
      console.log('    cancellation preview', preview.map(String));
    }
    await act('pendingDeposit');
    const end = await state();
    assert.equal(end.pendingDeposit, '0');
    const refund = ethers.parseUnits(end.usdc, 6) - ethers.parseUnits(after.usdc, 6);
    assert.equal(refund, expected, 'Refund must match cancellation preview');
    if (refund !== amount) console.warn('    Refund difference', ethers.formatUnits(refund - amount, 6), 'USDC');
    assert.ok(refund >= amount - 1n && refund <= amount, 'Unexpected cancellation loss or excess');
    return 'queued deposit cancelled, refund ' + ethers.formatUnits(refund, 6) + ' USDC';
  }
  assert.ok(Number(after.shares) > 0);
  await act('withdraw', after.shares);
  const end = await state();
  assert.equal(end.shares, '0');
  if (chain.id === 1) {
    assert.equal(end.pendingRedeem, after.shares);
    return 'instant deposit, redemption queued';
  }
  assert.ok(Number(end.usdc) > Number(after.usdc));
  return 'instant deposit and redeem, returned ' + end.usdc + ' USDC';
}

// Seed one share from a public holder on the fork without altering vault accounting.
async function withdraw(slug, holder) {
  const row = feed.vaults.rows.find((v) => v.slug === slug);
  assert.ok(ethers.isAddress(holder), 'Missing fork share source for ' + slug);
  const state = () => vaultBalance(row, owner);
  const act = (action, text) => vaultAction(row, owner, action, text, new AbortController().signal);
  const start = await state();
  assert.equal(start.shares, '0');
  const unit = 10n ** BigInt(chain.id === 1 ? 18 : 6);
  assert.ok((await balance(row.contract, holder)) >= unit, 'Insufficient source shares on fork');
  await seed(row.contract, holder, unit);
  const before = await state();
  assert.equal(before.shares, '1', 'Vess must recognize transferred share');
  await act('withdraw', '1');
  const after = await state();
  assert.equal(after.shares, '0');
  if (chain.id !== 1 && before.instant) {
    assert.ok(Number(after.usdc) > Number(before.usdc));
    return 'instant redemption';
  }
  assert.equal(after.pendingRedeem, '1');
  if (chain.id === 1) return 'redemption request queued';
  await act('pendingRedeem');
  const end = await state();
  assert.equal(end.pendingRedeem, '0');
  assert.equal(end.shares, '1');
  return 'redemption cancelled, share returned';
}

async function check(name, fn) {
  const snapshot = await provider.send('evm_snapshot', []);
  try {
    const info = await fn();
    console.log('PASS', chain.name, name, info || '');
    passes++;
  } catch (e) {
    console.error('FAIL', chain.name, name, (e.stderr || e.shortMessage || e.message).slice(0, 650));
    failures++;
  } finally {
    assert.ok(await provider.send('evm_revert', [snapshot]));
  }
}
async function api(path) {
  const res = await fetch('http://127.0.0.1:3000/api/' + path, { signal: AbortSignal.timeout(20000) });
  assert.ok(res.ok, path + ' returned ' + res.status);
  return res.json();
}
const [feed, rates] = await Promise.all([api('yield/lockstep'), api('rates')]);
const holders = process.env.FORK_SHARE_HOLDERS ? JSON.parse(readFileSync(process.env.FORK_SHARE_HOLDERS)) : null;
const group = process.argv[2] || 'all';
assert.ok(['all', 'lockstep', 'quotes'].includes(group));
const targets = chains.filter((c) => !process.env.FORK_CHAIN || process.env.FORK_CHAIN === String(c.id));
assert.ok(targets.length, 'Unsupported FORK_CHAIN');
for (chain of targets) {
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await fork();
        break;
      } catch (e) {
        provider?.destroy();
        anvil?.kill();
        if (attempt >= 3) throw e;
        console.warn('Retrying', chain.name, e.shortMessage || e.message);
        await wait(1000);
      }
    }
    terminalState.account = owner;
    if (holders) {
      for (const slug of chain.vaults) await check(slug + ' withdrawal', () => withdraw(slug, holders[slug]));
    } else {
      await fund();
      if (group === 'quotes') {
        await check('LI.FI USDC to WETH', swap);
        if (chain.id === 1) {
          await check('Pendle PT purchase', pendle);
          await check('Tenor fixed-rate lending', tenor);
        }
      } else {
        for (const slug of chain.vaults) await check(slug, () => lockstep(slug));
        if (group === 'all') await otherChecks();
      }
    }
  } catch (e) {
    console.error('SETUP FAILED', chain.name, e.shortMessage || e.message);
    failures++;
  } finally {
    provider?.destroy();
    anvil?.kill();
  }
}
console.log(passes, 'passed,', failures, 'failed');
if (failures || !passes) process.exitCode = 1;

function market(side, protocol, marketName) {
  const row = rates[side].find(
    (r) =>
      r.chainId === chain.id &&
      r.protocol === protocol &&
      r.market === marketName &&
      same(r.asset.address, chain.usdc),
  );
  assert.ok(row, 'No matching USDC market ' + marketName);
  validateMarket(row);
  return row;
}
async function lend(protocol, marketName) {
  const { pool, vault } = market('lend', protocol, marketName).tx;
  const start = await balance();
  const n = amount / 2n;
  await approve(chain.usdc, pool || vault, n);
  if (pool) {
    await send(pool, 'supply(address,uint256,address,uint16)', [chain.usdc, n, owner, 0]);
    assert.equal(await balance(), start - n);
    await send(pool, 'withdraw(address,uint256,address)', [chain.usdc, ethers.MaxUint256, owner]);
  } else {
    assert.ok(same(await read(vault, 'asset() view returns(address)'), chain.usdc));
    await send(vault, 'deposit(uint256,address)', [n, owner]);
    assert.equal(await balance(), start - n);
    const shares = await balance(vault);
    const max = await read(vault, 'maxRedeem(address) view returns(uint256)', owner);
    assert.ok(shares > 0n && max >= shares - shares / 10000n, 'Insufficient redeemable shares');
    await send(vault, 'redeem(uint256,address,address)', [max < shares ? max : shares, owner, owner]);
    assert.ok((await balance(vault)) <= shares / 10000n);
  }
  const delta = (await balance()) - start;
  assert.ok(delta >= -2n, 'Shortfall in USDC base units ' + -delta);
  return '50 USDC supplied and withdrawn, net ' + ethers.formatUnits(delta, 6) + ' USDC';
}

async function loan(protocol, marketName) {
  const { tx, collateral } = market('rates', protocol, marketName);
  const { pool, morpho, vault } = tx;
  const start = await balance(),
    col = ethers.parseEther('0.2'),
    debt = 50_000_000n;
  const allowance = debt + debt / 1000n + 1n;
  if (vault) {
    const operate = 'operate(uint256,int256,int256,address)';
    const resolver =
      chain.id === 1 ? '0x6943Ed9E53e3713Bf24a92016984254311772F1A' : '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC';
    await send(vault, operate, [0, col, debt, owner], col);
    assert.equal(await balance(), start + debt);
    const ids = await read(resolver, 'positionsNftIdOfUser(address) view returns(uint256[])', owner);
    assert.equal(ids.length, 1);
    await approve(chain.usdc, vault, allowance);
    await send(vault, operate, [ids[0], ethers.MinInt256, ethers.MinInt256, owner]);
    const position = await read(
      resolver,
      'positionByNftId(uint256) view returns((uint256,address,bool,bool,int256,uint256,uint256,uint256,uint256,uint256,uint256,uint256))',
      ids[0],
    );
    assert.equal(position[9], 0n);
    assert.equal(position[10], 0n);
  } else {
    assert.ok(same(collateral.address, chain.weth));
    await send(chain.weth, 'deposit() payable', [], col);
    await approve(chain.weth, pool || morpho, col);
    if (pool) {
      const account = () =>
        read(
          pool,
          'getUserAccountData(address) view returns(uint256,uint256,uint256,uint256,uint256,uint256)',
          owner,
        );
      await send(pool, 'supply(address,uint256,address,uint16)', [chain.weth, col, owner, 0]);
      await send(pool, 'borrow(address,uint256,uint256,uint16,address)', [chain.usdc, debt, 2, 0, owner]);
      assert.equal(await balance(), start + debt);
      assert.ok((await account())[1] > 0n);
      await approve(chain.usdc, pool, allowance);
      await send(pool, 'repay(address,uint256,uint256,address)', [chain.usdc, ethers.MaxUint256, 2, owner]);
      assert.equal((await account())[1], 0n);
      await send(pool, 'withdraw(address,uint256,address)', [chain.weth, ethers.MaxUint256, owner]);
    } else {
      const p = tx.marketParams;
      const params = [p.loanToken, p.collateralToken, p.oracle, p.irm, p.lltv];
      const tuple = '(address,address,address,address,uint256)';
      const id = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([tuple], [params]));
      const position = () =>
        read(morpho, 'position(bytes32,address) view returns(uint256,uint128,uint128)', id, owner);
      await send(morpho, 'supplyCollateral(' + tuple + ',uint256,address,bytes)', [params, col, owner, '0x']);
      await send(morpho, 'borrow(' + tuple + ',uint256,uint256,address,address)', [params, debt, 0, owner, owner]);
      assert.equal(await balance(), start + debt);
      const [, shares, posted] = await position();
      assert.ok(shares > 0n && posted === col);
      await approve(chain.usdc, morpho, allowance);
      await send(morpho, 'repay(' + tuple + ',uint256,uint256,address,bytes)', [params, 0, shares, owner, '0x']);
      await send(morpho, 'withdrawCollateral(' + tuple + ',uint256,address,address)', [params, col, owner, owner]);
      const [, remaining, locked] = await position();
      assert.equal(remaining + locked, 0n);
    }
    assert.ok((await balance(chain.weth)) >= col - 1n, 'Collateral not returned');
  }
  const cost = start - (await balance());
  assert.ok(cost >= 0n && cost <= allowance - debt, 'Unexpected repayment ' + cost);
  return '50 USDC borrowed and repaid, debt cleared';
}
async function otherChecks() {
  const ethereum = chain.id === 1;
  const aave = ethereum ? 'AaveV3Ethereum' : 'AaveV3Arbitrum';
  const lenders = [
    ['Aave', aave],
    ['Morpho', 'Gauntlet USDC Core'],
    ['Fluid', 'fUSDC'],
  ];
  const loans = [
    ['Aave', aave],
    ['Morpho', ethereum ? '0x94b823e6' : '0xca83d02b'],
    ['Fluid', ethereum ? 'Vault #11' : 'Vault #1'],
  ];
  if (ethereum) {
    lenders.push(['Spark', 'SparkLend']);
    loans.push(['Spark', 'SparkLend']);
  }
  for (const [p, m] of lenders) await check(p + ' ' + m + ' lending', () => lend(p, m));
  for (const [p, m] of loans) await check(p + ' ' + m + ' loan', () => loan(p, m));
  if (ethereum) {
    await check('Pendle PT market read', async () => {
      const row = rates.pt.find((r) => r.chainId === 1 && !r.expired && same(r.asset.address, chain.usdc));
      validateMarket(row);
      const [, pt] = await read(row.pendleMarket, 'readTokens() view returns(address,address,address)');
      assert.ok(same(pt, row.collateral.address));
      assert.ok(
        (await read(row.pendleMarket, 'expiry() view returns(uint256)')) >
          BigInt((await provider.getBlock('latest')).timestamp),
      );
      return row.market;
    });
  } else {
    await check('GMX Reader', async () => {
      const reader = '0xAda708aFf0f1D784D28cd8Ff4d6D977fF9599e5D';
      const ds = '0xFD70de6b91282D8017aA4E741e9Ae325CAb992d8';
      for (const method of ['getAccountPositions', 'getAccountOrders']) {
        const data = await cast(
          'call',
          reader,
          method + '(address,address,uint256,uint256)',
          ds,
          owner,
          '0',
          '100',
        );
        assert.equal(ethers.AbiCoder.defaultAbiCoder().decode(['bytes[]'], data)[0].length, 0);
      }
      return 'empty positions and orders';
    });
    await check('gTrade read', async () => {
      for (const method of ['getTrades', 'getPendingOrders']) {
        const data = await cast('call', '0xFF162c694eAA571f685030649814282eA457f169', method + '(address)', owner);
        assert.equal(ethers.AbiCoder.defaultAbiCoder().decode(['bytes[]'], data)[0].length, 0);
      }
      return 'empty trades and orders';
    });
    await check('Hyperliquid bridge transfer', async () => {
      const bridge = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7';
      assert.notEqual(await provider.getCode(bridge), '0x');
      const before = await balance(chain.usdc, bridge);
      await send(chain.usdc, 'transfer(address,uint256)', [bridge, 10_000_000n]);
      assert.equal(await balance(chain.usdc, bridge), before + 10_000_000n);
      return 'Arbitrum side only';
    });
  }
  const targets = { 'LI.FI router': LIFI_ROUTERS[chain.id] };
  if (ethereum)
    Object.assign(targets, {
      'Rysk pool': '0x684404f2aebad87a6803f13741b1d638bfe2c671',
      'Rysk processor': '0x7a3ddeac7a0ae6dfa9391c764499a3564f3c2aad',
      ...TENOR_DEPLOYMENTS[1],
    });
  for (const [name, to] of Object.entries(targets))
    await check(name + ' bytecode only', async () => {
      assert.notEqual(await provider.getCode(to), '0x');
    });
}

// Optional quote checks use a disposable account and never send a signed order to the quote service.
async function quote(url, options) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => null);
  assert.ok(res.ok && body, body?.error?.message || body?.message || 'Quote HTTP ' + res.status);
  return body;
}
async function swap() {
  const { id, usdc, weth } = chain,
    input = '50000000';
  const search = new URLSearchParams({
    fromChain: id,
    toChain: id,
    fromToken: usdc,
    toToken: weth,
    fromAmount: input,
    fromAddress: owner,
    toAddress: owner,
    slippage: '0.005',
    integrator: 'vess',
    order: 'CHEAPEST',
  });
  const { transactionRequest: tx, estimate, action } = await quote('https://li.quest/v1/quote?' + search);
  const router = LIFI_ROUTERS[id];
  assert.ok(
    same(tx.to, router) &&
      same(estimate.approvalAddress, router) &&
      same(tx.from, owner) &&
      Number(tx.chainId) === id,
  );
  assert.ok(
    action.fromAmount === input &&
      same(action.fromToken.address, usdc) &&
      same(action.toToken.address, weth) &&
      same(action.toAddress, owner),
  );
  assert.ok(BigInt(tx.value || 0) === 0n && BigInt(estimate.toAmountMin) > 0n);
  const before = await balance(),
    start = await balance(weth);
  await approve(usdc, router, input);
  await sendData(router, tx.data);
  assert.equal(before - (await balance()), BigInt(input));
  const out = (await balance(weth)) - start;
  assert.ok(out >= BigInt(estimate.toAmountMin));
  return 'received ' + ethers.formatEther(out) + ' WETH';
}
async function pendle() {
  const row = rates.pt.find(
    (r) =>
      r.chainId === 1 &&
      !r.expired &&
      r.routable &&
      r.liquidityUsd >= 10000 &&
      r.pendleLiquidityUsd >= 50000 &&
      same(r.asset.address, chain.usdc),
  );
  assert.ok(row, 'No eligible market');
  validateMarket(row);
  const pt = row.collateral.address;
  const p = new URLSearchParams({
    receiver: owner,
    slippage: '0.005',
    enableAggregator: 'true',
    tokensIn: chain.usdc,
    amountsIn: String(amount),
    tokensOut: pt,
  });
  const q = await quote('https://api-v2.pendle.finance/core/v2/sdk/1/convert?' + p);
  const route = q.routes[0];
  const min = (BigInt(route.outputs[0].amount) * 9949n) / 10000n;
  validatePendle(q, row, chain.usdc, pt, amount, owner, min);
  const start = await balance(),
    before = await balance(pt);
  await approve(chain.usdc, route.tx.to, amount);
  await sendData(route.tx.to, route.tx.data);
  assert.equal(start - (await balance()), amount);
  assert.ok((await balance(pt)) - before >= min);
  return row.market;
}
async function tenor() {
  const row = rates.fixed.find(
    (x) => x.chainId === 1 && x.lendRate && x.lendLiq >= 100 && same(x.asset.address, chain.usdc),
  );
  assert.ok(row, 'No active Ethereum USDC fixed-rate market');
  // Tenor checks balances on the upstream chain. A local top-up is invisible to prepare.
  // Use the public burn address for the unsigned preview, then simulate locally.
  const previewAccount = '0x000000000000000000000000000000000000dead';
  const before = await balance(chain.usdc, previewAccount);
  assert.ok(before >= amount, 'Tenor needs a preview address with USDC in the fork snapshot');
  const request = {
    chain_id: 1,
    wallet: previewAccount,
    wallet_kind: 'eoa',
    client_id: 'vess',
    deadline_at: Math.floor(Date.now() / 1000) + 300,
    maturity_id: row.maturityId,
    size: { principal: String(amount) },
  };
  const { data } = await quote('http://127.0.0.1:3000/api/tenor?path=%2Fv1%2Flend%2Fprepare', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  assert.equal(data?.status, 'ready', data?.summary);
  validateTenor(data, request, 'lend', row);
  await provider.send('anvil_setBalance', [previewAccount, ethers.toQuantity(ethers.parseEther('5'))]);
  await provider.send('anvil_impersonateAccount', [previewAccount]);
  try {
    for (const { transaction: tx } of data.steps) await sendData(tx.to, tx.data, 0n, previewAccount);
    const spent = before - (await balance(chain.usdc, previewAccount));
    assert.ok(spent > 0n && spent <= amount, 'Unexpected principal debit');
    return 'prepared calls mined, debited ' + ethers.formatUnits(spent, 6) + ' USDC';
  } finally {
    await provider.send('anvil_stopImpersonatingAccount', [previewAccount]);
  }
}
