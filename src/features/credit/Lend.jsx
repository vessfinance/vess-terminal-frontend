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
            Vess compares Aave, Morpho vaults, Spark and Fluid on every network, every minute. Compare base APY and
            Merkl rewards for USDC and USDT. Incentives depend on eligibility.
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
              <label htmlFor="lendDD">Network</label>
              <button type="button" className="sel network-select" id="lendDD">
                All networks
              </button>
            </div>
            <section id="lendBest" tabIndex={-1} aria-live="polite">
              <p className="empty">Checking every market for the best rate…</p>
            </section>
          </div>
        </aside>
        <section className="panel">
          <div className="panel-h">
            <h2>
              Lending markets <span className="muted" id="lendCount"></span>
            </h2>
            <button type="button" id="lendMerkl" aria-pressed="false" hidden>
              Merkl rewards
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Protocol</th>
                  <th className="hide-sm">Network</th>
                  <th className="r" title="Variable yearly yield, after fees. Moves with demand.">
                    Base APY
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
