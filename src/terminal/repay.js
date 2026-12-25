import { ethers } from 'ethers';
import { same, data, ERC20, POOL, MP, MAX, send, sendTx } from './app.js';
import { LEV } from './lev.js';
import { validateMarket, requireTerms } from './safety.js';
import { terminalState } from './state.js';
import { reviewAction } from './runtime.js';
import { flushBatch } from './transactions.js';
import { REPAY_CODE, REPAY_RUNTIME_HASH } from './repay-code.js';

// Aave address book, keyed by network and pool (Spark shares the pool ABI).
const AAVE_REPAY = {
  '1:0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2': '0x35bb522b102326ea3f1141661df4626c87000e3e',
  '1:0x4e033931ad43597d96d6bcc25c280717730b58b1': '0x66e1abdb06e7363a618d65a910c540dfed23754f',
  '10:0x794a61358d6845594f94dc1db02a252b5b4814ad': '0x5d4d4007a4c6336550ddaa2a7c0d5e7972eebd16',
  '137:0x794a61358d6845594f94dc1db02a252b5b4814ad': '0x5d4d4007a4c6336550ddaa2a7c0d5e7972eebd16',
  '8453:0xa238dd80c259a72e81d7e4664a9801593f98d1c5': '0x63dfa7c09dc2ff4030d6b8dc2ce6262bf898c8a4',
  '42161:0x794a61358d6845594f94dc1db02a252b5b4814ad': '0xe28e2c8d240dd5ebd0adcab86fbd79df7a052034',
};
const repayAdapter = (r) => r.tx.kind === 'aave' && AAVE_REPAY[r.chainId + ':' + r.tx.pool.toLowerCase()];
// WETH (pegged ETH on BNB Chain), then supported loan assets.
const REPAY_ASSETS = {
  1: [
    '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    '0xdac17f958d2ee523a2206206994597c13d831ec7',
  ],
  10: [
    '0x4200000000000000000000000000000000000006',
    '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
    '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58',
    '0x7f5c764cbc14f9669b88837ca1490cca17c31607',
  ],
  56: [
    '0x2170ed0880ac9a755fd29b2688956bd959f933f8',
    '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
    '0x55d398326f99059ff775485246999027b3197955',
  ],
  137: [
    '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619',
    '0x2791bca1f2de4661ed88a30c99a7a9449aa84174',
    '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
    '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
  ],
  143: [
    '0xee8c0e9f1bffb4eb878d8f15f368a02a35481242',
    '0x754704bc059f8c67012fed69bc8a327a5aafb603',
    '0xe7cd86e13ac4309349f30b3435a9d337750fc82d',
  ],
  8453: ['0x4200000000000000000000000000000000000006', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  9745: ['0x9895d81bb462a195b4922ed7de0e3acd007c32cb', '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb'],
  42161: [
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
    '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
    '0xff970a61a04b1ca14834a43f5de4533ebddb5cc8',
  ],
  59144: [
    '0xe5d7c2a44ffddf6b295a15c148167daaaf5cf34f',
    '0x176211869ca2b568f2a7d4ee941e073a821ee1ff',
    '0xa219439258ca9da29e9cc4ce5596924745e12b93',
  ],
};

// ETH against USDC or USDT can be paid back in one step on Aave. `helper`: with the one-use contract, on Morpho too.
function repayListed(r, helper) {
  const [collateral, ...assets] = REPAY_ASSETS[r.chainId] || [];
  return !!(
    (helper ? ['aave', 'morpho'].includes(r.tx.kind) : repayAdapter(r)) &&
    collateral &&
    same(collateral, r.collateral.address) &&
    r.collateral.decimals === 18 &&
    r.asset.decimals === (r.chainId === 56 ? 18 : 6) &&
    assets.includes(r.asset.address.toLowerCase())
  );
}
function validateRepayment(r) {
  validateMarket(r);
  requireTerms(repayListed(r, true), r.protocol);
}

async function repayAave(r, s, me, target, close) {
  validateRepayment(r);
  const adapter = repayAdapter(r),
    asset = r.asset.address,
    weth = r.collateral.address,
    dd = r.asset.decimals;
  requireTerms(adapter, 'Aave');
  const pool = new ethers.Contract(
    r.tx.pool,
    [
      ...POOL,
      'function FLASHLOAN_PREMIUM_TOTAL() view returns (uint128)',
      'function flashLoanSimple(address,address,uint256,bytes,uint16)',
    ],
    s,
  );
  const [reserve, loan, premium] = await Promise.all([
    pool.getReserveData(weth),
    pool.getReserveData(asset),
    pool.FLASHLOAN_PREMIUM_TOTAL(),
  ]);
  const receipt = new ethers.Contract(reserve.aToken, ERC20, s);
  const [debt, balance, allowance] = await Promise.all([
    new ethers.Contract(loan.variableDebtToken, ERC20, s).balanceOf(me),
    receipt.balanceOf(me),
    receipt.allowance(me, adapter),
  ]);
  if (debt <= target) throw Error('Debt changed. Refresh your position before repaying.');
  const all = target === 0n;
  const amount = all ? debt + debt / 1000n + 1n : debt - target;
  const quoter = new ethers.Contract(
    r.chainId === 8453
      ? '0x3d4e44eb1374240ce5f1b871ab261cd16335b76a'
      : '0x61ffe014ba17989e743c5f6cb21bf9697530b21e',
    ['function quoteExactOutputSingle((address,address,uint256,uint24,uint160)) returns (uint256)'],
    s,
  );
  const quotes = await Promise.all(
    [500, 3000].map(async (fee) => {
      const input = await quoter.quoteExactOutputSingle.staticCall([weth, asset, amount, fee, 0]).catch(() => 0n);
      return { fee, input };
    }),
  );
  const best = quotes.filter((q) => q.input > 0n).sort((a, b) => (a.input < b.input ? -1 : 1))[0];
  if (!best) return false;
  const max = (best.input * BigInt(10000 + LEV.SLIP_BPS) + 9999n) / 10000n;
  const cost = max + (max * premium + 9999n) / 10000n;
  const costUsd = +ethers.formatEther(cost) * data.ethUsd;
  if (cost > balance || !(costUsd > 0 && costUsd <= +ethers.formatUnits(amount, dd) * 1.02))
    throw Error('Repayment would use too much collateral. Check the swap price and try again.');

  // Augustus v6 packs sorted tokens with the direction in bit 255.
  const abi = ethers.AbiCoder.defaultAbiCoder();
  const pair = BigInt(weth) < BigInt(asset) ? [BigInt(weth) | (1n << 255n), asset] : [BigInt(asset), weth];
  const path = abi.encode(['uint256', 'address', 'uint24'], [...pair, best.fee]);
  const augustus = new ethers.Interface([
    'function swapExactAmountOutOnUniswapV3((address,address,uint256,uint256,uint256,bytes32,address,bytes),uint256,bytes)',
  ]);
  const buy = augustus.encodeFunctionData('swapExactAmountOutOnUniswapV3', [
    [weth, asset, max, amount, best.input, ethers.ZeroHash, adapter, path],
    0,
    '0x',
  ]);
  // For full repayment Aave replaces toAmount with live debt, including interest since the quote.
  const offset = all ? 4 + 6 * 32 : 0;
  const params = abi.encode(
    ['address', 'uint256', 'uint256', 'uint256', 'bytes', '(uint256,uint256,uint8,bytes32,bytes32)'],
    [
      asset,
      amount,
      offset,
      2,
      abi.encode(['bytes', 'address'], [buy, '0x6a000f20005980200259b80c5102003040001068']),
      [0, 0, 0, ethers.ZeroHash, ethers.ZeroHash],
    ],
  );

  // Aave receipts allow replacing an existing allowance directly.
  if (allowance < cost) await send('Approve collateral receipt', receipt, 'approve', [adapter, cost]);
  await send('Repay with collateral', pool, 'flashLoanSimple', [adapter, weth, max, params, 0]);
  if (close) await send('Withdraw WETH', pool, 'withdraw', [weth, MAX, me]);
  const count = terminalState.batch.atomic ? 1 : terminalState.batch.calls.length;
  if (
    !(await reviewAction(
      'Repay with Aave collateral',
      `Repay ${ethers.formatUnits(debt - target, dd)} ${r.asset.symbol}${all ? ' plus accrued interest' : ''}. Spend at most ${ethers.formatEther(cost)} WETH including the Aave fee (${Number(premium) / 100}%). ${close ? 'Withdraw the rest as WETH.' : 'The rest stays supplied.'} ${count} wallet confirmation${count === 1 ? '' : 's'}.`,
      'Continue',
    ))
  )
    throw Error('Repayment cancelled.');
  terminalState.batch.reviewedSteps = true;
  await flushBatch('Repay with collateral');
  return true;
}

// For wallets without batching, commit to the owner and market before asking Kyber
// to send the swap proceeds to the resulting CREATE2 address.
const REPAY_FACTORY = '0x4e59b44847b379578588920ca78fbf26c0b4956c';
const repayTerms = () => `(address,address,${MP},address,address,uint256,bool,bool)`;
async function prepareRepayment(r, s, me, all, close) {
  validateRepayment(r);
  const code = await s.provider.getCode(REPAY_FACTORY);
  requireTerms(
    ethers.keccak256(code) === '0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989',
    'Deployment proxy',
  );
  const { tx, asset, collateral } = r;
  let receipt = ethers.ZeroAddress,
    liability = ethers.ZeroAddress;
  if (tx.kind === 'aave') {
    const pool = new ethers.Contract(tx.pool, POOL, s);
    receipt = (await pool.getReserveData(collateral.address)).aToken;
    liability = (await pool.getReserveData(asset.address)).variableDebtToken;
    requireTerms(receipt !== ethers.ZeroAddress && liability !== ethers.ZeroAddress, r.protocol);
  }
  const morpho = tx.kind === 'morpho';
  const market = morpho
    ? tx.marketParams
    : [asset.address, collateral.address, ethers.ZeroAddress, ethers.ZeroAddress, 0];
  const expires = Math.floor(Date.now() / 1000) + 900;
  const terms = [me, morpho ? tx.morpho : tx.pool, market, receipt, liability, expires, all, close];
  const hash = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([repayTerms()], [terms]));
  const init = ethers.concat([REPAY_CODE, hash]),
    salt = ethers.randomBytes(32);
  const address = ethers.getCreate2Address(REPAY_FACTORY, salt, ethers.keccak256(init));
  return { address, terms, hash, receipt, expires, deployment: ethers.concat([salt, init]) };
}

