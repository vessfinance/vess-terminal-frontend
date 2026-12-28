import { ethers } from 'ethers';
import { assets } from './routes.js';

const railgunPool = '0xfa7093cdd9ee6932b4eb2c9e1cde7ce00b1fa4b9';
// Pool addresses from RAILGUN shared-models 8.2.3. Recheck each EIP-1967 slot before signing.
const standard = '0x4799527d8b767354ffc14e849cae94a644a1f221';
const networks = [
  [42161, 'Arbitrum', 'https://arb1.arbitrum.io/rpc', railgunPool, standard],
  [
    1,
    'Ethereum',
    'https://ethereum-rpc.publicnode.com',
    railgunPool,
    '0xd662c4b1f22aceb0beacdf3a493de6f478686a0c',
  ],
  [
    137,
    'Polygon',
    'https://polygon-bor-rpc.publicnode.com',
    '0x19b620929f97b7b990801496c3b361ca5def8c71',
    standard,
  ],
  [56, 'BNB Chain', 'https://bsc-dataseed.bnbchain.org', '0x590162bf4b50f6576a459b75309ee21d92178a10', standard],
  [
    8453,
    'Base',
    'https://mainnet.base.org',
    '0x0047d1f97674614189e80566575fb615788acf25',
    '0x8629b39134362fedc001636e0726570b8d2dffd1',
  ],
];
const tokens = [
  ...assets,
  ...[
    [137, 'USDC', '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', 6],
    [137, 'WETH', '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619'],
    [137, 'WPOL', '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'],
    [56, 'USDC', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'],
    [56, 'USDT', '0x55d398326f99059ff775485246999027b3197955'],
    [56, 'WBNB', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
  ].map(([chainId, symbol, address, decimals = 18]) => ({ chainId, symbol, address, decimals })),
];
export const railNetworks = networks.map(([chainId, name, url, pool, implementation]) => ({
  chainId,
  name,
  url,
  pool,
  implementation: ethers.zeroPadValue(implementation, 32),
  tokens: tokens.filter((t) => t.chainId === chainId),
}));
const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const commitment = '(bytes32 npk,(uint8 tokenType,address tokenAddress,uint256 tokenSubID) token,uint120 value)';
const ciphertext = '(bytes32[3] encryptedBundle,bytes32 shieldKey)';
const abi = new ethers.Interface([
  'function unshieldFee() view returns(uint256)',
  'function decimals() view returns(uint8)',
  'function shieldFee() view returns(uint256)',
  'function tokenBlocklist(address) view returns(bool)',
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
  'function approve(address,uint256)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
  'function shield((' + commitment + ' preimage,' + ciphertext + ' ciphertext)[]) payable',
  'event Shield(uint256 treeNumber,uint256 startPosition,' +
    commitment +
    '[] commitments,' +
    ciphertext +
    '[] shieldCiphertext,uint256[] fees)',
]);
const rpc = (wallet, method, ...params) => wallet.provider.request({ method, params });
const call = (to, method, ...args) => ({ to, data: abi.encodeFunctionData(method, args), value: '0x0' });
export async function poolFees(network) {
  const provider = new ethers.JsonRpcProvider(network.url, network.chainId);
  try {
    const pool = new ethers.Contract(network.pool, abi, provider);
    const [impl, entry, exit] = await Promise.all([
      provider.getStorage(network.pool, slot),
      pool.shieldFee(),
      pool.unshieldFee(),
    ]);
    if (impl.toLowerCase() !== network.implementation) throw Error();
    return (
      network.name +
      ' · ' +
      ethers.formatUnits(entry, 2) +
      '% to shield · ' +
      ethers.formatUnits(exit, 2) +
      '% to unshield. Gas and broadcaster fees are extra.'
    );
  } finally {
    provider.destroy();
  }
}
async function check(wallet, network) {
  const [chain, accounts] = await Promise.all([rpc(wallet, 'eth_chainId'), rpc(wallet, 'eth_accounts')]);
  if (Number(chain) !== network.chainId || ethers.getAddress(accounts[0]) !== wallet.owner) throw Error();
}
async function inspect(wallet, amount, network, token) {
  if (!railNetworks.includes(network) || !network.tokens.includes(token)) throw Error();
  const { pool, implementation } = network;
  const asset = token.address;
  await check(wallet, network);
  const query = async (to, method, ...args) =>
    abi.decodeFunctionResult(method, await rpc(wallet, 'eth_call', call(to, method, ...args), 'latest'))[0];
  const [impl, fee, blocked, balance, allowance, decimals] = await Promise.all([
    rpc(wallet, 'eth_getStorageAt', pool, slot, 'latest'),
    query(pool, 'shieldFee'),
    query(pool, 'tokenBlocklist', asset),
    query(asset, 'balanceOf', wallet.owner),
    query(asset, 'allowance', wallet.owner, pool),
    query(asset, 'decimals'),
  ]);
  if (
    impl.toLowerCase() !== implementation ||
    decimals !== BigInt(token.decimals) ||
    blocked ||
    fee > 25n ||
    balance < amount ||
    (allowance !== 0n && allowance < amount)
  )
    throw Error();
  return { fee, balance, approve: allowance === 0n };
}
function buildNote(address, network, amount, token) {
  const worker = new Worker(new URL('./railgun.worker.js', import.meta.url), { type: 'module' });
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(reject, 30000);
    worker.onmessage = ({ data }) => (data ? resolve(data) : reject(new Error()));
    worker.onerror = () => reject(new Error());
    worker.postMessage({ address, chainId: network.chainId, amount, token: token?.address });
  }).finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
}
export async function validateRecipient(address, network) {
  if (!/^0zk1[a-z0-9]{123}$/.test(address)) throw Error();
  return buildNote(address, network);
}
export async function prepareShield(wallet, input, address, network, token) {
  if (
    !/^\d{1,36}(\.\d+)?$/.test(input) ||
    (input.split('.')[1]?.length ?? 0) > token.decimals ||
    !/^0zk1[a-z0-9]{123}$/.test(address)
  )
    throw Error();
  const amount = ethers.parseUnits(input, token.decimals);
  if (amount <= 0n || amount >= 2n ** 120n) throw Error();
  const note = await buildNote(address, network, amount, token);
  const state = await inspect(wallet, amount, network, token);
  return { ...state, network, token, owner: wallet.owner, address, amount, note, until: Date.now() + 120000 };
}
export async function submitShield(wallet, plan, beforeSend) {
  const { amount, note, approve, network, token } = plan;
  const { pool } = network,
    asset = token.address;
  const next = await inspect(wallet, amount, network, token);
  if (wallet.owner !== plan.owner || next.fee !== plan.fee || next.approve !== approve) throw Error();
  const tx = {
    from: wallet.owner,
    chainId: ethers.toQuantity(network.chainId),
    ...(approve ? call(asset, 'approve', pool, amount) : call(pool, 'shield', [note])),
  };
  await rpc(wallet, 'eth_estimateGas', tx);
  await check(wallet, network);
  if (Date.now() >= plan.until) throw Error();
  beforeSend();
  const hash = await rpc(wallet, 'eth_sendTransaction', tx);
  if (!ethers.isHexString(hash, 32)) throw Error();
  return hash;
}
export async function shieldReceipt(wallet, plan, hash) {
  const { network, token } = plan;
  const { pool } = network,
    asset = token.address;
  await check(wallet, network);
  const receipt = await rpc(wallet, 'eth_getTransactionReceipt', hash);
  if (!receipt) return 'pending';
  const { approve, owner, amount, note } = plan;
  const target = approve ? asset : pool;
  if (
    receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    receipt.to.toLowerCase() !== target ||
    ethers.getAddress(receipt.from) !== owner
  )
    throw Error();
  if (Number(receipt.status) === 0) return 'reverted';
  const event = abi.getEvent(approve ? 'Approval' : 'Shield');
  if (Number(receipt.status) !== 1) throw Error();
  const match = receipt.logs.find((log) => {
    if (log.address.toLowerCase() !== target || log.topics[0] !== event.topicHash) return false;
    const args = abi.parseLog(log).args;
    if (approve) return args.owner === owner && args.spender.toLowerCase() === pool && args.value === amount;
    const c = args.commitments[0],
      cipher = args.shieldCiphertext[0];
    return (
      c.npk === note.preimage.npk &&
      c.token.tokenAddress.toLowerCase() === asset &&
      c.value + args.fees[0] === amount &&
      args.fees[0] <= (amount * plan.fee) / 10000n &&
      cipher.shieldKey === note.ciphertext.shieldKey &&
      cipher.encryptedBundle.every((v, i) => v === note.ciphertext.encryptedBundle[i])
    );
  });
  if (!match) throw Error();
  if (approve) return 'confirmed';
  const block = await rpc(wallet, 'eth_getBlockByHash', receipt.blockHash, false);
  if (block?.hash !== receipt.blockHash || !Number.isSafeInteger(Number(block.timestamp))) throw Error();
  const { fees } = abi.parseLog(match).args;
  return {
    hash,
    network: network.name,
    asset: token.symbol,
    amount: ethers.formatUnits(amount, token.decimals),
    fee: ethers.formatUnits(fees[0], token.decimals),
    date: new Date(Number(block.timestamp) * 1000).toISOString(),
  };
}
