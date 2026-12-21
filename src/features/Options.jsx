export default function Options({ view }) {
  return (
    <>
      <section hidden={view !== 'options'}>
        <nav className="market-nav op-nav" id="opNav" aria-label="Options strategies">
          <a href="#options/ladder">
            Traditional Ladder<small>Powered by Derive</small>
          </a>
          <a href="#options/calls">
            Covered Calls<small>Powered by Rysk</small>
          </a>
          <a href="#options/puts">
            Cash-Secured Puts<small>Powered by Rysk</small>
          </a>
        </nav>
        <div id="ryskView">
          <div id="ryskStatus" className="muted" role="status">
            Loading Rysk markets…
          </div>
          <div className="op-wrap" id="ryskMarkets" hidden>
            <section className="panel">
              <div className="panel-h">
                <h2 id="ryskTitle"></h2>
                <span className="num" id="ryskSpot"></span>
              </div>
              <div className="ticket-body">
                <div className="rysk-filters">
                  <label>
                    Network
                    <button type="button" className="sel" id="ryskNetwork" />
                  </label>
                  <label>
                    Asset
                    <button type="button" className="sel" id="ryskAsset" />
                  </label>
                  <label>
                    <span id="ryskCurrencyLabel"></span>
                    <button type="button" className="sel" id="ryskCurrency" />
                  </label>
                </div>
                <div className="chips op-days" id="ryskDays" aria-label="Expiry"></div>
                <div className="rysk-row muted">
                  <span>Strike</span>
                  <span>From spot</span>
                  <span>Est. APR</span>
                </div>
                <div id="ryskStrikes"></div>
              </div>
            </section>
            <aside className="panel ticket op-ticket rysk-summary" id="ryskSummary"></aside>
          </div>
        </div>
        <div id="deriveView" hidden>
          <div className="op-wrap">
            <section className="panel op-main">
              <div className="op-step">
                <span className="op-n">1</span>
                <span className="op-lbl">Asset</span>
                <div className="tabs op-unders" id="opUnders"></div>
                <span className="op-spot" id="opSpot"></span>
              </div>
              <div className="op-step">
                <span className="op-n">2</span>
                <span className="op-lbl">Expiry</span>
                <div className="chips op-days" id="opDays"></div>
              </div>
              <div className="op-step">
                <span className="op-n">3</span>
                <span className="op-lbl">Direction</span>
                <div className="chips op-dirs" id="opDirs"></div>
              </div>
              <div className="op-explain">
                <p id="opExplain"></p>
                <span className="muted op-note" id="opNote"></span>
                <button type="button" className="link" id="opAllK">
                  Show all strikes
                </button>
              </div>
              <div className="op-chain" id="opChain"></div>
            </section>
            <aside className="panel ticket op-ticket" id="opTicket"></aside>
          </div>
          <section className="panel" id="opPosP">
            <div className="panel-h">
              <h2>
                My Derive positions <span className="muted" id="opPosNote"></span>
              </h2>
              <button className="btn btn-sm" type="button" id="opRefresh">
                Refresh
              </button>
            </div>
            <div id="opPos"></div>
          </section>
        </div>
      </section>
    </>
  );
}
