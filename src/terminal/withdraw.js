import { acted, spoken } from './activity.js';
import { setPicker, tokenChoice, networkChoice } from './picker.js';
import { ethers } from 'ethers';
import { figure } from './assets.js';
import { Funding, fund, trackFundingTransaction } from './funding.js';
import { OPTV } from './optvenues.js';
import { signer, walletProvider, connect } from './wallet.js';
import { FORK, chainLabel, esc, money, switchChain, log } from './app.js';
import { terminalState } from './state.js';
import { deriveSession, deriveReady } from './options.js';
import { HL } from './hl.js';
import { withRpc, reviewAction, mapBounded, deadline } from './runtime.js';
import { HL_BRIDGE } from './perps.js';
import { chainOf, isNative, loadTokens, sw, supportedChains, lifi, tokenBalance } from './swap.js';
import { $, features } from './shared.js';

// Exchanges pay the connected owner first. A second, separately reviewed route can only spend that payout.
const Payout = (() => {
  const equal = (a, b) => Funding.matches(a, b);
  const vaults = ['0x2e7df4faf35a1599979c7e764444e112d936ec42', '0x7c743d79c9c595ce332314503d84cbbb4e85fa63'];
  const source = (venue) => (venue === 'hl' ? Funding.arb : Funding.mainnet);
  const direct = (job) =>
    job.source.chainId === job.target.chainId && equal(job.source.address, job.target.address);
  const decimal = (text, places) => {
    if (!/^\d*\.?\d+$/.test(text)) throw Error('Enter a positive amount.');
    const n = ethers.parseUnits(text, places);
    if (n <= 0n) throw Error('Enter a positive amount.');
    return n;
  };
  const hlAction = (job, time) => ({
    type: 'withdraw3',
    destination: job.owner.toLowerCase(),
    amount: ethers.formatUnits(job.input, 6).replace(/\.0$/, ''),
    time,
  });
  const deriveParams = (job) => ({
    subaccount_id: job.sub,
    amount_in_underlying: job.input,
    asset_name: 'USDC',
    force_batch: false,
    max_fee_usd: ethers.formatUnits(job.fee, 6),
    signer: job.owner,
    recipient: job.owner,
    nonce: OPTV.deriveNonce(),
    signature_expiry_sec: Math.floor(Date.now() / 1000) + 300,
  });

  async function ownerWallet(job) {
    const wallet = await signer();
    if (FORK || !equal(terminalState.account, job.owner) || !equal(await wallet.getAddress(), job.owner))
      throw Error('Connect the wallet you started with.');
    return wallet;
  }
  async function readDerive(job, method, params, manual = true) {
    const session = await deriveSession();
    if (!session && !manual) throw Error('Use Check status to authorize reading the account.');
    const auth = session?.w || (await ownerWallet(job));
    return OPTV.deriveCall(method, params, await OPTV.deriveHeaders(job.owner, auth));
  }
  async function available(job) {
    if (job.venue === 'hl') {
      const user = job.owner.toLowerCase();
      const [state, mode] = await Promise.all([
        HL.info({ type: 'clearinghouseState', user }),
        HL.info({ type: 'userAbstraction', user }),
      ]);
      if (/unified|portfolio/i.test(String(mode))) {
        const spot = await HL.info({ type: 'spotClearinghouseState', user });
        const token = spot.balances.find((t) => t.coin === 'USDC');
        return token ? (ethers.parseUnits(token.total, 18) - ethers.parseUnits(token.hold, 18)) / 10n ** 12n : 0n;
      }
      return ethers.parseUnits(state.withdrawable, 18) / 10n ** 12n;
    }
    const sub = await readDerive(job, 'private/get_subaccount', { subaccount_id: job.sub });
    if (sub.subaccount_id !== job.sub || (sub.wallet && !equal(sub.wallet, job.owner)))
      throw Error('Derive subaccount ownership could not be verified.');
    if (sub.is_under_liquidation)
      throw Error('This Derive account is being closed out, so nothing can be taken out.');
    const balance = sub.collaterals.find((c) => c.asset_name === 'USDC')?.amount || '0';
    return ethers.parseUnits(balance, 18) / 10n ** 12n;
  }

  async function providerCall(id, run) {
    return withRpc(id, run);
  }

  async function submit(job, sent) {
    if (BigInt(job.input) > (await available(job)))
      throw Error('There is less to take out now. Try a smaller amount.');
    job.block = await providerCall(job.source.chainId, (p) => p.getBlockNumber());
    const wallet = await ownerWallet(job);
    job.at = Date.now();
    if (job.venue === 'hl') {
      const action = hlAction(job, job.at);
      const signature = await HL.signUser(walletProvider(), job.owner, action);
      const digest = HL.userDigest(HL.userTypedData(action, Number(action.signatureChainId)));
      if (!equal(ethers.recoverAddress(digest, signature), job.owner))
        throw Error('Unexpected Hyperliquid signer.');
      await ownerWallet(job);
      sent();
      await HL.exchange(action, action.time, signature);
    } else {
      const params = deriveParams(job);
      const preview = await OPTV.deriveCall('public/withdraw_debug', params);
      const action = OPTV.deriveWithdrawal(params, preview);
      const signature = await OPTV.deriveSignAction(wallet, action);
      if (!equal(ethers.verifyTypedData(OPTV.DERIVE.domain, OPTV.DERIVE.types, action, signature), job.owner))
        throw Error('Unexpected Derive signer.');
      const headers = await OPTV.deriveHeaders(job.owner, wallet);
      await ownerWallet(job);
      if (params.signature_expiry_sec * 1000 <= Date.now())
        throw Error('That took a while. Check the amounts again.');
      sent();
      const result = await OPTV.deriveCall('private/withdraw', { ...params, signature }, headers);
      if (!result.op_uuid) throw Error('Missing Derive withdrawal reference.');
      job.operation = result.op_uuid;
    }
  }

  function deriveSettlement(job, rows) {
    const row = rows.find(
      (r) =>
        r.operation_id === job.operation &&
        equal(r.wallet, job.owner) &&
        equal(r.recipient, job.owner) &&
        r.subaccount_id === job.sub &&
        r.asset === 'USDC' &&
        equal(r.erc20_address, Funding.mainnet.address),
    );
    if (!row) return null;
    if (row.batch_status.endsWith('Error'))
      throw Error('Derive reported a settlement error. Check the exchange before retrying.');
    if (row.batch_status !== 'Settled') return null;
    const gross = ethers.parseUnits(row.amount, 12),
      fee = ethers.parseUnits(row.fee, 12);
    if (gross !== BigInt(job.input) * 1000000n || fee < 0n || fee > BigInt(job.fee) * 1000000n)
      throw Error('Unexpected Derive payout amount or fee.');
    return String((gross - fee) / 1000000n);
  }

  // Match both a withdrawal and an ERC-20 Transfer. A previous wallet balance is never proof.
  async function findPayment(job, manual) {
    if (job.venue === 'derive' && !job.net) {
      if (!job.operation) throw Error('Missing withdrawal reference. Check Derive history before sending again.');
      const result = await readDerive(
        job,
        'private/get_withdrawal_history',
        { subaccount_id: job.sub, start_timestamp: job.at - 60000 },
        manual,
      );
      job.net = deriveSettlement(job, result.withdrawals);
      if (!job.net) return null;
    }
    const hl = job.venue === 'hl';
    const topic = (address) => ethers.zeroPadValue(address, 32);
    return providerCall(job.source.chainId, async (p) => {
      const latest = await p.getBlockNumber();
      if (latest <= job.block) return null;
      const end = Math.min(latest, job.block + 2000);
      const token = new ethers.Interface([
        'event Transfer(address indexed from,address indexed to,uint256 value)',
      ]);
      const events = await p.getLogs({
        address: job.source.address,
        fromBlock: job.block + 1,
        toBlock: end,
        topics: [
          token.getEvent('Transfer').topicHash,
          hl ? topic(HL_BRIDGE) : vaults.map(topic),
          topic(job.owner),
        ],
      });
      for (const log of events) {
        const paid = token.parseLog(log).args.value;
        if (paid !== BigInt(job.net)) continue;
        const receipt = await p.getTransactionReceipt(log.transactionHash);
        if (!receipt || receipt.status !== 1) continue;
        if (hl) {
          const bridge = new ethers.Interface([
            'event FinalizedWithdrawal(address indexed user,address destination,uint64 usd,uint64 nonce,bytes32 message)',
          ]);
          const match = receipt.logs
            .filter((l) => equal(l.address, HL_BRIDGE))
            .map((l) => bridge.parseLog(l)?.args)
            .find((a) => a && equal(a.user, job.owner) && equal(a.destination, job.owner) && a.usd === paid);
          if (!match) continue;
          const rows = await HL.info({
            type: 'userNonFundingLedgerUpdates',
            user: job.owner.toLowerCase(),
            startTime: job.at - 10000,
          });
          if (
            !rows.some(
              (r) =>
                r.delta.type === 'withdraw' &&
                BigInt(r.delta.nonce) === match.nonce &&
                ethers.parseUnits(r.delta.usdc, 6) === paid &&
                ethers.parseUnits(r.delta.fee, 6) === BigInt(job.fee),
            )
          )
            continue;
        }
        return log.transactionHash;
      }
      // Recheck the most recent blocks while the venue ledger catches up.
      job.block = Math.max(job.block, end - (hl ? 240 : 12));
      return null;
    });
  }
  return { source, decimal, direct, hlAction, deriveParams, available, submit, findPayment, deriveSettlement };
})();

