export default function Swap({ view }) {
  return (
    <>
      <div className="swapv" hidden={view !== 'swap'} id="swapView">
        <div className="sw-head">
          <h1>
            Swap &amp; bridge <span className="fire">anything.</span>
          </h1>
          <p>
            Compare supported tokens across EVM networks. Some wallets require separate approval and swap
            confirmations. Routing by LI.FI.
          </p>
        </div>
        <div className="sw-grid">
          <section className="panel sw-card">
            <div className="sw-top">
              <b>Swap</b>
              <button type="button" className="chip-btn" id="swSlipBtn">
                Slippage 0.5%
              </button>
            </div>
            <div className="chips sw-slip" id="swSlip" hidden>
              <button type="button" data-s="0.001">
                0.1%
              </button>
              <button type="button" data-s="0.005">
                0.5%
              </button>
            </div>
            <div className="sw-leg">
              <div className="sw-lbl">
                <span>From</span>
                <span id="swFromBal"></span>
              </div>
              <div className="sw-row">
                <input
                  id="swAmt"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue="100"
                  inputMode="decimal"
                  aria-label="Amount to send"
                />
                <button type="button" className="tok" id="swFromTok" data-side="from"></button>
              </div>
              <div className="sw-sub">
                <span className="muted" id="swFromUsd"></span>
                <button type="button" className="link" id="swMax">
                  Max
                </button>
              </div>
            </div>
            <button type="button" className="sw-flip" id="swFlip" aria-label="Swap direction">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M7 4v16m0 0l-4-4m4 4l4-4M17 20V4m0 0l-4 4m4-4l4 4" />
              </svg>
            </button>
            <div className="sw-leg">
              <div className="sw-lbl">
                <span>To</span>
                <span id="swToBal"></span>
              </div>
              <div className="sw-row">
                <div className="sw-out num" id="swOut">
                  0
                </div>
                <button type="button" className="tok" id="swToTok" data-side="to"></button>
              </div>
              <div className="sw-sub">
                <span className="muted" id="swToUsd"></span>
              </div>
            </div>
            <button className="cta" id="swGo" type="button">
              Enter an amount
            </button>
          </section>
          <aside className="panel sw-route" id="swRoute"></aside>
        </div>
        <div className="sw-modal" id="swPick" hidden role="dialog" aria-modal="true" aria-label="Select a token">
          <div className="panel sw-dlg">
            <div className="panel-h">
              <h2 id="swPickTitle">Select token</h2>
              <button type="button" className="btn btn-sm" id="swPickClose">
                Close
              </button>
            </div>
            <div className="sw-pickbody">
              <div className="sw-chains">
                <input
                  className="pp-search"
                  id="swChainQ"
                  placeholder="Search chains"
                  aria-label="Search chains"
                />
                <div id="swChains"></div>
              </div>
              <div className="sw-toks">
                <input
                  className="pp-search"
                  id="swTokQ"
                  placeholder="Search name or paste address"
                  aria-label="Search tokens"
                />
                <div id="swToks"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
