// A test wallet for the running app. In the dev server's browser console:
//   const t = await import('/tests/test-wallet.js'); await t.start(); await t.all(); t.report()
// It connects a throwaway address with test balances and presses the real buttons. Every transaction runs on the
// live state of the chain through eth_simulateV1. Nothing is signed or sent, and venue orders are blocked.
import { ethers } from 'ethers';
import { RPCS } from '../src/terminal/runtime.js';
import { terminalState } from '../src/terminal/state.js';
import { borrowStore, depositsStore, lendStore, levStore, loansStore, ptStore } from '../src/terminal/stores.js';
import { borrowActions, data, mkey } from '../src/terminal/app.js';
import { levActions } from '../src/terminal/leverage.js';
import { moveActions } from '../src/terminal/move.js';
import { autoActions } from '../src/terminal/automate.js';
import { lendActions } from '../src/terminal/lend.js';
import { ptActions } from '../src/terminal/pt.js';
import { loadTokens, sw } from '../src/terminal/swap.js';
import { loadPools, pp, renderPerps } from '../src/terminal/perps.js';
import { vaultAction, vaultBalance } from '../src/terminal/yieldVaults.js';

const CHAINS = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
  8453: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org'],
  10: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io', 'https://optimism.drpc.org'],
  56: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io', 'https://bsc.meowrpc.com'],
  42161: ['https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.drpc.org', 'https://arb1.arbitrum.io/rpc'],
};
// Test balances come from Morpho, which holds plenty of every token.
const MORPHO = '0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb',
  HOLDER = {
    1: MORPHO,
    8453: MORPHO,
    42161: '0x6c247b1f6182318877311737bac0844baa518f5e',
    10: '0x6ab707aca953edaefbc4fd23ba73294241490620',
    56: '0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C',
  };
const AMOUNTS = {
  USDC: 5000,
  USDT: 2000,
  'USD₮0': 2000,
  USDe: 3000,
  sUSDe: 3000,
  WBTC: 0.05,
  cbBTC: 0.05,
  tBTC: 0.05,
  BTCB: 0.05,
  USD1: 50,
  WBNB: 5,
  wBETH: 2,
};
for (const s of ['wstETH', 'weETH', 'cbETH', 'rETH']) AMOUNTS[s] = 4;

const real = window.fetch.bind(window),
  quantity = ethers.toQuantity,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  account = ethers.Wallet.createRandom().address;
let chain = 8453,
  turn = 0,
  funded = {},
  history = {}, // every call so far, replayed in front of the next one
  blocks = {};
const sent = [],
  hashes = new Map();
export const results = [];

const ask = async (url, body) =>
  (
    await real(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    })
  ).json();
const rpc = (url, method, params) => ask(url, { jsonrpc: '2.0', id: 1, method, params });
async function pinned(id) {
  for (const url of CHAINS[id]) {
    const { result } = await rpc(url, 'eth_blockNumber', []).catch(() => ({}));
    if (result) return quantity(Number(result) - 3);
  }
  return 'latest';
}
async function simulate(id, calls) {
  let block = await (blocks[id] ??= pinned(id));
  const list = [...(history[id] || []), ...calls].map((c) => ({
    from: c.from || account,
    to: c.to,
    input: c.data || c.input,
    value: quantity(c.value ?? 0),
  }));
  const state = { [account]: { balance: quantity(ethers.parseEther('5')) } };
  let last;
  for (let i = 0; i < 8; i++) {
    const url = CHAINS[id][turn++ % CHAINS[id].length];
    const j = await rpc(url, 'eth_simulateV1', [
      { blockStateCalls: [{ stateOverrides: state, calls: list }], validation: false },
      block,
    ]).catch((error) => ({ error }));
    if (j.result) return j.result[0].calls.slice(-calls.length);
    last = j.error?.message;
    // Public nodes drop old state quickly. Move on to the newest block then.
    if (i === 2) blocks[id] = Promise.resolve((block = 'latest'));
    await wait(300 * (i + 1));
  }
  throw Error('Simulation unavailable: ' + last);
}
const failed = (c) => c.status !== '0x1';
const reverted = (c) =>
  Object.assign(Error('execution reverted: ' + (c.error?.message || '')), { code: 3, data: c.returnData });