const HL_FEE = 1_000_000n;
const wd = { seq: 0, have: null, locked: false, job: null, sources: [], tokens: [] };
const wdKey = (owner) => 'vess-withdraw-v1:' + owner.toLowerCase();
const wdName = (id) => chainOf(id)?.name || chainLabel(id);
const wdSource = () => (wd.venue === 'wallet' ? wd.sources[Number($('wdSub').value)] : Payout.source(wd.venue));
const wdTarget = () => wd.tokens[Number($('wdToken').value)];
function wdMessage(text, bad = false) {
  $('wdStatus').textContent = text;
  $('wdStatus').className = bad ? 'bad' : '';
}
function wdLock(locked) {
  wd.locked = locked;
  for (const el of $('wdForm').querySelectorAll('button.sel, input:not([type=search])')) el.disabled = locked;
  $('wdGo').disabled = $('wdClose').disabled = $('wdStop').disabled = locked;
  if (!locked) wdGate();
}
// What stands in the way of this amount, the first thing first.
function wdGate() {
  if (wd.job || wd.review || wd.quote || !wdSource()) return;
  const source = wdSource(),
    ready = wd.venue === 'wallet' ? 'Review route' : 'Review withdrawal';
  let typed = 0n;
  try {
    typed = ethers.parseUnits($('wdAmount').value.trim() || '0', source.decimals);
  } catch {
    /* not a number yet */
  }
  const over = wd.have != null && typed > wd.have,
    label =
      typed <= 0n
        ? 'Enter an amount'
        : over
          ? 'Not enough ' + source.symbol
          : wd.venue === 'hl' && typed <= HL_FEE
            ? 'Take out more than the fee'
            : ready;
  $('wdGo').textContent = label;
  $('wdGo').disabled = label !== ready || !wdTarget();
  $('wdAvailable').className = over ? 'bad' : '';
}
async function wdBalance() {
  const { venue } = wd,
    owner = terminalState.account,
    source = wdSource();
  // Derive only says it after a signature.
  if (venue === 'derive') return;
  const have = await (
    venue === 'hl'
      ? Payout.available({ venue, owner })
      : tokenBalance(source.chainId, source, true).then((b) =>
          b == null ? null : ethers.parseUnits(b, source.decimals),
        )
  ).catch(() => null);
  if (
    owner !== terminalState.account ||
    venue !== wd.venue ||
    source !== wdSource() ||
    wd.quote ||
    wd.review ||
    wd.job
  )
    return;
  wd.have = have;
  if (!wd.locked) wdReset();
}
function wdReset() {
  wd.review = wd.quote = null;
  $('wdReview').replaceChildren();
  const from = wdSource(),
    to = wdTarget();
  $('wdUnit').textContent = from.symbol;
  $('wdAvailable').textContent =
    wd.venue === 'hl'
      ? (wd.have == null ? '' : 'You can take out ' + figure(String(wd.have), from) + '. ') +
        'Hyperliquid keeps 1 USDC of every withdrawal.'
      : wd.venue === 'derive'
        ? 'What your open positions need stays on Derive.'
        : (wd.have == null ? '' : 'You have ' + figure(String(wd.have), from) + '. ') +
          'Open positions are not touched.';
  $('wdPath').textContent = !to
    ? ''
    : wd.venue === 'wallet'
      ? 'From ' + wdName(from.chainId) + ' to ' + wdName(to.chainId) + '.'
      : Payout.direct({ source: from, target: to })
        ? ''
        : 'It arrives as USDC on ' +
          wdName(from.chainId) +
          ' first. From there you send it on to ' +
          wdName(to.chainId) +
          ', which takes a little ETH for the network fee.';
  $('wdAddress').textContent =
    'Goes to your own wallet, ' +
    terminalState.account.slice(0, 6) +
    '…' +
    terminalState.account.slice(-4) +
    (to ? ', on ' + wdName(to.chainId) : '') +
    '.';
  wdMessage('');
  wdGate();
}

