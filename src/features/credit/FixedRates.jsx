export default function FixedRates({ view }) {
  return (
    <>
      <section className="hero" hidden={view !== 'fixed'}>
        <div>
          <h1>
            Lock a <span className="fire">fixed rate</span>.
          </h1>
          <p>
            Lend or borrow at a rate that can't move until maturity, on Morpho Midnight (routed by Tenor). Pick a
            maturity, see your exact payout or cost, confirm once. Exit early at the market rate, or hold to
            maturity.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Best fixed lend</dt>
            <dd className="num fire" id="fxStatLend">
              —
            </dd>
          </div>
          <div>
            <dt>Cheapest fixed borrow</dt>
            <dd className="num" id="fxStatBorrow">
              —
            </dd>
          </div>
          <div>
            <dt>Maturities</dt>
            <dd className="num" id="fxStatN">
              —
            </dd>
          </div>
        </dl>
      </section>
      <div className="grid tw:grid tw:items-start tw:gap-5" hidden={view !== 'fixed'} id="fxGrid">
        <aside className="panel ticket">
          <div className="panel-h">
            <h2>Fixed rate</h2>
            <div className="seg" id="fxSide" role="radiogroup">
              <button type="button" data-v="lend" className="on">
                Lend
              </button>
              <button type="button" data-v="borrow">
                Borrow
              </button>
            </div>
          </div>
          <div className="ticket-body">
            <div className="field">
              <label>
                Market{' '}
                <button className="link" type="button" id="fxChange">
                  Change
                </button>
              </label>
              <button type="button" className="lev-mkt" id="fxMkt"></button>
            </div>
            <div className="field">
              <label>Maturity</label>
              <div className="chips fx-mats" id="fxMats"></div>
            </div>
            <div className="field">
              <label htmlFor="fxAmt" id="fxAmtLbl">
                You lend
              </label>
              <div className="box">
                <input id="fxAmt" type="number" min="0" step="any" defaultValue="1000" inputMode="decimal" />
                <span className="unit" id="fxUnit">
                  USDC
                </span>
              </div>
            </div>
            <div className="field" id="fxColF" hidden>
              <label htmlFor="fxCol">
                <span>Collateral</span>
                <button className="link" type="button" id="fxColSug">
                  Suggest
                </button>
              </label>
              <div className="box">
                <input id="fxCol" type="number" min="0" step="any" inputMode="decimal" />
                <button type="button" className="sel fx-colsel" id="fxColTok" aria-label="Collateral token" />
              </div>
              <div className="gauge" id="fxGauge" aria-hidden="true"></div>
              <div className="note" id="fxColHint"></div>
            </div>
            <dl className="facts" id="fxSum"></dl>
            <button className="cta" id="fxGo" type="button">
              Lend
            </button>
            <button type="button" className="link fund-link" id="fxFund">
              Fund from another network
            </button>
            <p className="fine" id="fxFine"></p>
          </div>
        </aside>
        <section className="panel" id="fxMarketsP">
          <div className="panel-h">
            <h2>
              Fixed-rate markets <span className="muted" id="fxCount"></span>
            </h2>
            <span className="muted hide-sm">
              Annual rates (APR), locked until maturity. Lending is backed by the listed collateral.
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th className="hide-sm">Matures</th>
                  <th className="r">Lend APR</th>
                  <th className="r">Borrow APR</th>
                  <th className="r hide-sm hide-md">Can lend</th>
                  <th className="r hide-sm hide-md">Can borrow</th>
                  <th></th>
                </tr>
              </thead>
              <tbody id="fxRows"></tbody>
            </table>
          </div>
        </section>
      </div>
      <section className="panel" hidden={view !== 'fixed'} id="fxPosP">
        <div className="panel-h">
          <h2>
            My fixed-rate positions <span className="muted" id="fxPosNote"></span>
          </h2>
          <button className="btn btn-sm" type="button" id="fxRefresh">
            Refresh
          </button>
        </div>
        <div id="fxPos"></div>
      </section>
    </>
  );
}
