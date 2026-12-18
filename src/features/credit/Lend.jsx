import MarketRows from './MarketRows.jsx';

export default function Lend({ view }) {
  return (
    <>
      <section className="hero" hidden={view !== 'lend'}>
        <div>
          <h1>
            Earn on your stablecoins at the <span className="fire">highest rate</span> in DeFi.
          </h1>
          <p>
            Vess compares Aave, Morpho vaults, Spark and Fluid on every network, every minute. Deposit USDC or USDT
            in one confirmation and withdraw whenever you want.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Best rate now</dt>
            <dd className="num fire" id="lendStatRate">
              —
            </dd>
          </div>
          <div>
            <dt>Markets checked</dt>
            <dd className="num" id="lendStatMkts">
              —
            </dd>
          </div>
          <div>
            <dt>Networks</dt>
            <dd className="num" id="lendStatNets">
              —
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid tw:grid tw:items-start tw:gap-5" hidden={view !== 'lend'} id="lendGrid">
        <aside className="panel ticket">
          <div className="panel-h">
            <h2>Deposit</h2>
            <span className="muted">earn yield</span>
          </div>
          <div className="ticket-body">
            <div className="field">
              <label htmlFor="lendAmt">You deposit</label>
              <div className="box">
                <input id="lendAmt" type="number" min="0" step="any" defaultValue="1000" inputMode="decimal" />
                <div className="seg" id="lendSeg" role="radiogroup" aria-label="Stablecoin">
                  <button type="button" role="radio" data-v="USDC" className="on" aria-checked="true">
                    USDC
                  </button>
                  <button type="button" role="radio" data-v="USDT" aria-checked="false">
                    USDT
                  </button>
                </div>
              </div>
            </div>
            <div className="field">
              <label>Network</label>
              <div className="dd" id="lendDD">
                <button type="button" className="dd-btn" aria-haspopup="listbox" aria-expanded="false">
                  <b id="lendChainLabel">All networks</b>
                  <span className="num" id="lendChainMeta"></span>
                  <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
                    <path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </button>
                <div className="dd-list" role="listbox" id="lendChainList" hidden></div>
              </div>
            </div>
            <section id="lendBest" aria-live="polite">
              <p className="empty">Checking every market for the best rate…</p>
            </section>
          </div>
        </aside>
        <section className="panel">
          <div className="panel-h">
            <h2>
              All lending markets <span className="muted" id="lendCount"></span>
            </h2>
            <span className="muted hide-sm">
              Highest rate first. Markets that can't take your amount are hidden.
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Protocol</th>
                  <th className="hide-sm">Network</th>
                  <th className="r" title="Variable yearly yield, after fees. Moves with demand.">
                    APY
                  </th>
                  <th className="r hide-sm hide-md" title="What your deposit earns over a year at today's rate.">
                    Earn / year
                  </th>
                  <th className="r hide-sm" title="Total deposited in this market.">
                    Deposits
                  </th>
                  <th
                    className="r hide-sm hide-md"
                    title="How much could be withdrawn right now (the rest is lent out)."
                  >
                    Withdrawable
                  </th>
                  <th></th>
                </tr>
              </thead>
              <MarketRows mode="lend" />
            </table>
          </div>
          <p id="lendStatus">Loading…</p>
        </section>
      </div>
    </>
  );
}