async function runRepayment(r, s, e, helper, quotes, close) {
  const { address, terms, receipt, expires, deployment } = helper;
  const sold = quotes.reduce((sum, q) => sum + q.amountIn, 0n);
  const minimum = quotes.reduce((sum, q) => sum + q.min, 0n);
  const value = +ethers.formatEther(sold) * data.ethUsd;
  if (
    !quotes.length ||
    sold > e.col ||
    !(value > 0 && value <= +ethers.formatUnits(minimum, r.asset.decimals) * 1.02)
  )
    throw Error('Repayment would use too much collateral. Check the swap price and try again.');
  terminalState.batch.expiresAt = expires * 1000;
  terminalState.batch.verifyDeployment = async () => {
    const [code, commitment] = await Promise.all([s.provider.getCode(address), s.provider.getStorage(address, 0)]);
    if (ethers.keccak256(code) !== REPAY_RUNTIME_HASH || commitment !== helper.hash)
      throw Error('Could not verify the repayment contract. No permission granted.');
  };
  await sendTx('Deploy one-use repayment contract', s, { to: REPAY_FACTORY, data: deployment, value: 0n });
  const morpho = r.tx.kind === 'morpho';
  let auth;
  if (morpho) {
    auth =
      'Morpho grants account-wide manager permission. It stays recorded, but only your wallet can use this contract, once, for this market.';
    const blue = new ethers.Contract(r.tx.morpho, ['function setAuthorization(address,bool)'], s);
    await send('Authorize repayment contract on Morpho', blue, 'setAuthorization', [address, true]);
  } else {
    const limit = close ? e.col + e.col / 1000n + 1n : sold + 3n * BigInt(quotes.length);
    auth = `Approve receipts for up to ${ethers.formatEther(limit)} ${r.collateral.symbol} including any withdrawal.`;
    await send('Approve collateral receipt', new ethers.Contract(receipt, ERC20, s), 'approve', [address, limit]);
  }
  const helperContract = new ethers.Contract(
    address,
    [`function run(${repayTerms()},(uint256,uint256,bytes)[])`],
    s,
  );
  await send('Repay with collateral', helperContract, 'run', [
    terms,
    quotes.map((q) => [q.amountIn, q.min, q.data]),
  ]);
  if (
    !(await reviewAction(
      'Review 3 wallet transactions',
      `Deploy an unaudited one-use contract (extra gas). It expires at ${new Date(expires * 1000).toLocaleTimeString()}. ${auth}\n\nSell ${ethers.formatEther(sold)} ${r.collateral.symbol} via KyberSwap for at least ${ethers.formatUnits(minimum, r.asset.decimals)} ${r.asset.symbol} to repay ${r.protocol}. ${close ? 'Withdraw remaining collateral to your wallet.' : 'Leave remaining collateral supplied.'} Any excess goes to your wallet.\n\n${address}`,
      'Continue',
    ))
  )
    throw Error('Repayment cancelled.');
  terminalState.batch.reviewedSteps = true;
  await flushBatch('Repay with collateral');
}

export { repayListed, repayAave, prepareRepayment, runRepayment };
