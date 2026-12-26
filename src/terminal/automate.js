import { acted, spoken } from './activity.js';
import { ethers } from 'ethers';
import {
  ERC20,
  freshLoan,
  log,
  MAX,
  morphoId,
  POOL,
  render,
  renderPositions,
  same,
  send,
  switchChain,
} from './app.js';
import { assetOf, priceOf } from './assets.js';
import { batched } from './multicall.js';
import { userError, withRpc } from './runtime.js';
import { requireTerms, validateMarket } from './safety.js';
import { terminalState } from './state.js';
import { flushBatch, openBatch } from './transactions.js';
import { signer } from './wallet.js';

// Loans that look after themselves. DeFi Saver's bots watch the price and act when it gets there: pay a part back, or
// close the loan. The loan stays in the wallet. A small Safe that only the wallet owns gets permission to use its
// collateral, and DeFi Saver may run the listed recipe through it. Addresses and recipe numbers come from
// github.com/defisaver/defisaver-v3-contracts/addresses and the @defisaver/automation-sdk package.
const DFS = {
  1: {
    proxy: '0x19d15fd19f964bf64b63e163ed573370f39e8975',
    subs: '0x1612fc28Ee0AB882eC99842Cde0Fc77ff0691e90',
    minimum: 30000,
    aave: { guard: 79, close: 56 },
    spark: { guard: 93, close: 92 },
    compound: { guard: 83, close: 51 },
    morpho: { guard: 81, close: 87 },
  },
  10: {
    proxy: '0xe4a84bcb69511c6b4c1bda8bd5bbde16b95df4b4',
    subs: '0xb944291Ed31886b20030d0d4C47c7838d1d9eb97',
    minimum: 500,
    aave: { guard: 12, close: 10 },
  },
  8453: {
    proxy: '0xDC9441c4085B9B302506d64330e178E3C4890C87',
    subs: '0x44e98bB58d725F2eF93a195F518b335dCB784c78',
    minimum: 500,
    aave: { guard: 34, close: 27 },
    compound: { guard: 33, close: 20 },
    morpho: { guard: 42, close: 41 },
  },
  42161: {
    proxy: '0x740bc65044589fB67A6b62F604Cd58d9122d2D2e',
    subs: '0x24ab68395660b910BfBF1cc88BaA316BA06354eE',
    minimum: 500,
    aave: { guard: 34, close: 22 },
    compound: { guard: 33, close: 15 },
    morpho: { guard: 35, close: 39 },
  },
};
const SPARK = '0xc13e21b648a5ee794902342038ff3adab66be987',
  ETHERFI = '0x0aa97c284e98396202b6a04024f5e2c65026f3c0';
const familyOf = (r) =>
  r.tx.kind === 'aave' ? (same(r.tx.pool, SPARK) ? 'spark' : same(r.tx.pool, ETHERFI) ? null : 'aave') : r.tx.kind;
const recipes = (r) => DFS[r.chainId]?.[familyOf(r)];

// ---------- the Safe ----------
// Safe 1.4.1, the same addresses on every network. One owner, and one number, so it is always found again.
const SAFE = {
  factory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
  code: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  handler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  number: 0x56657373, // "Vess"
};
const SAFE_ABI = [
  'function getOwners() view returns (address[])',
  'function setup(address[],uint256,address,bytes,address,address,uint256,address)',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
];
const FACTORY_ABI = [
  'function createProxyWithNonce(address,bytes,uint256) returns (address)',
  'function proxyCreationCode() view returns (bytes)',
];
const RECIPE = '(uint64 strategyOrBundleId,bool isBundle,bytes[] triggerData,bytes32[] subData)';
const PROXY = new ethers.Interface([`function subscribeToStrategy(${RECIPE})`, 'function deactivateSub(uint256)']);
const SUBS_ABI = [
  'function getSubsCount() view returns (uint256)',
  'function getSub(uint256) view returns ((bytes20 owner,bool on,bytes32 hash))',
  `function getStrategySub(uint256) view returns (${RECIPE})`,
];
const safeSetup = (owner) =>
  new ethers.Interface(SAFE_ABI).encodeFunctionData('setup', [
    [owner],
    1,
    ethers.ZeroAddress,
    '0x',
    SAFE.handler,
    ethers.ZeroAddress,
    0,
    ethers.ZeroAddress,
  ]);