async function wdTokens() {
  const id = Number($('wdChain').value),
    seq = ++wd.seq;
  wd.tokens = [];
  $('wdToken').textContent = 'Choose token';
  $('wdToken').disabled = true;
  wdReset();
  $('wdGo').disabled = true;
  wdMessage('Loading tokens…');
  try {
    const source = wdSource();
    const nativePayout = id === source.chainId && wd.venue !== 'wallet';
    const list = await loadTokens(id).catch((e) => {
      if (nativePayout) return [];
      throw e;
    });
    if (seq !== wd.seq) return;
    const score = (t) =>
      (t.symbol === 'USDC' ? 0 : isNative(t) ? 1 : 2) +
      (t.verificationStatus === 'verified' || isNative(t) ? 0 : 10);
    wd.tokens = list
      .filter((t) => t.chainId === id && ethers.isAddress(t.address) && Number.isInteger(t.decimals))
      .sort((a, b) => score(a) - score(b));
    if (nativePayout) {
      wd.tokens = [source, ...wd.tokens.filter((t) => !Funding.matches(t.address, source.address))];
    }
    if (!wd.tokens.length) throw Error('No tokens here. Choose another network.');
    setPicker(
      $('wdToken'),
      wd.tokens.map((t, i) => tokenChoice(t, i, t === source || t.verificationStatus === 'verified')),
      0,
    );
    $('wdToken').disabled = false;
    wdReset();
  } catch (e) {
    if (wd.seq === seq) wdMessage(e.message, true);
  }
}

