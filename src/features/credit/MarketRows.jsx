import { useSyncExternalStore } from 'react';
import { lendStore, borrowStore } from '../../terminal/stores.js';
import { money, fmtUsd, pct, heat } from '../../terminal/format.js';

function LimitUsage({ risk, amount }) {
  if (!(amount > 0) || !Number.isFinite(risk.used)) return '—';
  const count = Math.ceil(Math.min(risk.used, 1) * 5 - 1e-9);
  return (
    <>
      <span className="mini" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} style={{ '--c': heat(i / 4) }} className={i < count ? 'on' : ''} />
        ))}
      </span>
      <span className={'num lv-' + risk.level}>
        {risk.level === 'over' ? 'Over' : Math.round(risk.used * 100) + '%'}
      </span>
    </>
  );
}
export default function MarketRows({ mode }) {
  const lend = mode === 'lend',
    store = lend ? lendStore : borrowStore;
  const snapshot = useSyncExternalStore(store.subscribe, store.get);
  const { list = [], amount, risks, busy, execute, selected, select, merklRate } = snapshot || {};
  return (
    <tbody id={lend ? 'lendRows' : 'rows'}>
      {snapshot && !list.length && (
        <tr>
          <td colSpan={lend ? 7 : 8} className="empty">
            {snapshot.empty || (
              <>No market {lend ? 'takes' : 'can lend'} this amount. Try a smaller amount or another network.</>
            )}
          </td>
        </tr>
      )}
      {list.map((market, i) => {
        const active = market === selected;
        const incentive = merklRate(market);
        const over = risks?.[i]?.level === 'over';
        return (
          <tr
            key={[market.chainId, market.market, market.asset.address, i].join('-')}
            className={active ? 'top' : ''}
            onClick={
              lend
                ? (e) => {
                    if (!e.target.closest('details')) select(market);
                  }
                : undefined
            }
          >
            <td className="proto">
              <b>
                {market.protocol}
                {!i && <span className="best-tag">BEST</span>}
              </b>
              <span>
                <span className="show-sm">{market.chain} · </span>
                <span className={lend ? '' : 'hide-sm'}>{market.market} · </span>
                {market.asset.symbol}
              </span>
            </td>
            <td className="hide-sm">{market.chain}</td>
            <td className="r num">
              <b>{pct(market.apy)}</b>
              {incentive && <div dangerouslySetInnerHTML={{ __html: incentive }} />}
            </td>
            <td className="r num hide-sm hide-md">{amount > 0 ? money(amount * market.apy) : '—'}</td>
            <td className="r num hide-sm">{lend ? fmtUsd(market.tvlUsd) : pct(market.ltv)}</td>
            <td className="r num hide-sm hide-md">{fmtUsd(market.liquidityUsd)}</td>
            {!lend && (
              <td className="hide-sm used">
                <LimitUsage risk={risks[i]} amount={amount} />
              </td>
            )}
            <td className="r market-actions">
              <button
                className="btn btn-sm"
                type="button"
                disabled={busy || over}
                title={over ? "Over this market's limit with your collateral" : undefined}
                aria-pressed={lend ? active : undefined}
                aria-label={
                  lend ? 'Select ' + market.protocol + ' ' + market.market + ' on ' + market.chain : undefined
                }
                onClick={lend ? undefined : () => execute(market)}
              >
                {lend ? (active ? 'Selected' : 'Select') : 'Borrow'}
              </button>
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}