async function safeOf(owner, provider) {
  const code = await new ethers.Contract(SAFE.factory, FACTORY_ABI, provider).proxyCreationCode();
  return safeAddress(owner, code);
}
// There already, and still the owner's alone.
async function safeReady(safe, owner, provider) {
  const c = new ethers.Contract(safe, SAFE_ABI, provider);
  const owners = await c.getOwners().catch((e) => {
    if (e.code === 'BAD_DATA') return null;
    throw e;
  });
  if (!owners) return false;
  requireTerms(owners.length === 1 && same(owners[0], owner), 'Safe');
  return true;
}
export const safeAddress = (owner, creationCode) =>
  ethers.getCreate2Address(
    SAFE.factory,
    ethers.solidityPackedKeccak256(['bytes32', 'uint256'], [ethers.keccak256(safeSetup(owner)), SAFE.number]),
    ethers.keccak256(ethers.concat([creationCode, ethers.zeroPadValue(SAFE.code, 32)])),
  );
// The owner calls the Safe itself, so its signature is just its own address.
const throughSafe = (safe, owner, to, data) => [
  to,
  0,
  data,
  1,
  0,
  0,
  0,
  ethers.ZeroAddress,
  ethers.ZeroAddress,
  ethers.concat([ethers.zeroPadValue(owner, 32), ethers.ZeroHash, '0x01']),
];

// ---------- recipes ----------
const word = (type, value) => ethers.AbiCoder.defaultAbiCoder().encode([type], [value]);
const packed = (types, values) => ethers.AbiCoder.defaultAbiCoder().encode(types, values);
const UNDER = 1;
const CLOSE = { stop: 3, profit: 2 }; // both keep what is left in the loan token
const wad = (x) => ethers.parseUnits(x.toFixed(6), 18);
const e8 = (x) => ethers.parseUnits(x.toFixed(8), 8);