async function wdNetworks() {
  if (!sw.chains.length) sw.chains = supportedChains(await lifi('/chains', { chainTypes: 'EVM' }));
}

async function openWithdrawal(venue, sources = []) {
  if (!terminalState.account) {
    await connect();
    if (!terminalState.account) return;
  }
  if (wd.job) {
    $('wdDialog').showModal();
    return;
  }
  const seq = ++wd.seq,
    owner = terminalState.account;
  wd.venue = venue;
  wd.have = null;
  wd.sources = sources;
  wd.tokens = [];
  $('wdDialog').showModal();
  $('wdForm').hidden = $('wdGo').hidden = false;
  $('wdStop').hidden = true;
  $('wdTitle').textContent =
    venue === 'hl'
      ? 'Withdraw from Hyperliquid'
      : venue === 'derive'
        ? 'Withdraw from Derive'
        : 'Move wallet funds';
  $('wdSubRow').hidden = venue === 'hl' || (venue === 'wallet' && sources.length === 1);
  $('wdSubRow').querySelector('label').textContent = venue === 'derive' ? 'Derive account' : 'Token';
  $('wdFeeRow').hidden = venue !== 'derive';
  if (sources.length)
    setPicker(
      $('wdSub'),
      sources.map((t, i) => tokenChoice(t, i, true)),
      0,
    );
  $('wdAmount').value = '';
  $('wdToken').textContent = 'Choose token';
  $('wdToken').disabled = true;
  $('wdChain').replaceChildren();
  wdReset();
  wdLock(true);
  $('wdClose').disabled = false;
  wdMessage('Loading networks…');
  try {
    await wdNetworks();
    if (seq !== wd.seq) return;
    if (venue === 'derive') {
      const result = await OPTV.deriveCall('public/get_subaccounts', { wallet: owner });
      if (seq !== wd.seq) return;
      if (!Funding.matches(result.wallet, owner) || !result.subaccount_ids?.length)
        throw Error('This wallet has no Derive account yet.');
      const choices = result.subaccount_ids.map((id) => ({ value: id, label: 'Account ' + id }));
      setPicker($('wdSub'), choices, choices[0].value);
      // Public margin data only. Withdrawal review still verifies spendable USDC separately.
      const revision = terminalState.walletRevision;
      void mapBounded(choices, 4, async (c) => {
        const sub = await deadline(
          OPTV.deriveCall('public/margin_watch', { subaccount_id: c.value }),
          5000,
          'Balance unavailable',
        ).catch(() => null);
        if (!Array.isArray(sub?.collaterals)) return;
        const amount = sub.collaterals.find((t) => t.asset_name === 'USDC')?.amount ?? '0';
        if (sub?.subaccount_id === c.value && /^-?\d+(?:\.\d+)?$/.test(amount)) {
          c.hint = amount + ' USDC';
          if (+amount > 0) c.rank = +amount;
        }
      }).then(() => {
        if (
          revision === terminalState.walletRevision &&
          wd.venue === 'derive' &&
          $('wdDialog').open &&
          wd.sources === sources
        )
          setPicker($('wdSub'), choices, $('wdSub').value);
      });
    }
    const chains = sw.chains.filter((c) => c.chainType === 'EVM' && c.diamondAddress && c.id !== 1337);
    if (!chains.length) throw Error('No network to send to was found.');
    setPicker(
      $('wdChain'),
      chains.map(networkChoice),
      venue === 'wallet' && wdSource().chainId !== 8453 ? 8453 : wdSource().chainId,
    );
    wdLock(false);
    void wdBalance();
    await wdTokens();
  } catch (e) {
    if (seq === wd.seq) {
      wdLock(false);
      $('wdGo').disabled = true;
      wdMessage(e.message, true);
    }
  } finally {
    if (!Funding.matches(owner, terminalState.account)) restoreWithdrawal();
  }
}

