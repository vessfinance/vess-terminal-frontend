export default function FundingDialog() {
  return (
    <>
      <button type="button" id="fundTrack" className="btn btn-sm" hidden>
        Track funding
      </button>
      <dialog className="panel" id="fundDialog" aria-labelledby="fundTitle">
        <div className="panel-h">
          <h2 id="fundTitle">Add funds</h2>
          <button type="button" className="btn btn-sm" id="fundClose">
            Close
          </button>
        </div>
        <div className="ticket-body">
          <section id="fundForm">
            <label htmlFor="fundChain">Pay from</label>
            <button type="button" id="fundChain" className="sel">
              Choose network
            </button>
            <label htmlFor="fundToken">Source token</label>
            <button type="button" id="fundToken" className="sel">
              Choose token
            </button>
            <div className="field">
              <label htmlFor="fundAmt">
                You send <span className="num" id="fundBalance"></span>
              </label>
              <div className="box">
                <input id="fundAmt" inputMode="decimal" placeholder="0.00" autoComplete="off" maxLength="42" />
                <span className="unit" id="fundUnit"></span>
              </div>
            </div>
            <p id="fundTarget"></p>
            <div id="fundQuote"></div>
          </section>
          <p role="status" id="fundStatus"></p>
          <p className="num" id="fundHash"></p>
          <button type="button" className="cta" id="fundGo">
            Review route
          </button>
          <button type="button" className="link fund-link" id="fundDismiss" hidden>
            Stop tracking
          </button>
        </div>
      </dialog>
    </>
  );
}