async function run(id, calls) {
  const done = await simulate(id, calls),
    bad = done.findIndex(failed);
  if (bad >= 0) {
    const error = Error(
      `step ${bad + 1} of ${calls.length} reverted, ${calls[bad].to} ${calls[bad].data?.slice(0, 10)}: ${done[bad].error?.message}`,
    );
    sent.push(error.message);
    throw error;
  }
  (history[id] ??= []).push(...calls);
  sent.push('ok ' + calls.length);
}
async function read(id, method, params) {
  if (method === 'eth_getBalance') {
    const eth = new ethers.Interface(['function getEthBalance(address) view returns (uint256)']);
    const [c] = await simulate(id, [
      {
        to: '0xcA11bde05977b3631167028862bE2a173976CA11',
        data: eth.encodeFunctionData('getEthBalance', [params[0]]),
      },
    ]);
    return quantity(BigInt(c.returnData));
  }
  const [c] = await simulate(id, [params[0]]);
  if (failed(c)) throw reverted(c);
  return method === 'eth_estimateGas' ? c.gasUsed : c.returnData;
}
const READS = ['eth_call', 'eth_getBalance', 'eth_estimateGas'];
const receipt = (hash) => ({
  transactionHash: hash,
  from: account,
  to: hashes.get(hash).to,
  status: '0x1',
  blockNumber: '0x1',
  blockHash: ethers.ZeroHash,
  transactionIndex: '0x0',
  gasUsed: '0x1',
  cumulativeGasUsed: '0x1',
  logs: [],
  logsBloom: '0x' + '0'.repeat(512),
  type: '0x0',
  effectiveGasPrice: '0x1',
  contractAddress: null,
});
const record = (tx) => {
  const hash = ethers.zeroPadValue(ethers.toBeHex(hashes.size + 1), 32);
  hashes.set(hash, tx);
  return hash;
};
const listeners = new Map();
const provider = {
  on: (event, fn) => listeners.set(event, fn),
  removeListener: (event) => listeners.delete(event),
  async request({ method, params = [] }) {
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account];
    if (method === 'eth_chainId') return quantity(chain);
    if (method === 'wallet_switchEthereumChain') {
      const next = Number(params[0].chainId);
      if (next !== chain) {
        chain = next;
        listeners.get('chainChanged')?.(quantity(chain));
      }
      return null;
    }
    if (method === 'wallet_getCapabilities') return { [quantity(chain)]: { atomic: { status: 'supported' } } };
    if (method === 'wallet_sendCalls')
      return (await run(Number(params[0].chainId), params[0].calls), { id: record({}) });
    if (method === 'wallet_getCallsStatus')
      return { status: 200, receipts: [{ status: '0x1', transactionHash: params[0] }] };
    if (method === 'eth_sendTransaction') {
      const [{ to, data: input, value }] = params;
      await run(chain, [{ to, data: input, value }]);
      return record({ to, input, value });
    }
    if (method === 'eth_getTransactionReceipt') return receipt(params[0]);
    if (method === 'eth_getTransactionByHash') {
      const { to, input = '0x', value = '0x0' } = hashes.get(params[0]);
      return {
        ...receipt(params[0]),
        hash: params[0],
        to,
        input,
        value,
        nonce: '0x1',
        gas: '0x1',
        gasPrice: '0x1',
        v: '0x25',
        r: '0x1',
        s: '0x2',
        chainId: quantity(chain),
      };
    }
    if (method === 'eth_blockNumber') return '0x2';
    if (/sign/i.test(method)) throw Object.assign(Error('User rejected the request.'), { code: 4001 });
    if (READS.includes(method) && CHAINS[chain]) return read(chain, method, params);
    const { result, error } = await rpc(RPCS[chain][0], method, params);
    if (error) throw Error(error.message);
    return result;
  },
};
// The app's own reads of these chains see the test balances too.
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (/hyperliquid\.xyz\/exchange|\/api\/derive\/private/.test(url)) throw Error('Blocked by the test wallet');
  const id = Object.keys(CHAINS).find((c) => RPCS[c].some((x) => url.startsWith(x)));
  if (!id || !init?.body) return real(input, init);
  const body = JSON.parse(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body)),
    list = [body].flat();
  if (!list.some((x) => READS.includes(x.method))) return real(input, init);
  const out = await Promise.all(
    list.map(async (x) => {
      if (!READS.includes(x.method)) return ask(url, x);
      const base = { jsonrpc: '2.0', id: x.id };
      return read(+id, x.method, x.params).then(
        (result) => ({ ...base, result }),
        ({ code = -32000, message, data: more }) => ({ ...base, error: { code, message, data: more } }),
      );
    }),
  );
  return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), {
    headers: { 'content-type': 'application/json' },
  });
};

