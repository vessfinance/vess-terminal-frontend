// Disposable local fork only. Exercises the built UI, isolated worker and actual Shield event.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { railNetworks } from '../src/privacy/railgun.js';

const chainId = Number(process.env.RAIL_CHAIN_ID || 42161);
const network = railNetworks.find((n) => n.chainId === chainId);
assert.ok(network);
const { pool: railgunPool, name } = network;
const symbol = { 42161: 'USDC', 56: 'WBNB', 137: 'WPOL' }[chainId] ?? 'WETH';
const token = network.tokens.find((t) => t.symbol === symbol);
const value = ethers.parseUnits('10', token.decimals);
const base = 'http://127.0.0.1:' + String(5294 + railNetworks.indexOf(network));
const probe = createServer();
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
const port = String(probe.address().port);
await new Promise((resolve) => probe.close(resolve));
const fork = spawn(
  'anvil',
  [
    '--port',
    port,
    '--host',
    '127.0.0.1',
    '--silent',
    '--chain-id',
    String(chainId),
    '--fork-url',
    process.env.RAIL_FORK_URL || (chainId === 42161 && process.env.ARB_FORK_URL) || network.url,
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
const node = new ethers.JsonRpcProvider('http://127.0.0.1:' + port, chainId, {
  staticNetwork: true,
  cacheTimeout: -1,
});
let server, browser;
try {
  for (let i = 0; i < 100; i++) {
    if (fork.exitCode !== null) throw Error('Anvil failed');
    if (await node.send('eth_chainId', []).catch(() => null)) break;
    await wait(250);
  }
  assert.match(await node.send('web3_clientVersion', []), /anvil/i);
  const [owner] = await node.send('eth_accounts', []);
  const asset = new ethers.Contract(
    token.address,
    [
      'function balanceOf(address) view returns(uint256)',
      'function allowance(address,address) view returns(uint256)',
    ],
    node,
  );
  if (symbol === 'USDC') {
    const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [owner, 9]));
    await node.send('anvil_setStorageAt', [asset.target, slot, ethers.toBeHex(value * 10n, 32)]);
  } else {
    const hash = await node.send('eth_sendTransaction', [
      {
        from: owner,
        to: token.address,
        value: ethers.toQuantity(value * 10n),
        data: ethers.id('deposit()').slice(0, 10),
      },
    ]);
    assert.equal((await node.send('eth_getTransactionReceipt', [hash])).status, '0x1');
  }
  const before = await asset.balanceOf(owner);
  assert.ok(before >= value);
  server = await preview({ preview: { host: '127.0.0.1', port: Number(new URL(base).port), strictPort: true } });
  browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' });
  const page = await browser.newPage();
  await page.exposeFunction('rpc', async ({ method, params = [] }) => {
    if (method === 'eth_requestAccounts') return [owner];
    assert.ok(
      [
        'eth_accounts',
        'eth_chainId',
        'eth_getStorageAt',
        'eth_call',
        'eth_estimateGas',
        'eth_sendTransaction',
        'eth_getTransactionReceipt',
        'eth_getBlockByHash',
      ].includes(method),
    );
    try {
      return await node.send(method, params);
    } catch (e) {
      console.log(method, e.shortMessage);
      throw e;
    }
  });
  await page.addInitScript(() => {
    localStorage.setItem('vess-privacy', 'on');
    window.ethereum = { request: window.rpc };
  });
  await page.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(base + '/')
      ? r.continue()
      : r.abort(),
  );
  await page.goto(base + '/#credit/railgun');
  const dialog = page.locator('.rg-tools');
  page.setDefaultTimeout(14000);
  await dialog.getByRole('combobox', { name: 'Network', exact: true }).selectOption(String(chainId));
  await dialog.getByRole('combobox', { name: 'Token', exact: true }).selectOption(symbol);
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click({ timeout: 20000 });
  await click('Choose wallet');
  await click('Browser wallet');
  await dialog.getByLabel(symbol + ' on ' + name).fill('10');
  await page
    .getByLabel('Your RAILGUN address')
    .fill(
      '0zk1qyqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcrnrv7j6fe3z53lavxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxv90yekl',
    );
  await click('Review shield');
  await click('Approve 10 ' + symbol);
  await click('Check receipt');
  await page.getByText(/Approval confirmed/).waitFor();
  assert.equal(await asset.allowance(owner, railgunPool), value);
  console.log('Verified 10 ' + symbol + ' approval');
  await click('Review shield');
  await click('Confirm shield');
  await click('Check receipt');
  await page.getByText(/Shield confirmed/).waitFor();
  assert.equal(await asset.balanceOf(owner), before - value);
  assert.equal(await asset.allowance(owner, railgunPool), 0n);
  await click('Activity');
  const link = await dialog.getByText('Export CSV').getAttribute('href');
  assert.match(decodeURIComponent(link), new RegExp(name + ',' + symbol + ',10[.]0,0[.]025,0x[0-9a-f]{64}$'));
  console.log('Verified shield event, ' + symbol + ' debit, allowance and CSV on ' + name + ' fork');
} finally {
  await browser?.close();
  server?.httpServer.close();
  node.destroy();
  fork.kill();
}
