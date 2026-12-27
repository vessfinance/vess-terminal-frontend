import { acted, spoken } from './activity.js';
import { Contract, formatUnits, parseUnits, ZeroAddress } from 'ethers';
import { terminalState } from './state.js';
import { signer, walletProvider } from './wallet.js';
import { checkWallet, prepareBatch, flushBatch } from './transactions.js';
import { sendTx, switchChain } from './app.js';
import { withRpc } from './runtime.js';
import { Funding, openFunding } from './funding.js';
import { heldBy, readFunds, totalHeld } from './funds.js';
import { floorTo } from './assets.js';
import { bring, needActions, needOf, owned } from './need.js';
import { after, readGas, STEPS } from './costs.js';

// Transaction destinations never come from the market feed.
const lagoon = {
  id: 1,
  token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  decimals: 18,
  address: '0xfc5d859cdbb1e986cac4d77e8e43a6ebee3fc4b8',
  symbol: 'lockstepUSDC',
};
const arb = { id: 42161, token: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6 };
const vaults = {
  'lagoon-usdc': lagoon,
  orchard: { ...arb, address: '0xaa586f2076a05e5767d772849d0a96fd2879639d', symbol: 'orchardUSDC' },
  t3tris: { ...arb, address: '0x24d0ebaf785dab35350a12dee1f37e9c8efbcc39', symbol: 'lockstepUSDC' },
};
const erc20 = [
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
  'function approve(address,uint256) returns(bool)',
];
const common = [
  ...erc20,
  'function asset() view returns(address)',
  'function decimals() view returns(uint8)',
  'function symbol() view returns(string)',
  'function paused() view returns(bool)',
];
const lagoonAbi = [
  ...common,
  'function isTotalAssetsValid() view returns(bool)',
  'function isAllowed(address) view returns(bool)',
  'function pendingDepositRequest(uint256,address) view returns(uint256)',
  'function pendingRedeemRequest(uint256,address) view returns(uint256)',
  'function maxMint(address) view returns(uint256)',
  'function maxWithdraw(address) view returns(uint256)',
  'function syncDeposit(uint256,address,address)',
  'function requestDeposit(uint256,address,address)',
  'function requestRedeem(uint256,address,address)',
  'function mint(uint256,address)',
  'function withdraw(uint256,address,address)',
  'function cancelRequestDeposit()',
];
const t3Abi = [
  ...common,
  'function isVaultOpen() view returns(bool)',
  'function isDepositEnabled() view returns(bool)',
  'function isEndOfFund() view returns(bool)',
  'function isDepositWhitelistEnabled() view returns(bool)',
  'function isDepositWhitelisted(address) view returns(bool)',
  'function getFullBalanceOf(address) view returns((uint256,uint256,uint256,uint256,uint256,uint256))',
  'function requestDeposit(address,bool,uint256,bytes)',
  'function requestRedeem(address,address,address,bool,uint256)',
  'function deposit(uint256,address)',
  'function redeem(uint256,address,address)',
  'function claimDeposit(address)',
  'function claimRedeem(address,address,bool)',
  'function decreaseDepositRequest(address,bool,uint256,uint256)',
  'function decreaseRedeemRequest(address,address,uint256)',
  'function previewDecreaseDepositRequest(address,uint256) view returns(uint256,uint256)',
];
function config(row) {
  const cfg = vaults[row.slug];
  if (
    !cfg?.address ||
    row.contract?.toLowerCase() !== cfg.address ||
    row.chain !== (cfg.id === 1 ? 'Ethereum' : 'Arbitrum')
  )
    throw Error('Vault address or chain does not match Vess records.');
  return cfg;
}
async function read(cfg, owner, provider) {
  const v = new Contract(cfg.address, cfg === lagoon ? lagoonAbi : t3Abi, provider);
  const token = new Contract(cfg.token, erc20, provider);
  const [asset, decimals, symbol, paused, usdc, allowance, instant, enabled, allowed, balances] =
    await Promise.all([
      v.asset(),
      v.decimals(),
      v.symbol(),
      v.paused(),
      token.balanceOf(owner),
      token.allowance(owner, cfg.address),
      cfg === lagoon ? v.isTotalAssetsValid() : v.isVaultOpen(),
      // a vault closing for good keeps its deposit switch on
      cfg === lagoon || Promise.all([v.isDepositEnabled(), v.isEndOfFund()]).then(([on, ended]) => on && !ended),
      cfg === lagoon
        ? v.isAllowed(owner)
        : Promise.all([v.isDepositWhitelistEnabled(), v.isDepositWhitelisted(owner)]).then(
            ([on, ok]) => !on || ok,
          ),
      cfg === lagoon
        ? Promise.all([
            v.pendingDepositRequest(0, owner),
            v.maxMint(owner),
            v.balanceOf(owner),
            v.pendingRedeemRequest(0, owner),
            v.maxWithdraw(owner),
          ])
        : v.getFullBalanceOf(owner),
    ]);
  if (asset.toLowerCase() !== cfg.token || Number(decimals) !== cfg.decimals || symbol !== cfg.symbol)
    throw Error('Unexpected vault asset or share token.');
  const [pendingDeposit, claimShares, shares, pendingRedeem, claimAssets] = balances;
  return {
    v,
    token,
    paused,
    enabled,
    allowed,
    instant,
    allowance,
    usdc,
    shares,
    pendingDeposit,
    pendingRedeem,
    claimShares,
    claimAssets,
  };
}
export async function vaultBalance(row, owner) {
  const cfg = config(row);
  return withRpc(cfg.id, async (provider) => {
    const b = await read(cfg, owner, provider);
    const fmt = (n, d = cfg.decimals) => formatUnits(n, d).replace(/\.0$/, '');
    return {
      usdc: fmt(b.usdc, 6),
      shares: fmt(b.shares),
      pendingDeposit: fmt(b.pendingDeposit, 6),
      pendingRedeem: fmt(b.pendingRedeem),
      claimShares: fmt(b.claimShares),
      claimAssets: fmt(b.claimAssets, 6),
      instant: b.instant,
      paused: b.paused,
      enabled: b.enabled,
      allowed: b.allowed,
    };
  });
}
function amountOf(text, decimals) {
  if (!/^\d*\.?\d+$/.test(text) || text.length > 60 || (text.split('.')[1]?.length || 0) > decimals)
    throw Error('Enter a valid amount with up to ' + decimals + ' decimals.');
  const amount = parseUnits(text, decimals);
  if (amount <= 0n) throw Error('Enter a positive amount.');
  return amount;
}
export async function vaultAction(row, owner, action, text, signal) {
  const cfg = config(row);
  if (terminalState.busy || terminalState.batch) throw Error('Finish what is open in your wallet first.');
  const plan = {
    signal,
    owner,
    chain: cfg.id,
    provider: walletProvider(),
    revision: terminalState.walletRevision,
  };
  terminalState.busy = true;
  try {
    await switchChain(cfg.id, plan.provider);
    await checkWallet(plan);
    const s = await signer();
    const b = await read(cfg, owner, s);
    if (b.paused) throw Error('This vault is paused right now.');
    const isLagoon = cfg === lagoon;
    const deposit = action === 'deposit';
    const withdraw = action === 'withdraw';
    const instant = b.instant && (deposit || (!isLagoon && withdraw));
    let label, fn, args;
    const amount = deposit || withdraw ? amountOf(text, deposit ? 6 : cfg.decimals) : b[action];
    if (typeof amount !== 'bigint' || amount <= 0n) throw Error('There is nothing here to take out.');
    if (deposit) {
      if (!b.allowed) throw Error('This vault only takes deposits from approved wallets.');
      if (!b.enabled || amount > b.usdc) throw Error(b.enabled ? 'Insufficient USDC.' : 'Deposits are disabled.');
      label = instant ? 'Deposit USDC' : 'Request deposit';
      fn = instant ? (isLagoon ? 'syncDeposit' : 'deposit') : 'requestDeposit';
      args = isLagoon
        ? [amount, owner, instant ? ZeroAddress : owner]
        : instant
          ? [amount, owner]
          : [owner, false, amount, '0x'];
    } else if (withdraw) {
      if (amount > b.shares) throw Error('That is more than you have here.');
      label = instant ? 'Redeem shares' : 'Request withdrawal';
      fn = instant ? 'redeem' : 'requestRedeem';
      args = isLagoon || instant ? [amount, owner, owner] : [owner, owner, owner, false, amount];
    } else if (action === 'claimShares') {
      label = 'Claim shares';
      fn = isLagoon ? 'mint' : 'claimDeposit';
      args = isLagoon ? [amount, owner] : [owner];
    } else if (action === 'claimAssets') {
      label = 'Claim USDC';
      fn = isLagoon ? 'withdraw' : 'claimRedeem';
      args = isLagoon ? [amount, owner, owner] : [owner, owner, false];
    } else if (action === 'pendingDeposit') {
      label = 'Cancel deposit';
      fn = isLagoon ? 'cancelRequestDeposit' : 'decreaseDepositRequest';
      args = isLagoon ? [] : [owner, false, amount, (await b.v.previewDecreaseDepositRequest(owner, amount))[0]];
    } else if (action === 'pendingRedeem' && !isLagoon) {
      label = 'Cancel withdrawal';
      fn = 'decreaseRedeemRequest';
      args = [owner, owner, amount];
    } else throw Error('Unsupported vault operation.');
    const approval = deposit && amount > b.allowance;
    if (approval) await prepareBatch(plan);
    signal.throwIfAborted();
    const send = async (name, contract, method, params) => {
      signal.throwIfAborted();
      await checkWallet(plan);
      const tx = { to: contract.target, data: contract.interface.encodeFunctionData(method, params), value: 0n };
      if (plan.atomic) return void plan.calls.push({ label: name, s, tx });
      return sendTx(name, s, tx, plan);
    };
    plan.calls = [];
    if (approval) await send('Approve USDC', b.token, 'approve', [cfg.address, amount]);
    const next = await read(cfg, owner, s);
    if (
      next.paused ||
      next.instant !== b.instant ||
      (deposit && (!next.enabled || next.usdc < amount || (!plan.atomic && next.allowance < amount))) ||
      (!deposit && !withdraw && next[action] !== amount)
    )
      throw Error('The vault has changed. Check the amounts again.');
    let hash = await send(label, b.v, fn, args);
    if (plan.atomic) hash = await flushBatch(label, plan);
    const usd = spoken(formatUnits(amount, 6)) + ' USDC',
      shares = spoken(formatUnits(amount, cfg.decimals)) + ' shares';
    acted(
      row.name,
      {
        deposit: 'Deposited ' + usd,
        withdraw: (instant ? 'Withdrew ' : 'Asked to withdraw ') + shares,
        claimShares: 'Claimed ' + shares,
        claimAssets: 'Claimed ' + usd,
        pendingDeposit: 'Took back a deposit of ' + usd,
        pendingRedeem: 'Kept ' + shares,
      }[action],
      { chainId: cfg.id, hash },
    );
    return hash;
  } finally {
    terminalState.busy = false;
  }
}
// Brings USDC to the network the vault takes deposits on.
const usdc = (row) => ({ ...(config(row).id === 1 ? Funding.mainnet : Funding.arb), chainId: config(row).id });
export const fundVault = (row, need) =>
  openFunding({
    ...Funding.wallet('USDC on ' + row.chain, config(row).id, usdc(row)),
    ...(need && { wantUsd: need.worth, missing: need.missing, from: need.from }),
  });
