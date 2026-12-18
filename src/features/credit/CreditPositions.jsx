export default function CreditPositions({ view }) {
  return (
    <>
      <div className="lower">
        <section className="panel" hidden={view !== 'lend'} id="tab-deposits">
          <div className="panel-h">
            <h2>
              My deposits <span className="muted" id="depChain"></span>
            </h2>
            <button id="refreshDep" className="btn btn-sm">
              Refresh
            </button>
          </div>
          <div id="deposits"></div>
        </section>
        <section className="panel" hidden={view !== 'borrow' && view !== 'lev'} id="tab-positions">
          <div className="panel-h">
            <h2>
              My loans · current network <span className="muted" id="posChain"></span>
            </h2>
            <button id="refreshPos" className="btn btn-sm">
              Refresh
            </button>
          </div>
          <div id="positions"></div>
        </section>
      </div>

      <section className="explain" hidden={view !== 'borrow'}>
        <div>
          <h3>How borrowing works</h3>
          <p>
            You lock ETH as collateral and receive USDC or USDT in your wallet. Your wallet asks you to confirm
            each step (wrap, approve, deposit, borrow). Vess never holds your funds.
          </p>
        </div>
        <div>
          <h3>What liquidation means</h3>
          <p>
            Each market sets a limit on how much you can borrow per dollar of ETH. If ETH falls far enough that
            your loan crosses it, the protocol sells part of your ETH to repay the loan, plus a penalty.
          </p>
        </div>
        <div>
          <h3>Getting your ETH back</h3>
          <p>
            In My loans, review repayment and collateral withdrawal on the selected network. You need the owed USDC
            or USDT in your wallet, slightly more than you borrowed.
          </p>
        </div>
      </section>
    </>
  );
}
