import { ethers } from 'ethers';
import { send, approve, same, ERC20, FLUID_VAULT, INT_MIN, MAX, MORPHO, NATIVE, POOL, morphoId } from './app.js';
import { wrapsEth } from './assets.js';

// Every lender behind the same six steps. Borrow, Multiply and moving a loan all use these, so a lender is added once.
export const SPOKE = [
  'function supply(uint256,uint256,address) returns (uint256,uint256)',
  'function withdraw(uint256,uint256,address) returns (uint256,uint256)',
  'function borrow(uint256,uint256,address) returns (uint256,uint256)',
  'function repay(uint256,uint256,address) returns (uint256,uint256)',
  'function setUsingAsCollateral(uint256,bool,address)',
  'function getUserReserveStatus(uint256,address) view returns (bool collateral,bool borrowing)',
  'function getUserSuppliedAssets(uint256,address) view returns (uint256)',
  'function getUserTotalDebt(uint256,address) view returns (uint256)',
];
export const COMET = [
  'function supply(address,uint256)',
  'function withdraw(address,uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function borrowBalanceOf(address) view returns (uint256)',
  'function userCollateral(address,address) view returns (uint128 balance,uint128)',
];
const MODES = [
  'function getUserEMode(address) view returns (uint256)',
  'function setUserEMode(uint8)',
  'function setUserUseReserveAsCollateral(address,bool)',
];
// Venus and Euler keep each asset in a contract of its own: `vault` lends, `back` holds the collateral.
export const VTOKEN = [
  'function mint(uint256) returns (uint256)',
  'function redeem(uint256) returns (uint256)',
  'function redeemUnderlying(uint256) returns (uint256)',
  'function borrow(uint256) returns (uint256)',
  'function repayBorrow(uint256) returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function exchangeRateStored() view returns (uint256)',
  'function borrowBalanceStored(address) view returns (uint256)',
];
export const VENUS = [
  'function enterMarkets(address[]) returns (uint256[])',
  'function checkMembership(address,address) view returns (bool)',
];
export const EVAULT = [
  'function deposit(uint256,address) returns (uint256)',
  'function withdraw(uint256,address,address) returns (uint256)',
  'function redeem(uint256,address,address) returns (uint256)',
  'function borrow(uint256,address) returns (uint256)',
  'function repay(uint256,address) returns (uint256)',
  'function disableController()',
  'function balanceOf(address) view returns (uint256)',
  'function convertToAssets(uint256) view returns (uint256)',
  'function debtOf(address) view returns (uint256)',
];
export const EVC = [
  'function enableCollateral(address,address) payable',
  'function enableController(address,address) payable',
  'function getControllers(address) view returns (address[])',
  'function isCollateralEnabled(address,address) view returns (bool)',
];
// github.com/euler-xyz/euler-interfaces, addresses/<network>/CoreAddresses.json
export const EVC_AT = {
  1: '0x0C9a3dd6b8F28529d72d7f9cE918D493519EE383',
  8453: '0x5301c7dD20bD945D2013b48ed0DEE3A284ca8989',
};
export const CURVE = [
  'function create_loan(uint256,uint256,uint256) payable',
  'function add_collateral(uint256) payable',
  'function remove_collateral(uint256,bool)',
  'function borrow_more(uint256,uint256) payable',
  'function repay(uint256,address,int256,bool) payable',
  'function user_state(address) view returns (uint256[4])',
  'function loan_exists(address) view returns (bool)',
];
const BANDS = 10,
  ANY_BAND = 2n ** 255n - 1n;
