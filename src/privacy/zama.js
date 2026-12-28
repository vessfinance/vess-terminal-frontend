import { ethers } from 'ethers';
import { delegated, batchTransaction } from '../terminal/smartAccount.js';

// Ethereum cUSDT. Pin both the proxy and its reviewed implementation before approving USDT.
const wrapper = '0xae0207c757aa2b4019ad96edd0092ddc63ef0c50';
const underlying = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const implementation = '0x2abad2203eba104b52cf040cccfa100df15687f8';
const implementationSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const abi = new ethers.Interface([
  'function underlying() view returns(address)',
  'function rate() view returns(uint256)',
  'function paused() view returns(bool)',
  'function isBlocked(address) view returns(bool)',
  'function inferredTotalSupply() view returns(uint256)',
  'function maxTotalSupply() view returns(uint256)',
  'function wrap(address,uint256)',
  'event Wrap(address indexed to,uint256 roundedAmount,bytes32 encryptedWrappedAmount)',
  'function approve(address,uint256)',
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
]);
const call = (to, method, ...args) => ({ to, data: abi.encodeFunctionData(method, args), value: '0x0' });
const rpc = (p, method, ...params) => p.request({ method, params });

async function check(p, owner) {
  const [chain, accounts] = await Promise.all([rpc(p, 'eth_chainId'), rpc(p, 'eth_accounts')]);
  if (Number(chain) !== 1 || accounts[0]?.toLowerCase() !== owner.toLowerCase()) throw Error('Wallet changed');
}

export async function previewWrap({ provider: p, owner }, input) {
  if (!/^\d+(\.\d{1,6})?$/.test(input)) throw Error('Invalid amount');
  const amount = ethers.parseUnits(input, 6);
  if (amount <= 0n || amount > ethers.MaxUint256) throw Error('Invalid amount');
  await check(p, owner);
  const query = async (target, method, ...args) => {
    const data = await rpc(p, 'eth_call', call(target, method, ...args), 'latest');
    return abi.decodeFunctionResult(method, data)[0];
  };
  const [slot, asset, rate, paused, blocked, supply, max, balance, allowance] = await Promise.all([
    rpc(p, 'eth_getStorageAt', wrapper, implementationSlot, 'latest'),
    query(wrapper, 'underlying'),
    query(wrapper, 'rate'),
    query(wrapper, 'paused'),
    query(wrapper, 'isBlocked', owner),
    query(wrapper, 'inferredTotalSupply'),
    query(wrapper, 'maxTotalSupply'),
    query(underlying, 'balanceOf', owner),
    query(underlying, 'allowance', owner, wrapper),
  ]);
  if (
    slot.toLowerCase() !== ethers.zeroPadValue(implementation, 32) ||
    asset.toLowerCase() !== underlying ||
    rate !== 1n ||
    paused ||
    blocked ||
    supply + amount > max ||
    amount > balance
  )
    throw Error('Shield unavailable');
  const calls = [];
  let direct = true;
  if (allowance !== amount) {
    direct = await delegated({ owner, provider: p, chain: 1 }).catch(() => false);
    if (!direct) {
      const caps = await rpc(p, 'wallet_getCapabilities', owner, ['0x1']);
      if ((caps?.['0x1']?.atomic ?? caps?.['0x0']?.atomic)?.status !== 'supported')
        throw Error('Atomic approvals unavailable');
    }
    if (allowance > 0n) calls.push(call(underlying, 'approve', wrapper, 0n));
    calls.push(call(underlying, 'approve', wrapper, amount));
  }
  calls.push(call(wrapper, 'wrap', owner, amount));
  return { owner, input, amount, balance, calls, direct, until: Date.now() + 120000 };
}

export async function sendWrap(wallet, review, onSubmit) {
  const { owner, provider } = wallet;
  const next = await previewWrap(wallet, review.input);
  if (
    review.owner !== owner ||
    next.direct !== review.direct ||
    JSON.stringify(next.calls) !== JSON.stringify(review.calls)
  )
    throw Error('Plan changed');
  await check(provider, owner);
  if (Date.now() >= review.until) throw Error('Expired');
  onSubmit();
  const params = { from: owner, chainId: '0x1' };
  if (next.direct) {
    const tx =
      next.calls.length === 1
        ? next.calls[0]
        : batchTransaction({ owner, calls: next.calls.map((tx) => ({ tx })) });
    const hash = await rpc(provider, 'eth_sendTransaction', { ...params, ...tx, value: '0x0' });
    if (!ethers.isHexString(hash, 32)) throw Error('Unknown transaction');
    return hash;
  }
  const batch = await rpc(provider, 'wallet_sendCalls', {
    ...params,
    version: '2.0.0',
    atomicRequired: true,
    calls: next.calls,
  });
  const id = typeof batch === 'string' ? batch : batch?.id;
  if (!id || typeof id !== 'string') throw Error('Unknown batch');
  return id;
}

export async function wrapStatus(provider, review, id) {
  if (Number(await rpc(provider, 'eth_chainId')) !== 1) throw Error('Switch to Ethereum');
  let hash = id;
  if (!review.direct) {
    const result = await rpc(provider, 'wallet_getCallsStatus', id);
    if (Number(result.status) >= 400 || result.status === 'FAILED') return 'Batch failed. Check wallet history.';
    if (result.status !== 200 && result.status !== 'CONFIRMED') return 'Awaiting wallet confirmation';
    hash = result.receipts?.at(-1)?.transactionHash;
  }
  if (!ethers.isHexString(hash, 32)) throw Error('Unknown transaction');
  const receipt = await rpc(provider, 'eth_getTransactionReceipt', hash);
  if (!receipt) return 'Awaiting receipt';
  if (Number(receipt.status) === 0) return 'Transaction reverted';
  if (
    Number(receipt.status) !== 1 ||
    receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    !receipt.logs.some((log) => {
      if (log.address.toLowerCase() !== wrapper || log.topics[0] !== abi.getEvent('Wrap').topicHash) return false;
      const args = abi.parseLog(log).args;
      return args.to === ethers.getAddress(review.owner) && args.roundedAmount === review.amount;
    })
  )
    throw Error('Wrap unverified');
  return 'Shield confirmed · ' + hash;
}
export { wrapper };