async function wdRoute(job) {
  const dest = { kind: 'withdraw', name: 'Withdrawal · ' + wdName(job.target.chainId), token: job.target };
  return Funding.route(job.source, dest, job.net, job.owner);
}

function wdSummary(job, quote) {
  const fact = (label, value) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>';
  const e = quote?.estimate;
  const gas = e?.gasCosts?.reduce((sum, g) => sum + Number(g.amountUSD || 0), 0);
  $('wdReview').innerHTML =
    '<dl class="facts">' +
    fact('You take out', figure(job.input, job.source)) +
    (job.venue === 'wallet'
      ? ''
      : fact(
          job.venue === 'derive' && !job.paid ? 'Fee, at most' : 'Fee',
          figure(job.paid ? String(BigInt(job.input) - BigInt(job.net)) : job.fee, job.source),
        )) +
    (quote
      ? fact('You get', 'About ' + figure(e.toAmount, job.target)) +
        fact('At least', figure(e.toAmountMin, job.target)) +
        fact('Through', quote.q?.toolDetails?.name || quote.tool) +
        fact('Network fee', !gas ? 'See wallet' : gas < 0.01 ? 'Under $0.01' : money(gas))
      : fact('You get', figure(job.net, job.source))) +
    '</dl>';
}

function wdSave(job) {
  wd.job = job;
  try {
    localStorage.setItem(wdKey(job.owner), JSON.stringify(job));
  } catch {}
  $('wdTrack').hidden = false;
  $('wdTrack').textContent = job.paid ? 'Withdrawal received' : 'Track withdrawal';
  $('wdTitle').textContent = job.venue === 'hl' ? 'Hyperliquid withdrawal' : 'Derive withdrawal';
  $('wdForm').hidden = true;
  $('wdReview').replaceChildren();
  $('wdPath').textContent =
    figure(job.input, job.source) + ' to ' + job.target.symbol + ' on ' + wdName(job.target.chainId) + '.';
  $('wdAddress').textContent =
    'Goes to your own wallet, ' +
    job.owner.slice(0, 6) +
    '…' +
    job.owner.slice(-4) +
    '.' +
    (job.paid ? ' Paid in ' + job.paid : job.operation ? ' Reference ' + job.operation : '');
  $('wdStop').hidden = false;
  $('wdGo').hidden = !!job.paid && Payout.direct(job);
  $('wdStop').textContent = job.paid ? 'Dismiss' : 'Stop tracking';
  $('wdGo').textContent = job.paid
    ? 'Get fresh route'
    : job.venue === 'derive' && !job.net && !deriveReady()
      ? 'Sign to check status'
      : 'Check status';
  wdMessage(
    job.paid
      ? figure(job.net, job.source) +
          ' arrived on ' +
          wdName(job.source.chainId) +
          (Payout.direct(job) ? '.' : '. One more step sends it on.')
      : 'On its way. This can take a few minutes. Do not do it again.',
  );
}