// Exactly what DeFi Saver's own app stores for a loan in an ordinary wallet.
// plan: { kind: 'guard', trigger, target } as ratios, or { kind: 'stop' | 'profit', price } in the loan token.
export function recipeOf(r, owner, plan, extra = {}) {
  const ids = recipes(r),
    family = familyOf(r),
    guard = plan.kind === 'guard',
    { asset, collateral, tx } = r;
  const low = plan.kind === 'stop' ? e8(plan.price) : 0n,
    high = plan.kind === 'profit' ? e8(plan.price) : 0n;
  let trigger, words;
  if (family === 'aave' || family === 'spark') {
    const { market, collateralId, assetId } = extra;
    trigger = guard
      ? packed(['address', 'address', 'uint256', 'uint8'], [owner, market, wad(plan.trigger), UNDER])
      : packed(['address', 'address', 'uint256', 'uint256'], [collateral.address, asset.address, low, high]);
    words = guard
      ? [word('uint256', wad(plan.target)), word('uint8', UNDER), word('address', market), word('address', owner)]
      : [
          word('address', collateral.address),
          word('uint8', collateralId),
          word('address', asset.address),
          word('uint8', assetId),
          word('uint8', CLOSE[plan.kind]),
          word('address', market),
          word('address', owner),
        ];
  } else if (family === 'compound') {
    trigger = guard
      ? packed(['address', 'address', 'uint256', 'uint8'], [owner, tx.comet, wad(plan.trigger), UNDER])
      : packed(['address', 'address', 'uint256', 'uint256'], [tx.comet, collateral.address, low, high]);
    words = guard
      ? [
          word('address', tx.comet),
          word('address', asset.address),
          word('uint8', UNDER),
          word('uint256', wad(plan.target)),
        ]
      : [
          word('address', tx.comet),
          word('address', collateral.address),
          word('address', asset.address),
          word('uint8', CLOSE[plan.kind]),
          word('address', owner),
        ];
  } else {
    const mp = tx.marketParams,
      market = [
        word('address', mp.loanToken),
        word('address', mp.collateralToken),
        word('address', mp.oracle),
        word('address', mp.irm),
        word('uint256', mp.lltv),
      ];
    trigger = guard
      ? packed(['bytes32', 'address', 'uint256', 'uint8'], [morphoId(mp), owner, wad(plan.trigger), UNDER])
      : packed(
          ['address', 'address', 'address', 'uint256', 'uint256'],
          [mp.oracle, mp.collateralToken, mp.loanToken, low, high],
        );
    words = guard
      ? [
          ...market,
          word('uint8', UNDER),
          word('uint256', wad(plan.target)),
          word('address', owner),
          word('bool', true),
        ]
      : [...market, word('address', owner), word('uint8', CLOSE[plan.kind])];
  }
  return {
    strategyOrBundleId: guard ? ids.guard : ids.close,
    isBundle: true,
    triggerData: [trigger],
    subData: words,
  };
}
// The market's address book and the numbers of both assets in it.
async function aaveTerms(r, provider) {
  const pool = new ethers.Contract(
    r.tx.pool,
    [...POOL, 'function ADDRESSES_PROVIDER() view returns (address)'],
    provider,
  );
  const [market, a, b] = await Promise.all([
    pool.ADDRESSES_PROVIDER(),
    pool.getReserveData(r.collateral.address),
    pool.getReserveData(r.asset.address),
  ]);
  return { market, collateralId: a[7], assetId: b[7], receipt: a.aToken };
}

// ---------- figures ----------
// DeFi Saver measures room as what could be borrowed against what is owed. On Morpho it is collateral against loan.
const factor = (r) => (r.tx.kind === 'morpho' ? 1 : r.ltv);
function state(e) {
  const { r } = e,
    col = +ethers.formatUnits(e.col, r.collateral.decimals),
    debt = +ethers.formatUnits(e.debt, r.asset.decimals),
    price = priceOf(r.collateral) / (priceOf(r.asset) || 1);
  const k = factor(r),
    ratio = (p) => (col * p * k) / debt,
    // Just above the lender's own limit, so there is time to act.
    lowest = (debt * (r.tx.kind === 'morpho' ? 1.03 / r.lt : 1.02)) / (col * k);
  return { col, debt, price, k, ratio, lowest };
}
const STEP = 0.1; // how much room a part payment restores
export const autoActions = {
  possible: (e) => !!recipes(e.r) && e.debt > 0n && e.col > 0n && !(e.otherDebt > 1) && !(e.otherCol > 1),
  limits(e) {
    const s = state(e),
      minimum = DFS[e.r.chainId].minimum,
      owed = s.debt * (priceOf(e.r.asset) || 1);
    return {
      price: s.price,
      lowest: s.lowest,
      unit: assetOf(e.r.asset.symbol),
      small: owed < minimum ? minimum : 0,
      // Close to the limit already: nothing sensible fits in between.
      tight: s.lowest > s.price * 0.97,
    };
  },
  // What happens at that price.
  preview(e, kind, price) {
    const s = state(e);
    if (kind !== 'guard') {
      const left = s.col * price - s.debt;
      return { left, sells: s.col };
    }
    const target = s.ratio(price) + STEP;
    const sells = (target * s.debt - s.col * price * s.k) / (price * (target - s.k));
    return { sells, pays: sells * price };
  },
  list: readList,
  add: (...x) => add(...x),
  cancel: (...x) => cancel(...x),
};

