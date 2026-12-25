// Fixed yield without a loan: buy a Pendle PT, hold it to its date, or sell it before.
import { ethers } from 'ethers';
import { approve, data, ERC20, log, same, send, sendTx, switchChain, unwrap, chainLabel } from './app.js';
import { assetOf, priceOf, wrapsEth } from './assets.js';
import { PENDLE_FACTORIES } from './contracts.js';
import { pendleQuote } from './pt.js';
import { signer } from './wallet.js';
import { flushBatch, openBatch } from './transactions.js';

const YEAR = 365 * 864e5,
  SLIP = 0.005,
  // A trade this large next to the market moves its own rate.
  SHARE = 0.03,
  THIN = 100_000;
export const plainName = (symbol) => symbol.replace(/-\d{1,2}[A-Z]{3}\d{2,4}$/, '');
const years = (m) => Math.max(0, Date.parse(m.expiry) - Date.now()) / YEAR;
// What one PT is worth on its date, at today's price of what it pays out.
const endOf = (m) => m.pt.usd * (1 + m.apy) ** years(m);

// One market with one token to pay with, in the shape of the other Earn rows.
const rowOf = (m, asset) => ({
  protocol: 'Pendle',
  chainId: m.chainId,
  chain: chainLabel(m.chainId),
  market: plainName(m.pt.symbol),
  apy: m.apy,
  years: years(m),
  end: endOf(m),
  expiry: m.expiry,
  expired: m.expired,
  liquidityUsd: m.liquidityUsd,
  asset,
  pt: m.pt,
  tx: { kind: 'pendle', vault: m.pendleMarket },
});
export const holdRows = (asset, usd, chain) =>
  (data.pts || []).flatMap((m) => {
    const token = m.inputs.find((t) => assetOf(t.symbol) === asset);
    if (!token || m.expired || years(m) * 365 < 3 || m.liquidityUsd < Math.max(THIN, usd / SHARE)) return [];
    return chain && String(m.chainId) !== chain ? [] : [rowOf(m, token)];
  });
// PTs in a wallet, listed with the deposits. The PT itself is the balance.
export const holdMarkets = (chainId) => (data.pts || []).filter((m) => m.chainId === chainId);
export const holding = (m, bal) => ({
  r: { ...rowOf(m, m.pt), pays: m.inputs.find((t) => /^USDC$|^WETH$/.test(t.symbol)) || m.inputs[0] },
  assets: bal,
  receipt: m.pt.address,
});

const MARKET = [
  'function factory() view returns (address)',
  'function readTokens() view returns (address, address, address)',
];
const FACTORY = ['function isValidMarket(address) view returns (bool)'];
// The feed names the market. The chain has to agree that Pendle made it and that it trades this PT.
export async function verifyPendle(provider, { chainId, market, pt }) {
  const c = new ethers.Contract(market, MARKET, provider);
  const [factory, tokens] = await Promise.all([c.factory(), c.readTokens()]).catch(() => []);
  const known = factory && PENDLE_FACTORIES[chainId]?.includes(factory.toLowerCase());
  if (
    !known ||
    !same(tokens[1], pt) ||
    !(await new ethers.Contract(factory, FACTORY, provider).isValidMarket(market))
  )
    throw Error('This Pendle market could not be verified. No transaction sent.');
}
const quote = (r, from, to, amount, me) =>
  pendleQuote(
    { chainId: r.chainId, pendleMarket: r.tx.vault, expired: r.expired, collateral: r.pt },
    from,
    to,
    amount,
    me,
    SLIP,
  );
// How many PT an amount buys right now, for the figure on screen.
export async function previewHold(r, amount, me) {
  const q = await quote(r, r.asset.address, r.pt.address, ethers.parseUnits(String(amount), r.asset.decimals), me);
  return +ethers.formatUnits(q.out, r.pt.decimals);
}
export async function sellPreview(r, amount, me) {
  const q = await quote(r, r.pt.address, r.pays.address, amount, me);
  return +ethers.formatUnits(q.out, r.pays.decimals);
}

export async function buyHold(r, text) {
  await switchChain(r.chainId);
  const s = await signer(),
    me = await s.getAddress(),
    amount = ethers.parseUnits(text, r.asset.decimals),
    token = new ethers.Contract(r.asset.address, ERC20, s),
    have = await token.balanceOf(me),
    wrap = have < amount && wrapsEth(r.chainId, r.asset) ? amount - have : 0n;
  if (have < amount && (!wrap || (await s.provider.getBalance(me)) <= wrap))
    throw Error(`You do not have ${text} ${assetOf(r.asset.symbol)} on ${r.chain}.`);
  await verifyPendle(s.provider, { chainId: r.chainId, market: r.tx.vault, pt: r.pt.address });
  log(`Pricing ${r.market} on Pendle…`);
  const q = await quote(r, r.asset.address, r.pt.address, amount, me);
  await openBatch(r.chainId, s);
  if (wrap) await send(`Wrap ${ethers.formatEther(wrap)} ETH`, token, 'deposit', [], wrap);
  await approve(token, q.router, amount, r.asset.symbol);
  await sendTx(`Buy ${r.market}`, s, { to: q.router, data: q.data, value: q.value });
  await flushBatch('Buy ' + r.market);
}
// Sells before the date, redeems after it.
export async function sellHold(r, amount) {
  await switchChain(r.chainId);
  const s = await signer(),
    me = await s.getAddress();
  await verifyPendle(s.provider, { chainId: r.chainId, market: r.tx.vault, pt: r.pt.address });
  const what = (r.expired ? 'Redeem ' : 'Sell ') + r.market;
  log(`Pricing ${r.market} on Pendle…`);
  const q = await quote(r, r.pt.address, r.pays.address, amount, me);
  await openBatch(r.chainId, s);
  await approve(new ethers.Contract(r.pt.address, ERC20, s), q.router, amount, r.market);
  await sendTx(what, s, { to: q.router, data: q.data, value: q.value });
  await unwrap(s, { chainId: r.chainId, collateral: r.pays }, q.min);
  await flushBatch(what);
  return +ethers.formatUnits(q.out, r.pays.decimals);
}
export const holdValue = (d) => (Number(d.assets) / 10 ** d.r.asset.decimals) * priceOf(d.r.asset);