async function wdCheck(manual = false) {
  const job = wd.job;
  if (!job || wd.locked || job.paid || !Funding.matches(job.owner, terminalState.account)) return;
  clearTimeout(wd.timer);
  wdLock(true);
  wdMessage('Checking…');
  try {
    await wdNetworks();
    job.paid = await Payout.findPayment(job, manual);
    wdSave(job);
    if (job.paid) {
      sw.bal = {};
      features.homeDirty?.();
      features.renderHome?.();
    }
  } catch (e) {
    wdMessage('Payout unverified. ' + (e.shortMessage || e.message) + ' Do not resubmit.', true);
  } finally {
    wdLock(false);
    if (!Funding.matches(job.owner, terminalState.account)) restoreWithdrawal();
    else wdSchedule(job);
  }
}

function wdSchedule(job) {
  clearTimeout(wd.timer);
  if (job.paid || job !== wd.job || Date.now() - job.at > 3600000) return;
  // A background poll may use read access only. Never open a wallet prompt from a timer.
  if (job.venue === 'derive' && !job.net && !deriveReady()) return;
  wd.timer = setTimeout(wdCheck, 15000);
}

function wdClear() {
  clearTimeout(wd.timer);
  if (wd.job)
    try {
      localStorage.removeItem(wdKey(wd.job.owner));
    } catch {}
  wd.job = wd.review = wd.quote = null;
  $('wdTrack').hidden = true;
  $('wdDialog').close();
}

