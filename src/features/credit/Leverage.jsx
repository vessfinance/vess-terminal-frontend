export default function Leverage({ view }) {
  return (
    <>
      <section className="hero" hidden={view !== 'lev'}>
        <div>
          <h1>
            Multiply your ETH. <span className="fire">One confirmation.</span>
          </h1>
          <p>
            Pick a market and how much exposure you want. Vess loops borrow → swap → supply for you in a single
            batch, and unwinds the same way whenever you want out.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Best net APY at 2×</dt>
            <dd className="num fire" id="levStatNet">
              —
            </dd>
          </div>
          <div>
            <dt>Markets</dt>
            <dd className="num" id="levStatMkts">
              —
            </dd>
          </div>
          <div>
            <dt>Up to</dt>
            <dd className="num" id="levStatMax">
              —
            </dd>
          </div>
        </dl>
      </section>

      <div className="lev-grid tw:grid tw:items-start tw:gap-5" hidden={view !== 'lev'} id="levGrid">
        <section className="panel" id="levOv"></section>
        <aside className="panel ticket" id="levTicket">
          <div className="panel-h">
            <h2 id="levTitle">Open position</h2>
            <div className="seg" id="levTabs" role="tablist" hidden>
              <button type="button" data-t="adjust" className="on">
                Adjust
              </button>
              <button type="button" data-t="close">
                Close
              </button>
            </div>
          </div>
          <div className="ticket-body">
            <div className="field">
              <label>
                Market{' '}
                <button className="link" type="button" id="levChange">
                  Change
                </button>
              </label>
              <button type="button" className="lev-mkt" id="levMkt"></button>
            </div>
            <div className="field" id="levDepF">
              <label htmlFor="levDep">You deposit</label>
              <div className="box">
                <input id="levDep" type="number" min="0" step="any" defaultValue="1" inputMode="decimal" />
                <span className="unit">ETH</span>
              </div>
              <div id="levDepHint" className="note"></div>
            </div>
            <div className="field" id="levLF">
              <label htmlFor="levL">
                <span>Leverage</span>
                <span className="lev-L num" id="levLx">
                  2.00×
                </span>
              </label>
              <input
                type="range"
                className="lev-range"
                id="levL"
                min="1"
                max="3"
                step="0.05"
                defaultValue="2"
                aria-label="Leverage"
              />
              <div className="chips" id="levChips"></div>
            </div>
            <div className="route" id="levRoute"></div>
            <dl className="facts" id="levSum"></dl>
            <button className="cta" id="levGo" type="button">
              Open
            </button>
            <button type="button" className="link fund-link" id="levFund">
              Fund from another network
            </button>
            <p className="fine" id="levFine"></p>
          </div>
        </aside>
      </div>

      <section className="panel" hidden={view !== 'lev'} id="levMarketsP">
        <div className="panel-h">
          <h2>
            Leverage markets <span className="muted" id="levCount"></span>
          </h2>
          <span className="muted hide-sm">
            Net APY is on your deposit: ETH yield × leverage − borrow cost × (leverage − 1).
          </span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Protocol</th>
                <th className="hide-sm">Network</th>
                <th className="r hide-sm hide-md" title="What ETH supplied as collateral earns.">
                  ETH earns
                </th>
                <th className="r" title="Variable borrow rate.">
                  Borrow rate
                </th>
                <th
                  className="r hide-sm hide-md"
                  title="Highest leverage Vess lets you take here (90% of the borrow limit)."
                >
                  Max
                </th>
                <th className="r" id="levNetTh">
                  Net APY
                </th>
                <th className="r hide-sm hide-md" id="levDropTh">
                  ETH can fall
                </th>
                <th></th>
              </tr>
            </thead>
            <tbody id="levRows"></tbody>
          </table>
        </div>
      </section>
    </>
  );
}
