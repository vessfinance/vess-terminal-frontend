import Coin from '../../components/Coin.jsx';
import Picker from '../../components/Picker.jsx';
import { Bone } from '../../components/ui.jsx';
import { price } from './common.js';

const FIRST = 4;
// What the option is on: the main assets with their price, and a list for the rest.
export default function Assets({ s, act }) {
  const { unders, under } = s,
    prices = { ...s.prices, ...(s.spot > 0 && { [under]: s.spot }) };
  // The list of assets arrives with the first prices.
  if (s.loading && !s.error && unders.length < 2)
    return (
      <div className="assets" aria-hidden="true">
        {['2.4em', '2.4em', '2.8em', '2.4em', '3em'].map((w, i) => (
          <button type="button" key={i} disabled>
            <Bone kind="round" />
            <span>
              <Bone w={w} />
              <small>
                <Bone w="3.4em" />
              </small>
            </span>
          </button>
        ))}
      </div>
    );
  if (!under || !unders.length) return null;
  let first = unders.slice(0, unders.length > FIRST + 1 ? FIRST : FIRST + 1);
  if (!first.includes(under)) first = [...first.slice(0, -1), under];
  const rest = unders.filter((u) => !first.includes(u));
  return (
    <div className="assets" role="group" aria-label="Asset">
      {first.map((u) => (
        <button type="button" key={u} aria-pressed={u === under} onClick={() => act.under(u)}>
          <Coin symbol={u} key={u} />
          <span>
            {u}
            <small>{prices[u] ? price(prices[u]) : ' '}</small>
          </span>
        </button>
      ))}
      {rest.length > 0 && (
        <Picker
          id="optMore"
          label="Other assets"
          text={rest.length + ' more'}
          value={under}
          options={rest.map((u) => ({ value: u, figure: prices[u] ? price(prices[u]) : '' }))}
          onChange={act.under}
        />
      )}
    </div>
  );
}
