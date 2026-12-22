import { ethers } from 'ethers';
import { walletProvider } from './wallet.js';
import { terminalState } from './state.js';
import { same, FORK, log, sendTx, recordTransaction } from './app.js';
import { delegated, batchTransaction, bundler, prepareOperation, sendOperation } from './smartAccount.js';
import { deadline, userError, timing, reviewAction } from './runtime.js';

// Build the complete plan before the first signature, including on non-atomic wallets.

async function checkWallet(plan) {
  plan.signal?.throwIfAborted();
  if (plan.delegated && !(await deadline(delegated(plan), 4000, 'Cannot verify wallet delegation.')))
    throw Error('Wallet delegation changed. Review the action again.');
  if (plan.expiresAt && Date.now() >= plan.expiresAt) throw Error('The quote expired. Request a fresh quote.');
  const provider = walletProvider();
  const [chain, accounts] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_accounts' }),
  ]);
  if (
    plan.signal?.aborted ||
    provider !== plan.provider ||
    plan.revision !== terminalState.walletRevision ||
    terminalState.account !== plan.owner ||
    !accounts.some((a) => same(a, plan.owner)) ||
    Number(chain) !== plan.chain
  ) {
    throw Error('Wallet or network changed. Check the account and network before continuing.');
  }
}
async function openBatch(chainId, signer) {
  if (terminalState.batch) throw Error('Finish the previous action first.');
  const plan = {
    chain: FORK && Number(chainId) === 1 ? FORK : Number(chainId),
    owner: terminalState.account,
    revision: terminalState.walletRevision,
    provider: walletProvider(),
    atomic: false,
    calls: [],
  };
  if (!plan.owner || !same(await signer.getAddress(), plan.owner))
    throw Error('Wallet changed. Review the action again.');
  await prepareBatch(plan);
  if (terminalState.batch) throw Error('Finish the previous action first.');
  terminalState.batch = plan;
}

