import { ethers } from 'ethers';
import { read } from './routes.js';

const namada = 'https://indexer.namada.net/api/v1/';
const network = 'namada.5f5de2dd1b88cba30586420';
const entrypoint = '0xca1e072236d231130059eea6bfceb7f4e9a1f0c3';

export async function privacyPools() {
  const { chains } = await read('https://relayer-v2-prod-149184580131.us-east1.run.app/v1/details');
  const names = {
    1: 'Ethereum',
    10: 'Optimism',
    56: 'BNB Chain',
    8453: 'Base',
    42161: 'Arbitrum',
    4114: 'Citrea',
    4663: 'Robinhood',
  };
  const rows = chains
    .filter((c) => names[c.id] && c.type === 'evm' && c.contracts?.entrypoint?.toLowerCase() === entrypoint)
    .map((c) => [
      names[c.id],
      c.assets
        .filter((a) => /^[A-Za-z0-9.₮]{1,15}$/.test(a.ticker) && ethers.isAddress(a.address))
        .map((a) => a.ticker)
        .join(', '),
    ]);
  if (!rows.length || rows.some((r) => !r[1])) throw Error();
  return rows;
}

export async function namadaRoutes() {
  const [chain, tokens, fees] = await Promise.all(
    ['chain/parameters', 'chain/token', 'gas-price'].map((path) => read(namada + path)),
  );
  if (chain.chainId !== network) throw Error();
  const assets = { uatom: 'ATOM', uusdc: 'USDC', uosmo: 'OSMO', utia: 'TIA', ustars: 'STARS', untrn: 'NTRN' };
  const rows = [];
  for (const token of tokens) {
    const match = /^transfer\/(channel-\d+)\/(u\w+)$/.exec(token.trace);
    if (!match || !assets[match[2]]) continue;
    const fee = fees.find((f) => f.token.address === token.address);
    rows.push([assets[match[2]], match[1] + (fee ? ' · gas token' : '')]);
  }
  if (!rows.length) throw Error();
  return rows;
}

export async function penumbra() {
  const ibc = 'https://rest.cosmos.directory/osmosis/ibc/core/';
  const [state, client, route] = await Promise.all(
    [
      'client/v1/client_states/07-tendermint-3242',
      'client/v1/client_status/07-tendermint-3242',
      'channel/v1/channels/channel-79703/ports/transfer',
    ].map((path) => read(ibc + path)),
  );
  const ch = route.channel;
  if (
    state.client_state?.chain_id !== 'penumbra-1' ||
    ch?.counterparty?.channel_id !== 'channel-4' ||
    ch.connection_hops?.[0] !== 'connection-2730' ||
    !['Active', 'Expired', 'Frozen'].includes(client.status)
  )
    throw Error();
  const height = Number(state.client_state.latest_height.revision_height);
  if (!Number.isSafeInteger(height) || height < 1) throw Error();
  return (
    'Osmosis channel 79703 · ' +
    client.status +
    ' client · Last verified Penumbra block ' +
    height.toLocaleString() +
    (client.status === 'Active' && ch.state === 'STATE_OPEN'
      ? '. The swap app remains unverified.'
      : '. Do not send funds over this route.')
  );
}

export async function aztec() {
  const rpc = async (method) => {
    const response = await read('https://aztec-mainnet.drpc.org', { jsonrpc: '2.0', id: 1, method, params: [] });
    if (response.error || response.id !== 1) throw Error();
    return response.result;
  };
  const [info, block] = await Promise.all([rpc('node_getNodeInfo'), rpc('node_getBlockNumber')]);
  if (
    info.l1ChainId !== 1 ||
    info.l1ContractAddresses?.rollupAddress?.toLowerCase() !== '0xe37a2663cc9c119ba41572c40fab0bbb23a5402f' ||
    !Number.isSafeInteger(block) ||
    block < 1 ||
    !/^\d+\.\d+\.\d+$/.test(info.nodeVersion)
  )
    throw Error();
  return 'Ethereum L1 · Aztec block ' + block.toLocaleString() + ' · Node ' + info.nodeVersion;
}

export async function renegade() {
  const provider = new ethers.JsonRpcProvider('https://arb1.arbitrum.io/rpc', 42161);
  try {
    const pool = new ethers.Contract(
      '0xc5d1b8096bbdec83bc6049e42822c7483bba6500',
      ['function paused() view returns(bool)'],
      provider,
    );
    const [paused, { tokens }] = await Promise.all([
      pool.paused(),
      read('https://raw.githubusercontent.com/renegade-fi/token-mappings/main/arbitrum-one.json'),
    ]);
    const tickers = tokens
      .filter((t) => ethers.isAddress(t.address) && /^[A-Za-z0-9.]{1,15}$/.test(t.ticker))
      .map((t) => t.ticker);
    if (!tickers.length) throw Error();
    return (
      'Arbitrum v2 · ' +
      (paused ? 'Paused' : 'Contract unpaused') +
      ' · Token registry · ' +
      tickers.join(', ') +
      '. Matching availability is unconfirmed.'
    );
  } finally {
    provider.destroy();
  }
}