// ---------- what is running ----------
const NOTES = 'vess-auto';
const notes = () => {
  try {
    return JSON.parse(localStorage.getItem(NOTES)) || {};
  } catch {
    return {};
  }
};
const note = (key, value) => {
  try {
    localStorage.setItem(NOTES, JSON.stringify({ ...notes(), [key]: value }));
  } catch {
    /* without storage Ethereum's rows only lose their description */
  }
};
const lists = new Map();
// The register has no search by owner. Reading all of it is a handful of calls.
async function readList(e, force) {
  const { r } = e,
    owner = terminalState.account,
    key = r.chainId + owner;
  if (!owner) return [];
  if (force || !lists.has(key) || Date.now() - lists.get(key).at > 60000)
    lists.set(key, { at: Date.now(), rows: withRpc(r.chainId, (p) => readAll(p, r.chainId, owner)) });
  const rows = await lists.get(key).rows.catch(() => (lists.delete(key), null));
  if (!rows) throw Error('Could not read what is running. Try again in a moment.');
  return rows.filter((x) => belongs(x, e)).map((x) => ({ ...x, ...describe(x, e) }));
}
async function readAll(provider, chainId, owner) {
  const safe = await safeOf(owner, provider);
  if (!(await safeReady(safe, owner, provider))) return [];
  const p = batched(provider, 700),
    subs = new ethers.Contract(DFS[chainId].subs, SUBS_ABI, p),
    count = Number(await subs.getSubsCount());
  const all = await Promise.all(Array.from({ length: count }, (_, i) => subs.getSub(i)));
  const mine = all.flatMap((x, id) => (x.on && same(x.owner, safe) ? [id] : []));
  return Promise.all(
    mine.map(async (id) => {
      // Ethereum keeps only a fingerprint of the recipe, so what was set up is remembered here.
      const saved = notes()[chainId + ':' + id];
      const recipe = chainId === 1 ? saved : await subs.getStrategySub(id);
      return {
        id,
        chainId,
        bundle: Number(recipe?.strategyOrBundleId ?? -1),
        trigger: recipe?.triggerData?.[0],
        words: recipe ? [...recipe.subData] : [],
      };
    }),
  );
}
const tail = (address) => address.slice(2).toLowerCase();
function belongs(x, { r }) {
  const ids = recipes(r);
  if (x.bundle < 0) return true;
  if (![ids.guard, ids.close].includes(x.bundle)) return false;
  const text = (x.trigger + x.words.join('')).toLowerCase();
  if (r.tx.kind === 'morpho')
    return text.includes(tail(r.tx.marketParams.oracle)) && text.includes(tail(r.collateral.address));
  if (r.tx.kind === 'compound') return text.includes(tail(r.tx.comet));
  return (
    x.bundle === ids.guard || (text.includes(tail(r.collateral.address)) && text.includes(tail(r.asset.address)))
  );
}
function describe(x, e) {
  const ids = recipes(e.r);
  if (x.bundle < 0) return { kind: 'other' };
  const words = ethers
    .dataSlice(x.trigger, 0)
    .slice(2)
    .match(/.{64}/g)
    .map((w) => BigInt('0x' + w));
  if (x.bundle === ids.guard) {
    const s = state(e),
      ratio = Number(words[2]) / 1e18;
    return { kind: 'guard', price: (ratio * s.debt) / (s.col * s.k) };
  }
  const [low, high] = words.slice(-2);
  return low > 0n ? { kind: 'stop', price: Number(low) / 1e8 } : { kind: 'profit', price: Number(high) / 1e8 };
}

