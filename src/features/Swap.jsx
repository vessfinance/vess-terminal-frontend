import Close from '../components/Close.jsx';
import { Amount, Bone } from '../components/ui.jsx';
import { LimitDetails, LimitOrders, LimitPrice } from './Limit.jsx';

const TokenBones = () => (
  <>
    <Bone kind="round" />
    <span>
      <b>
        <Bone w="3em" />
      </b>
      <small>
        <Bone w="5em" />
      </small>
    </span>
  </>
);
const RouteBones = () => (
  <>
    <h3>Best route</h3>
    <div className="tool">
      <Bone kind="round" />
      <span>
        <b>
          <Bone w="5em" />
        </b>
        <small>
          <Bone w="8em" />
        </small>
      </span>
    </div>
    <dl>
      {['Rate', 'You get at least', 'Network fee', 'Total cost'].map((name) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <Bone w="6em" />
          </dd>
        </div>
      ))}
    </dl>
  </>
);

// The swap module fills these elements by id, so keep the ids stable.
export default function Swap({ view, actions }) {
  return (
    <div hidden={view !== 'swap'} id="swapView">
      <div className="sw-grid">
        <section>
          <div className="sw-title">
            <div className="modes" id="swMode" role="group" aria-label="When to swap">
              <button type="button" data-m="now" data-word="Swap &amp; Bridge" aria-pressed="true">
                Swap &amp; Bridge
              </button>
              <button type="button" data-m="limit" data-word="Limit order" aria-pressed="false">
                Limit order
              </button>
            </div>
          </div>
          <div className="sw-leg">
            <div className="sw-lbl">
              <span>From</span>
              <span id="swFromBal"></span>
            </div>
            <div className="sw-row">
              <Amount id="swAmt" label="Amount to send" initial="1000" />
              <button type="button" className="tok" id="swFromTok" data-side="from">
                <TokenBones />
              </button>
            </div>
            <div className="sw-sub">
              <span id="swFromUsd"></span>
              <button type="button" className="text" id="swMax">
                Max
              </button>
            </div>
          </div>
          <button type="button" className="sw-flip" id="swFlip" aria-label="Swap direction">
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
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
              <div className="sw-out" id="swOut">
                <Bone w="3.4em" />
              </div>
              <button type="button" className="tok" id="swToTok" data-side="to">
                <TokenBones />
              </button>
            </div>
            <div className="sw-sub">
              <span id="swToUsd"></span>
            </div>
          </div>
          <div id="swLimitBox" hidden>
            <LimitPrice actions={actions} />
          </div>
          <button className="go" id="swGo" type="button">
            Swap
          </button>
        </section>
        <aside className="sw-side">
          <button type="button" className="text" id="swSlipBtn" aria-controls="swSlip">
            Slippage 0.5%
          </button>
          <div className="sw-slip" id="swSlip" hidden>
            <button type="button" data-s="0.001">
              0.1%
            </button>
            <button type="button" data-s="0.005">
              0.5%
            </button>
          </div>
          <div className="sw-route" id="swRoute" aria-live="polite">
            <RouteBones />
          </div>
        </aside>
        <aside className="sw-route sw-limit" id="swOrders" hidden>
          <LimitDetails actions={actions} />
          <LimitOrders actions={actions} />
        </aside>
      </div>
      <div className="sw-modal" id="swPick" hidden role="dialog" aria-modal="true" aria-labelledby="swPickTitle">
        <div className="panel sw-dlg">
          <div className="panel-h">
            <h2 id="swPickTitle">Select token</h2>
            <Close id="swPickClose" />
          </div>
          <div className="sw-pickbody">
            <div className="sw-chains">
              <input
                className="pp-search"
                id="swChainQ"
                placeholder="Search networks"
                aria-label="Search networks"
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
  );
}
