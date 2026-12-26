import { acted, spoken } from './activity.js';
import { setPicker, networkChoice, tokenChoice } from './picker.js';
import { walletBalances, holding, balanceKey, networkBalance } from './balances.js';
import { Portfolio } from './portfolio.js';
import { ethers } from 'ethers';
import {
  isNative,
  chainOf,
  lifi,
  LIFI_INTEGRATOR,
  swChain,
  tokenBalance,
  loadTokens,
  PIN,
  sw,
  supportedChains,
  networkLogo,
} from './swap.js';
import { OPTV } from './optvenues.js';
import { validateMarket } from './safety.js';
import { withRpc, reviewAction, userError } from './runtime.js';
import { renderActive, reviewBorrow, POOL, FORK, ERC20, log, chainLabel, esc, money } from './app.js';
import { walletProvider, signer, connect } from './wallet.js';
import { prepareBatch, flushBatch } from './transactions.js';
import { terminalState } from './state.js';
import { HL } from './hl.js';
import { deriveSession } from './options.js';
import { $, features } from './shared.js';
import { loadUser, renderPerps, isPool, selRow, loadPools } from './perps.js';
import { loadDeposits } from './lend.js';
import { assetOf, assetPrice, figure } from './assets.js';
import { keepFor, readGas } from './costs.js';
import { assetLogo, discOf } from './logos.js';
import { fundsStore } from './stores.js';

const shortAddress = (a) => a.slice(0, 6) + '…' + a.slice(-4);