async function prepareBatch(plan) {
  await checkWallet(plan);
  plan.delegated = await deadline(delegated(plan), 3500, 'Wallet code unavailable.').catch(() => false);
  if (plan.delegated) {
    plan.atomic = true;
    return checkWallet(plan);
  }
  const chain = ethers.toQuantity(plan.chain);
  try {
    const caps = await deadline(
      plan.provider.request({ method: 'wallet_getCapabilities', params: [plan.owner, [chain]] }),
      3500,
      'Wallet capabilities unavailable.',
    );
    const c = Object.entries(caps || {}).find(([id]) => Number(id) === plan.chain)?.[1];
    const capability = c?.atomic || c?.atomicBatch || caps?.['0x0']?.atomic || caps?.['0x0']?.atomicBatch;
    plan.upgrade = capability?.status === 'ready';
    plan.atomic = ['supported', 'ready'].includes(capability?.status) || capability?.supported === true;
  } catch {
    /* Standard EIP-1193 wallets confirm individual calls. */
  }
  await checkWallet(plan);
}
async function flushBatch(what, plan) {
  if (!plan) {
    plan = terminalState.batch;
    terminalState.batch = null;
  }
  if (!plan?.calls.length) throw Error('No calls to send.');
  const { calls, revision, owner, provider, chain, atomic } = plan;
  await checkWallet(plan);
  if (calls.length === 1) return sendTx(what, calls[0].s, calls[0].tx, plan);
  if (!atomic) {
    if (
      !plan.reviewedSteps &&
      !(await reviewAction(
        'Separate transactions required',
        'This wallet cannot bundle these steps on this network. Earlier steps can remain confirmed if you stop.\n\n' +
          calls.map((c) => c.label).join(' → '),
        'Continue with ' + calls.length + ' transactions',
      ))
    )
      throw Error('Action cancelled.');
    const confirmed = [];
    let hash;
    for (const { label, s, tx } of calls) {
      const step = 'Step ' + (confirmed.length + 1) + ' of ' + calls.length + ' · ' + label;
      try {
        await checkWallet(plan);
        hash = await sendTx(step, s, tx, plan);
        confirmed.push(label);
        if (confirmed.length === 1 && plan.verifyDeployment) await plan.verifyDeployment();
      } catch (error) {
        const recovery = confirmed.includes('Supply collateral')
          ? 'Collateral is supplied. Check My loans to withdraw it.'
          : 'Check your wallet and positions before retrying.';
        throw Error(
          step +
            ' stopped. ' +
            userError(error) +
            (confirmed.length ? ' Confirmed: ' + confirmed.join(', ') + '. ' + recovery : ''),
        );
      }
    }
    return hash;
  }
  if (plan.delegated) {
    const tx = batchTransaction(plan);
    const url = import.meta.env?.VITE_BUNDLER_URL;
    let prepared, rpc;
    if (url) {
      try {
        rpc = bundler(url, chain);
        prepared = await prepareOperation(plan, tx, rpc);
      } catch {
        log('Bundler preflight unavailable. Using one direct wallet transaction.');
      }
    }
    const steps = calls
      .map(
        ({ label, tx }) =>
          label + ' · ' + tx.to + (tx.value ? ' · ' + ethers.formatEther(tx.value) + ' native' : ''),
      )
      .join('\n');
    const fee = prepared ? '\nMaximum gas cost: ' + ethers.formatEther(prepared.maxCost) + ' native' : '';
    if (
      !(await reviewAction(
        what + ' · one ' + (prepared ? 'ERC-4337 operation' : 'wallet transaction'),
        'Chain ' + chain + ' · ' + owner + '\n\n' + steps + fee,
        'Continue to wallet',
      ))
    )
      throw Error('Action cancelled.');
    if (!prepared) return sendTx(what, calls[0].s, tx, plan);
    const hash = await sendOperation(plan, prepared, rpc, checkWallet, timing.status);
    recordTransaction(revision, what, hash);
    log(what + ' confirmed ✓', 'ok');
    return hash;
  }
  if (
    plan.upgrade &&
    !(await reviewAction(
      'Enable wallet batching',
      'Your wallet may ask to upgrade this address. A delegation can stay active after disconnecting. Check the permissions in your wallet before accepting.',
      'Continue to wallet',
    ))
  )
    throw Error('Action cancelled.');
  await checkWallet(plan);
  log(what + ' · ' + calls.map((c) => c.label).join(' → ') + '. Confirm once in your wallet…');
  const result = await provider.request({
    method: 'wallet_sendCalls',
    params: [
      {
        version: '2.0.0',
        chainId: ethers.toQuantity(chain),
        from: owner,
        atomicRequired: true,
        calls: calls.map(({ tx }) => ({ to: tx.to, data: tx.data, value: ethers.toQuantity(tx.value ?? 0n) })),
      },
    ],
  });
  const id = typeof result === 'string' ? result : result?.id;
  const until = Date.now() + timing.status;
  const unknown = 'Confirmation unknown. Check wallet history before retrying' + (id ? ' (' + id + ')' : '') + '.';
  if (!id) throw Error(unknown);
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1500, until - Date.now())));
    const left = until - Date.now();
    if (left <= 0) break;
    const status = await deadline(
      provider.request({ method: 'wallet_getCallsStatus', params: [id] }),
      left,
      unknown,
    ).catch(() => {
      throw Error(unknown);
    });
    if (
      status?.status >= 400 ||
      status?.status === 'FAILED' ||
      status?.receipts?.some((r) => Number(r.status) === 0)
    )
      throw Error(what + ' failed. Check receipts in your wallet before retrying.');
    if (status?.status === 200 || status?.status === 'CONFIRMED') {
      const hash = status.receipts?.at(-1)?.transactionHash;
      recordTransaction(revision, what, hash);
      log(what + ' confirmed ✓', 'ok');
      return hash;
    }
  }
  throw Error(unknown);
}

export { checkWallet, prepareBatch, openBatch, flushBatch };
