export default function WithdrawalDialog() {
  return (
    <>
      <button type="button" id="wdTrack" className="btn btn-sm" hidden>
        Track withdrawal
      </button>
      <dialog className="panel" id="wdDialog" aria-labelledby="wdTitle">
        <div className="panel-h">
          <h2 id="wdTitle">Withdraw</h2>
          <button type="button" className="btn btn-sm" id="wdClose">
            Close
          </button>
        </div>
        <div className="ticket-body">
          <section id="wdForm">
            <div id="wdSubRow">
              <label htmlFor="wdSub">Derive subaccount</label>
              <button type="button" className="sel" id="wdSub" />
            </div>
            <div className="field">
              <label htmlFor="wdAmount" id="wdAmountLabel">
                Withdrawal amount
              </label>
              <div className="box">
                <input id="wdAmount" inputMode="decimal" placeholder="0.00" autoComplete="off" maxLength="40" />
                <span className="unit" id="wdUnit">
                  USDC
                </span>
              </div>
            </div>
            <p id="wdAvailable"></p>
            <div id="wdFeeRow">
              <label htmlFor="wdFee">Maximum Derive fee in USD</label>
              <div className="box">
                <input id="wdFee" inputMode="decimal" defaultValue="1.50" maxLength="10" />
              </div>
            </div>
            <label htmlFor="wdChain">Receive on</label>
            <button type="button" className="sel" id="wdChain" />
            <label htmlFor="wdToken">Receive token</label>
            <button type="button" className="sel" id="wdToken" />
          </section>
          <p id="wdPath"></p>
          <div id="wdReview"></div>
          <p className="num" id="wdAddress"></p>
          <p id="wdStatus" role="status"></p>
          <button type="button" className="cta" id="wdGo">
            Review withdrawal
          </button>
          <button type="button" className="link fund-link" id="wdStop" hidden>
            Stop tracking
          </button>
        </div>
      </dialog>
    </>
  );
}