// ---------- pressing buttons ----------
const el = (id) => document.getElementById(id),
  status = () => el('step').textContent;
const button = (text, root = document) =>
  [...root.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim() === text);
function type(id, value) {
  const input = el(id);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
async function idle() {
  await wait(700);
  for (let i = 0; (terminalState.busy || terminalState.batch) && i < 400; i++) {
    if (el('reviewDialog').open) el('reviewAccept').click();
    await wait(300);
  }
  await wait(800);
}
// For steps started without a button: accept what the app asks along the way.
async function accepting(work) {
  const timer = setInterval(() => el('reviewDialog').open && el('reviewAccept').click(), 400);
  await work.finally(() => clearInterval(timer));
}
async function press(target) {
  const from = sent.length;
  if (!target) return 'NO BUTTON';
  if (target.disabled) return 'DISABLED: ' + target.textContent;
  target.click();
  await idle();
  return sent.slice(from).join(', ') || 'NOTHING SENT: ' + status();
}
const reset = () => {
  history = Object.fromEntries(Object.entries(funded).map(([k, v]) => [k, [...v]]));
  blocks = {};
};
const mine = (r) => CHAINS[r.chainId];
// Positions are read again after every transaction, and that read runs on the same slow simulation.
async function until(check) {
  for (let i = 0; i < 60 && !check(); i++) await wait(500);
  return check();
}
const rowIn = (part, r) =>
  [...part.querySelectorAll('[aria-expanded]')].find(
    (b) => b.textContent.includes(r.chain) && b.textContent.includes(r.protocol),
  );
async function flow(name, steps) {
  reset();
  const row = { name };
  results.push(row);
  try {
    await steps((step, result) => (row[step] = result));
  } catch (error) {
    row.error = error.message;
  }
  return row;
}

export async function start() {
  for (let i = 0; !(data.lend?.length && data.loans?.length) && i < 60; i++) await wait(500);
  const tokens = new Map();
  for (const r of [...(data.loans || []), ...(data.lend || [])])
    for (const t of [r.asset, r.collateral])
      if (t && CHAINS[r.chainId] && AMOUNTS[t.symbol]) tokens.set(r.chainId + t.address, { ...t, id: r.chainId });
  const transfer = new ethers.Interface(['function transfer(address,uint256)']);
  for (const t of tokens.values()) {
    const amount = ethers.parseUnits(String(AMOUNTS[t.symbol]), t.decimals);
    await run(t.id, [
      { from: HOLDER[t.id], to: t.address, data: transfer.encodeFunctionData('transfer', [account, amount]) },
    ]).catch(() => {});
  }
  // BOLD sits in Liquity's own pool. A little extra covers interest and fees.
  await run(1, [
    {
      from: '0x5721cbbd64fc7ae3ef44a0a3f9a790a9264cf9bf',
      to: '0x6440f144b7e50d6a8439336510312d2f54beb01d',
      data: transfer.encodeFunctionData('transfer', [account, ethers.parseEther('100')]),
    },
  ]).catch(() => {});
  funded = history;
  reset();
  const announce = () =>
    window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', {
        detail: { provider, info: { uuid: account, name: 'Test wallet', rdns: 'vess.test' } },
      }),
    );
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
  el('connect').click();
  await wait(500);
  button('Test wallet', el('walletDialog')).click();
  await wait(1200);
  [...el('walletDialog').querySelectorAll('button')].find((b) => b.textContent.includes(account))?.click();
  await wait(8000);
  return account;
}
export async function earn(asset, amount, only = () => true) {
  location.hash = '#lend';
  await wait(600);
  lendActions.asset(asset);
  type('lendAmt', amount);
  await wait(300);
  for (const r of lendStore.get().list.filter((r) => mine(r) && only(r)))
    await flow(['Earn', asset, r.protocol, r.market, r.chain].join(' '), async (say) => {
      lendActions.select(r);
      type('lendAmt', amount);
      await wait(300);
      say('deposit', await press(el('lendGo')));
      await wait(1500);
      const part = el('tab-deposits');
      for (const step of ['part', 'all']) {
        await until(() => rowIn(part, r));
        if (!el('withdrawAmt')) rowIn(part, r)?.click();
        await wait(300);
        if (step === 'part') type('withdrawAmt', amount * 0.4);
        else button('Max', part).click();
        await wait(300);
        say(step, await press(button('Withdraw', part)));
        await wait(1200);
      }
      await until(() => !depositsStore.get().list.length);
      say('left', depositsStore.get().list.length);
    });
}
// Fixed yield: buy a PT, sell part of it, sell the rest.
export async function hold(asset, amount, only = () => true) {
  location.hash = '#lend';
  await wait(600);
  lendActions.asset(asset);
  type('lendAmt', amount);
  await wait(300);
  const row = (r) =>
    [...el('tab-deposits').querySelectorAll('[aria-expanded]')].find(
      (b) => b.textContent.includes(r.market) && b.textContent.includes(r.chain),
    );
  for (const r of lendStore.get().holds.filter((r) => mine(r) && only(r)))
    await flow(['Hold', asset, r.market, r.chain, r.expiry.slice(0, 10)].join(' '), async (say) => {
      lendActions.select(r);
      await until(() => !lendStore.get().quote?.busy);
      say('buy', await press(el('lendGo')));
      for (const step of ['part', 'all']) {
        await until(() => row(r));
        if (!el('withdrawAmt')) row(r)?.click();
        await wait(300);
        if (step === 'part') type('withdrawAmt', amount * 0.4);
        else button('Max', el('tab-deposits')).click();
        await wait(300);
        say(step, await press(button('Sell', el('tab-deposits'))));
        await wait(1200);
      }
      await until(() => !depositsStore.get().list.length);
      say('left', depositsStore.get().list.length);
    });
}
export async function loan(collateral, asset, amount, only = () => true) {
  location.hash = '#borrow';
  await wait(600);
  borrowActions.lock(collateral);
  borrowActions.asset(asset);
  type('collateral', amount);
  borrowActions.ltv(0.4);
  await wait(500);
  for (const r of borrowStore.get().list.filter((r) => mine(r) && only(r)))
    await flow(['Loan', collateral, asset, r.protocol, r.market, r.chain].join(' '), async (say) => {
      borrowActions.select(r);
      type('collateral', amount);
      borrowActions.ltv(0.4);
      await wait(500);
      const debt = borrowStore.get().amount;
      say('borrow', await press(el('borrowGo')));
      await wait(1500);
      const part = el('tab-positions');
      for (const [step, value] of Object.entries({
        'Pay back': debt * 0.1,
        'Borrow more': debt * 0.1,
        'Add collateral': amount * 0.2,
        'Take collateral out': amount * 0.1,
        all: null,
      })) {
        await until(() => rowIn(part, r));
        if (!el('loanAmt')) rowIn(part, r)?.click();
        await wait(300);
        button(value ? step : 'Pay back', part.querySelector('.choices')).click();
        await wait(200);
        if (value) type('loanAmt', +value.toPrecision(5));
        else button('All', part).click();
        await wait(300);
        say(step, await press(part.querySelector('.manage .foot button')));
        await wait(1300);
      }
      await until(() => !loansStore.get().list.length);
      say('left', loansStore.get().list.length);
    });
}
// kind: 'pt' or 'lev'. unit: what is deposited. loan: 'same' for a yield loop, 'USD' for a bet on the price.
export async function multiply(kind, amount, count = 5, only = () => true, { unit = 'ETH', loan } = {}) {
  const pt = kind === 'pt',
    store = pt ? ptStore : levStore,
    act = pt ? ptActions : levActions;
  location.hash = pt ? '#pt' : '#leverage';
  await wait(2500);
  // The page starts from the biggest holding, which is ETH here.
  if (pt) {
    ptActions.unit('USDC');
    location.hash = '#pt';
  } else {
    location.hash = '#leverage';
    levActions.unit(unit);
    if (loan) levActions.loan(loan);
  }
  await wait(800);
  const page = el(pt ? 'ptPage' : 'levPage');
  const open = () => [...page.querySelectorAll('#multiplied [aria-expanded]')];
  for (const m of store
    .get()
    .routes.filter((m) => m.kind === kind && CHAINS[m.key.split(':')[0]] && !(m.room < 50000) && only(m))
    .slice(0, count))
    await flow(['Multiply', m.name, m.detail, m.asset].join(' '), async (say) => {
      if (!pt) levActions.unit(unit);
      act.select(m.key);
      await wait(600);
      type(pt ? 'ptDep' : 'levDep', amount);
      act.leverage(2.5);
      await wait(1500);
      say('open', await press(el(pt ? 'ptGo' : 'levGo')));
      for (const step of [3.5, 1.8, 'close']) {
        await until(() => open().length);
        await wait(1500);
        if (!page.querySelector('.manage')) open()[0].click();
        await wait(500);
        if (step === 'close') button('Close', page).click();
        else type('manage-' + (pt ? 'pt' : 'lev'), step);
        await wait(800);
        say(step === 'close' ? step : 'to ' + step, await press(page.querySelector('.manage .foot button')));
      }
      await until(() => !open().length);
      say('left', open().length);
    });
}
// Borrow with one lender, move the loan to another, then sell collateral to pay all of it back.
// pick: (row, its options) chooses where to; to: { collateral, asset } when a side is swapped too.
export const move = (collateral, asset, amount, from, target, to = {}) =>
  flow(['Move', collateral, asset, target.name].join(' '), async (say) => {
    location.hash = '#borrow';
    await wait(600);
    borrowActions.lock(collateral);
    borrowActions.asset(asset);
    type('collateral', amount);
    borrowActions.ltv(0.5);
    await wait(500);
    const r = borrowStore.get().list.find((x) => mine(x) && from(x));
    if (!r) return say('borrow', 'NO MARKET');
    borrowActions.select(r);
    type('collateral', amount);
    borrowActions.ltv(0.5);
    await wait(500);
    say('borrow', await press(el('borrowGo')));
    await until(() => loansStore.get().list.length);
    const e = loansStore.get().list[0],
      { rows } = moveActions.options(e, { collateral, asset, ...to });
    const goal = rows.find((x) => target.pick(x.r));
    if (!goal) return say('move', 'NO TARGET of ' + rows.length);
    const before = sent.length;
    await accepting(moveActions.move(e, goal.r));
    say('move', sent.slice(before).join() || 'NOTHING SENT: ' + status());
    await until(() => loansStore.get().list.some((x) => mkey(x.r) === goal.key));
    const [now, ...more] = loansStore.get().list;
    say('now', 'ok ' + [now?.r.protocol, now?.r.collateral.symbol, now?.r.asset.symbol, more.length].join(' '));
    if (now && levActions.sellable(now)) {
      const at = sent.length;
      await accepting(levActions.change(now, { mode: 'close', keep: true }));
      say('sell', sent.slice(at).join() || 'NOTHING SENT: ' + status());
      await until(() => !loansStore.get().list.length);
    }
    say('left', loansStore.get().list.length);
  });
