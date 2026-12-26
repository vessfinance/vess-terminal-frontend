import FundingPositions from './yield/FundingPositions.jsx';
import { Summary, BalancePanel, Exchanges, Activity } from './Portfolio.jsx';
export default function Home({ view }) {
  return (
    <div className="home" hidden={view !== 'home'} id="homeView">
      <div className="hbar">
        <span className="chip" id="hWallet">
          <i></i>No wallet
        </span>
        <button className="sel" type="button" id="hChain" disabled>
          All networks &amp; exchanges
        </button>
        <button className="btn btn-sm" id="hRefresh" type="button" hidden>
          Refresh
        </button>
        <span className="muted" id="hState"></span>
      </div>
      <Summary />
      <section className="panel" id="hRewards" aria-label="Merkl rewards" hidden />
      <section className="panel" id="hIdeas" aria-labelledby="hIdeasTitle" hidden>
        <div className="panel-h">
          <h2 id="hIdeasTitle">Compare your rates</h2>
        </div>
        <div id="hMatches"></div>
        <p className="fine">
          Annual estimates use current variable rates and exclude gas and switching costs. Protocol and oracle
          risks can differ. Reviewing a market leaves your position unchanged.
        </p>
      </section>
      <BalancePanel />
      <Exchanges />
      <section className="panel pf-positions">
        <div className="panel-h">
          <h2>Loans and deposits</h2>
          <div className="tabs" id="hTabs" aria-label="Positions" role="tablist"></div>
        </div>
        <div id="homePositions" role="tabpanel" aria-labelledby="hTabs" className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Protocol</th>
                <th className="hide-sm">Type</th>
                <th className="r">Supplied</th>
                <th className="r hide-sm">Borrowed</th>
                <th className="hide-sm hide-md" title="How much of the liquidation limit the loan uses.">
                  Health
                </th>
                <th className="r hide-sm">APY</th>
                <th></th>
              </tr>
            </thead>
            <tbody id="hRows"></tbody>
          </table>
        </div>
      </section>
      <FundingPositions view={view} />
      <Activity />
    </div>
  );
}