export const LIQUITY = [
  'function openTrove(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address,address,address) returns (uint256)',
  'function closeTrove(uint256)',
  'function addColl(uint256,uint256)',
  'function withdrawColl(uint256,uint256)',
  'function withdrawBold(uint256,uint256,uint256)',
  'function repayBold(uint256,uint256)',
];
export const TROVES = [
  'function getTroveStatus(uint256) view returns (uint8)',
  'function getLatestTroveData(uint256) view returns ((uint256 entireDebt,uint256 entireColl,uint256,uint256,uint256,uint256,uint256 rate,uint256,uint256,uint256))',
];
// Opened from this wallet, or for it through one of Liquity's own helpers. A loan's number follows from both and an index.
const ZAPPERS = [
  '0x7022a4f4a2b9f0c30a5eb0b0073a8bb4c8e70c1f',
  '0xbd69d3e0ea967d146e925b7572b765c8e9c4127d',
  '0xbe8b230dcd12e246f5edc5c103cc98be68ab636f',
  '0xdccbd7a365aee086aa3b4ede8afe895b20770ae3',
  '0xe85230de04147c4ea363b21cdb801c1c19df0a56',
  '0x75036b1d6de5665c60f5c33bb4a64e8e123211a2',
];
const troveId = (sender, owner, index) =>
  BigInt(
    ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(['address', 'address', 'uint256'], [sender, owner, index]),
    ),
  );
export const trovesOf = (me) =>
  [me, ...ZAPPERS].flatMap((who) => [0, 1, 2, 3, 4].map((index) => troveId(who, me, index)));
const GAS_DEPOSIT = ethers.parseEther('0.0375'),
  WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';

export const targetOf = (tx) => tx.pool ?? tx.morpho ?? tx.vault ?? tx.comet ?? tx.spoke;
// Every contract a market's transactions go to.
export const contractsOf = (tx) => [
  ...new Set([targetOf(tx), tx.vault, tx.back, tx.manager].filter((x) => typeof x === 'string')),
];
// Lenders that open a loan in one call, so nothing can be put in between.
export const opensAtOnce = (tx) => ['fluid', 'curve', 'liquity'].includes(tx.kind);
export const isNativeAsset = (token) => same(token.address, NATIVE);
// Lenders that count everything in one account together, against one limit.
export const pooled = (tx) => tx.kind !== 'morpho' && !opensAtOnce(tx);

// The loan token, where a helper only knows about collateral.
export const asLoan = (r) => ({ ...r, collateral: r.asset });

// A part of a plan is paid 0.1% short, which absorbs interest and leaves something for the last part, which clears the
// loan. exact: the amount someone typed, when nothing follows.
const partOf = (n, exact) => (exact ? n : (n * 999n) / 1000n);

