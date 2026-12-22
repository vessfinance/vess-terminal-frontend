// Disposable wallet on a local Arbitrum fork. Only Anvil receives signed transactions.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { ethers } from 'ethers';
import { delegated, batchTransaction, prepareOperation, sendOperation } from '../src/terminal/smartAccount.js';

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
    '--hardfork',
    'prague',
    '--chain-id',
    '42161',
    '--fork-url',
    process.env.ARB_FORK_URL || 'https://arb1.arbitrum.io/rpc',
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
const node = new ethers.JsonRpcProvider('http://127.0.0.1:' + port, 42161, {
  staticNetwork: true,
  cacheTimeout: -1,
});
try {
  for (let i = 0; i < 120; i++) {
    if (fork.exitCode !== null) throw Error('Anvil failed to start');
    if (await node.send('eth_chainId', []).catch(() => null)) break;
    await wait(250);
  }
  assert.match(await node.send('web3_clientVersion', []), /anvil/i);
  const s = ethers.Wallet.createRandom().connect(node),
    owner = s.address;
  const provider = { request: ({ method, params }) => node.send(method, params) };
  const plan = { owner, provider, chain: 42161 };
  const address = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
  const entryPoint = '0x0000000071727de22e5e9d8baf0edac6f37da032';
  const weth = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
  const usdc = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
  const pool = '0x794a61358d6845594f94dc1db02a252b5b4814ad';
  const token = new ethers.Contract(usdc, ['function balanceOf(address) view returns(uint256)'], node);
  const balance = () => token.balanceOf(owner);
  const call = (to, method, args = [], value = 0n) => {
    const abi = new ethers.Interface(['function ' + method]);
    return { s, tx: { to, value, data: abi.encodeFunctionData(abi.fragments[0], args) } };
  };
  await node.send('anvil_setBalance', [owner, ethers.toQuantity(ethers.parseEther('5'))]);
  assert.equal(await delegated(plan), false);
  const auth = await s.authorize({ address, chainId: 42161, nonce: 1 });
  await (await s.sendTransaction({ type: 4, to: owner, gasLimit: 150000, authorizationList: [auth] })).wait();
  assert.equal(await delegated(plan), true);
  console.log('Verified EIP-7702 delegation on the original address');
  const amount = ethers.parseEther('0.1');
  plan.calls = [
    call(weth, 'deposit()', [], amount),
    call(weth, 'approve(address,uint256)', [pool, amount]),
    call(pool, 'supply(address,uint256,address,uint16)', [weth, amount, owner, 0]),
    call(pool, 'borrow(address,uint256,uint256,uint16,address)', [usdc, 2000000n, 2, 0, owner]),
  ];
  const tx = batchTransaction(plan);
  assert.equal(tx.to, owner);
  const send = async (tx) => (await s.sendTransaction({ ...tx, gasLimit: 5000000n })).wait();
  await send(tx);
  assert.equal(await balance(), 2000000n);
  console.log('One direct wallet transaction wrapped ETH, approved, supplied and borrowed 2 USDC on Aave');
  plan.calls = [
    call(usdc, 'approve(address,uint256)', [pool, 1000000n]),
    call(pool, 'repay(address,uint256,uint256,address)', [usdc, 1000000n, 2, owner]),
  ];
  const allowance = () =>
    new ethers.Contract(usdc, ['function allowance(address,address) view returns(uint256)'], node).allowance(
      owner,
      pool,
    );
  const before = await allowance();
  await assert.rejects(
    send(
      batchTransaction({
        ...plan,
        calls: [plan.calls[0], call(pool, 'withdraw(address,uint256,address)', [weth, amount * 2n, owner])],
      }),
    ),
  );
  assert.equal(await allowance(), before);
  console.log('A failed withdrawal reverted the approval');
  const relayer = await node.getSigner(0);
  const ep = new ethers.Contract(
    entryPoint,
    ['function handleOps((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)[],address)'],
    relayer,
  );
  let txHash,
    submissions = 0;
  // Local bundler fixture. EntryPoint performs real on-chain signature validation and execution.
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return '0xa4b1';
    if (method === 'eth_supportedEntryPoints') return [entryPoint];
    if (method === 'eth_estimateUserOperationGas') {
      assert.notEqual(ethers.recoverAddress(ethers.ZeroHash, params[0].signature), owner);
      return {
        verificationGasLimit: '0x20000',
        callGasLimit: ethers.toQuantity(await s.estimateGas(batchTransaction(plan))),
        preVerificationGas: '0x12000',
      };
    }
    if (method === 'eth_sendUserOperation') {
      submissions++;
      const [op] = params;
      const pair = (a, b) => ethers.concat([ethers.toBeHex(a, 16), ethers.toBeHex(b, 16)]);
      const packed = [
        op.sender,
        op.nonce,
        '0x',
        op.callData,
        pair(op.verificationGasLimit, op.callGasLimit),
        op.preVerificationGas,
        pair(op.maxPriorityFeePerGas, op.maxFeePerGas),
        '0x',
        op.signature,
      ];
      const receipt = await (await ep.handleOps([packed], relayer.address, { gasLimit: 4500000 })).wait();
      txHash = receipt.hash;
      const event = receipt.logs.find(
        (l) =>
          l.topics[0] === ethers.id('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'),
      );
      return event.topics[1];
    }
    assert.equal(method, 'eth_getUserOperationReceipt');
    return { userOpHash: params[0], receipt: { transactionHash: txHash } };
  };
  await assert.rejects(
    prepareOperation(plan, batchTransaction(plan), (method, params) =>
      method === 'eth_estimateUserOperationGas' ? { callGasLimit: '0xffffffff' } : rpc(method, params),
    ),
    /Invalid bundler gas/,
  );
  const prepared = await prepareOperation(plan, batchTransaction(plan), rpc);
  const submit = (check, r = rpc) => sendOperation(plan, prepared, r, check, 5000);
  let checks = 0;
  await assert.rejects(
    submit(() => {
      if (++checks === 2) throw Error('Changed wallet');
    }),
    /Changed wallet/,
  );
  assert.equal(submissions, 0);
  let attempts = 0;
  await assert.rejects(
    submit(
      () => {},
      async () => {
        attempts++;
        throw Error('Disconnected');
      },
    ),
    /Confirmation unknown/,
  );
  assert.equal(attempts, 1);
  const hash = await submit(() => assert.equal(plan.owner, owner));
  assert.equal(hash, txHash);
  assert.equal(submissions, 1);
  assert.equal(await balance(), 1000000n);
  assert.equal(await allowance(), 0n);
  console.log('One ERC-4337 operation approved and repaid 1 USDC from the same wallet');
} finally {
  node.destroy();
  fork.kill();
}