export const vaultGas = (need) => needActions.gas(need);
// A market trade is paid with USDC on Ethereum, on every venue. have: USDC on all networks together.
export function marketFunds(amount) {
  readFunds(() => {});
  readGas(() => {});
  const token = { ...Funding.mainnet, chainId: 1 },
    held = heldBy([[1, Funding.mainnet]]);
  if (!held) return {};
  const have = owned('USDC');
  return {
    have,
    max: floorTo(held[1] >= 0.01 ? held[1] : have),
    need: needOf({ chainId: 1, token, amount }),
  };
}
export const bringUsdc = (need) => bring(need);
// What the wallet holds: how much of it can go in, and what is missing for an amount.
export function vaultFunds(row, amount, apy) {
  readFunds(() => {});
  readGas(() => {});
  // A vault that does not match our records cannot be paid into.
  if (!vaults[row.slug]) return {};
  const { id } = config(row),
    held = heldBy([
      [1, Funding.mainnet],
      [42161, Funding.arb],
    ]);
  return {
    start: held && floorTo(held[id] || totalHeld(held)),
    keeps:
      apy > 0 && amount > 0
        ? after({ chainId: id, token: usdc(row), amount, usd: amount, gain: amount * apy, units: STEPS.earn })
        : null,
    need: needOf({ chainId: config(row).id, token: usdc(row), amount }),
  };
}