// e: the open position, when there is one. Amounts are in token units.
export function lender(r, s, me, e) {
  const { tx, asset, collateral } = r,
    to = targetOf(tx),
    borrowLabel = 'Borrow ' + asset.symbol,
    repayLabel = 'Repay ' + asset.symbol,
    supplyLabel = 'Supply collateral',
    withdrawLabel = 'Withdraw ' + collateral.symbol;
  const at = (abi) => new ethers.Contract(to, abi, s);
  const nothing = async () => {};
  if (tx.kind === 'aave') {
    const pool = at([...POOL, ...MODES]);
    return {
      to,
      // Pairs whose prices move together get a higher limit in their own mode. Leaving one is only needed to borrow
      // something it does not cover.
      async prepare() {
        const mode = Number(await pool.getUserEMode(me).catch(() => 0));
        if (mode !== (tx.emode ?? 0))
          await send(tx.emode ? 'Use the higher limit' : 'Use the normal limit', pool, 'setUserEMode', [
            tx.emode ?? 0,
          ]);
      },
      // Collateral that only counts inside a mode is not switched on by itself.
      enable: () =>
        tx.base?.ltv === 0
          ? send('Use as collateral', pool, 'setUserUseReserveAsCollateral', [collateral.address, true])
          : nothing(),
      supply: (n, label = supplyLabel) => send(label, pool, 'supply', [collateral.address, n, me, 0]),
      borrow: (n) => send(borrowLabel, pool, 'borrow', [asset.address, n, 2, 0, me]),
      repay: (n, exact) => send(repayLabel, pool, 'repay', [asset.address, partOf(n, exact), 2, me]),
      repayAll: () => send('Repay all', pool, 'repay', [asset.address, MAX, 2, me]),
      withdraw: (n, label = withdrawLabel) => send(label, pool, 'withdraw', [collateral.address, n, me]),
      withdrawAll: (_, label = withdrawLabel) => send(label, pool, 'withdraw', [collateral.address, MAX, me]),
    };
  }
  if (tx.kind === 'aave4') {
    const spoke = at(SPOKE);
    return {
      to,
      prepare: nothing,
      async enable() {
        const { collateral: on } = await spoke.getUserReserveStatus(tx.back, me);
        if (!on) await send('Use as collateral', spoke, 'setUsingAsCollateral', [tx.back, true, me]);
      },
      supply: (n, label = supplyLabel) => send(label, spoke, 'supply', [tx.back, n, me]),
      borrow: (n) => send(borrowLabel, spoke, 'borrow', [tx.reserve, n, me]),
      repay: (n, exact) => send(repayLabel, spoke, 'repay', [tx.reserve, partOf(n, exact), me]),
      repayAll: () => send('Repay all', spoke, 'repay', [tx.reserve, MAX, me]),
      withdraw: (n, label = withdrawLabel) => send(label, spoke, 'withdraw', [tx.back, n, me]),
      withdrawAll: (_, label = withdrawLabel) => send(label, spoke, 'withdraw', [tx.back, MAX, me]),
    };
  }
  if (tx.kind === 'compound') {
    // Compound borrows by withdrawing its own asset, and repays by supplying it.
    const comet = at(COMET);
    return {
      to,
      prepare: nothing,
      enable: nothing,
      supply: (n, label = supplyLabel) => send(label, comet, 'supply', [collateral.address, n]),
      borrow: (n) => send(borrowLabel, comet, 'withdraw', [asset.address, n]),
      repay: (n, exact) => send(repayLabel, comet, 'supply', [asset.address, partOf(n, exact)]),
      repayAll: () => send('Repay all', comet, 'supply', [asset.address, MAX]),
      withdraw: (n, label = withdrawLabel) => send(label, comet, 'withdraw', [collateral.address, n]),
      withdrawAll: (n, label = withdrawLabel) => send(label, comet, 'withdraw', [collateral.address, n]),
    };
  }
  if (tx.kind === 'morpho') {
    const blue = at(MORPHO),
      mp = tx.marketParams;
    // The last repayment names the shares that are left, so parts are paid in shares too.
    let left = e?.shares ?? 0n,
      market;
    return {
      to,
      prepare: nothing,
      enable: nothing,
      supply: (n, label = supplyLabel) => send(label, blue, 'supplyCollateral', [mp, n, me, '0x']),
      borrow: (n) => send(borrowLabel, blue, 'borrow', [mp, n, 0, me, me]),
      async repay(n, exact) {
        if (exact) return send(repayLabel, blue, 'repay', [mp, n, 0, me, '0x']);
        market ??= await blue.market(morphoId(mp));
        // 99.9% of the amount absorbs interest that accrues before this lands.
        const shares =
          (((n * 999n) / 1000n) * (market.totalBorrowShares + 10n ** 6n)) / (market.totalBorrowAssets + 1n);
        left -= shares;
        await send(repayLabel, blue, 'repay', [mp, 0n, shares, me, '0x']);
      },
      repayAll: () => send('Repay all', blue, 'repay', [mp, 0n, left, me, '0x']),
      withdraw: (n, label = withdrawLabel) => send(label, blue, 'withdrawCollateral', [mp, n, me, me]),
      withdrawAll: (n, label = withdrawLabel) => send(label, blue, 'withdrawCollateral', [mp, n, me, me]),
    };
  }
  if (tx.kind === 'venus') {
    const debt = new ethers.Contract(tx.vault, VTOKEN, s),
      back = new ethers.Contract(tx.back, VTOKEN, s),
      pool = at(VENUS);
    // Taking everything out names the shares that are left. Parts are rounded against us, so it is never too many.
    let left = e?.shares ?? 0n,
      price;
    return {
      to: tx.back,
      owe: tx.vault,
      prepare: nothing,
      async enable() {
        if (!(await pool.checkMembership(me, tx.back)))
          await send('Use as collateral', pool, 'enterMarkets', [[tx.back]]);
      },
      supply: (n, label = supplyLabel) => send(label, back, 'mint', [n]),
      borrow: (n) => send(borrowLabel, debt, 'borrow', [n]),
      repay: (n, exact) => send(repayLabel, debt, 'repayBorrow', [partOf(n, exact)]),
      repayAll: () => send('Repay all', debt, 'repayBorrow', [MAX]),
      async withdraw(n, label = withdrawLabel) {
        price ??= await back.exchangeRateStored();
        left -= (n * 10n ** 18n) / price + 2n;
        await send(label, back, 'redeemUnderlying', [n]);
      },
      withdrawAll: (_, label = withdrawLabel) => send(label, back, 'redeem', [left]),
      // Venus answers with a code where others would fail, so the result is read back.
      settled: async () => (await debt.borrowBalanceStored(me)) > (e?.debt ?? 0n),
    };
  }
  if (tx.kind === 'euler') {
    const debt = new ethers.Contract(tx.vault, EVAULT, s),
      back = new ethers.Contract(tx.back, EVAULT, s),
      evc = new ethers.Contract(EVC_AT[r.chainId], EVC, s);
    return {
      to: tx.back,
      owe: tx.vault,
      async prepare() {
        const lenders = await evc.getControllers(me);
        if (lenders.some((x) => !same(x, tx.vault)))
          throw Error('You already have an Euler loan from another vault. Pay that back first.');
      },
      async enable() {
        if (!(await evc.isCollateralEnabled(me, tx.back)))
          await send('Use as collateral', evc, 'enableCollateral', [me, tx.back]);
        if (!(await evc.getControllers(me)).length)
          await send('Allow the loan', evc, 'enableController', [me, tx.vault]);
      },
      supply: (n, label = supplyLabel) => send(label, back, 'deposit', [n, me]),
      borrow: (n) => send(borrowLabel, debt, 'borrow', [n, me]),
      repay: (n, exact) => send(repayLabel, debt, 'repay', [partOf(n, exact), me]),
      async repayAll() {
        await send('Repay all', debt, 'repay', [MAX, me]);
        await send('Release the collateral', debt, 'disableController', []);
      },
      withdraw: (n, label = withdrawLabel) => send(label, back, 'withdraw', [n, me, me]),
      withdrawAll: (_, label = withdrawLabel) => send(label, back, 'redeem', [MAX, me, me]),
    };
  }
  if (tx.kind === 'curve') {
    const c = at(CURVE);
    // The last argument asks for the collateral as a token, not as plain ETH.
    return {
      to,
      prepare: nothing,
      enable: nothing,
      supply: (n, label = supplyLabel) => send(label, c, 'add_collateral', [n]),
      borrow: (n) => send(borrowLabel, c, 'borrow_more', [0n, n]),
      repay: (n, exact) => send(repayLabel, c, 'repay', [partOf(n, exact), me, ANY_BAND, false]),
      repayAll: () => send('Repay all', c, 'repay', [MAX, me, ANY_BAND, false]),
      withdraw: (n, label = withdrawLabel) => send(label, c, 'remove_collateral', [n, false]),
      withdrawAll: nothing, // paying back everything returns it
      async open(col, debt) {
        if (await c.loan_exists(me)) throw Error('You already have this loan. Change it under Your loans.');
        await send('Deposit + borrow', c, 'create_loan', [col, debt, BANDS]);
      },
      close: () => send('Repay + withdraw', c, 'repay', [MAX, me, ANY_BAND, false]),
    };
  }
  if (tx.kind === 'liquity') {
    const ops = at(LIQUITY),
      id = e?.nft;
    return {
      to,
      owe: null, // BOLD is burned without an approval
      prepare: nothing,
      enable: nothing,
      supply: (n, label = supplyLabel) => send(label, ops, 'addColl', [id, n]),
      borrow: (n) => send(borrowLabel, ops, 'withdrawBold', [id, n, n / 50n]),
      repay: (n) => send(repayLabel, ops, 'repayBold', [id, n]),
      repayAll: () => send('Repay all', ops, 'closeTrove', [id]),
      withdraw: (n, label = withdrawLabel) => send(label, ops, 'withdrawColl', [id, n]),
      withdrawAll: nothing,
      async open(col, debt) {
        const troves = new ethers.Contract(tx.manager, TROVES, s);
        let index = 0;
        while (index < 5 && Number(await troves.getTroveStatus(troveId(me, me, index)))) index++;
        if (index === 5) throw Error('You have five loans here already. Close one first.');
        // Liquity holds a little ETH until the loan is closed. It pays for a liquidation if one is ever needed.
        const weth = new ethers.Contract(WETH, ERC20, s),
          mine = same(collateral.address, WETH),
          total = GAS_DEPOSIT + (mine ? col : 0n),
          held = await weth.balanceOf(me),
          // The collateral itself has been wrapped by now, or is about to be in the same batch.
          spare = mine ? (held > col ? held - col : 0n) : held,
          short = GAS_DEPOSIT - spare;
        if (short > 0n) await send('Wrap ' + ethers.formatEther(short) + ' ETH', weth, 'deposit', [], short);
        await approve(weth, to, total, 'WETH');
        await send('Deposit + borrow', ops, 'openTrove', [
          me,
          index,
          col,
          debt,
          0n,
          0n,
          BigInt(tx.rate),
          debt / 50n,
          ethers.ZeroAddress,
          ethers.ZeroAddress,
          ethers.ZeroAddress,
        ]);
      },
      close: () => send('Repay + withdraw', ops, 'closeTrove', [id]),
    };
  }
  // Fluid keeps each position in an NFT and does everything in one call. A new one gets its number when it lands.
  const vault = at(FLUID_VAULT),
    nft = e?.nft ?? 0,
    operate = (label, col, debt, value = 0n) => send(label, vault, 'operate', [nft, col, debt, me], value);
  const own = isNativeAsset(collateral),
    owed = isNativeAsset(asset);
  return {
    to,
    prepare: nothing,
    enable: nothing,
    supply: (n, label = supplyLabel) => operate(label, n, 0n, own ? n : 0n),
    borrow: (n) => operate(borrowLabel, 0n, n),
    repay: (n, exact) => operate(repayLabel, 0n, -partOf(n, exact), owed ? partOf(n, exact) : 0n),
    repayAll: (n) => operate('Repay all', 0n, INT_MIN, owed ? n : 0n),
    withdraw: (n, label = withdrawLabel) => operate(label, -n, 0n),
    withdrawAll: (_, label = withdrawLabel) => operate(label, INT_MIN, 0n),
    open: (col, debt) => operate('Deposit + borrow', col, debt, own ? col : 0n),
    close: (hasCol, hasDebt, n) =>
      operate('Repay + withdraw', hasCol ? INT_MIN : 0n, hasDebt ? INT_MIN : 0n, hasDebt && owed ? n : 0n),
  };
}

// What the wallet can pay with: the token, and ETH where that can be wrapped into it.
export async function payable(p, chainId, token, owner) {
  if (isNativeAsset(token)) return p.getBalance(owner);
  const held = await new ethers.Contract(token.address, ERC20, p).balanceOf(owner);
  return wrapsEth(chainId, token) ? held + (await p.getBalance(owner)) : held;
}

// Approvals for a whole plan, added up per token and spender, so each is asked for once.
export function approvals(s) {
  const need = new Map();
  return {
    add(token, spender, amount) {
      if (isNativeAsset(token) || !(amount > 0n)) return;
      const key = (token.address + spender).toLowerCase(),
        known = need.get(key);
      need.set(key, { token, spender, amount: (known?.amount || 0n) + amount });
    },
    async send() {
      for (const { token, spender, amount } of need.values())
        await approve(new ethers.Contract(token.address, ERC20, s), spender, amount, token.symbol);
    },
  };
}
