import { ethers } from 'ethers';
import { apiJson } from './runtime.js';
import { FORK, chainLabel } from './app.js';

// Rates are estimates for eligible positions. Keep base APY, sorting and transaction math independent.
export function hasMerkl(r) {
  return !FORK && r.merkl?.endsAt * 1000 > Date.now();
}
async function merklRewards(owner) {
  if (!/^0x[0-9a-f]{40}$/i.test(owner)) throw Error('Invalid wallet');
  const chains = await apiJson('https://api.merkl.xyz/v4/users/' + owner.toLowerCase() + '/rewards/summary', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
  const rows = [];
  for (const { chain, rewards } of chains) {
    if (!Number.isSafeInteger(chain.id) || chain.id <= 0 || !Array.isArray(rewards))
      throw Error('Invalid rewards chain');
    for (const { token, amount, claimed, pending } of rewards) {
      if (token.isTest) continue;
      if (
        ![amount, claimed, pending].every((v) => typeof v === 'string' && /^\d{1,78}$/.test(v)) ||
        !Number.isInteger(token.decimals) ||
        token.decimals < 0 ||
        token.decimals > 36 ||
        typeof token.symbol !== 'string' ||
        !/^0x[0-9a-f]{40}$/i.test(token.address)
      )
        throw Error('Invalid reward');
      const units = (raw) => Number(ethers.formatUnits(raw, token.decimals));
      const available = BigInt(amount) - BigInt(claimed);
      if (available < 0n) throw Error('Inconsistent claim data');
      if (!BigInt(amount) && !BigInt(pending)) continue;
      rows.push({
        chainId: chain.id,
        network: chain.name || chainLabel(chain.id),
        symbol: token.symbol,
        address: token.address,
        price: Number.isFinite(token.price) && token.price > 0 ? token.price : null,
        claimable: units(available),
        pending: units(BigInt(pending)),
        earned: units(BigInt(amount) + BigInt(pending)),
      });
    }
  }
  return rows.sort((a, b) => b.claimable * b.price - a.claimable * a.price);
}

export { merklRewards };
