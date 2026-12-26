import { pct } from '../../terminal/format.js';
import { fixedStore } from '../../terminal/stores.js';
import { Bone, Facts, Go } from '../../components/ui.jsx';
import { useStore } from './common.js';

// A handful of answers to one question, each with the figure that comes with it.
export function Choices({ label, note, items, value, onChange, loading, children }) {
  return (
    <div className="term" aria-hidden={loading ? true : undefined}>
      <div className="term-top">
        <span className="caption">{label}</span>
        {note && <span className="caption">{note}</span>}
      </div>
      <div className="terms" role="group" aria-label={label}>
        {loading
          ? Array.from({ length: loading }, (_, i) => (
              <button type="button" key={i} disabled>
                <Bone w={['4em', '5em', '4.6em'][i % 3]} />
                <small>
                  <Bone w="6em" />
                </small>
              </button>
            ))
          : items.map((t) => (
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
      {children}
    </div>
  );
}
// Until when. "Any time" is a rate that can move, a date locks it. `loading` is about how many dates to expect.
export default function Term({ label, terms, value, any, onChange, loading }) {
  if (!loading && !terms?.length) return null;
  const items = [{ key: null, label: 'Any time', detail: any == null ? '' : pct(any) + ' today' }].concat(
    (terms || []).map((t) => ({ ...t, detail: pct(t.rate) + ' fixed' })),
  );
  // A date is there because someone offers it, so this says who.
  const by = [...new Set((terms || []).flatMap((t) => t.by))].sort();
  return (
    <Choices
      {...{ label, items, value, onChange, loading }}
      note={by.length > 0 && 'Fixed dates from ' + by.join(' and ')}
    />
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
