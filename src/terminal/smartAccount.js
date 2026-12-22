import { ethers } from 'ethers';

// MetaMask EIP7702StatelessDeleGator v1.3.0, EntryPoint v0.7. Never request a raw authorization.
const delegate = '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b';
const entryPoint = '0x0000000071727de22e5e9d8baf0edac6f37da032';
const domain = (chainId, verifyingContract) => ({
  name: 'EIP7702StatelessDeleGator',
  version: '1',
  chainId,
  verifyingContract,
});
const code = async (provider, address) =>
  (await provider.request({ method: 'eth_getCode', params: [address, 'latest'] })).toLowerCase();

export async function delegated({ owner, chain, provider }) {
  if ((await code(provider, owner)) !== '0xef0100' + delegate.slice(2)) return false;
  // Only the cached EIP-712 chain ID and domain separator vary across deployments.
  const cache = (id) =>
    ethers.toBeHex(id, 32).slice(2) +
    '46145b156116f557507f' +
    ethers.TypedDataEncoder.hashDomain(domain(id, delegate)).slice(2);
  const runtime = await code(provider, delegate);
  if (!runtime.includes(cache(chain))) return false;
  return (
    ethers.keccak256(runtime.replace(cache(chain), cache(1))) ===
    '0x0b77e469f5603ed1e9ff0e7ee56238b61a8cf7cb3185b33e53e2eeaad50109ab'
  );
}

const executor = new ethers.Interface(['function execute(bytes32,bytes)']);
export function batchTransaction({ owner, calls }) {
  const batch = calls.map(({ tx }) => {
    if (ethers.getAddress(tx.to) === ethers.getAddress(owner)) throw Error('Nested wallet calls are disabled.');
    return [tx.to, tx.value ?? 0n, tx.data ?? '0x'];
  });
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(['(address,uint256,bytes)[]'], [batch]);
  // ERC-7579 batch, revert on any failure. Each call spends from the connected address.
  return {
    to: owner,
    value: 0n,
    data: executor.encodeFunctionData('execute', [ethers.zeroPadBytes('0x01', 32), encoded]),
  };
}

const fields =
  'address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData';
const packed = '(' + fields + ',bytes signature)';
const types = {
  PackedUserOperation: (fields + ',address entryPoint').split(',').map((field) => {
    const [type, name] = field.split(' ');
    return { type, name };
  }),
};
const pair = (high, low) => ethers.concat([ethers.toBeHex(high, 16), ethers.toBeHex(low, 16)]);
const ep = new ethers.Interface([
  'function getNonce(address,uint192) view returns(uint256)',
  'function getUserOpHash(' + packed + ') view returns(bytes32)',
  'event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)',
]);
const account = new ethers.Interface([
  'function getPackedUserOperationTypedDataHash(' + packed + ') view returns(bytes32)',
]);

export function bundler(url, chain) {
  const endpoint = new URL(url.replace('{chainId}', String(chain)));
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname))
    throw Error('Use HTTPS for the bundler.');
  return async (method, params = []) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) throw Error('Bundler unavailable.');
    const data = await response.json();
    if (data.id !== 1 || data.error || data.result === undefined) throw Error('Bundler rejected ' + method + '.');
    return data.result;
  };
}

