// Ethereum fork only. Credit a disposable account in local USDT storage and verify the real Wrap event.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { previewWrap, sendWrap, wrapStatus, wrapper } from '../src/privacy/zama.js';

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
    '1',
    '--fork-url',
    process.env.ETH_FORK_URL || 'https://ethereum-rpc.publicnode.com',
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
const node = new ethers.JsonRpcProvider('http://127.0.0.1:' + port, 1, { staticNetwork: true, cacheTimeout: -1 });
try {
  for (let i = 0; i < 100; i++) {
    if (fork.exitCode !== null) throw Error('Anvil failed');
    if (await node.send('eth_chainId', []).catch(() => null)) break;
    await wait(250);
  }
  assert.match(await node.send('web3_clientVersion', []), /anvil/i);
  const signer = await node.getSigner(0),
    owner = signer.address;
  const usdt = new ethers.Contract(
    '0xdac17f958d2ee523a2206206994597c13d831ec7',
    ['function balanceOf(address) view returns(uint256)', 'function approve(address,uint256)'],
    signer,
  );
  const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [owner, 2]));
  await node.send('anvil_setStorageAt', [usdt.target, slot, ethers.toBeHex(100000000, 32)]);
  assert.equal(await usdt.balanceOf(owner), 100000000n);
  const provider = {
    request: ({ method, params }) =>
      method === 'wallet_getCapabilities'
        ? { '0x1': { atomic: { status: 'supported' } } }
        : node.send(method, params),
  };
  const wallet = { owner, provider };
  const plan = await previewWrap(wallet, '10');
  assert.equal(plan.calls.length, 2);
  assert.equal(plan.calls[0].to, usdt.target);
  console.log('Verified cUSDT wrapper and 10 USDT approval plan');
  await (await usdt.approve(wrapper, 10000000)).wait();
  await assert.rejects(
    sendWrap(wallet, plan, () => assert.fail('Stale plan submitted')),
    /Plan changed/,
  );
  const approved = await previewWrap(wallet, '10');
  assert.equal(approved.calls.length, 1);
  const hash = await sendWrap(wallet, approved, () => {});
  await node.waitForTransaction(hash, 1, 30000);
  assert.equal(await usdt.balanceOf(owner), 90000000n);
  assert.match(await wrapStatus(provider, approved, hash), /^Shield confirmed/);
  console.log('Verified wrap receipt, recipient and USDT debit on Anvil');
  // Simulate a wallet which previously delegated to the reviewed MetaMask contract.
  await node.send('anvil_setCode', [owner, '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b']);
  const batch = await previewWrap(wallet, '5');
  assert.equal(batch.direct, true);
  assert.equal(batch.calls.length, 2);
  const bundled = await sendWrap(wallet, batch, () => {});
  await node.waitForTransaction(bundled, 1, 30000);
  assert.match(await wrapStatus(provider, batch, bundled), /^Shield confirmed/);
  assert.equal(await usdt.balanceOf(owner), 85000000n);
  console.log('Verified USDT approval and cUSDT wrapping in one direct delegated transaction');
} finally {
  node.destroy();
  fork.kill();
}
