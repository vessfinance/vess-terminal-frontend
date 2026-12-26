import { pct } from '../../terminal/format.js';
import { fixedStore } from '../../terminal/stores.js';
import { Bone, Facts, Go } from '../../components/ui.jsx';
import { useStore } from './common.js';

// Until when. "Any time" is a rate that can move, a date locks it. `loading` is about how many dates to expect.
export default function Term({ label, terms, value, any, onChange, loading }) {
  if (loading)
    return (
      <div className="term" aria-hidden="true">
        <span className="caption">{label}</span>
        <div className="terms">
          {Array.from({ length: loading }, (_, i) => (
            <button type="button" key={i} disabled>
              <Bone w={['4em', '5em', '4.6em'][i % 3]} />
              <small>
                <Bone w="6em" />
              </small>
            </button>
          ))}
        </div>
      </div>
    );
  if (!terms?.length) return null;
  const items = [{ key: null, label: 'Any time', detail: any == null ? '' : pct(any) + ' today' }].concat(
    terms.map((t) => ({ ...t, detail: pct(t.rate) + ' fixed' })),
  );
  return (
    <div className="term">
      <span className="caption">{label}</span>
      <div className="terms" role="group" aria-label={label}>
        {items.map((t) => (
          <button
            type="button"
            key={t.key}
            aria-pressed={value === t.key}
            onClick={() => value !== t.key && onChange(t.key)}
          >
            {t.label}
            <small>{t.detail}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

// Open loans and deposits that end on a date.
export function useDated(actions, side) {
  const { positions = [] } = useStore(fixedStore) || {};
  return !actions
    ? []
    : positions
        .filter((p) => (p.side === 'lend') === (side === 'lend'))
        .map((p) => ({ p, v: actions.fixed.describe(p) }));
}
export function Dated({ v, busy, onGo }) {
  return (
    <div className="manage">
      <Facts
        items={[
          ['Now', v.now],
          ['On ' + v.until, v.final],
        ]}
      />
      <div className="foot">
        <p>{v.hint}</p>
        <Go busy={busy} onClick={onGo}>
          {v.action}
        </Go>
      </div>
    </div>
  );
}