// Opens a loan, sets up all three kinds of automation, changes one, and stops them again.
export const automate = (collateral, asset, amount, from) =>
  flow(['Automate', collateral, asset].join(' '), async (say) => {
    location.hash = '#borrow';
    await wait(600);
    borrowActions.lock(collateral);
    borrowActions.asset(asset);
    type('collateral', amount);
    borrowActions.ltv(0.5);
    await wait(500);
    const r = borrowStore.get().list.find((x) => mine(x) && from(x));
    if (!r) return say('borrow', 'NO MARKET');
    borrowActions.select(r);
    type('collateral', amount);
    borrowActions.ltv(0.5);
    await wait(500);
    say('borrow', r.protocol + ' ' + r.chain + ' ' + (await press(el('borrowGo'))));
    const e = () => loansStore.get().list.find((x) => mkey(x.r) === mkey(r));
    await until(e);
    say('possible', autoActions.possible(e()));
    const { price, lowest } = autoActions.limits(e()),
      say2 = async (step, work) => {
        const at = sent.length;
        await accepting(work);
        await idle();
        say(step, sent.slice(at).join() || 'NOTHING SENT: ' + status());
      };
    const list = async (step) => {
      const rows = await autoActions.list(e(), true);
      say(step, rows.map((x) => x.kind + ' ' + x.price?.toPrecision(5)).join(', ') || 'none');
      return rows;
    };
    say('prices', [price, lowest].map((x) => x.toPrecision(5)).join(' '));
    await say2('guard', autoActions.add(e(), 'guard', lowest + (price - lowest) * 0.25));
    await say2('stop', autoActions.add(e(), 'stop', lowest + (price - lowest) * 0.4));
    await say2('profit', autoActions.add(e(), 'profit', price * 1.25));
    let rows = await list('running');
    await say2(
      'change',
      autoActions.add(
        e(),
        'profit',
        price * 1.5,
        rows.find((x) => x.kind === 'profit'),
      ),
    );
    rows = await list('changed');
    for (const x of rows) await say2('cancel ' + x.kind, autoActions.cancel(e(), x, x === rows.at(-1)));
    await list('after');
  });