// ---------- transactions ----------
async function permission(r, s, owner, safe, on, extra) {
  if (r.tx.kind === 'aave') {
    const receipt = new ethers.Contract(extra.receipt, ERC20, s),
      now = await receipt.allowance(owner, safe);
    if (on ? now < MAX / 2n : now > 0n)
      await send(on ? 'Allow it to use this collateral' : 'Take the permission back', receipt, 'approve', [
        safe,
        on ? MAX : 0n,
      ]);
    return;
  }
  const morpho = r.tx.kind === 'morpho';
  const c = new ethers.Contract(
    morpho ? r.tx.morpho : r.tx.comet,
    morpho
      ? ['function isAuthorized(address,address) view returns (bool)', 'function setAuthorization(address,bool)']
      : ['function isAllowed(address,address) view returns (bool)', 'function allow(address,bool)'],
    s,
  );
  const now = await (morpho ? c.isAuthorized(owner, safe) : c.isAllowed(owner, safe));
  if (now !== on)
    await send(
      on ? 'Allow it to manage this loan' : 'Take the permission back',
      c,
      morpho ? 'setAuthorization' : 'allow',
      [safe, on],
    );
}
async function run(e, what, work) {
  if (terminalState.busy || terminalState.batch) return;
  terminalState.busy = true;
  render();
  renderPositions();
  let done = false;
  try {
    const { r } = e;
    validateMarket(r);
    await switchChain(r.chainId);
    const s = await signer(),
      owner = await s.getAddress(),
      safe = await safeOf(owner, s.provider),
      dfs = DFS[r.chainId];
    const ready = await safeReady(safe, owner, s.provider);
    // The Safe is ours by its address. Its code has to be there before anything is allowed to it.
    if (!ready && (await s.provider.getCode(SAFE.code)) === '0x') requireTerms(false, 'Safe');
    await openBatch(r.chainId, s);
    if (!ready)
      await send('Create your Safe', new ethers.Contract(SAFE.factory, FACTORY_ABI, s), 'createProxyWithNonce', [
        SAFE.code,
        safeSetup(owner),
        SAFE.number,
      ]);
    const call = (label, name, args) =>
      send(
        label,
        new ethers.Contract(safe, SAFE_ABI, s),
        'execTransaction',
        throughSafe(safe, owner, dfs.proxy, PROXY.encodeFunctionData(name, args)),
      );
    const text = await work({ r, s, owner, safe, call });
    await flushBatch(what);
    lists.clear();
    terminalState.busy = false;
    acted('DeFi Saver', what, e.r);
    log(text, 'ok');
    done = true;
  } catch (x) {
    terminalState.batch = null;
    terminalState.busy = false;
    log(userError(x), 'bad');
  }
  terminalState.busy = false;
  render();
  renderPositions();
  return done;
}
// kind: 'guard' | 'stop' | 'profit'. price: in the loan token. replaces: the one of the same kind that is running.
const add = (shown, kind, price, replaces) =>
  run(shown, 'Set it up', async ({ r, s, owner, safe, call }) => {
    const e = await freshLoan(shown, s.provider, owner),
      now = state(e),
      extra = r.tx.kind === 'aave' ? await aaveTerms(r, s.provider) : {};
    if (kind === 'profit' ? price <= now.price : price >= now.price)
      throw Error('The price is there already. Pick another one.');
    const trigger = now.ratio(price),
      plan = kind === 'guard' ? { kind, trigger, target: trigger + STEP } : { kind, price },
      recipe = recipeOf(r, owner, plan, extra);
    if (replaces) await call('Stop the old one', 'deactivateSub', [replaces.id]);
    await permission(r, s, owner, safe, true, extra);
    await call('Start it', 'subscribeToStrategy', [recipe]);
    if (r.chainId === 1) {
      const subs = new ethers.Contract(DFS[1].subs, SUBS_ABI, s.provider);
      note('1:' + Number(await subs.getSubsCount()), recipe);
    }
    return 'Set. DeFi Saver watches it from now on, also when Vess is closed.';
  });
const cancel = (e, item, last) =>
  run(e, 'Stop it', async ({ r, s, owner, safe, call }) => {
    await call('Stop it', 'deactivateSub', [item.id]);
    // Nothing left to run, so nothing left to allow.
    if (last)
      await permission(r, s, owner, safe, false, r.tx.kind === 'aave' ? await aaveTerms(r, s.provider) : {});
    return 'Stopped.';
  });