async function wdAction() {
  if (wd.locked || $('wdGo').disabled) return;
  if (wd.job && !wd.job.paid) return wdCheck(true);
  if (terminalState.busy || terminalState.batch || FORK || !terminalState.account)
    return wdMessage('Finish what is open in your wallet first.', true);
  if (fund.job) return wdMessage('Another transfer is still being tracked. Close that one first.', true);
  const owner = terminalState.account;
  wdLock(true);
  try {
    if (wd.job?.paid || wd.venue === 'wallet') {
      const source = wdSource();
      const input = wd.job?.net || String(Payout.decimal($('wdAmount').value.trim(), source.decimals));
      const job = wd.job || { source, target: wdTarget(), input, net: input, fee: '0', owner, venue: 'wallet' };
      if (!wd.quote) {
        if (Payout.direct(job)) throw Error('It is already in this wallet. Choose another network or token.');
        wdMessage('Finding a route…');
        await wdNetworks();
        wd.quote = await wdRoute(job);
        wdSummary(job, wd.quote);
        wdMessage('');
        $('wdGo').textContent = 'Confirm transfer';
        return;
      }
      const quote = wd.quote;
      wd.quote = null;
      const tx = await Funding.execute(quote, wdMessage);
      trackFundingTransaction(quote, tx);
      wdClear();
      $('fundDialog').showModal();
      return;
    }
    if (!wd.review) {
      const source = wdSource(),
        target = wdTarget();
      const input = Payout.decimal($('wdAmount').value.trim(), 6);
      const fee = wd.venue === 'hl' ? HL_FEE : Payout.decimal($('wdFee').value.trim(), 6);
      if (fee >= input || fee >= 1000000000n) throw Error('Take out more than the fee.');
      const job = {
        owner,
        venue: wd.venue,
        sub: Number($('wdSub').value),
        source,
        target,
        input: String(input),
        fee: String(fee),
        net: String(input - fee),
      };
      wdMessage('Checking what you can take out…');
      const available = await Payout.available(job);
      $('wdAvailable').textContent =
        (job.venue === 'hl' ? 'You can take out ' : 'You have ') + figure(available, source) + '.';
      if (input > available)
        throw Error('You have ' + figure(available, source) + ' free. The rest backs your open positions.');
      const quote = Payout.direct(job) ? null : await wdRoute(job);
      wdSummary(job, quote);
      wdMessage(
        quote
          ? 'An estimate. You confirm the final amount once the USDC is in your wallet.'
          : 'It can take a few minutes.',
      );
      job.reviewed = Date.now();
      wd.review = job;
      $('wdGo').textContent = 'Sign withdrawal';
      return;
    }
    const job = wd.review;
    if (Date.now() - job.reviewed > 90000) throw Error('That took a while. Check the amounts again.');
    if (!Funding.matches(job.owner, owner)) throw Error('Wallet changed.');
    if (job.venue === 'derive') {
      job.net = null; // wait for the actual exchange fee before quoting a bridge
      await switchChain(1);
    }
    wdMessage('Confirm it in your wallet.');
    await Payout.submit(job, () => wdSave(job));
    wdSave(job);
    acted(
      job.venue === 'hl' ? 'Hyperliquid' : 'Derive',
      'Withdrew ' + spoken(ethers.formatUnits(job.input, job.source.decimals)) + ' ' + job.source.symbol,
    );
    wdSchedule(job);
  } catch (e) {
    wd.quote = wd.review = null;
    if (wd.job && !wd.job.paid && e.rejected) {
      wdClear();
      log(e.message, 'bad');
      return;
    }
    if (!wd.job) wdReset();
    else wdSave(wd.job);
    const msg =
      e.code === 'ACTION_REJECTED' || e.code === 4001 ? 'Wallet request cancelled.' : e.shortMessage || e.message;
    wdMessage((wd.job && !wd.job.paid ? 'Its status could not be read. Do not do it again. ' : '') + msg, true);
  } finally {
    wdLock(false);
    if (!Funding.matches(owner, terminalState.account)) restoreWithdrawal();
  }
}

function restoreWithdrawal() {
  if (wd.locked || Funding.matches(wd.owner, terminalState.account)) return;
  wd.owner = terminalState.account;
  clearTimeout(wd.timer);
  wd.job = wd.review = wd.quote = null;
  $('wdTrack').hidden = true;
  $('wdDialog').close();
  if (!terminalState.account) return;
  let job;
  try {
    job = JSON.parse(localStorage.getItem(wdKey(terminalState.account)));
  } catch {}
  if (job && Funding.matches(job.owner, terminalState.account) && ['hl', 'derive'].includes(job.venue)) {
    job.source = Payout.source(job.venue);
    wd.venue = job.venue;
    wdSave(job);
    wdSchedule(job);
  }
}

$('wdStop').onclick = async () => {
  if (
    wd.job?.paid ||
    (await reviewAction(
      'Stop monitoring?',
      'The submitted withdrawal continues. Check your exchange before withdrawing again.',
      'Stop monitoring',
    ))
  )
    wdClear();
};
$('wdClose').onclick = () => $('wdDialog').close();
$('wdDialog').oncancel = (e) => {
  if (wd.locked) e.preventDefault();
};
$('wdDialog').onclose = () => {
  ++wd.seq;
  wd.locked = false;
  wd.quote = wd.review = null;
  if (!Funding.matches(wd.owner, terminalState.account)) restoreWithdrawal();
  else if (wd.job) wdSave(wd.job);
};
$('wdGo').onclick = wdAction;
$('wdAmount').oninput = $('wdFee').oninput = $('wdToken').onchange = wdReset;
$('wdSub').onchange = () => {
  wd.have = null;
  wdReset();
  void wdBalance();
};
$('wdChain').onchange = wdTokens;
$('wdTrack').onclick = () => $('wdDialog').showModal();
$('hlWithdraw').onclick = () => openWithdrawal('hl');
$('poolPayout').onclick = () => openWithdrawal('wallet', [Funding.arb]);

export { restoreWithdrawal, openWithdrawal };