export const swap = (from, give, to, take, amount) =>
  flow(`Swap ${give} ${from} to ${take} ${to}`, async (say) => {
    location.hash = '#swap';
    for (let i = 0; !sw.ready && i < 40; i++) await wait(500);
    for (const [side, id, symbol] of [
      ['from', from, give],
      ['to', to, take],
    ])
      sw[side] = { chainId: id, token: (await loadTokens(id)).find((t) => t.symbol === symbol) };
    Object.assign(sw, { bal: {}, quote: null });
    type('swAmt', amount);
    for (let i = 0; i < 50 && (el('swGo').disabled || /Finding/.test(el('swGo').textContent)); i++)
      await wait(500);
    say('send', await press(el('swGo')));
    sw.track = null;
  });
export const pool = (venue, name, side, size, leverage) =>
  flow(['Perp', venue, side, name].join(' '), async (say) => {
    location.hash = '#perps';
    await wait(2500);
    const { v, id } = pp.agg.rows.find((r) => r.v === venue && r.n === name);
    Object.assign(pp, { sel: { v, id }, side, lev: leverage });
    await loadPools(true);
    type('ppSz', size);
    renderPerps();
    await wait(1500);
    say('open', await press(el('ppGo')));
  });
export async function vaults() {
  const { vaults: feed } = await (await real('/api/yield/lockstep')).json();
  for (const v of feed?.rows || [])
    await flow('Vault ' + v.name, async (say) => {
      const act = async (action, text) => {
        await vaultAction(v, account, action, text, new AbortController().signal);
        return sent.at(-1);
      };
      say('deposit', await act('deposit', '100'));
      const b = await vaultBalance(v, account);
      if (+b.pendingDeposit) say('cancel', await act('pendingDeposit'));
      else say('withdraw', await act('withdraw', b.shares));
    });
}
export async function all() {
  await earn('USDC', 100);
  await earn('ETH', 1);
  await earn('USDT', 100);
  await hold('USDC', 500);
  for (const [collateral, amount] of Object.entries({
    ETH: 1,
    wstETH: 0.5,
    weETH: 0.5,
    cbBTC: 0.02,
    WBTC: 0.02,
    sUSDe: 1000,
  }))
    await loan(collateral, 'USDC', amount);
  await multiply('lev', 1);
  await multiply('pt', 1000);
  await swap(42161, 'USDC', 42161, 'ETH', 200);
  await swap(8453, 'ETH', 42161, 'USDC', 0.2);
  for (const venue of ['gmx', 'gtrade'])
    for (const side of ['long', 'short']) await pool(venue, 'ETH', side, 1500, 10);
  await vaults();
}
export const report = (rows = results) => {
  console.table(rows);
  return rows.filter((r) =>
    Object.entries(r).some(([k, v]) => k === 'error' || (k === 'left' ? v > 0 : k !== 'name' && !/^ok/.test(v))),
  );
};
