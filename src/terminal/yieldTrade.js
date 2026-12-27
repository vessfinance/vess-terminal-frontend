import { acted } from './activity.js';
import { parseUnits, formatUnits } from 'ethers';
import { OPTV } from './optvenues.js';
import { checkLegs, verifiedAction } from './yieldQuote.js';
import { signer, walletProvider } from './wallet.js';
import { terminalState } from './state.js';
import { switchChain } from './app.js';
import { checkWallet } from './transactions.js';
import { Funding, openFunding } from './funding.js';
import { openWithdrawal } from './withdraw.js';
const call = OPTV.deriveCall;
export async function accounts(owner) {
  const { subaccount_ids: ids } = await call('public/get_subaccounts', { wallet: owner });
  return Promise.all(ids.map((subaccount_id) => call('public/margin_watch', { subaccount_id })));
}
// USDC on Derive that is not tied up in a position, in the account that has the most of it. Derive shows this to anyone.
export async function freeOnDerive(owner) {
  const free = (await accounts(owner)).map((a) => +(a.initial_margin ?? NaN));
  if (!free.every(Number.isFinite)) throw Error('Derive did not say what is free.');
  return Math.max(0, ...free);
}
export async function manager(asset) {
  const universes = await call('public/get_risk_universes', {});
  const result = universes
    .flatMap((u) => u.managers.map((m) => ({ ...m, universe: u.risk_universe_id })))
    .find(
      (m) =>
        m.margin_type.startsWith('PM') &&
        m.instruments.includes(asset + '-OPTION') &&
        m.instruments.includes(asset + '-PERP'),
    );
  if (!result) throw Error('No Derive portfolio margin manager for this asset.');
  return result;
}
export const fund = (asset, mgr) =>
  openFunding(Funding.derive({ x: { cur: asset + ' portfolio margin', mgr: mgr.manager_id } }));
