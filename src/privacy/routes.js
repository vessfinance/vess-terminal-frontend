import { ethers } from 'ethers';

const chains = { arb: [42161, 'Arbitrum'], base: [8453, 'Base'], eth: [1, 'Ethereum'] };
export const assets = [
  ['arb', 'USDC', '0xaf88d065e77c8cc2239327c5edb3a432268e5831'],
  ['base', 'USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  ['eth', 'USDC', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'],
  ['arb', 'USDT0', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9'],
  ['eth', 'USDT', '0xdac17f958d2ee523a2206206994597c13d831ec7'],
  ['eth', 'DAI', '0x6b175474e89094c44da98b954eedeac495271d0f', 18],
  ['eth', 'WETH', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 18],
  ['base', 'WETH', '0x4200000000000000000000000000000000000006', 18],
  ['arb', 'WETH', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', 18],
].map(([chain, symbol, address, decimals = 6]) => ({
  chainId: chains[chain][0],
  name: chains[chain][1],
  symbol,
  address,
  decimals,
  assetId: 'nep141:' + chain + '-' + address + '.omft.near',
}));
export const hypercore = {
  assetId: '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054',
  name: 'Hyperliquid Perps',
  symbol: 'USDC',
  decimals: 8,
};
const socket = 'https://public-backend.socket.tech/v3/swap/';
const erc20 = new ethers.Interface(['function transfer(address,uint256)']);
export async function read(url, body) {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(16000),
    ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw Error('Provider unavailable');
  return response.json();
}
const same = (x, y) => typeof x === 'string' && x.toLowerCase() === y.toLowerCase();
const token = (x, y) => x?.chainId === y.chainId && x.decimals === y.decimals && same(x.address, y.address);
const valid = (x) =>
  /^0x[a-fA-F0-9]{40}$/.test(x) &&
  ethers.isAddress(x) &&
  x !== ethers.ZeroAddress &&
  !assets.some((a) => same(a.address, x));
const units = (x) => typeof x === 'string' && /^[1-9]\d{0,77}$/.test(x);

function checked(intent, route) {
  const { deposit, amountOut, minimum, until } = route;
  if (
    !valid(deposit) ||
    same(deposit, intent.owner) ||
    same(deposit, intent.receiver) ||
    !units(amountOut) ||
    !units(minimum) ||
    BigInt(minimum) > BigInt(amountOut) ||
    !Number.isSafeInteger(until) ||
    until < Date.now() + 15000 ||
    until > Date.now() + 3600000
  )
    throw Error('Invalid private route.');
  return { ...intent, ...route };
}
function incognito(intent, json) {
  const { owner, receiver, from, to, amount } = intent;
  const r = json?.result;
  if (
    json?.success !== true ||
    r?.originChainId !== from.chainId ||
    r.destinationChainId !== to.chainId ||
    r.quoteType !== 'EXACT_INPUT' ||
    !same(r.userAddress, owner) ||
    !same(r.receiverAddress, receiver) ||
    (r.refundAddress !== undefined && !same(r.refundAddress, owner)) ||
    !token(r.input?.token, from) ||
    r.input.amount !== amount
  )
    throw Error('Quote mismatch.');
  for (const route of r.routes) {
    const bridge = route.routeDetails?.bridgeDetails,
      name = bridge?.protocol?.name;
    const tx = route.txData?.object;
    if (
      !['houdini', 'changenow'].includes(name) ||
      route.userOp !== 'tx' ||
      !ethers.isHexString(route.quoteId, 32) ||
      !token(route.output?.token, to) ||
      !same(bridge.inputTokenAddress, from.address) ||
      !same(bridge.outputTokenAddress, to.address) ||
      bridge.amountIn !== amount ||
      bridge.amountOut !== route.output.amount ||
      bridge.minAmountOut !== route.output.minAmountOut ||
      route.txData?.kind !== 'evm_tx' ||
      tx?.chainId !== from.chainId ||
      !same(tx.to, from.address) ||
      tx.value !== '0' ||
      !ethers.isHexString(tx.data, 68)
    )
      continue;
    const [deposit] = erc20.decodeFunctionData('transfer', tx.data);
    if (!same(tx.data, erc20.encodeFunctionData('transfer', [deposit, amount]))) continue;
    return checked(intent, {
      name: name === 'houdini' ? 'Houdini' : 'ChangeNOW',
      id: route.quoteId,
      deposit,
      until: route.expiresAt * 1000,
      amountOut: route.output.amount,
      minimum: route.output.minAmountOut,
    });
  }
  throw Error('No Incognito route.');
}

export async function quote({ via, from, to, owner, receiver, input }) {
  if (
    !assets.includes(from) ||
    (!assets.includes(to) && !(via === 'near' && to === hypercore)) ||
    !valid(owner) ||
    !valid(receiver) ||
    same(receiver, owner) ||
    !/^\d+(\.\d+)?$/.test(input)
  )
    throw Error('Invalid transfer.');
  const amount = ethers.parseUnits(input, from.decimals).toString();
  if (!units(amount) || amount.length > 38) throw Error('Invalid amount.');
  const intent = { via, from, to, amount, owner, receiver };
  if (via === 'socket') {
    const params = new URLSearchParams({
      userOps: 'tx',
      incognito: 'true',
      originChainId: from.chainId,
      destinationChainId: to.chainId,
      inputToken: from.address,
      outputToken: to.address,
      inputAmount: amount,
      userAddress: owner,
      receiverAddress: receiver,
      refundAddress: owner,
    });
    return incognito(intent, await read(socket + 'quote?' + params));
  }
  if (via !== 'near' || from === to) throw Error('Unsupported route');
  const request = {
    originAsset: from.assetId,
    destinationAsset: to.assetId,
    refundTo: owner,
    recipient: receiver,
    amount,
  };
  const { quote: q, quoteRequest: echo } = await read('/api/privacy/near/quote', request);
  if (
    echo?.confidentiality !== 'advanced' ||
    echo.swapType !== 'EXACT_INPUT' ||
    q?.amountIn !== amount ||
    Object.entries(request).some(([k, v]) => !same(echo[k], v))
  )
    throw Error('Confidential quote mismatch.');
  return checked(intent, {
    name: 'NEAR Confidential Intents',
    deposit: q.depositAddress,
    id: q.depositAddress,
    until: Date.parse(q.deadline),
    amountOut: q.amountOut,
    minimum: q.minAmountOut,
  });
}

export async function sendDeposit(provider, route, onSubmit) {
  const { owner, from, deposit, amount, until } = route;
  const chainId = ethers.toQuantity(from.chainId);
  const request = (method, params = []) => provider.request({ method, params });
  if (Number(await request('eth_chainId')) !== from.chainId)
    await request('wallet_switchEthereumChain', [{ chainId }]);
  const [chain, accounts] = await Promise.all([request('eth_chainId'), request('eth_accounts')]);
  if (Number(chain) !== from.chainId || !same(accounts[0], owner) || Date.now() + 15000 >= until)
    throw Error('Quote expired or wallet changed.');
  // Construct only the exact transfer reviewed. Never pass provider-supplied calldata to the wallet.
  const tx = {
    from: owner,
    to: from.address,
    chainId,
    value: '0x0',
    data: erc20.encodeFunctionData('transfer', [deposit, amount]),
  };
  onSubmit();
  const hash = await request('eth_sendTransaction', [tx]);
  if (!ethers.isHexString(hash, 32)) throw Error('Unknown submission');
  return hash;
}
export async function status(route, hash) {
  if (route.via === 'near')
    return (await read('/api/privacy/near/status', { depositAddress: route.deposit })).status;
  const { success, result: r } = await read(
    socket + 'status?' + new URLSearchParams({ quoteId: route.id, srcTxHash: hash }),
  );
  if (
    success !== true ||
    r?.quoteId !== route.id ||
    r.origin?.chainId !== route.from.chainId ||
    r.destination?.chainId !== route.to.chainId ||
    !same(r.destination.receiverAddress, route.receiver) ||
    !same(r.origin.userAddress, route.owner) ||
    (r.origin.txHash && !same(r.origin.txHash, hash)) ||
    !/^[A-Z_]{2,36}$/.test(r.status)
  )
    throw Error('Status mismatch.');
  if (!['PENDING', 'PROCESSING', 'PENDING_DEPOSIT'].includes(r.status) && !same(r.origin.txHash, hash))
    throw Error('Source transaction mismatch.');
  if (['COMPLETED', 'SUCCESS', 'DONE'].includes(r.status)) {
    const output = r.destination.output?.find((x) => token(x.token, route.to));
    if (
      !ethers.isHexString(r.destination.txHash, 32) ||
      !units(output?.amount) ||
      BigInt(output.amount) < BigInt(route.minimum)
    )
      throw Error('Unverified payout.');
  }
  return r.status;
}
