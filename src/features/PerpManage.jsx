import { Reveal } from '../components/motion.jsx';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { money } from '../terminal/format.js';
import { perpManageStore } from '../terminal/stores.js';
import { Amount, Facts, Go, Slider } from '../components/ui.jsx';
import { useStore } from './credit/common.js';

const price = (x) =>
  x > 0 ? '$' + x.toLocaleString('en-US', { maximumFractionDigits: x < 1 ? 6 : x < 100 ? 4 : 2 }) : '—';

// Opens inside the position's own row. src/terminal/perps.js draws that row and owns every order.
export default function PerpManage() {
  const s = useStore(perpManageStore);
  return s
    ? createPortal(
        <Reveal key={s.coin} open appear>
          <Manage {...s} />
        </Reveal>,
        s.host,
      )
    : null;
}

const TABS = { exits: 'Take profit and stop loss', part: 'Close a part', margin: 'Add margin' };
function Manage({ name, long, size, mark, entry, liquidation, exits, isolated, free, busy, act }) {
  const [tab, setTab] = useState('exits');
  const [tp, setTp] = useState(exits.tp ? String(exits.tp) : '');
  const [sl, setSl] = useState(exits.sl ? String(exits.sl) : '');
  const [part, setPart] = useState(50);
  const [add, setAdd] = useState('');
  const side = long ? 1 : -1;
  const at = (x) => (+x - entry) * size * side;
  const says = (x) => {
    if (!(+x > 0)) return 'Off';
    const gain = at(x);
    return (gain < 0 ? 'You lose about ' : 'You make about ') + money(Math.abs(gain));
  };
  const wrong =
    (+tp > 0 &&
      (+tp - mark) * side <= 0 &&
      'Take profit has to be ' + (long ? 'above' : 'below') + ' the price now.') ||
    (+sl > 0 &&
      (mark - +sl) * side <= 0 &&
      'Stop loss has to be ' + (long ? 'below' : 'above') + ' the price now.') ||
    (+sl > 0 &&
      liquidation > 0 &&
      (+sl - liquidation) * side <= 0 &&
      'You would be liquidated before that stop loss.');
  const same = (+tp || 0) === (exits.tp || 0) && (+sl || 0) === (exits.sl || 0);
  const closes = +(size * part) / 100;
  return (
    <div className="manage calm">
      <div className="choices" role="group" aria-label={'Change ' + name}>
        {Object.entries(TABS)
          .filter(([k]) => k !== 'margin' || isolated)
          .map(([k, text]) => (
            <button type="button" key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {text}
            </button>
          ))}
      </div>
      {tab === 'exits' && (
        <>
          <div className="pair">
            {[
              ['ppTp', 'Take profit at', tp, setTp],
              ['ppSl', 'Stop loss at', sl, setSl],
            ].map(([id, caption, value, set]) => (
              <div key={id}>
                <span className="caption">{caption}</span>
                <Amount
                  id={id}
                  label={caption}
                  initial={value}
                  onInput={(e) => set(e.target.value)}
                  unit={<span className="unit-text">USD</span>}
                />
                <div className="under">
                  <span>{says(value)}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="foot">
            <p className={wrong ? 'caution' : ''}>
              {wrong ||
                name + ' is at ' + price(mark) + '. Hyperliquid closes all of it when the price gets there.'}
            </p>
            <Go busy={busy} disabled={!!wrong || same} onClick={() => act.exits(+tp || 0, +sl || 0)}>
              {!+tp && !+sl && !same ? 'Remove both' : 'Set'}
            </Go>
          </div>
        </>
      )}
      {tab === 'part' && (
        <>
          <Slider
            id="ppPart"
            label="Share to close"
            value={part}
            min={5}
            max={95}
            step={5}
            left={'Close ' + part + '%'}
            right={+closes.toPrecision(5) + ' of ' + size + ' ' + name}
            onChange={setPart}
          />
          <Facts
            items={[
              ['Worth', money(closes * mark)],
              [at(mark) < 0 ? 'You lose about' : 'You take about', money(Math.abs((at(mark) * part) / 100))],
            ]}
          />
          <div className="foot">
            <p>{closes * mark < 10 ? 'Hyperliquid needs at least $10 for an order.' : 'At the price now.'}</p>
            <Go busy={busy} disabled={closes * mark < 10} onClick={() => act.part(part / 100)}>
              Close {part}%
            </Go>
          </div>
        </>
      )}
      {tab === 'margin' && (
        <>
          <span className="caption">You add</span>
          <Amount
            id="ppAddMargin"
            label="Margin to add"
            onInput={(e) => setAdd(e.target.value)}
            unit={<span className="unit-text">USDC</span>}
          />
          <div className="under">
            <span>{money(free)} free</span>
          </div>
          <div className="foot">
            <p>{'Moves the liquidation price away, now ' + price(liquidation) + '.'}</p>
            <Go busy={busy} disabled={!(+add > 0) || +add > free} onClick={() => act.margin(+add)}>
              Add margin
            </Go>
          </div>
        </>
      )}
    </div>
  );
}
