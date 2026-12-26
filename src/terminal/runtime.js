import { ethers } from 'ethers';
import { chainLabel } from './app.js';
import { $ } from './shared.js';

// Keyless endpoints per chain, all CORS-enabled (checked 2026-12), fastest first, then fallbacks. PublicNode answers a
// burst about ten times faster than the networks' own endpoints but refuses older logs, so on Arbitrum, Optimism and Base
// the network's own endpoint must stay in the list: withdrawals look their transfer up there.
// Batch limits differ: drpc's free tier takes 3 calls per batch, X Layer ~10, Base 25 calls/s, so batches stay small.
const RPCS = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
  10: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'],
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org'],
  137: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'],
  143: ['https://rpc.monad.xyz', 'https://monad.drpc.org'],
  196: ['https://rpc.xlayer.tech', 'https://xlayer.drpc.org'],
  999: ['https://rpc.hyperliquid.xyz/evm', 'https://hyperliquid.drpc.org'],
  5000: ['https://rpc.mantle.xyz', 'https://mantle-rpc.publicnode.com'],
  5042: ['https://arc.drpc.org'],
  8453: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
  9745: ['https://rpc.plasma.to', 'https://9745.rpc.thirdweb.com'],
  42161: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'],
  42220: ['https://forno.celo.org', 'https://celo.drpc.org'],
  43114: ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche.drpc.org'],
  57073: ['https://rpc-gel.inkonchain.com', 'https://ink.drpc.org'],
  59144: ['https://rpc.linea.build', 'https://linea.drpc.org'],
};
// Additional public endpoints for swap and bridge balance checks only.
const transferRpc = {
  4663: ['https://rpc.mainnet.chain.robinhood.com/'],
  100: ['https://rpc.gnosischain.com'],
  1088: ['https://metis-public.nodies.app'],
  122: ['https://rpc.fuse.io'],
  130: ['https://mainnet.unichain.org'],
  1329: ['https://evm-rpc.sei-apis.com'],
  13371: ['https://rpc.immutable.com/'],
  146: ['https://rpc.soniclabs.com'],
  1480: ['https://rpc.vana.org'],
  16661: ['https://evmrpc.0g.ai/'],
  1672: ['https://rpc.pharos.xyz'],
  1776: ['https://sentry.evm-rpc.injective.network'],
  1868: ['https://rpc.soneium.org/'],
  2020: ['https://api.roninchain.com/rpc'],
  25: ['https://evm.cronos.org'],
  252: ['https://rpc.frax.com'],
  2741: ['https://api.mainnet.abs.xyz'],
  2818: ['https://rpc.morph.network'],
  30: ['https://public-node.rsk.co'],
  324: ['https://mainnet.era.zksync.io'],
  33139: ['https://rpc.apechain.com'],
  34443: ['https://1rpc.io/mode'],
  40: ['https://rpc.telos.net'],
  4217: ['https://rpc.tempo.xyz'],
  42170: ['https://arbitrum-nova-rpc.publicnode.com'],
  42793: ['https://node.mainnet.etherlink.com'],
  43111: ['https://rpc.hemi.network/rpc'],
  4326: ['https://mainnet.megaeth.com/rpc'],
  480: ['https://worldchain-mainnet.g.alchemy.com/public'],
  50: ['https://rpc.ankr.com/xdc'],
  5031: ['https://api.infra.mainnet.somnia.network/'],
  534352: ['https://rpc.scroll.io'],
  747: ['https://mainnet.evm.nodes.onflow.org'],
  747474: ['https://rpc.katana.network'],
  80094: ['https://rpc.berachain.com'],
  8217: ['https://public-en.node.kaia.io'],
  88: ['https://rpc.viction.xyz'],
  988: ['https://rpc.stable.xyz'],
  98866: ['https://rpc.plume.org'],
  99901: ['https://rpc.elysium.kinetiq.xyz'],
};
const batchFor = (url) => (url.includes('drpc.org') || url.includes('plasma.to') ? 3 : 10);

// Shared request deadlines, wallet messages and local performance measurements.
const timing = { api: 15000, status: 120000, book: 1000, account: 4000, ladder: 10000, positions: 30000 };
// Coordinate browser-direct requests to each venue. A busy price feed should
// never restart its own retry loop or block an unrelated provider.
const venuePause = new Map();
async function venueFetch(url, options) {
  const host = new URL(url).hostname;
  const wait = (venuePause.get(host) || 0) - Date.now();
  if (wait > 0) throw Error(host + ' is busy. Try again in ' + Math.ceil(wait / 1000) + 's.');
  const response = await fetch(url, options);
  if (response.status === 429) {
    const header = response.headers.get('retry-after');
    const delay = Number(header) > 0 ? Number(header) * 1000 : Date.parse(header || '') - Date.now();
    const until = Date.now() + (delay > 0 ? delay : 15000);
    venuePause.set(host, Math.max(venuePause.get(host) || 0, until));
  }
  return response;
}
function userError(error) {
  const message = error?.shortMessage || error?.reason || error?.message || String(error);
  return [4001, 'ACTION_REJECTED'].includes(error?.code) || /user (rejected|denied)/i.test(message)
    ? 'Request cancelled in your wallet.'
    : error?.code === -32002
      ? 'A request is already open in your wallet.'
      : message;
}
function measure(name, start) {
  if (!globalThis.performance?.measure) return;
  performance.clearMeasures(name);
  performance.measure(name, { start, end: performance.now() });
}
async function deadline(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function apiJson(url, options = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timing.api), ...options });
  const json = await res.json();
  if (!res.ok) throw Error(json.error?.message || json.message || 'Service unavailable (' + res.status + ')');
  return json;
}
async function mapBounded(list, limit, fn) {
  const results = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (i < list.length) {
        const j = i++;
        results[j] = await fn(list[j]);
      }
    }),
  );
  return results;
}
const rpcProvider = (url, id) =>
  new ethers.JsonRpcProvider(url, id, { staticNetwork: true, batchMaxCount: batchFor(url) });
const verifiedRpc = new Set();
async function withRpc(id, run) {
  for (const url of RPCS[id] || transferRpc[id] || []) {
    const p = rpcProvider(url, id);
    try {
      if (!verifiedRpc.has(url)) {
        if (Number(await p.send('eth_chainId', [])) !== Number(id)) continue;
        verifiedRpc.add(url);
      }
      return await run(p);
    } catch (e) {
      console.warn('RPC unavailable', id, userError(e));
    } finally {
      p.destroy();
    }
  }
  throw Error('Unable to read ' + chainLabel(id) + '. Check again later.');
}
function reviewAction(title, message, action) {
  const dialog = $('reviewDialog');
  $('reviewTitle').textContent = title;
  $('reviewMessage').textContent = message;
  $('reviewAccept').textContent = action;
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'accept'), { once: true });
    dialog.showModal();
  });
}

export {
  apiJson,
  measure,
  userError,
  deadline,
  timing,
  reviewAction,
  venueFetch,
  withRpc,
  RPCS,
  rpcProvider,
  mapBounded,
};
