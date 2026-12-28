import TradingKey from '../components/TradingKey.jsx';
import { Amount, Bone, Skeleton } from '../components/ui.jsx';
import PerpManage from './PerpManage.jsx';

// The trading screen, in the same column and order as Credit and Options: the choice in big words, the chart, two
// amounts, one button, your positions. src/terminal/perps.js fills it by id and owns every order.
const Icon = ({ children }) => (
  <svg viewBox="0 0 18 18" aria-hidden="true">
    {children}
  </svg>
);
const Words = ({ id, items, attr, label }) => (
  <div className="words" id={id} role="group" aria-label={label}>
    {items.map(([value, text], i) => (
      <button type="button" key={value} {...{ [attr]: value }} data-word={text} aria-pressed={i === 0}>
        {text}
      </button>
    ))}
  </div>
);

export default function Perps({ view, terminal }) {
  return (
    <div className="trade" hidden={view !== 'perps'} id="perpsView">
      <div className="p-head">
        <div className="modes" id="ppSide" role="group" aria-label="Direction">
          <button type="button" data-v="long" data-word="Long" aria-pressed="true">
            Long
          </button>
          <button type="button" data-v="short" data-word="Short" aria-pressed="false">
            Short
          </button>
        </div>
        <Words
          id="ppType"
          attr="data-v"
          label="Order type"
          items={[
            ['market', 'Market'],
            ['limit', 'Limit'],
          ]}
        />
      </div>
      <div className="t-top">
        <div className="drop" id="ppDD">
          <button type="button" className="picker" id="ppPickBtn" aria-haspopup="dialog" aria-expanded="false">
            <span id="ppIcon" aria-hidden="true">
              <Bone kind="round" />
            </span>
            <span id="ppCoin">ETH</span>
            <svg viewBox="0 0 12 8" aria-hidden="true">
              <path d="M1 1.5l5 5 5-5" />
            </svg>
          </button>
          <div className="pop t-pick" id="ppPick" hidden role="dialog" aria-label="Markets">
            <input
              id="ppSearch"
              className="t-search"
              placeholder="Search"
              aria-label="Search markets"
              autoComplete="off"
            />
            <Words
              id="ppPkTabs"
              attr="data-f"
              label="Kind of market"
              items={[
                ['all', 'All'],
                ['crypto', 'Crypto'],
                ['equities', 'Stocks'],
                ['commodities', 'Commodities'],
                ['indices', 'Indices'],
                ['fx', 'FX'],
                ['fav', 'Favourites'],
              ]}
            />
            <div className="t-row head" id="ppPkHead"></div>
            <div className="t-list" id="ppPkRows" role="listbox" aria-label="Markets"></div>
          </div>
        </div>
        <p className="t-price">
          <span id="ppPrice">
            <Bone w="4.4em" />
          </span>
          <small id="ppChange"></small>
        </p>
        <div className="drop" id="ppVenueDD">
          <button type="button" className="t-venue" id="ppVenueBtn" aria-haspopup="dialog" aria-expanded="false">
            <span>Venue</span>
            <b id="ppVenue">
              <Bone w="5em" />
            </b>
          </button>
          <div className="pop t-venues" id="ppVenuePop" hidden role="dialog" aria-label="Venues">
            <div className="t-row head">
              <span>Venue</span>
              <span>Fee</span>
              <span>Funding 1h</span>
            </div>
            <div id="ppVenues"></div>
          </div>
        </div>
        <dl className="t-stats" id="ppStats">
          {['24h volume', 'Open interest', 'Funding 1h'].map((name) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <Bone w="3.6em" />
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="t-desk">
        <section className="t-chart" aria-label="Chart">
          <div className="t-tools">
            <Words
              id="ppTf"
              attr="data-tf"
              label="Candle size"
              items={[
                ['1m', '1m'],
                ['5m', '5m'],
                ['15m', '15m'],
                ['1h', '1h'],
                ['4h', '4h'],
                ['1d', '1D'],
              ]}
            />
            <div className="drop" id="ppIndDD">
              <button type="button" className="t-tool" id="ppIndBtn" aria-haspopup="dialog" aria-expanded="false">
                <Icon>
                  <path d="M2 13l4-5 3.5 3L16 4" />
                </Icon>
                Indicators
              </button>
              <div className="pop t-ind" id="ppInd" hidden role="dialog" aria-label="Indicators"></div>
            </div>
            <button
              type="button"
              className="t-tool"
              id="ppDraw"
              aria-label="Draw a line"
              title="Draw a line"
              aria-pressed="false"
            >
              <Icon>
                <path d="M4.2 13.8L13.8 4.2" />
                <circle cx="3" cy="15" r="1.6" />
                <circle cx="15" cy="3" r="1.6" />
              </Icon>
            </button>
            <button
              type="button"
              className="t-tool t-wide"
              id="ppWide"
              aria-label="Bigger chart"
              title="Bigger chart"
              aria-pressed="false"
            >
              <Icon>
                <path d="M7 2H2v5M11 16h5v-5M2 2l5 5M16 16l-5-5" />
              </Icon>
            </button>
          </div>
          <div className="t-canvas">
            <div className="t-ohlc" id="ppOhlc"></div>
            <div id="ppTv"></div>
            <div className="t-wait" id="ppChartWait">
              <Bone kind="bars" />
            </div>
          </div>
        </section>
        <section className="t-book" aria-label="Order book">
          <Words
            id="ppBookTabs"
            attr="data-t"
            label="Book or trades"
            items={[
              ['book', 'Order book'],
              ['trades', 'Trades'],
            ]}
          />
          <div className="t-level head" id="ppObHead">
            <span>Price</span>
            <span>Size</span>
            <span>Total</span>
          </div>
          <div className="t-levels" id="ppBook">
            {Array.from({ length: 14 }, (_, i) => (
              <div className="t-level" key={i} aria-hidden="true">
                <span>
                  <Bone w="4.4em" />
                </span>
                <span>
                  <Bone w="3em" />
                </span>
                <span>
                  <Bone w="3.4em" />
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section aria-label="Order">
        <div id="ppExt" hidden></div>
        <div id="ppTicket">
          <label className="p-limit" id="ppPxF" hidden>
            <span>Limit price</span>
            <input id="ppPx" type="number" min="0" step="any" inputMode="decimal" />
            <button type="button" className="text" id="ppMid">
              Use the current price
            </button>
          </label>
          <div className="pair">
            <div>
              <span className="caption">Position size</span>
              <Amount
                id="ppSz"
                label="Position size in US dollars"
                initial="5000"
                unit={
                  <div className="switch" id="ppUnit" role="group" aria-label="Size in">
                    <button type="button" data-v="usd" aria-pressed="true">
                      USD
                    </button>
                    <button type="button" data-v="coin" aria-pressed="false">
                      ETH
                    </button>
                  </div>
                }
              />
              <div className="under">
                <span className="quick" id="ppQuick"></span>
                <span id="ppEqv"></span>
              </div>
            </div>
            <div>
              <span className="caption">You put in</span>
              <div className="figure result" id="ppIn">
                <strong id="ppMargin">
                  <Bone />
                </strong>
                <span className="unit-text">margin</span>
              </div>
              <div className="under">
                <span>
                  <span id="ppAvailL">Available</span> <span id="ppAvail">0 USDC</span>
                </span>
                <button type="button" className="text" id="ppAddFunds" hidden>
                  Add
                </button>
              </div>
            </div>
          </div>
          <div className="dial">
            <input type="range" id="ppLev" min="1" max="25" step="1" defaultValue="5" aria-label="Leverage" />
            <div>
              <span>
                Leverage
                <b id="ppLevN">5×</b>
                <span className="typed" hidden>
                  <input
                    id="ppLevX"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label="Leverage, typed"
                    defaultValue="5"
                    maxLength="6"
                  />
                  ×
                </span>
                <span id="ppLevNote"></span>
              </span>
              <span id="ppLevMax"></span>
            </div>
          </div>
          <div className="foot">
            <div className="say">
              <dl className="p-sum" id="ppSum"></dl>
              <p id="ppFine" role="status"></p>
              <label className="tick" id="ppReduceW">
                <input type="checkbox" id="ppReduce" />
                Reduce only
              </label>
              <label id="ppSlipF" hidden>
                Slippage
                <select className="inline" id="ppSlip" defaultValue="0.005">
                  <option value="0.003">0.3%</option>
                  <option value="0.005">0.5%</option>
                  <option value="0.01">1%</option>
                  <option value="0.02">2%</option>
                </select>
              </label>
            </div>
            <button className="go" id="ppGo" type="button">
              Connect wallet
            </button>
          </div>
          <input type="hidden" id="ppMvAmt" />
          <button type="button" className="text" id="ppMvBack" hidden></button>
          <button type="button" className="text" id="poolPayout" hidden>
            Move USDC to another network
          </button>
        </div>
      </section>

      <section className="t-mine part">
        <div className="t-head">
          <Words
            id="ppTabs"
            attr="data-t"
            label="Your trading"
            items={[
              ['pos', 'Your positions'],
              ['ord', 'Open orders'],
              ['hist', 'Trade history'],
            ]}
          />
          <p id="ppEq" hidden>
            <span id="ppEqT"></span>
            <button type="button" className="text" id="hlWithdraw">
              Withdraw
            </button>
          </p>
        </div>
        <p id="ppSync" role="status" hidden></p>
        <p id="ppNone"></p>
        <div id="ppWait" hidden>
          <Skeleton rows={1} icon label="Loading your trades." />
        </div>
        <table id="ppTable">
          <thead id="ppHead"></thead>
          <tbody id="ppRows"></tbody>
        </table>
        <PerpManage />
        <TradingKey venue="hl" terminal={terminal} />
      </section>
    </div>
  );
}
