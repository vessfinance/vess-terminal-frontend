export default function Perps({ view }) {
  return (
    <>
      <div className="perps" hidden={view !== 'perps'} id="perpsView">
        <section className="panel pp-bar">
          <div className="dd pp-pick" id="ppDD">
            <button
              type="button"
              className="dd-btn"
              id="ppPickBtn"
              aria-haspopup="dialog"
              aria-expanded="false"
              title="All markets (press /)"
            >
              <span id="ppCoinIc"></span>
              <b id="ppCoin">ETH</b>
              <span className="pp-max" id="ppLevMax"></span>
              <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
                <path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </button>
          </div>
          <div className="pp-pv">
            <div className="pp-price num" id="ppPrice">
              —
            </div>
            <div id="ppVenue"></div>
          </div>
          <dl className="pp-stats" id="ppStats"></dl>
          <div className="pp-chips">
            <button type="button" className="chip-btn" id="ppLevChip" title="Leverage">
              5×
            </button>
            <span className="chip-btn" id="ppMode">
              Cross
            </span>
          </div>
          <div className="pp-venues" id="ppVenues"></div>
          <details className="pp-criteria">
            <summary>How venues are compared</summary>
            Vess checks published minimum sizes and GMX pool capacity. For other venues the order must fit within
            1% of open interest plus daily volume, a rough liquidity estimate. Vess ranks qualifying markets by
            taker fee, then funding for your side, then liquidity. Estimates use the available fee tier, include
            gTrade spread and pool borrowing costs, and exclude gas, keeper fees and price impact. A dash means a
            cost is unknown and the venue is unranked. ↗ means external trading.
          </details>
          <div className="pp-pk panel" id="ppPick" hidden role="dialog" aria-label="All perp markets">
            <div className="pk-top">
              <input
                className="pp-search"
                id="ppSearch"
                placeholder="Search markets"
                aria-label="Search markets"
                autoComplete="off"
              />
              <button type="button" className="btn btn-sm" id="ppPkClose" aria-label="Close markets">
                Close
              </button>
            </div>
            <div className="pk-bar">
              <div className="tabs" id="ppPkTabs">
                <button type="button" data-t="all" className="on">
                  All markets
                </button>
                <button type="button" data-t="crypto">
                  Crypto
                </button>
                <button type="button" data-t="tradfi">
                  TradFi
                </button>
                <button type="button" data-t="fav">
                  ★ Favourites
                </button>
              </div>
              <div className="tabs pk-ven" id="ppPkVen"></div>
            </div>
            <div className="tabs pk-subs" id="ppPkSubs"></div>
            <div className="pk-head" id="ppPkHead"></div>
            <div className="pk-rows" id="ppPkRows" role="listbox"></div>
            <div className="pk-foot">
              <span>
                <kbd>/</kbd> open
              </span>
              <span>
                <kbd>↑↓</kbd> navigate
              </span>
              <span>
                <kbd>Enter</kbd> select
              </span>
              <span>
                <kbd>Esc</kbd> close
              </span>
              <span className="muted" id="ppPkCount"></span>
            </div>
          </div>
        </section>
        <div className="pp-grid">
          <section className="panel pp-chart">
            <div className="pp-ch-h">
              <div className="tabs" id="ppTf">
                <button type="button" data-tf="1m">
                  1m
                </button>
                <button type="button" data-tf="5m">
                  5m
                </button>
                <button type="button" data-tf="15m">
                  15m
                </button>
                <button type="button" data-tf="1h" className="on">
                  1h
                </button>
                <button type="button" data-tf="4h">
                  4h
                </button>
                <button type="button" data-tf="1d">
                  1D
                </button>
              </div>
              <div className="pp-ohlc num" id="ppOhlc"></div>
              <span className="muted pp-note" id="ppChartNote"></span>
            </div>
            <div className="tv" id="ppTv"></div>
          </section>
          <section className="panel pp-poolp">
            <div className="pp-bh">
              <b>Liquidity pool</b>
            </div>
            <div id="ppPool"></div>
          </section>
          <section className="panel pp-book">
            <div className="pp-bh">
              <div className="tabs" id="ppBookTabs">
                <button type="button" data-t="book" className="on">
                  Order book
                </button>
                <button type="button" data-t="trades">
                  Trades
                </button>
              </div>
            </div>
            <div className="ob-head" id="ppObHead"></div>
            <div className="ob" id="ppBook"></div>
          </section>
          <aside className="panel pp-ticket">
            <div className="ticket-ext" id="ppExt"></div>
            <div className="ticket-body">
              <div className="tabs pp-type" id="ppType">
                <button type="button" data-v="market" className="on">
                  Market
                </button>
                <button type="button" data-v="limit">
                  Limit
                </button>
              </div>
              <div className="pp-side" id="ppSide" role="radiogroup" aria-label="Direction">
                <button type="button" data-v="long" className="on">
                  Buy / Long
                </button>
                <button type="button" data-v="short">
                  Sell / Short
                </button>
              </div>
              <div className="kv">
                <span id="ppAvailL">Available to trade</span>
                <span>
                  <b className="num" id="ppAvail">
                    0 USDC
                  </b>{' '}
                  <button type="button" className="link" id="ppAddFunds">
                    Add funds
                  </button>
                </span>
              </div>
              <div className="kv">
                <span>Current position</span>
                <b className="num" id="ppCurPos">
                  0
                </b>
              </div>
              <div className="field" id="ppPxF" hidden>
                <label htmlFor="ppPx">
                  <span>Limit price</span>
                  <button type="button" className="link" id="ppMid">
                    Mid
                  </button>
                </label>
                <div className="box">
                  <input id="ppPx" type="number" min="0" step="any" inputMode="decimal" />
                  <span className="unit">USD</span>
                </div>
              </div>
              <div className="field pp-size">
                <label htmlFor="ppSz">
                  <span>Size</span>
                  <span className="muted" id="ppMaxSz"></span>
                </label>
                <div className="box">
                  <input id="ppSz" type="number" min="0" step="any" defaultValue="100" inputMode="decimal" />
                  <span className="unit">USDC</span>
                </div>
                <input
                  type="range"
                  className="lev-range pp-pct"
                  id="ppPctR"
                  min="0"
                  max="100"
                  step="1"
                  defaultValue="0"
                  aria-label="Size as % of max"
                />
                <div className="chips" id="ppPct">
                  <button type="button" data-p="25">
                    25%
                  </button>
                  <button type="button" data-p="50">
                    50%
                  </button>
                  <button type="button" data-p="75">
                    75%
                  </button>
                  <button type="button" data-p="100">
                    100%
                  </button>
                </div>
              </div>
              <div className="field">
                <label htmlFor="ppLev">
                  <span id="ppLevLbl">Leverage · cross</span>
                  <span className="lev-L num" id="ppLevX">
                    5×
                  </span>
                </label>
                <input
                  type="range"
                  className="lev-range"
                  id="ppLev"
                  min="1"
                  max="25"
                  step="1"
                  defaultValue="5"
                  aria-label="Leverage"
                />
              </div>
              <label className="sw" id="ppReduceW">
                <input type="checkbox" id="ppReduce" />
                <i></i>Reduce only
              </label>
              <div className="field" id="ppSlipF" hidden>
                <label>
                  <span>Max slippage</span>
                </label>
                <div className="chips" id="ppSlip">
                  <button type="button" data-s="0.003">
                    0.3%
                  </button>
                  <button type="button" data-s="0.005">
                    0.5%
                  </button>
                  <button type="button" data-s="0.01">
                    1%
                  </button>
                  <button type="button" data-s="0.02">
                    2%
                  </button>
                </div>
              </div>
              <button className="cta" id="ppGo" type="button">
                Buy / Long
              </button>
              <dl className="kvs" id="ppSum"></dl>
              <p className="fine" id="ppFine"></p>
              <div className="pp-dep" id="ppMove" hidden>
                <span id="ppMvTxt"></span>
                <div className="row">
                  <input
                    id="ppMvAmt"
                    type="number"
                    min="0"
                    step="any"
                    placeholder="USDC"
                    inputMode="decimal"
                    aria-label="USDC to move"
                  />
                  <button className="btn btn-sm" type="button" id="ppMvTo">
                    Move
                  </button>
                  <button className="btn btn-sm" type="button" id="ppMvBack">
                    Back to main
                  </button>
                </div>
              </div>
              <button type="button" className="link fund-link" id="poolPayout" hidden>
                Move available USDC to another network
              </button>
              <div className="pp-dep" id="ppDep" hidden>
                <b style={{ color: 'var(--fg)' }}>Fund your Hyperliquid account</b>
                <br />
                Sends native USDC from Arbitrum to Hyperliquid's bridge. Arrives in about a minute; minimum 5 USDC
                (smaller deposits are lost by the bridge).
                <div className="row">
                  <input
                    id="ppDepAmt"
                    type="number"
                    min="5"
                    step="any"
                    placeholder="USDC"
                    inputMode="decimal"
                    aria-label="USDC to deposit"
                  />
                  <button className="btn btn-sm" type="button" id="ppDepGo">
                    Deposit
                  </button>
                </div>
                <button type="button" className="link fund-link" id="ppCross">
                  Deposit from another network
                </button>
                <button type="button" className="btn btn-sm" id="hlWithdraw">
                  Withdraw USDC
                </button>
              </div>
            </div>
          </aside>
          <section className="panel pp-pos">
            <div className="panel-h">
              <div className="tabs" id="ppTabs">
                <button type="button" data-t="pos" className="on">
                  Positions
                </button>
                <button type="button" data-t="ord">
                  Open orders
                </button>
                <button type="button" data-t="hist">
                  Trade history
                </button>
              </div>
              <span className="muted" id="ppEq"></span>
            </div>
            <p id="ppSync" role="status" hidden></p>
            <div className="table-wrap">
              <table>
                <thead id="ppHead"></thead>
                <tbody id="ppRows"></tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
