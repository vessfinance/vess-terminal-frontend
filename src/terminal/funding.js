import { setPicker, networkChoice, tokenChoice } from './picker.js';
import { quantity } from './format.js';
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
} from './swap.js';
import { OPTV } from './optvenues.js';
import { validateMarket } from './safety.js';
import { withRpc, reviewAction } from './runtime.js';
import { renderActive, reviewBorrow, POOL, FORK, ERC20, log, chainLabel, esc, money } from './app.js';
import { walletProvider, signer, connect } from './wallet.js';
import { prepareBatch, flushBatch } from './transactions.js';
import { terminalState } from './state.js';
import { HL } from './hl.js';
import { deriveSession } from './options.js';
import { $, features } from './shared.js';
import { loadUser, renderPerps, isPool, selRow, loadPools } from './perps.js';
import { loadDeposits } from './lend.js';
import { assetOf } from './assets.js';
import { fundsStore } from './stores.js';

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
  const hyper = () => ({ ...wallet('Hyperliquid perps', 1337, arb), kind: 'hl', min: '5000000' });
  const derive = (row) => ({
    ...wallet('Derive · ' + row.x.cur, 1, mainnet),
    kind: 'derive',
    manager: row.x.mgr,
    min: '10000000',
  });
  const lend = (r) => ({
    kind: 'lend',
    name: r.protocol + ' · ' + r.market,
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
      throw Error('Increase the amount. At least ' + amount(minimum, t) + ' must arrive after fees.');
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
      throw Error('Wallet or source network changed. Review a new quote.');
    }
  }

  async function execute(quote, progress) {
    const { plan, direct, q } = quote,
      { source, input, owner, router, receiver } = plan;
    const n = raw(input);
    if (FORK || !matches(terminalState.account, owner)) throw Error('Connect the original wallet on mainnet.');
    const tx = direct ? null : validate(q, plan);
    const fresh = () => {
      if (Date.now() - quote.at > 90000) throw Error('Quote expired. Review a fresh route before sending.');
    };
    fresh();
    await swChain(source.chainId);
    await checkOwner(plan);
    const s = await signer();
    if (!matches(await s.getAddress(), owner)) throw Error('Signer changed.');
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
        throw Error('Check your source balance and token decimals.');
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
        progress('Confirm the reviewed transfer in your wallet.');
        return { hash: await flushBatch('Transfer ' + source.symbol, batch) };
      }
    } else if ((await s.provider.getBalance(owner)) <= n) throw Error('Leave enough native currency for gas.');
    progress('Confirm the reviewed transfer in your wallet.');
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
        text: 'Route ' + (st.substatus || st.status) + '. Check both networks before trying again.',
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
      return { stopped: true, text: 'Delivery differs from the quote. Check the transaction before retrying.' };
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
      if (entry) return { done: true, text: 'Hyperliquid confirmed the USDC credit.' };
      return { text: 'Route delivered. Waiting for a matching Hyperliquid ledger entry.' };
    }
    if (job.kind === 'derive') {
      const session = await deriveSession();
      if (!session && !manual)
        return {
          text: 'Delivered to the Derive deposit address. Check credit with a wallet signature.',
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
      return { text: 'Delivered to Derive. Account credit is still unverified.', auth: !session };
    }
    if (!isNative(job.target)) {
      // A bridge can settle its own leg without delivering the promised token to the user.
      const receipt = await withRpc(job.target.chainId, async (p) => {
        const receipt = await p.getTransactionReceipt(d.hash);
        if (!receipt) throw Error('Receipt pending');
        return receipt;
      }).catch(() => null);
      if (!receipt) return { text: 'Route reports delivery. Waiting for a destination receipt.' };
      if (!receivedTokens(receipt, job))
        return {
          stopped: true,
          text: 'Destination receipt did not confirm the expected transfer. Check it before retrying.',
        };
    }
    if (job.kind === 'withdraw') return { done: true, text: 'Withdrawal delivered to your wallet.' };
    return {
      done: true,
      text:
        job.kind === 'lend'
          ? 'Lending receipt tokens delivered to your wallet.'
          : 'Wallet funded. Review the market and confirm the position separately.',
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
  for (const id of ['fundChain', 'fundToken', 'fundAmt', 'fundGo']) $(id).disabled = locked;
}
function fundReset() {
  ++fund.seq;
  fund.quote = null;
  $('fundQuote').replaceChildren();
  $('fundHash').textContent = '';
  $('fundGo').textContent = 'Review route';
  $('fundGo').disabled = !fund.tokens.length;
  fundMessage('');
}
function fundTokenChanged() {
  fundReset();
  const t = fund.tokens[$('fundToken').value];
  $('fundBalance').textContent = '';
  if (t)
    tokenBalance(t.chainId, t).then((balance) => {
      if (balance != null && t === fund.tokens[$('fundToken').value])
        $('fundBalance').textContent = 'Balance ' + quantity(balance);
    });
  $('fundUnit').textContent = t?.symbol || '';
  if (t) fundMessage(isNative(t) ? 'Leave enough native currency for gas.' : 'Source token · ' + t.address);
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
    most = Math.max(0, row.amt - (isNative(t) ? (t.chainId === 1 ? 5 : 0.3) / price : 0)),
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
    if (!tokens.length) throw Error('No source tokens available on this network.');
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
    $('fundToken').disabled = $('fundAmt').disabled = false;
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
  $('fundTitle').textContent = (dest.wantUsd ? 'Get ' : 'Fund ') + dest.name;
  $('fundForm').hidden = false;
  $('fundHash').textContent = '';
  $('fundDismiss').hidden = true;
  $('fundGo').hidden = false;
  $('fundChain').textContent = 'Choose network';
  $('fundToken').textContent = 'Choose token';
  $('fundAmt').value = $('fundUnit').textContent = $('fundBalance').textContent = '';
  $('fundTarget').textContent = dest.borrow
    ? 'You need ' +
      Funding.amount(dest.min, dest.token) +
      ' more on ' +
      chainLabel(dest.token.chainId) +
      ' to borrow ' +
      dest.borrow.amount +
      ' ' +
      dest.borrow.symbol +
      '. Allow extra for network fees. Review the loan after delivery.'
    : dest.kind === 'hl'
      ? 'Receive at least 5 USDC in your Hyperliquid perps account.'
      : dest.kind === 'derive'
        ? 'Receive at least 10 USDC at your registered Ethereum deposit address. Derive credits your account after settlement.'
        : dest.kind === 'lend'
          ? 'Receive lending shares for ' + dest.token.symbol + ' on ' + chainLabel(dest.token.chainId) + '.'
          : dest.wantUsd
            ? 'It arrives in your wallet. Come back here to continue.'
            : 'Receive ' +
              dest.token.symbol +
              ' in your wallet on ' +
              chainLabel(dest.token.chainId) +
              '. Review and sign the position separately. You may need destination gas.';
  fundLock(true);
  fundMessage('Checking wallet balances…');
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
    if (!networks.length) throw Error('No supported source networks found.');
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
  const { plan, estimate, tool, direct } = quote,
    t = plan.target;
  const gas = (estimate.gasCosts || []).reduce((s, g) => s + Number(g.amountUSD || 0), 0);
  const cost = Number(estimate.fromAmountUSD) - Number(estimate.toAmountUSD);
  const eta = estimate.executionDuration ? Math.ceil(estimate.executionDuration) + 's estimated' : 'Timing varies';
  const fact = (label, value) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  $('fundQuote').innerHTML =
    '<dl class="facts">' +
    fact('Expected', Funding.amount(estimate.toAmount, t)) +
    fact('Minimum received', Funding.amount(estimate.toAmountMin, t)) +
    fact('Network gas', gas ? money(gas) + ' est.' : 'See wallet') +
    fact('Fees & price impact', Number.isFinite(cost) ? money(Math.max(0, cost)) + ' est.' : 'See wallet') +
    '</dl>';
  $('fundHash').textContent = 'Recipient · ' + plan.receiver;
  fundMessage(
    tool +
      ' · ' +
      eta +
      (direct ? '' : ' · 0.5% slippage limit') +
      '. Approval gas and venue settlement time are separate.',
  );
  $('fundGo').textContent = 'Confirm ' + Funding.amount(plan.input, plan.source);
}

async function fundAction() {
  if (fund.job?.done && fund.job.borrow) {
    if (Funding.matches(fund.job.owner, terminalState.account) && reviewBorrow(fund.job)) dismissFunding(fund.job);
    else fundMessage('Loan unavailable. Check the wallet and current markets.', 'bad');
    return;
  }
  if (fund.job) return checkFunding(true);
  if (fund.sending || $('fundGo').disabled) return;
  const seq = fund.seq,
    owner = terminalState.account;
  if (!owner || terminalState.busy || terminalState.batch || FORK)
    return fundMessage('Connect a mainnet wallet and finish other wallet actions first.', 'bad');
  fundLock(true);
  try {
    if (!fund.quote) {
      const source = fund.tokens[$('fundToken').value];
      const input = ethers.parseUnits($('fundAmt').value.trim(), source.decimals);
      if (input <= 0n) throw Error('Enter a positive source amount.');
      fundMessage('Checking the destination and finding a route…');
      const quote = await Funding.route(source, fund.dest, String(input), owner);
      if (seq !== fund.seq || !Funding.matches(owner, terminalState.account)) return;
      fund.quote = quote;
      showFundQuote(quote);
      return;
    }
    fund.sending = true;
    const quote = fund.quote;
    fundMessage('Confirm in your wallet…');
    const tx = await Funding.execute(quote, fundMessage);
    fund.quote = null;
    trackFundingTransaction(quote, tx);
  } catch (e) {
    if (seq === fund.seq) {
      fundReset();
      fundLock(false);
      fundMessage(e.shortMessage || e.message, 'bad');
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
    text: 'Submitted. Waiting for delivery. You can close this panel and reopen tracking.',
  };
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
  $('fundHash').textContent = 'Source · ' + j.hash + (j.arrival ? '  Destination · ' + j.arrival.hash : '');
  const review = j.done && j.borrow && !j.stopped;
  $('fundGo').hidden = !review && !!(j.done || j.stopped);
  $('fundGo').disabled = fund.checking;
  $('fundGo').textContent = review ? 'Review loan' : j.auth ? 'Sign to check Derive credit' : 'Check status';
  $('fundDismiss').hidden = false;
  $('fundDismiss').textContent = j.done || j.stopped ? 'Dismiss' : 'Stop tracking';
  let amount = '';
  if (j.arrival) {
    try {
      amount = Funding.amount(j.arrival.amount, j.target) + ' · ';
    } catch {
      fundMessage('Saved transfer amount unavailable. Check the transaction hash before sending again.', 'bad');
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
        if (receipt?.status === 0) Object.assign(j, { stopped: true, text: 'Transfer reverted.' });
        if (receipt?.status === 1) {
          const paid = Funding.receivedTokens(receipt, j);
          if (paid) j.arrival = { hash: j.hash, amount: j.floor };
          else Object.assign(j, { stopped: true, text: 'Receipt did not confirm the expected USDC transfer.' });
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
        else j.text = 'Waiting for destination delivery. Do not resend.';
      }
    }
    if (j.arrival && fund.job === j && Funding.matches(terminalState.account, j.owner)) {
      Object.assign(j, await Funding.verify(j, manual && j.auth));
    }
  } catch (e) {
    j.text =
      (j.arrival ? 'Transfer delivered. Credit unverified. ' : 'Transfer unverified. ') +
      (e.shortMessage || e.message) +
      ' Do not resend.';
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
        'The transfer continues after you stop tracking. Save the transaction hash before continuing.',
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
  const t = fund.tokens[$('fundToken').value];
  $('fundAmt').value = t && fund.dest.wantUsd ? fundPrefill(t, '') : '';
  fundTokenChanged();
};
$('fundAmt').oninput = fundReset;
restoreFunding();

export { openFunding, Funding, restoreFunding, fund, trackFundingTransaction };
