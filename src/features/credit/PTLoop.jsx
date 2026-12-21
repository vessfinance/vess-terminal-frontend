export default function PTLoop({ view }) {
  return (
    <>
      <section className="hero" hidden={view !== 'pt'}>
        <div>
          <h1>
            Leverage <span className="fire">fixed yield</span> with Pendle PT.
          </h1>
          <p>
            Buy a Pendle PT, borrow against it on Morpho, buy more. Your yield is locked until maturity; you only
            pay the variable borrow rate. In and out in one confirmation, or hold to maturity and redeem 1:1.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Best net APY at 3×</dt>
            <dd className="num fire" id="ptStatNet">
              —
            </dd>
          </div>
          <div>
            <dt>Highest fixed APY</dt>
            <dd className="num" id="ptStatFix">
              —
            </dd>
          </div>
          <div>
            <dt>Live PT markets</dt>
            <dd className="num" id="ptStatMkts">
              —
            </dd>
          </div>
        </dl>
      </section>
      <div className="lev-grid tw:grid tw:items-start tw:gap-5" hidden={view !== 'pt'} id="ptGrid">
        <section className="panel" id="ptOv"></section>
        <aside className="panel ticket">
          <div className="panel-h">
            <h2 id="ptTitle">Open PT loop</h2>
            <div className="seg" id="ptTabs" role="tablist" hidden>
              <button type="button" data-t="adjust" className="on">
                Adjust
              </button>
              <button type="button" data-t="close">
                Close
              </button>
              <button type="button" data-t="roll">
                Roll
              </button>
            </div>
          </div>
          <div className="ticket-body">
            <div className="field">
              <label>
                Market{' '}
                <button className="link" type="button" id="ptChange">
                  Change
                </button>
              </label>
              <button type="button" className="lev-mkt" id="ptMkt"></button>
            </div>
            <div className="field" id="ptDepF">
              <label htmlFor="ptDep">You deposit</label>
              <div className="box">
                <input id="ptDep" type="number" min="0" step="any" defaultValue="1000" inputMode="decimal" />
                <span className="unit" id="ptDepUnit">
                  USDC
                </span>
              </div>
              <div className="note" id="ptDepHint"></div>
            </div>
            <div className="field" id="ptLF">
              <label htmlFor="ptL">
                <span>Leverage</span>
                <span className="lev-L num" id="ptLx">
                  3.00×
                </span>
              </label>
              <input
                type="range"
                className="lev-range"
                id="ptL"
                min="1"
                max="5"
                step="0.05"
                defaultValue="3"
                aria-label="Leverage"
              />
              <div className="chips" id="ptChips"></div>
            </div>
            <div className="field" id="ptRollF" hidden>
              <label htmlFor="ptRollTo">Roll into</label>
              <button type="button" className="sel" id="ptRollTo" style={{ width: '100%' }} />
            </div>
            <label className="sw" id="ptKeepF" hidden>
              <input type="checkbox" id="ptKeep" />
              <i></i>Keep the rest as PT until maturity (no sell, redeem later for free)
            </label>
            <div className="route" id="ptRoute"></div>
            <dl className="facts" id="ptSum"></dl>
            <div className="kv" style={{ marginTop: '12px' }}>
              <span>Slippage</span>
              <span className="chips" id="ptSlip" style={{ margin: '0' }}>
                <button type="button" data-s="0.002">
                  0.2%
                </button>
                <button type="button" data-s="0.005">
                  0.5%
                </button>
                <button type="button" data-s="0.01">
                  1%
                </button>
              </span>
            </div>
            <button className="cta" id="ptGo" type="button">
              Open
            </button>
            <button type="button" className="link fund-link" id="ptFund">
              Fund from another network
            </button>
            <p className="fine" id="ptFine"></p>
          </div>
        </aside>
      </div>
      <section className="panel" hidden={view !== 'pt'} id="ptWalletP">
        <div className="panel-h">
          <h2>PT in your wallet</h2>
          <span className="muted">Hold to maturity, then redeem 1:1 with no price impact</span>
        </div>
        <div id="ptWallet"></div>
      </section>
      <section className="panel" hidden={view !== 'pt'} id="ptMarketsP">
        <div className="panel-h">
          <h2>
            PT loop markets <span className="muted" id="ptCount"></span>
          </h2>
          <span className="muted hide-sm">
            Net APY = fixed APY × leverage − borrow APY × (leverage − 1), until maturity.
          </span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>PT market</th>
                <th className="hide-sm">Matures</th>
                <th className="r">Fixed APY</th>
                <th className="r hide-sm">Borrow</th>
                <th className="r hide-sm hide-md" title="Morpho's liquidation LTV for this pair">
                  LLTV
                </th>
                <th className="r hide-sm" title="Highest leverage Vess lets you take (90% of the limit)">
                  Max
                </th>
                <th className="r" id="ptNetTh">
                  Net APY
                </th>
                <th className="r hide-sm hide-md">Borrowable</th>
                <th></th>
              </tr>
            </thead>
            <tbody id="ptRows"></tbody>
          </table>
        </div>
      </section>
    </>
  );
}