// This preparation is unsigned. If a bundler cannot estimate, the same calls can still run directly.
export async function prepareOperation(plan, tx, rpc) {
  const { owner, chain, provider } = plan;
  const signer = plan.calls[0].s;
  const [id, points, runtime] = await Promise.all([
    rpc('eth_chainId'),
    rpc('eth_supportedEntryPoints'),
    code(provider, entryPoint),
  ]);
  if (
    Number(id) !== chain ||
    !points.some((p) => p.toLowerCase() === entryPoint) ||
    ethers.keccak256(runtime) !== '0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58'
  )
    throw Error('Unsupported EntryPoint.');
  const read = (to, data) => provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] });
  const [nonce, fees, gas] = await Promise.all([
    read(entryPoint, ep.encodeFunctionData('getNonce', [owner, 0])),
    signer.provider.getFeeData(),
    signer.estimateGas(tx),
  ]);
  const q = ethers.toQuantity;
  const op = {
    sender: owner,
    nonce: q(nonce),
    callData: tx.data,
    maxFeePerGas: q(fees.maxFeePerGas ?? fees.gasPrice),
    maxPriorityFeePerGas: q(fees.maxPriorityFeePerGas ?? fees.gasPrice),
    // Valid ECDSA encoding with a non-owner signer for validation gas simulation.
    signature: '0x' + '22'.repeat(64) + '1b',
  };
  const estimate = await rpc('eth_estimateUserOperationGas', [op, entryPoint]);
  const limit = (name, max) => {
    const value = BigInt(estimate[name]);
    if (value <= 0n || value > max) throw Error('Invalid bundler gas estimate.');
    return (value * 13n) / 10n;
  };
  const call = limit('callGasLimit', gas * 2n + 100000n) + 60000n;
  const verify = limit('verificationGasLimit', 500000n);
  const pre = limit('preVerificationGas', gas + 500000n);
  Object.assign(op, { callGasLimit: q(call), verificationGasLimit: q(verify), preVerificationGas: q(pre) });
  const message = {
    sender: owner,
    nonce: op.nonce,
    initCode: '0x',
    callData: tx.data,
    accountGasLimits: pair(verify, call),
    preVerificationGas: op.preVerificationGas,
    gasFees: pair(op.maxPriorityFeePerGas, op.maxFeePerGas),
    paymasterAndData: '0x',
    entryPoint,
  };
  const signingDomain = domain(chain, owner);
  const args = [{ ...message, signature: '0x' }];
  const [digest, hash] = await Promise.all([
    read(owner, account.encodeFunctionData('getPackedUserOperationTypedDataHash', args)),
    read(entryPoint, ep.encodeFunctionData('getUserOpHash', args)),
  ]);
  if (digest !== ethers.TypedDataEncoder.hash(signingDomain, types, message) || !ethers.isHexString(hash, 32))
    throw Error('Invalid account digest.');
  return { op, signingDomain, message, hash, maxCost: (call + verify + pre) * BigInt(op.maxFeePerGas) };
}

export async function sendOperation(plan, prepared, rpc, checkWallet, timeout) {
  const { op, signingDomain, message, hash } = prepared;
  await checkWallet(plan);
  const signature = ethers.Signature.from(
    await plan.calls[0].s.signTypedData(signingDomain, types, message),
  ).serialized;
  if (ethers.verifyTypedData(signingDomain, types, message, signature) !== ethers.getAddress(plan.owner))
    throw Error('Wrong wallet signature.');
  await checkWallet(plan);
  const unknown = 'Confirmation unknown. Check operation ' + hash + ' before retrying.';
  // Never replay or switch to a direct transaction after signing.
  const submitted = await rpc('eth_sendUserOperation', [{ ...op, signature }, entryPoint]).catch(() => null);
  if (submitted !== hash) throw Error(unknown);
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await rpc('eth_getUserOperationReceipt', [hash]).catch(() => null);
    if (result) {
      const transactionHash = result.receipt?.transactionHash;
      if (result.userOpHash !== hash || !ethers.isHexString(transactionHash, 32)) throw Error(unknown);
      const receipt = await plan.provider
        .request({ method: 'eth_getTransactionReceipt', params: [transactionHash] })
        .catch(() => null);
      const event = receipt?.logs.find(
        (l) =>
          l.address.toLowerCase() === entryPoint &&
          l.topics[0] === ep.getEvent('UserOperationEvent').topicHash &&
          l.topics[1] === hash,
      );
      if (event) {
        const args = ep.parseLog(event).args;
        if (args.sender !== ethers.getAddress(plan.owner) || args.nonce !== BigInt(op.nonce)) throw Error(unknown);
        if (!args.success || Number(receipt.status) !== 1)
          throw Error('Wallet operation failed. Check ' + transactionHash + '.');
        return transactionHash;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw Error(unknown);
}
