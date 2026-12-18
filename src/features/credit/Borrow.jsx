import { terminalState } from '../../terminal/state.js';
import MarketRows from './MarketRows.jsx';

export default function Borrow({ view, refreshQuote }) {
  // Remember edits even while the trading modules and initial rates are loading.
  function onCollateralInput() {
    terminalState.colAuto = false;
    refreshQuote?.();
  }
  return (
    <>
      <section className="hero" hidden={view !== 'borrow'}>
        <div>
          <h1>
            Borrow stablecoins against your ETH at the <span className="fire">lowest rate</span> in DeFi.
          </h1>
          <p>
            Vess checks Aave, Morpho, Spark and Fluid on every network, every minute, and lets you borrow from the
            cheapest one in a few clicks. Repay any time to get your ETH back.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Lowest rate now</dt>
            <dd className="num fire" id="statRate">
              —
            </dd>
          </div>
          <div>
            <dt>Markets checked</dt>
            <dd className="num" id="statMarkets">
              —
            </dd>
          </div>
          <div>
            <dt>Networks</dt>
            <dd className="num" id="statNets">
              —
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid tw:grid tw:items-start tw:gap-5" hidden={view !== 'borrow'}>
        <aside className="panel ticket" id="borrow">
          <div className="panel-h">
            <h2>Borrow</h2>
            <span className="muted">against ETH</span>
          </div>
          <div className="ticket-body">
            <div className="field">
              <label htmlFor="amount">You borrow</label>
              <div className="box">
                <input id="amount" type="number" min="0" step="any" defaultValue="500" inputMode="decimal" />
                <div className="seg" role="radiogroup" aria-label="Stablecoin">
                  <button type="button" role="radio" data-v="USDC" className="on" aria-checked="true">
                    USDC
                  </button>
                  <button type="button" role="radio" data-v="USDT" aria-checked="false">
                    USDT
                  </button>
                </div>
                <select id="asset" hidden>
                  <option value="USDC">USDC</option>
                  <option value="USDT">USDT</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>Network</label>
              <select id="chain" hidden>
                <option value="">All networks</option>
              </select>
              <div className="dd" id="chainDD">
                <button type="button" className="dd-btn" aria-haspopup="listbox" aria-expanded="false">
                  <b id="chainLabel">All networks</b>
                  <span className="num" id="chainMeta"></span>
                  <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
                    <path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </button>
                <div className="dd-list" role="listbox" id="chainList" hidden></div>
              </div>
            </div>
            <div className="field">
              <label htmlFor="collateral">
                <span>You lock as collateral</span>
                <span className="tag" id="colTag">
                  AUTO
                </span>
              </label>
              <div className="box">
                <input
                  id="collateral"
                  onInput={onCollateralInput}
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                />
                <span className="unit">ETH</span>
              </div>
              <div id="colHint"></div>
            </div>
            <section id="best" aria-live="polite">
              <p className="empty">Checking every market for the cheapest rate…</p>
            </section>
          </div>
        </aside>

        <section className="panel" id="markets">
          <div className="panel-h">
            <h2>
              All markets <span className="muted" id="ratesCount"></span>
            </h2>
            <span className="muted hide-sm">Cheapest first. Markets that can't lend your amount are hidden.</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Protocol</th>
                  <th className="hide-sm">Network</th>
                  <th className="r" title="Variable yearly interest rate. Moves with demand.">
                    Borrow rate
                  </th>
                  <th className="r hide-sm hide-md" title="What your loan costs over a year at today's rate.">
                    Cost / year
                  </th>
                  <th className="r hide-sm" title="Most you can borrow per $1 of ETH.">
                    Max LTV
                  </th>
                  <th className="r hide-sm hide-md" title="How much the market can still lend.">
                    Available
                  </th>
                  <th
                    className="hide-sm"
                    title="How much of this market's borrowing limit your loan would use with your collateral. Above 80% is risky."
                  >
                    Limit used
                  </th>
                  <th></th>
                </tr>
              </thead>
              <MarketRows mode="borrow" />
            </table>
          </div>
          <p id="status">Loading…</p>
        </section>
      </div>
    </>
  );
}
