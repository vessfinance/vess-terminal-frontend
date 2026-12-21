import { ethers } from 'ethers';
import { $ } from './shared.js';
import { apiJson } from './runtime.js';
import { fmtAmt } from './swap.js';
import { FORK, esc, pct, chainLabel } from './app.js';
import { portfolioMoney } from './home.js';

// Rates are estimates for eligible positions. Keep base APY, sorting and transaction math independent.
export function hasMerkl(r) {
  return !FORK && r.merkl?.endsAt * 1000 > Date.now();
}
function merklRate(r) {
  if (!hasMerkl(r)) return '';
  const reward = r.merkl;
  const lend = r.side === 'lend',
    net = r.apy + (lend ? reward.apr : -reward.apr);
  const payout = reward.tokens?.length ? ` <span>in ${esc(reward.tokens.join(' + '))}</span>` : '';
  return `<details class="merkl-rate"><summary><b>Merkl ${pct(reward.apr)} APR${payout}</b>
    <span>Est. ${lend ? 'yield' : 'cost'} ${pct(net)}</span></summary>
    <p>${esc(reward.description).replace(/[. ]*$/, '.')} Eligibility rules apply. Estimate assumes the full amount qualifies at current rates. Campaign ends ${new Date(reward.endsAt * 1000).toLocaleDateString()}.</p></details>`;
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

function renderMerkl(owner, rewards, filter) {
  const panel = $('hRewards');
  const rows = rewards?.filter((r) => !filter || String(r.chainId) === filter);
  const claim = rows?.some((r) => r.claimable > 0);
  const href = 'https://app.merkl.xyz/users/' + encodeURIComponent(owner);
  const header = `<div class="panel-h"><h2>Merkl rewards</h2>
    <a class="btn btn-sm" target="_blank" rel="noopener noreferrer" href="${href}">${claim ? 'Claim on Merkl' : 'View on Merkl'} ↗</a></div>`;
  if (!rows?.length) {
    const message =
      rewards === undefined
        ? '<span class="pf-shimmer" aria-label="Loading rewards"></span>'
        : rewards === null
          ? 'Rewards unavailable. Refresh to retry.'
          : 'No Merkl rewards for this selection yet.';
    panel.innerHTML = header + '<div class="merkl-note muted">' + message + '</div>';
    return;
  }
  const amount = (n) => (n ? fmtAmt(n) : '—');
  const usd = (field) => {
    if (rows.some((r) => r[field] && !r.price)) return '—';
    const value = rows.reduce((sum, r) => sum + r[field] * r.price, 0);
    return value > 0 && value < 0.01 ? '&lt;$0.01' : portfolioMoney(value);
  };
  panel.innerHTML =
    header +
    `<div class="table-wrap"><table>
    <thead><tr><th>Token / Network</th><th class="r">Claimable</th><th class="r">Pending</th><th class="r">Earned</th></tr></thead>
    <tbody><tr><td>Est. USD</td>${['claimable', 'pending', 'earned'].map((k) => '<td class="r num"><b>' + usd(k) + '</b></td>').join('')}</tr>
    ${rows
      .map(
        (
          r,
        ) => `<tr><td class="proto"><b title="${esc(r.address)}">${esc(r.symbol)}</b><span>${esc(r.network)}</span></td>
      <td class="r num">${amount(r.claimable)}</td><td class="r num">${amount(r.pending)}</td><td class="r num">${amount(r.earned)}</td></tr>`,
      )
      .join('')}</tbody>
    </table></div><p class="merkl-note muted">Wallet-wide rewards by distribution network. Earned includes claimed and pending rewards. Only claimable rewards are ready to collect.${rows.some((r) => !r.price) ? ' Some prices are unavailable.' : ''}</p>`;
}

export { merklRate, merklRewards, renderMerkl };
