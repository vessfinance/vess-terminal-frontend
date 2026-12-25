import { ethers } from 'ethers';
import { MARKET_TARGETS, TENOR_DEPLOYMENTS, TENOR_ABI } from './contracts.js';
import { same } from './app.js';
import { contractsOf, targetOf } from './lenders.js';

// Fail closed before requesting any wallet signature, including for approvals in a bundle.
function requireTerms(valid, venue) {
  if (!valid) throw Error(venue + ' returned an unrecognized contract or changed terms. No transaction sent.');
}
// Contracts checked before this build shipped. Anything else is neither listed nor sent to.
function isPinned({ chainId, tx }) {
  const known = MARKET_TARGETS[chainId + ':' + tx.kind];
  return !!known && !!targetOf(tx) && contractsOf(tx).every((x) => known.includes(x.toLowerCase()));
}
function validateMarket(market) {
  const { tx, asset, collateral, protocol } = market;
  requireTerms(isPinned(market), protocol);
  if (tx.kind === 'morpho') {
    const mp = tx.marketParams;
    requireTerms(same(mp.loanToken, asset.address) && same(mp.collateralToken, collateral.address), protocol);
  }
}
function validateKyber(route, build, input, output, amount, owner, slip = 50) {
  const router = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
  const abi = new ethers.Interface([
    'function swap((address,address,bytes,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes))',
  ]);
  requireTerms(
    same(build.routerAddress, router) &&
      same(route.tokenIn, input) &&
      same(route.tokenOut, output) &&
      BigInt(route.amountIn) === BigInt(amount) &&
      BigInt(build.amountOut) > 0n &&
      BigInt(build.transactionValue || 0) === (/^0xe{40}$/i.test(input) ? BigInt(amount) : 0n) &&
      build.data.startsWith('0xe21fd0e9'),
    'Kyber',
  );
  const desc = abi.decodeFunctionData('swap', build.data)[0][3];
  requireTerms(
    same(desc[0], input) &&
      same(desc[1], output) &&
      same(desc[6], owner) &&
      desc[7] === BigInt(amount) &&
      desc[8] >= (BigInt(build.amountOut) * BigInt(10000 - slip)) / 10000n &&
      desc[10] === '0x',
    'Kyber',
  );
}
function validatePendle(j, market, input, output, amount, owner, min) {
  const route = j.routes[0],
    tx = route.tx,
    selector = tx.data.slice(0, 10).toLowerCase();
  const router = '0x888888888889758F76e7103c6CbF23ABbF58F946';
  const check = (ok) => requireTerms(ok, 'Pendle');
  check(
    (!tx.from || same(tx.from, owner)) &&
      (tx.chainId == null || Number(tx.chainId) === market.chainId) &&
      same(tx.to, router) &&
      BigInt(tx.value || 0) === 0n &&
      min > 0n &&
      route.outputs.length === 1 &&
      same(route.outputs[0].token, output),
  );
  check(
    j.requiredApprovals?.length === 1 &&
      j.requiredApprovals.every(
        (a) =>
          same(a.token, input) &&
          BigInt(a.amount) === BigInt(amount) &&
          (!a.spender || same(a.spender, router)) &&
          (!a.spenderAddress || same(a.spenderAddress, router)),
      ),
  );
  const buy = same(output, market.collateral.address);
  const redeem = !buy && market.expired;
  check(selector === (buy ? '0xc81f847a' : redeem ? '0x47f1de22' : '0x594a88cc'));
  // Router V4. Decode the token tuple, including the dynamic swap data, directly from calldata.
  const token = '(address,uint256,address,address,(uint8,address,bytes,bool))';
  const types = ['address', 'address', 'uint256', ...(buy ? ['uint256[5]'] : []), token];
  const args = ethers.AbiCoder.defaultAbiCoder().decode(types, '0x' + tx.data.slice(10));
  check(
    same(args[0], owner) &&
      (redeem ? ethers.isAddress(args[1]) && args[1] !== ethers.ZeroAddress : same(args[1], market.pendleMarket)),
  );
  const [asset, value] = args.at(-1);
  check(
    buy
      ? same(asset, input) && value === BigInt(amount) && args[2] >= min
      : same(asset, output) && value >= min && args[2] === BigInt(amount),
  );
}
function validateTenor(p, request, action, market) {
  const { chain_id: id, wallet: owner, maturity_id: maturity, size, deposit_collateral: deposit } = request;
  const d = TENOR_DEPLOYMENTS[id],
    check = (ok) => requireTerms(ok, 'Tenor');
  check(d && market && p.chain_id === id && same(owner, p.wallet) && p.action === action && p.status === 'ready');
  check(p.steps.length > 0 && p.steps.length <= 6 && p.steps.at(-1).role === 'main');
  if (size) check(p.quote?.maturity_id === maturity && p.quote.size.principal === size.principal);
  const loan = market.asset.address,
    token = deposit?.token || loan,
    limit = BigInt(deposit?.amount || size?.principal || market.repayLimit || 0);
  const abi = ethers.AbiCoder.defaultAbiCoder(),
    adapter = new ethers.Interface(TENOR_ABI);
  const bundle = new ethers.Interface([
    'function multicall((address to,bytes data,uint256 value,bool skip,bytes32 callback)[] calls)',
  ]);
  const checkMarket = (m) =>
    check(
      Number(m.chainId) === id &&
        same(m.midnight, d.midnight) &&
        same(m.loanToken, loan) &&
        Number(m.maturity) === market.maturesAt,
    );
  const allowed = {
    lend: ['execute'],
    borrow: ['midnightSupplyCollateral', 'execute'],
    repay: ['midnightRepay', 'midnightWithdrawCollateral'],
    redeem: ['midnightWithdraw'],
    resell: ['execute'],
    manage: ['midnightWithdrawCollateral'],
  };
  let pulled = 0n,
    main = false,
    operation = false;
  for (const step of p.steps) {
    const tx = step.transaction,
      selector = tx.data.slice(0, 10);
    check(
      !main &&
        BigInt(tx.value || 0) === 0n &&
        (!tx.from || same(tx.from, owner)) &&
        (tx.chainId == null || Number(tx.chainId) === id) &&
        (tx.chain_id == null || Number(tx.chain_id) === id),
    );
    const decode = (types) => abi.decode(types, '0x' + tx.data.slice(10));
    if (step.role === 'approval') {
      const [spender, amount] = decode(['address', 'uint256']);
      check(
        same(tx.to, token) && selector === '0x095ea7b3' && same(spender, d.general_adapter1) && amount <= limit,
      );
    } else if (step.role === 'bootstrap') {
      const [who, enabled, user] = decode(['address', 'bool', 'address']);
      check(
        same(tx.to, d.midnight) &&
          selector === '0xb78212ab' &&
          same(who, d.authorization_adapter) &&
          enabled &&
          same(user, owner),
      );
    } else {
      check(step.role === 'main' && same(tx.to, d.bundler3));
      main = true;
      for (const c of bundle.decodeFunctionData('multicall', tx.data)[0]) {
        check(c.value === 0n && !c.skip && c.callback === ethers.ZeroHash);
        const args = (types) => abi.decode(types, '0x' + c.data.slice(10));
        if (same(c.to, d.authorization_adapter)) {
          const [target, enabled] = args(['address', 'bool']);
          check(c.data.startsWith('0x3797ab43') && same(target, d.tenor_adapter) && enabled);
        } else if (same(c.to, d.general_adapter1)) {
          const [asset, target, amount] = args(['address', 'address', 'uint256']);
          pulled += amount;
          check(
            c.data.startsWith('0xd96ca0b9') &&
              same(asset, token) &&
              same(target, d.tenor_adapter) &&
              pulled <= limit,
          );
        } else {
          check(same(c.to, d.tenor_adapter));
          const fn = adapter.parseTransaction({ data: c.data });
          check(fn && (fn.name === 'erc20Transfer' || allowed[action]?.includes(fn.name)));
          const a = fn.args;
          if (a.receiver) check(same(a.receiver, owner) || same(a.receiver, d.tenor_adapter));
          if (a.market) checkMarket(a.market);
          if (fn.name === 'execute') {
            check(
              a.actions.length &&
                Number(a.params.deadline) <= request.deadline_at &&
                Number(a.params.deadline) > Date.now() / 1000,
            );
            if (size) check(a.params.maxFill === BigInt(size.principal));
            for (const { offer, take } of a.actions) {
              checkMarket(offer.market);
              check(
                offer.buy === (action !== 'lend') &&
                  take.takerCallback === ethers.ZeroAddress &&
                  [ethers.ZeroAddress, owner, d.tenor_adapter].some((addr) =>
                    same(addr, take.receiverIfTakerIsSeller),
                  ),
              );
            }
          }
          if (fn.name === 'midnightSupplyCollateral')
            check(a.assets === limit && same(a.market.collateralParams[Number(a.collateralIndex)].token, token));
          if (fn.name === 'midnightRepay') check(a.callbackAddr === ethers.ZeroAddress);
          if (
            fn.name ===
            {
              borrow: 'execute',
              lend: 'execute',
              repay: 'midnightRepay',
              manage: 'midnightWithdrawCollateral',
              redeem: 'midnightWithdraw',
              resell: 'execute',
            }[action]
          ) {
            check(!operation);
            operation = true;
          }
        }
      }
    }
  }
  check(main && operation);
}

export { requireTerms, isPinned, validateMarket, validateKyber, validateTenor, validatePendle };
