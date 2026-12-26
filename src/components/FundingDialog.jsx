import Close from './Close.jsx';

// The funding module fills these elements by id, so keep the ids stable.
export default function FundingDialog() {
  return (
    <>
      <button type="button" id="fundTrack" className="btn btn-sm" hidden>
        Track funding
      </button>
      <dialog className="panel" id="fundDialog" aria-labelledby="fundTitle">
        <div className="panel-h">
          <h2 id="fundTitle">Add funds</h2>
          <Close id="fundClose" />
        </div>
        <div className="ticket-body">
          <section id="fundForm">
            <div className="two">
              <div>
                <label htmlFor="fundToken">Pay with</label>
                <button type="button" id="fundToken" className="sel">
                  Choose token
                </button>
              </div>
              <div>
                <label htmlFor="fundChain">On</label>
                <button type="button" id="fundChain" className="sel">
                  Choose network
                </button>
              </div>
            </div>
            <div className="field">
              <label htmlFor="fundAmt">You send</label>
              <div className="box">
                <input id="fundAmt" inputMode="decimal" placeholder="0" autoComplete="off" maxLength="42" />
                <span className="unit" id="fundUnit"></span>
              </div>
              <div className="fund-have">
                <span id="fundBalance"></span>
                <button type="button" className="text" id="fundMax" hidden>
                  Max
                </button>
              </div>
            </div>
            <div className="field">
              <span className="caption">You get</span>
              <div className="lands">
                <output id="fundOut" htmlFor="fundAmt"></output>
                <span className="with-icon" id="fundWhere"></span>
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