// Exact-input funding. A destination is resolved by the selected market, never by a user-supplied address.
const Funding = (() => {
  const usdc = (chainId, address) => ({ chainId, address, symbol: 'USDC', decimals: 6 });
  const mainnet = usdc(1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48');
  const arb = usdc(42161, '0xaf88d065e77c8cc2239327c5edb3a432268e5831');
  const matches = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
  const address = (a) => /^0x[\da-f]{40}$/i.test(a) && !matches(a, ethers.ZeroAddress);
  const norm = (t) => (isNative(t) ? ethers.ZeroAddress : t.address);
  const raw = (s) => {
    if (typeof s !== 'string' || !/^\d{1,78}$/.test(s)) throw Error('Invalid route amount.');
    return BigInt(s);
  };
  const amount = (value, token) =>
    ethers.formatUnits(value, token.decimals).replace(/\.0$/, '') + ' ' + token.symbol;
  const wallet = (name, chainId, token) => ({ kind: 'wallet', name, token: { ...token, chainId } });
  const hyper = () => ({ ...wallet('Hyperliquid', 1337, arb), kind: 'hl', min: '5000000' });
  const derive = (row) => ({
    ...wallet('Derive for ' + row.x.cur, 1, mainnet),
    kind: 'derive',
    manager: row.x.mgr,
    min: '10000000',
  });
  const lend = (r) => ({
    kind: 'lend',
    name: r.tx.kind === 'aave' ? r.protocol + ' ' + r.asset.symbol : r.market,
    market: r,
    token: { ...r.asset, chainId: r.chainId },
  });

  async function deriveAddress(owner, manager) {
    if (!Number.isSafeInteger(manager) || manager <= 0) throw Error('Invalid Derive market.');
    const result = await OPTV.deriveCall('public/register_deposit_address', {
      wallet: owner,
      manager_id: manager,
    });
    if (
      !matches(result.wallet, owner) ||
      result.manager_id !== manager ||
      !address(result.deposit_address) ||
      matches(result.deposit_address, owner)
    )
      throw Error('Derive did not verify this wallet and manager. No funds sent.');
    return result.deposit_address;
  }

  // Aave/Spark issue aTokens. ERC-4626 vaults issue their own shares.
  async function lendingToken(r) {
    const id = r.chainId;
    validateMarket(r);
    return withRpc(id, async (p) => {
      const aave = r.tx.kind === 'aave';
      const target = aave
        ? (await new ethers.Contract(r.tx.pool, POOL, p).getReserveData(r.asset.address)).aToken
        : r.tx.vault;
      const receipt = new ethers.Contract(
        target,
        [
          'function decimals() view returns (uint8)',
          'function asset() view returns (address)',
          'function UNDERLYING_ASSET_ADDRESS() view returns (address)',
        ],
        p,
      );
      const [underlying, decimals] = await Promise.all([
        aave ? receipt.UNDERLYING_ASSET_ADDRESS() : receipt.asset(),
        receipt.decimals(),
      ]);
      if (!matches(underlying, r.asset.address)) throw Error('Wrong underlying.');
      return { chainId: id, address: target, decimals: Number(decimals), symbol: r.asset.symbol + ' shares' };
    });
  }

  function validate(q, plan) {
    const { source: f, target: t, owner, receiver, input, minimum, router } = plan;
    const a = q.action,
      tx = q.transactionRequest,
      e = q.estimate;
    if (
      !address(owner) ||
      !address(receiver) ||
      !a ||
      !e ||
      !tx ||
      !Number.isFinite(a.slippage) ||
      a.slippage < 0 ||
      a.slippage > (plan.slippage ?? 0.005) ||
      a.slippage > 0.005 ||
      a.fromChainId !== f.chainId ||
      a.toChainId !== t.chainId ||
      !matches(a.fromAddress, owner) ||
      !matches(a.toAddress, receiver) ||
      !matches(a.fromToken?.address, norm(f)) ||
      !matches(a.toToken?.address, norm(t)) ||
      a.fromToken.decimals !== f.decimals ||
      a.toToken.decimals !== t.decimals ||
      a.fromAmount !== input ||
      raw(input) <= 0n ||
      raw(e.toAmountMin) <= 0n ||
      raw(e.toAmount) < raw(e.toAmountMin)
    ) {
      throw Error('Route terms do not match the selected funding request.');
    }
    if (
      !address(router) ||
      !matches(tx.to, router) ||
      !matches(tx.from, owner) ||
      Number(tx.chainId) !== f.chainId ||
      (!isNative(f) && !matches(e.approvalAddress, router)) ||
      !/^0x[0-9a-f]{8,}$/i.test(tx.data) ||
      BigInt(tx.value || 0) !== (isNative(f) ? raw(input) : 0n)
    )
      throw Error('Unsupported router, approval or native value.');
    if (raw(e.toAmountMin) < raw(minimum) && plan.quoted)
      throw Object.assign(Error('The price moved. Check the new amount and try again.'), { moved: true });
    if (raw(e.toAmountMin) < raw(minimum))
      throw Error('Send more. At least ' + figure(minimum, t) + ' has to arrive after fees.');
    return { to: tx.to, data: tx.data, value: BigInt(tx.value || 0) };
  }

  async function route(source, dest, input, owner) {
    const target = dest.kind === 'lend' ? await lendingToken(dest.market) : dest.token;
    const receiver = dest.kind === 'derive' ? await deriveAddress(owner, dest.manager) : owner;
    const plan = {
      source,
      target,
      owner,
      receiver,
      input,
      minimum: dest.min || '1',
      borrow: dest.borrow,
      router: chainOf(source.chainId)?.diamondAddress,
      name: dest.name,
      kind: dest.kind,
      manager: dest.manager,
    };
    if (source.chainId === target.chainId && matches(norm(source), norm(target))) {
      if (dest.kind !== 'derive')
        throw Error('This token is already on the target network. Choose a different source.');
      if (raw(input) < raw(plan.minimum)) throw Error('Send at least 10 USDC.');
      return {
        plan,
        direct: true,
        estimate: { toAmount: input, toAmountMin: input },
        tool: 'USDC transfer',
        at: Date.now(),
      };
    }
    const q = await lifi('/quote', {
      fromChain: source.chainId,
      fromToken: norm(source),
      fromAddress: owner,
      fromAmount: input,
      toChain: target.chainId,
      toToken: norm(target),
      toAddress: receiver,
      slippage: 0.005,
      order: 'FASTEST',
      integrator: LIFI_INTEGRATOR,
    });
    validate(q, plan);
    return { plan, q, estimate: q.estimate, tool: q.tool, at: Date.now() };
  }

  async function checkOwner(plan) {
    const [chain, users] = await Promise.all(
      ['eth_chainId', 'eth_accounts'].map((method) => walletProvider().request({ method })),
    );
    if (
      !matches(terminalState.account, plan.owner) ||
      !users.some((a) => matches(a, plan.owner)) ||
      Number(chain) !== plan.source.chainId
    ) {
      throw Error('Something changed. Check the route again.');
    }
  }

  async function execute(quote, progress) {
    const { plan, direct, q } = quote,
      { source, input, owner, router, receiver } = plan;
    const n = raw(input);
    if (FORK || !matches(terminalState.account, owner)) throw Error('Connect the wallet you started with.');
    const tx = direct ? null : validate(q, plan);
    const fresh = () => {
      if (Date.now() - quote.at > 90000) throw Error('That took a while. Check the route again.');
    };
    fresh();
    await swChain(source.chainId);
    await checkOwner(plan);
    const s = await signer();
    if (!matches(await s.getAddress(), owner)) throw Error('The wallet changed. Try again.');
    if (!isNative(source)) {
      const token = new ethers.Contract(
        source.address,
        [
          ...ERC20,
          'function decimals() view returns (uint8)',
          'function transfer(address,uint256) returns (bool)',
        ],
        s,
      );
      const [balance, decimals] = await Promise.all([token.balanceOf(owner), token.decimals()]);
      if (Number(decimals) !== source.decimals || balance < n)
        throw Error('There is not enough ' + source.symbol + ' in this wallet.');
      if (direct) {
        if (
          plan.kind !== 'derive' ||
          source.chainId !== 1 ||
          !matches(source.address, mainnet.address) ||
          n < 10000000n ||
          !matches(await deriveAddress(owner, plan.manager), receiver)
        )
          throw Error('Invalid direct deposit.');
        await checkOwner(plan);
        return token.transfer(receiver, n);
      }
      const allowance = await token.allowance(owner, router);
      if (allowance < n) {
        const calls = (allowance ? [0n, n] : [n]).map((value) => ({
          label: (value ? 'Approve ' : 'Reset approval for ') + source.symbol,
          s,
          tx: {
            to: source.address,
            data: token.interface.encodeFunctionData('approve', [router, value]),
            value: 0n,
          },
        }));
        calls.push({ label: 'Transfer ' + source.symbol, s, tx });
        const batch = {
          owner,
          chain: source.chainId,
          provider: walletProvider(),
          revision: terminalState.walletRevision,
          expiresAt: quote.at + 90000,
          calls,
        };
        await prepareBatch(batch);
        progress('Confirm it in your wallet.');
        return { hash: await flushBatch('Transfer ' + source.symbol, batch) };
      }
    } else {
      const have = await s.provider.getBalance(owner);
      if (have < n)
        throw Error('You have ' + figure(String(have), source) + ', not ' + figure(input, source) + '.');
      if (have === n) throw Error('Keep a little ' + source.symbol + ' for the network fee.');
    }
    progress('Confirm it in your wallet.');
    const gasLimit = ((await s.estimateGas(tx)) * 13n) / 10n;
    await checkOwner(plan);
    fresh();
    return s.sendTransaction({ ...tx, gasLimit });
  }

  // DONE can also mean a refund or a partial swap. Only accept the reviewed recipient, token and floor.
  function delivered(job, st) {
    if (st.status === 'FAILED' || ['REFUNDED', 'PARTIAL'].includes(st.substatus)) {
      return {
        stopped: true,
        text:
          'This did not arrive as planned (' +
          (st.substatus || st.status).toLowerCase() +
          '). Check both networks before you try again.',
      };
    }
    if (st.status !== 'DONE') return null;
    const r = st.receiving,
      s = st.sending;
    if (
      st.substatus !== 'COMPLETED' ||
      !matches(s?.txHash, job.hash) ||
      s.chainId !== job.from ||
      !matches(st.fromAddress, job.owner) ||
      !matches(st.toAddress, job.receiver) ||
      !r?.txHash ||
      r.chainId !== job.target.chainId ||
      !matches(r.token?.address, norm(job.target)) ||
      raw(r.amount) < raw(job.floor)
    )
      return {
        stopped: true,
        text: 'What arrived is not what was quoted. Check the transaction before you try again.',
      };
    return { hash: r.txHash, amount: r.amount };
  }

  async function verify(job, manual = false) {
    const d = job.arrival;
    if (job.kind === 'hl') {
      const rows = await HL.info({
        type: 'userNonFundingLedgerUpdates',
        user: job.owner.toLowerCase(),
        startTime: job.at - 60000,
      });
      const entry = rows.find(
        (r) =>
          matches(r.hash, d.hash) &&
          ['deposit', 'internalTransfer', 'send'].includes(r.delta?.type) &&
          (r.delta.type === 'deposit' || matches(r.delta.destination, job.owner)) &&
          (!r.delta.token || r.delta.token === 'USDC') &&
          ethers.parseUnits(r.delta.usdc || r.delta.amount || '0', 6) >= raw(job.floor),
      );
      if (entry) return { done: true, text: 'It is in your Hyperliquid balance.' };
      return { text: 'It arrived. Waiting for Hyperliquid to add it to your balance.' };
    }
    if (job.kind === 'derive') {
      const session = await deriveSession();
      if (!session && !manual)
        return {
          text: 'It reached Derive. Sign a message to see it in your account.',
          auth: true,
        };
      const headers = await OPTV.deriveHeaders(job.owner, session?.w || (await signer()));
      const result = await OPTV.deriveCall(
        'private/get_deposit_history',
        { wallet: job.owner, start_timestamp: job.at - 60000 },
        headers,
      );
      const deposit = result.deposits.find(
        (row) =>
          matches(row.wallet, job.owner) &&
          (matches(row.l1_tx_hash, d.hash) || matches(row.bridge_origin?.source_tx_hash, job.hash)),
      );
      if (deposit?.is_fallback || deposit?.batch_status?.endsWith('Error')) {
        return {
          stopped: true,
          text: deposit.is_fallback
            ? 'Derive credited a fallback account. Check your subaccounts.'
            : 'Derive reported a settlement error.',
        };
      }
      if (deposit?.batch_status === 'Settled') {
        const credited = ethers.parseUnits(deposit.amount, 12) - ethers.parseUnits(deposit.fee, 12);
        if (credited <= 0n || ethers.parseUnits(deposit.amount, 12) < raw(job.floor) * 1000000n) {
          return { stopped: true, text: 'Derive reported an unexpected amount. Check your subaccount.' };
        }
        return {
          done: true,
          text:
            'Derive credited ' +
            ethers.formatUnits(credited, 12) +
            ' USDC to subaccount ' +
            deposit.subaccount_id +
            '.',
        };
      }
      return { text: 'It reached Derive. Waiting for Derive to add it to your account.', auth: !session };
    }
    if (!isNative(job.target)) {
      // A bridge can settle its own leg without delivering the promised token to the user.
      const receipt = await withRpc(job.target.chainId, async (p) => {
        const receipt = await p.getTransactionReceipt(d.hash);
        if (!receipt) throw Error('Receipt pending');
        return receipt;
      }).catch(() => null);
      if (!receipt) return { text: 'It arrived. Checking it on the network.' };
      if (!receivedTokens(receipt, job))
        return {
          stopped: true,
          text: 'The network does not show what should have arrived. Check it before you try again.',
        };
    }
    if (job.kind === 'withdraw') return { done: true, text: 'It is in your wallet.' };
    return {
      done: true,
      text: job.kind === 'lend' ? 'Deposited. It is under Your deposits.' : 'It is in your wallet.',
    };
  }

  function receivedTokens(receipt, job) {
    if (receipt.status !== 1) return false;
    const iface = new ethers.Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']);
    let paid = 0n;
    for (const log of receipt.logs) {
      if (!matches(log.address, job.target.address)) continue;
      const event = iface.parseLog(log);
      if (!event || (job.direct && !matches(event.args.from, job.owner))) continue;
      if (matches(event.args.to, job.receiver)) paid += event.args.value;
      if (matches(event.args.from, job.receiver)) paid -= event.args.value;
    }
    return paid >= raw(job.floor);
  }

  return {
    wallet,
    hyper,
    derive,
    lend,
    arb,
    mainnet,
    route,
    validate,
    execute,
    delivered,
    receivedTokens,
    verify,
    amount,
    matches,
  };
})();

// Keep only tracking information across reloads. Resuming never starts another transfer.
const fund = { seq: 0, tokens: [], quote: null, job: null, sending: false };
const fundKey = (owner) => 'vess-funding-v1:' + owner.toLowerCase();
function fundMessage(text, cls = '') {
  $('fundStatus').textContent = text;
  $('fundStatus').className = cls;
}
function fundLock(locked) {
  for (const id of ['fundChain', 'fundToken', 'fundAmt', 'fundGo', 'fundMax']) $(id).disabled = locked;
  // Open again, but not over something that still stands in the way.
  if (!locked && !fund.quote && !fund.job) $('fundGo').disabled = $('fundGo').textContent !== 'Review route';
}
const fundSource = () => fund.tokens[$('fundToken').value];
// What comes out, and where it lands. The place is there from the start, the amount once a route is found.
function fundLands(value) {
  const out = $('fundOut');
  out.textContent = value || '0';
  out.className = value ? '' : 'none';
}
function fundPlace({ kind, token, market }) {
  const symbol = kind === 'lend' ? market.asset.symbol : token.symbol,
    logo = assetLogo(symbol),
    disc = discOf(logo),
    place = {
      hl: 'on Hyperliquid',
      derive: 'on Derive',
      lend: 'in ' + market?.protocol + ' on ' + chainLabel(token.chainId),
    }[kind],
    badge = !place && networkLogo(token.chainId);
  const image = (src) => `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer" data-token-logo>`;
  $('fundWhere').innerHTML =
    `<span class="mark"><span class="av asset-logo" aria-hidden="true" data-l="${esc(symbol[0].toUpperCase())}"${disc ? ` data-disc="${disc}"` : ''}>${image(logo)}</span>` +
    (badge ? `<span class="av badge" aria-hidden="true" data-l="">${image(badge)}</span>` : '') +
    `</span><span><b>${esc(symbol)}</b><small>${esc(place || 'on ' + chainLabel(token.chainId))}</small></span>`;
}
function fundReset() {
  ++fund.seq;
  fund.quote = null;
  fundLands('');
  $('fundQuote').replaceChildren();
  $('fundHash').textContent = '';
  fundCheck();
}
const units = (text, t) => {
  try {
    return ethers.parseUnits(text, t.decimals);
  } catch {
    return null;
  }
};
const priceIn = (t) => {
  const row = holding(fund.balances, t);
  return row?.usd > 0 && row.amt > 0 ? row.usd / row.amt : assetPrice(assetOf(t.symbol));
};
// A coin that pays its own network fee: what has to stay behind.
function feeOf(t) {
  if (!isNative(t)) return 0n;
  return units(keepFor(t.chainId, priceIn(t)).toFixed(Math.min(t.decimals, 9)), t);
}
const fundMost = (t) => (fund.have > feeOf(t) ? fund.have - feeOf(t) : 0n);
// What stands in the way, the first thing first: enough money, then the network fee, then the smallest amount that works.
function fundCheck() {
  const t = fundSource(),
    go = $('fundGo');
  $('fundMax').hidden = !t || !(fund.have > 0n) || !fundMost(t);
  if (!t) {
    go.textContent = 'Review route';
    go.disabled = true;
    return fundMessage('');
  }
  const typed = units($('fundAmt').value.trim() || '0', t),
    on = ' on ' + chainLabel(t.chainId),
    { min, token } = fund.dest,
    price = priceIn(t),
    // In dollars, both sides can be compared before a route is asked for.
    least = min && price > 0 ? +ethers.formatUnits(min, token.decimals) * assetPrice(assetOf(token.symbol)) : 0;
  let label = 'Review route',
    text = '';
  // The line under the field already says how much there is.
  $('fundBalance').className = typed && fund.have != null && typed > fund.have ? 'bad' : '';
  if (typed == null || typed <= 0n) label = 'Enter an amount';
  else if (fund.have != null && typed > fund.have) {
    label = 'Not enough ' + t.symbol;
  } else if (fund.have != null && typed > fund.have - feeOf(t)) {
    label = 'Leave some for the fee';
    text = 'Keep about ' + figure(feeOf(t), t, true) + on + ' for the network fee.';
  } else if (least > 0 && +ethers.formatUnits(typed, t.decimals) * price < least * 0.98) {
    label = 'Send more';
    text = 'At least ' + figure(min, token, true) + ' has to arrive, about ' + money(least) + '.';
  }
  go.textContent = label;
  go.disabled = label !== 'Review route';
  fundMessage(text, text && 'bad');
}
function fundTokenChanged() {
  const t = fundSource(),
    row = t && holding(fund.balances, t);
  const known = (balance) => {
    fund.have = balance == null ? null : units(String(balance), t);
    $('fundBalance').textContent = fund.have == null ? '' : 'You have ' + figure(fund.have, t);
    if (fund.have === 0n) $('fundBalance').textContent = 'You have no ' + t.symbol + ' here';
  };
  fund.have = null;
  $('fundBalance').textContent = '';
  $('fundUnit').textContent = t?.symbol || '';
  if (t && row?.exact != null) known(row.exact);
  fundReset();
  if (t)
    tokenBalance(t.chainId, t).then((balance) => {
      if (balance == null || t !== fundSource()) return;
      known(balance);
      if (!fund.quote && !fund.sending && !fund.job) fundCheck();
    });
}
const fundVerified = (t) =>
  isNative(t) ||
  t.verificationStatus === 'verified' ||
  [Funding.arb, Funding.mainnet].some((u) => u.chainId === t.chainId && Funding.matches(u.address, t.address));
// The asset the page suggested to use comes first, then whatever is worth most.
const suggested = (t) => {
  const from = fund.dest?.from;
  return !!from && t.chainId === from.chainId && assetOf(t.symbol) === from.name;
};
// Enough of it to cover what is missing and the fees, and never more than there is.
function fundPrefill(t, initial) {
  const row = holding(fund.balances, t),
    { wantUsd } = fund.dest;
  if (!(wantUsd > 0)) return t.symbol === 'USDC' && fundVerified(t) ? initial : '';
  if (!(row?.usd > 0) || !(row.amt > 0)) return '';
  const price = row.usd / row.amt,
    most = Math.max(0, row.amt - +ethers.formatUnits(feeOf(t), t.decimals)),
    amount = Math.min((wantUsd * 1.01 + 0.2) / price, most),
    digits = Math.min(t.decimals, 8);
  return amount > 0 ? String(Math.floor(amount * 10 ** digits) / 10 ** digits) : '';
}
function fundScore(t) {
  const row = holding(fund.balances, t);
  return row && fundVerified(t) ? (suggested(t) ? 1e12 : 0) + (row.usd || 0) : -1;
}
async function fundTokens(chain, dest) {
  const list = await loadTokens(chain);
  const rank = (t) => (fundVerified(t) ? 0 : 100) + (PIN.includes(t.symbol) ? PIN.indexOf(t.symbol) : 90);
  return list
    .filter(
      (t) =>
        t.chainId === chain &&
        ethers.isAddress(t.address) &&
        Number.isInteger(t.decimals) &&
        !(
          dest.kind === 'wallet' &&
          dest.token.chainId === chain &&
          (Funding.matches(t.address, dest.token.address) ||
            (isNative(t) && (isNative(dest.token) || dest.countsEth)) ||
            (dest.countsEth && t.symbol === 'WETH'))
        ),
    )
    .sort((a, b) => fundScore(b) - fundScore(a) || rank(a) - rank(b));
}
async function fundChainChanged(initial = '', loaded) {
  fund.tokens = [];
  $('fundToken').disabled = $('fundAmt').disabled = true;
  $('fundToken').textContent = 'Choose token';
  $('fundAmt').value = '';
  fundTokenChanged();
  const seq = fund.seq,
    chain = Number($('fundChain').value);
  fundMessage('Loading tokens…');
  try {
    const tokens = loaded || (await fundTokens(chain, fund.dest));
    if (seq !== fund.seq) return;
    if (!tokens.length) throw Error('Nothing to send on this network.');
    fund.tokens = tokens;
    const selected =
      fundScore(tokens[0]) >= 0
        ? tokens[0]
        : tokens.find((t) => t.symbol === 'USDC' && fundVerified(t)) || tokens[0];
    setPicker(
      $('fundToken'),
      fund.tokens.map((t, i) => tokenChoice(t, i, fundVerified(t))),
      fund.tokens.indexOf(selected),
      fund.balances,
    );
    $('fundAmt').value = fundPrefill(selected, initial);
    $('fundToken').disabled = $('fundAmt').disabled = $('fundMax').disabled = false;
    fundTokenChanged();
  } catch (e) {
    if (seq === fund.seq) fundMessage(e.message, 'bad');
  }
}

async function openFunding(dest, initial = '') {
  if (fund.sending || fund.job) return $('fundDialog').showModal();
  if (!dest?.token) return log('Select a market first.', 'bad');
  if (!terminalState.account) {
    await connect();
    if (!terminalState.account || fund.job) return;
  }
  fund.dest = dest;
  fund.tokens = [];
  fundReset();
  const seq = fund.seq;
  $('fundDialog').showModal();
  $('fundTitle').textContent =
    ({ wallet: 'Get ', lend: 'Deposit into ' }[dest.kind] || 'Add USDC to ') + dest.name;
  $('fundForm').hidden = false;
  $('fundHash').textContent = '';
  $('fundDismiss').hidden = true;
  $('fundGo').hidden = false;
  $('fundChain').textContent = 'Choose network';
  $('fundToken').textContent = 'Choose token';
  $('fundAmt').value = $('fundUnit').textContent = $('fundBalance').textContent = '';
  fundPlace(dest);
  const place = chainLabel(dest.token.chainId);
  $('fundTarget').textContent = dest.borrow
    ? 'You need ' +
      figure(dest.min, dest.token, true) +
      ' more on ' +
      place +
      ' to borrow ' +
      dest.borrow.amount +
      ' ' +
      dest.borrow.symbol +
      '. The loan opens here again once it has arrived.'
    : dest.kind === 'hl'
      ? 'Hyperliquid takes 5 USDC or more.'
      : dest.kind === 'derive'
        ? 'Derive takes 10 USDC or more.'
        : dest.kind === 'lend'
          ? 'It is swapped to ' + dest.market.asset.symbol + ' and deposited in one go.'
          : dest.missing
            ? 'You need ' +
              figure(
                ethers.parseUnits(dest.missing.toFixed(dest.token.decimals), dest.token.decimals),
                dest.token,
                true,
              ) +
              ' more on ' +
              place +
              '. It arrives in your wallet, and you go on here.'
            : 'It arrives as ' + dest.token.symbol + ' in your wallet on ' + place + '.';
  readGas(() => fundSource() && !fund.quote && !fund.sending && !fund.job && fundCheck());
  fundLock(true);
  fundMessage('Looking at your wallet…');
  const owner = terminalState.account;
  try {
    if (!sw.chains.length) sw.chains = supportedChains(await lifi('/chains', { chainTypes: 'EVM' }));
    const current = Number(
      await walletProvider()
        .request({ method: 'eth_chainId' })
        .catch(() => terminalState.walletChainId),
    );
    if (seq !== fund.seq) return;
    const networks = sw.chains.filter((c) => c.chainType === 'EVM' && c.diamondAddress && c.id !== 1337);
    if (!networks.length) throw Error('No network to send from was found.');
    const balances = await walletBalances(current);
    if (seq !== fund.seq || terminalState.account !== owner) return;
    fund.balances = balances;
    const choices = networks.map(networkChoice);
    const total = (c) =>
      (dest.from?.chainId === c.id ? 1e12 : 0) + networkBalance([...balances.get(c.id).values()]).rank;
    const funded = networks.filter((c) => balances.has(c.id)).sort((a, b) => total(b) - total(a));
    const fallback = [current, dest.token.chainId, 1].find((id) => networks.some((c) => c.id === id));
    setPicker($('fundChain'), choices, funded[0]?.id ?? fallback, balances);
    $('fundChain').disabled = false;
    fundMessage('Loading tokens…');
    for (const c of funded) {
      const tokens = await fundTokens(c.id, dest).catch(() => []);
      if (seq !== fund.seq || terminalState.account !== owner) return;
      // An index can lag a transfer. Skip a known empty balance before prefilling the form.
      while (tokens.length && fundScore(tokens[0]) >= 0) {
        const t = tokens[0];
        const live = await Portfolio.timeout(tokenBalance(c.id, t, true), 2000).catch(() => null);
        if (seq !== fund.seq || terminalState.account !== owner) return;
        if (live != null && +live === 0) {
          balances.get(c.id).delete(balanceKey(t));
          tokens.push(tokens.shift());
          continue;
        }
        if (live != null) {
          const row = holding(balances, t);
          balances.get(c.id).set(balanceKey(t), {
            ...row,
            amt: +live,
            exact: live,
            usd: row.usd == null ? null : row.usd * (+live / row.amt),
          });
        }
        setPicker($('fundChain'), choices, c.id, balances);
        return fundChainChanged(initial, tokens);
      }
    }
    setPicker($('fundChain'), choices, fallback, balances);
    await fundChainChanged(initial);
  } catch (e) {
    if (seq === fund.seq) fundMessage(e.message, 'bad');
  }
}

function showFundQuote(quote) {
  const { plan, estimate, direct } = quote,
    t = plan.target,
    from = Number(estimate.fromAmountUSD),
    gas = (estimate.gasCosts || []).reduce((s, g) => s + Number(g.amountUSD || 0), 0),
    cost = direct ? 0 : from - Number(estimate.toAmountUSD) + gas,
    seconds = Math.ceil(estimate.executionDuration || 0),
    share = from > 0 ? cost / from : 0;
  const count = (value) => figure(value, t).slice(0, -t.symbol.length - 1);
  fundLands(count(estimate.toAmount));
  const fact = (label, value) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  $('fundQuote').innerHTML =
    '<dl class="facts">' +
    fact('At least', count(estimate.toAmountMin)) +
    fact('Total cost', !Number.isFinite(cost) ? 'See wallet' : cost < 0.01 ? 'Under $0.01' : money(cost)) +
    fact(
      'Takes about',
      !seconds
        ? 'a few minutes'
        : seconds < 60
          ? seconds + (seconds === 1 ? ' second' : ' seconds')
          : Math.round(seconds / 60) + ' min',
    ) +
    '</dl>';
  const to = !Funding.matches(plan.receiver, plan.owner)
    ? 'your Derive deposit address, ' + plan.receiver
    : (plan.kind === 'hl' ? 'your Hyperliquid balance, ' : 'your own wallet, ') + shortAddress(plan.receiver);
  $('fundHash').textContent =
    (direct ? 'Goes to ' : 'Goes through ' + (quote.q.toolDetails?.name || quote.tool) + ' to ') + to + '.';
  // On a small amount the fees can be most of it.
  if (share > 0.03) fundMessage('Fees take ' + Math.round(share * 100) + '% of this amount.', 'bad');
  else fundMessage('');
  $('fundGo').textContent = 'Confirm ' + Funding.amount(plan.input, plan.source);
}

async function fundAction() {
  if (fund.job?.done && fund.job.borrow) {
    if (Funding.matches(fund.job.owner, terminalState.account) && reviewBorrow(fund.job)) dismissFunding(fund.job);
    else fundMessage('The loan you picked is gone. Choose another one.', 'bad');
    return;
  }
  if (fund.job) return checkFunding(true);
  if (fund.sending || $('fundGo').disabled) return;
  const seq = fund.seq,
    owner = terminalState.account;
  if (!owner || terminalState.busy || terminalState.batch || FORK)
    return fundMessage('Finish what is open in your wallet first.', 'bad');
  fundLock(true);
  try {
    if (!fund.quote) {
      const source = fundSource();
      const input = ethers.parseUnits($('fundAmt').value.trim(), source.decimals);
      if (input <= 0n) throw Error('Enter an amount.');
      $('fundGo').textContent = 'Finding a route';
      fundMessage('');
      const quote = await Funding.route(source, fund.dest, String(input), owner);
      if (seq !== fund.seq || !Funding.matches(owner, terminalState.account)) return;
      fund.quote = quote;
      showFundQuote(quote);
      return;
    }
    fund.sending = true;
    const quote = fund.quote;
    fundMessage('');
    $('fundGo').textContent = 'Confirm in your wallet';
    const tx = await Funding.execute(quote, fundMessage);
    fund.quote = null;
    trackFundingTransaction(quote, tx);
  } catch (e) {
    if (seq === fund.seq) {
      fundReset();
      fundLock(false);
      const text = userError(e);
      fundMessage(
        /no available quotes|no route/i.test(text) ? 'No route for this. Try another amount or token.' : text,
        'bad',
      );
    }
  } finally {
    fund.sending = false;
    if (!Funding.matches(owner, terminalState.account)) restoreFunding();
    if (!fund.job && seq === fund.seq && fund.tokens.length) fundLock(false);
  }
}

function trackFundingTransaction(quote, tx) {
  const { plan } = quote;
  sw.bal = {};
  fund.job = {
    hash: tx.hash,
    at: Date.now(),
    owner: plan.owner,
    name: plan.name,
    kind: plan.kind,
    borrow: plan.borrow,
    from: plan.source.chainId,
    receiver: plan.receiver,
    target: plan.target,
    floor: quote.estimate.toAmountMin,
    tool: quote.tool,
    direct: !!quote.direct,
    text: 'On its way. You can close this window.',
  };
  const sent = spoken(ethers.formatUnits(plan.input, plan.source.decimals)) + ' ' + plan.source.symbol,
    venue = { hl: 'Hyperliquid', derive: 'Derive' }[plan.kind];
  acted(
    venue || (quote.direct ? 'Transfer' : quote.q.toolDetails?.name || quote.tool),
    venue ? 'Added ' + sent : 'Sent ' + sent + ' to ' + chainLabel(plan.target.chainId),
    { chainId: plan.source.chainId, hash: tx.hash, logo: venue ? undefined : quote.q?.toolDetails?.logoURI },
  );
  saveFunding();
  void checkFunding();
}

function saveFunding() {
  const j = fund.job;
  if (!j) return;
  try {
    localStorage.setItem(fundKey(j.owner), JSON.stringify(j));
  } catch {
    /* tracking remains available in this tab */
  }
  $('fundTrack').hidden = false;
  $('fundTrack').textContent = j.done
    ? j.kind === 'withdraw'
      ? 'Withdrawal complete'
      : 'Funding complete'
    : j.stopped
      ? 'Check transfer'
      : j.kind === 'withdraw'
        ? 'Track withdrawal'
        : 'Track funding';
  $('fundForm').hidden = true;
  $('fundTitle').textContent = j.name;
  $('fundHash').textContent = 'Sent in ' + j.hash + (j.arrival ? ', arrived in ' + j.arrival.hash : '');
  const review = j.done && j.borrow && !j.stopped;
  $('fundGo').hidden = !review && !!(j.done || j.stopped);
  $('fundGo').disabled = fund.checking;
  $('fundGo').textContent = review ? 'Review loan' : j.auth ? 'Sign to check Derive credit' : 'Check status';
  $('fundDismiss').hidden = false;
  $('fundDismiss').textContent = j.done || j.stopped ? 'Dismiss' : 'Stop tracking';
  let amount = '';
  if (j.arrival) {
    try {
      amount = figure(j.arrival.amount, j.target) + ' arrived. ';
    } catch {
      fundMessage('The amount could not be read. Check the transaction before you send again.', 'bad');
      return;
    }
  }
  fundMessage(amount + j.text, j.stopped ? 'bad' : j.done ? 'good' : '');
}

async function checkFunding(manual = false) {
  const j = fund.job;
  if (!j || fund.checking || j.done || j.stopped || !Funding.matches(j.owner, terminalState.account)) return;
  clearTimeout(fund.timer);
  fund.checking = true;
  $('fundGo').disabled = true;
  try {
    if (!j.arrival) {
      if (j.direct) {
        if (Number(await walletProvider().request({ method: 'eth_chainId' })) !== j.from)
          throw Error('Return to Ethereum to verify the transfer.');
        const receipt = await new ethers.BrowserProvider(walletProvider()).getTransactionReceipt(j.hash);
        if (receipt?.status === 0)
          Object.assign(j, { stopped: true, text: 'The transfer failed. Nothing was sent.' });
        if (receipt?.status === 1) {
          const paid = Funding.receivedTokens(receipt, j);
          if (paid) j.arrival = { hash: j.hash, amount: j.floor };
          else
            Object.assign(j, {
              stopped: true,
              text: 'The network does not show the USDC transfer. Check it before you try again.',
            });
        }
      } else {
        const st = await lifi('/status', {
          txHash: j.hash,
          fromChain: j.from,
          toChain: j.target.chainId,
          bridge: j.tool,
        });
        const arrival = Funding.delivered(j, st);
        if (arrival?.stopped) Object.assign(j, arrival);
        else if (arrival) j.arrival = arrival;
        else j.text = 'Still on its way. Do not send it again.';
      }
    }
    if (j.arrival && fund.job === j && Funding.matches(terminalState.account, j.owner)) {
      Object.assign(j, await Funding.verify(j, manual && j.auth));
    }
  } catch (e) {
    j.text =
      (j.arrival ? 'It arrived, but could not be checked. ' : 'Its status could not be read. ') +
      (e.shortMessage || e.message) +
      ' Do not send it again.';
  } finally {
    fund.checking = false;
    if (fund.job === j) {
      saveFunding();
      if (!j.stopped && !j.done && !j.auth && Date.now() - j.at < 1800000)
        fund.timer = setTimeout(checkFunding, 8000);
      if (j.done) {
        sw.bal = {};
        // What the wallet holds has changed, so the page reads it again.
        fundsStore.set(null);
        features.homeDirty?.();
        renderActive(document.body.dataset.view);
        features.renderHome?.();
        if (j.kind === 'hl')
          loadUser()
            .then(renderPerps)
            .catch(() => {});
        if (j.kind === 'lend') loadDeposits().catch(() => {});
        if (j.kind === 'wallet' && isPool(selRow()))
          loadPools(true)
            .then(renderPerps)
            .catch(() => {});
      }
    }
  }
}

function restoreFunding() {
  if (fund.sending || Funding.matches(fund.owner, terminalState.account)) return;
  fund.owner = terminalState.account;
  clearTimeout(fund.timer);
  fund.job = null;
  $('fundTrack').hidden = true;
  $('fundDialog').close();
  if (!terminalState.account) return;
  try {
    fund.job = JSON.parse(localStorage.getItem(fundKey(terminalState.account)));
  } catch {}
  if (
    fund.job &&
    Funding.matches(fund.job.owner, terminalState.account) &&
    /^0x[0-9a-f]{64}$/i.test(fund.job.hash)
  ) {
    saveFunding();
    void checkFunding();
  } else fund.job = null;
}
$('fundDialog').oncancel = (e) => {
  if (fund.sending) e.preventDefault();
};
$('fundClose').onclick = () => {
  if (!fund.sending) $('fundDialog').close();
};
$('fundDialog').onclose = () => {
  ++fund.seq;
  fund.quote = null;
};
$('fundTrack').onclick = () => $('fundDialog').showModal();
$('fundGo').onclick = fundAction;
$('fundDismiss').onclick = async () => {
  const j = fund.job;
  if (
    !j ||
    (!j.done &&
      !j.stopped &&
      !(await reviewAction(
        'Stop tracking?',
        'The transfer goes on without this window. Copy the transaction number first if you want to look it up later.',
        'Stop tracking',
      )))
  )
    return;
  dismissFunding(j);
};
function dismissFunding(j) {
  if (fund.job !== j) return;
  clearTimeout(fund.timer);
  try {
    localStorage.removeItem(fundKey(j.owner));
  } catch {}
  fund.job = null;
  $('fundTrack').hidden = true;
  $('fundDialog').close();
}
$('fundChain').onchange = () => fundChainChanged();
$('fundToken').onchange = () => {
  const t = fundSource();
  $('fundAmt').value = t && fund.dest.wantUsd ? fundPrefill(t, '') : '';
  fundTokenChanged();
};
$('fundAmt').oninput = fundReset;
$('fundMax').onclick = () => {
  const t = fundSource();
  $('fundAmt').value = ethers.formatUnits(fundMost(t), t.decimals).replace(/\.0$/, '');
  fundReset();
};
restoreFunding();

export { openFunding, Funding, restoreFunding, fund, trackFundingTransaction };