export const withdraw = () => openWithdrawal('derive');
const decimal = (x) => parseUnits(String(x), 18);
function checkPositions(sa, legs, closing) {
  if (!sa?.margin_type?.startsWith('PM')) throw Error('Select a portfolio margin account.');
  for (const l of legs) {
    const p = sa.positions.find((p) => p.instrument_name === l.instrument_name);
    const signed = decimal(l.amount) * (l.direction === 'buy' ? 1n : -1n);
    const current = decimal(p?.amount ?? '0');
    if (closing ? current !== -signed : current !== 0n)
      throw Error(
        closing
          ? 'The account no longer holds exactly this hedge.'
          : 'Select an account without existing exposure in these instruments.',
      );
  }
}
async function auth(plan, s) {
  await checkWallet(plan);
  const headers = await OPTV.deriveHeaders(plan.owner, s);
  await checkWallet(plan);
  return headers;
}
export async function requestQuote(owner, row, subaccount_id, amount, closing, signal) {
  if (row.venue !== 'derive' || !row.quote || !row.future || row.expiry <= Date.now() || (!closing && !row.open))
    throw Error('Market is unavailable.');
  if (!/^\d*\.?\d{1,12}$/.test(amount) || decimal(amount) <= 0n) throw Error('Enter a positive size.');
  const plan = { owner, chain: 1, revision: terminalState.walletRevision, provider: walletProvider(), signal };
  const isLong = (row.perp === 'short') !== closing;
  const legs = [row.quote.callName, row.quote.putName, row.future.name].map((instrument_name, i) => ({
    instrument_name,
    direction: (i === 0) === isLong ? 'buy' : 'sell',
    amount: formatUnits(decimal(amount), 18),
  }));
  const sa = (await accounts(owner)).find((s) => s.subaccount_id === subaccount_id);
  checkPositions(sa, legs, closing);
  const instruments = await Promise.all(
    legs.map((l) => call('public/get_instrument', { instrument_name: l.instrument_name })),
  );
  for (const [k, i] of instruments.entries()) {
    const opt = i.option_details;
    if (
      i.instrument_name !== legs[k].instrument_name ||
      !i.is_active ||
      i.base_currency !== row.asset ||
      i.quote_currency !== 'USDC' ||
      i.risk_universe_id !== sa.risk_universe_id ||
      (k === 2
        ? i.instrument_type !== 'perp'
        : !opt ||
          opt.expiry * 1000 !== row.expiry ||
          +opt.strike !== row.quote.strike ||
          opt.option_type !== (k ? 'P' : 'C'))
    )
      throw Error('The venue contract differs from the selected market.');
    if (
      decimal(amount) < decimal(i.minimum_amount) ||
      decimal(amount) > decimal(i.maximum_amount) ||
      decimal(amount) % decimal(i.amount_step) !== 0n
    )
      throw Error(
        i.instrument_name +
          ' requires ' +
          i.minimum_amount +
          ' to ' +
          i.maximum_amount +
          ' in steps of ' +
          i.amount_step +
          '.',
      );
  }
  signal.throwIfAborted();
  await switchChain(1, plan.provider);
  const s = await signer();
  const rfq = await call(
    'private/send_rfq',
    { subaccount_id, legs, partial_fill_step: '1', label: 'vess-yield' },
    await auth(plan, s),
  );
  if (
    !rfq.rfq_id ||
    rfq.subaccount_id !== subaccount_id ||
    rfq.wallet?.toLowerCase() !== owner.toLowerCase() ||
    rfq.status !== 'open'
  )
    throw Error('Derive did not confirm the quote request.');
  return {
    plan,
    s,
    subaccount_id,
    legs,
    instruments,
    rfq_id: rfq.rfq_id,
    closing,
    expires: Math.min(Date.now() + 30 * 60000, Number(rfq.valid_until) * (rfq.valid_until < 1e12 ? 1000 : 1)),
  };
}
export async function cancelQuote({ plan, s, rfq_id, subaccount_id }) {
  return call('private/cancel_rfq', { subaccount_id, rfq_id }, await auth(plan, s));
}
// The best full-size price for the request, checked against Derive's own preview. Nothing is signed for the trade yet.
export async function priceQuote(request) {
  const { plan, s, subaccount_id, legs, instruments, rfq_id, expires } = request;
  if (!Number.isFinite(expires) || Date.now() >= expires) throw Error('Request expired.');
  const best = await call(
    'private/rfq_get_best_quote',
    { direction: 'buy', subaccount_id, rfq_id, legs },
    await auth(plan, s),
  );
  const quote = best.best_quote;
  if (!quote) throw Error('No maker quote yet. Check again or cancel the request.');
  if (
    !best.is_valid ||
    best.direction !== 'buy' ||
    quote.rfq_id !== rfq_id ||
    quote.direction !== 'sell' ||
    !quote.quote_id ||
    +best.filled_pct !== 0 ||
    !Number.isFinite(+best.estimated_total_cost) ||
    !(+best.suggested_max_fee >= 0)
  )
    throw Error(best.invalid_reason || 'No valid full-size quote for this request.');
  checkLegs(legs, quote.legs);
  const params = {
    direction: 'buy',
    subaccount_id,
    rfq_id,
    quote_id: quote.quote_id,
    legs: quote.legs,
    max_fee: best.suggested_max_fee,
    nonce: OPTV.deriveNonce(),
    signer: plan.owner,
    signature_expiry_sec: Math.ceil(expires / 1000) + 90,
    signature: '0x' + '00'.repeat(65),
  };
  const preview = await call('public/execute_quote_debug', params);
  const action = verifiedAction(params, instruments, preview);
  plan.signal.throwIfAborted();
  return { params, action, cost: best.estimated_total_cost, fee: params.max_fee, legs: quote.legs };
}
// Signs and sends exactly what priceQuote returned.
export async function acceptQuote(request, { params, action }) {
  const { plan, s, subaccount_id, legs, rfq_id, closing, expires } = request;
  plan.signal.throwIfAborted();
  const current = await call('public/margin_watch', { subaccount_id });
  checkPositions(current, legs, closing);
  await checkWallet(plan);
  if (Date.now() >= expires) throw Error('Request expired.');
  params.signature = await OPTV.deriveSignAction(s, action);
  const headers = await auth(plan, s);
  if (Date.now() >= expires) throw Error('Request expired.');
  try {
    const result = await call(
      'private/execute_quote',
      { ...params, enable_taker_protection: true, label: 'vess-yield' },
      headers,
    );
    if (result.rfq_id !== rfq_id || +result.rfq_filled_pct !== 1) throw Error();
    const asset = legs[0].instrument_name.split('-')[0];
    acted('Derive', closing ? `Closed the ${asset} yield trade` : `Opened a yield trade on ${asset}`);
    return true;
  } catch (e) {
    if (e.rejected) throw e;
    throw Object.assign(Error('Execution status unknown. Check your portfolio before placing another request.'), {
      unknown: true,
    });
  }
}

// Smallest order and step shared by the three contracts.
export async function limits(row) {
  const list = await Promise.all(
    [row.quote.callName, row.quote.putName, row.future.name].map((instrument_name) =>
      call('public/get_instrument', { instrument_name }),
    ),
  );
  const most = (key) => list.map((i) => decimal(i[key])).reduce((a, b) => (a > b ? a : b));
  return { step: most('amount_step'), min: most('minimum_amount') };
}
// Turns a dollar size into contract units, rounded down to a size Derive accepts.
export function unitsFor(usd, index, { step }) {
  if (!(usd > 0) || !(index > 0)) return '0';
  const units = decimal((usd / index).toFixed(12));
  return formatUnits(units - (units % step), 18).replace(/\.0$/, '');
}

export async function holdingMarket({ call: option, put, perp }) {
  const instrument = await call('public/get_instrument', { instrument_name: option.instrument_name });
  if (!instrument.is_active || !instrument.option_details) throw Error('This option is no longer active.');
  return {
    slug: option.instrument_name,
    venue: 'derive',
    asset: instrument.base_currency,
    expiry: instrument.option_details.expiry * 1000,
    quote: {
      strike: Number(instrument.option_details.strike),
      callName: option.instrument_name,
      putName: put.instrument_name,
    },
    future: { name: perp.instrument_name, index: Number(perp.index_price) },
    perp: Number(perp.amount) < 0 ? 'short' : 'long',
    open: false,
  };
}
