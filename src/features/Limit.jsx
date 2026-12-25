import { limitStore } from '../terminal/stores.js';
import { shortDate } from '../terminal/format.js';
import { Amount, amountText } from '../components/ui.jsx';
import { useStore } from './credit/common.js';

const figure = (x) => amountText(+x.toPrecision(x >= 1000 ? 6 : 5), 8);
const percent = (x) => +(Math.abs(x) * 100).toFixed(1) + '%';

// The price an order waits for, between what goes out and the button.
export function LimitPrice({ actions }) {
  const s = useStore(limitStore);
  if (!s) return null;
  const { better, market } = s;
  return (
    <>
      <div className="sw-leg sw-price">
        <div className="sw-lbl">
          <span>{s.buying ? 'Buy when 1 ' + s.one + ' costs' : 'Sell when 1 ' + s.one + ' brings'}</span>
        </div>
        <div className="sw-row">
          <Amount
            id="swLimit"
            label={'Price of 1 ' + s.one + ' in ' + s.unit}
            initial={s.price}
            onInput={(e) => actions?.price(e.target.value)}
          />
          <span className="unit-text">{s.unit}</span>
        </div>
        <div className="sw-sub words" role="group" aria-label="Distance from the market">
          {[0, 0.01, 0.05, 0.1].map((x) => (
            <button type="button" className="text" key={x} onClick={() => actions?.step(x)}>
              {x ? (s.buying ? '−' : '+') + x * 100 + '%' : 'Market' + (market ? ' ' + figure(market) : '')}
            </button>
          ))}
        </div>
      </div>
      <div className="sw-days">
        <span className="caption">Good for</span>
        <div className="words" role="group" aria-label="Good for">
          {[
            [1, '1 day'],
            [7, '7 days'],
            [30, '30 days'],
            [90, '90 days'],
          ].map(([d, text]) => (
            <button type="button" key={d} aria-pressed={s.days === d} onClick={() => actions?.days(d)}>
              {text}
            </button>
          ))}
        </div>
      </div>
      <p className={'why' + (s.error || better < -0.005 ? ' caution' : '')}>
        {s.error ||
          (better < -0.005
            ? 'That is ' + percent(better) + ' worse than swapping now.'
            : better > 0.0005
              ? percent(better) +
                ' better than now. Whoever fills it pays a fee, so the market has to go a little past your price.'
              : 'Pick a better price than now, and it waits for it.')}
      </p>
    </>
  );
}

export function LimitOrders({ actions }) {
  const s = useStore(limitStore);
  if (!s) return null;
  return (
    <>
      <h3>Open orders</h3>
      {!s.owner ? (
        <p className="muted">Connect your wallet to see them here.</p>
      ) : !s.orders.length ? (
        <p className="muted">{s.loading ? 'Checking every network.' : 'None yet.'}</p>
      ) : (
        <ul className="sw-orders">
          {s.orders.map((o) => (
            <li key={o.chainId + '-' + o.id}>
              <span>
                <b>
                  {figure(o.give)} {o.from} to {figure(o.get)} {o.to}
                </b>
                <small>{'1 ' + o.one + ' = ' + figure(o.price) + ' ' + o.unit + ', ' + o.chain}</small>
                <small>
                  {(o.filled > 0 ? percent(o.filled) + ' filled, until ' : 'Until ') + shortDate(o.until)}
                </small>
              </span>
              <button
                type="button"
                className="text"
                disabled={s.busy || o.cancelling}
                onClick={() => actions?.cancel(o)}
              >
                {o.cancelling ? 'Cancelling' : 'Cancel'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
