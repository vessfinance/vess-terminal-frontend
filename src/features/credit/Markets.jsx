import { useRef, useState } from 'react';
import { useGlide } from '../../components/motion.jsx';
import { Head, Line } from '../../components/ui.jsx';

const FIRST = 5;
// Every market that fits, best first, with the chosen one marked. A click chooses another.
export default function Markets({ id, title, why, columns, rows, chosen, tools, empty, tabs }) {
  const [all, setAll] = useState(false);
  let shown = all ? rows : rows.slice(0, FIRST);
  // The choice stays in sight, also when it is not one of the first.
  const pick = rows.find((r) => r.rowKey === chosen);
  if (pick && !shown.includes(pick)) shown = [pick, ...shown.slice(0, FIRST - 1)];
  const list = useRef(null);
  useGlide(list, shown.map((r) => r.rowKey).join('|'));
  return (
    <section className="part markets" id={id} ref={list}>
      <div className="part-head">
        <h2>{title}</h2>
        {tabs && (
          <div className="words" role="group" aria-label={tabs.label}>
            {tabs.items.map(([value, text]) => (
              <button
                type="button"
                key={value}
                aria-pressed={tabs.value === value}
                onClick={() => tabs.value !== value && tabs.onChange(value)}
              >
                {text}
              </button>
            ))}
          </div>
        )}
        <div className="tools">{tools}</div>
      </div>
      <p className="why">{why}</p>
      {shown.length > 0 ? <Head columns={columns} /> : <p className="why empty">{empty}</p>}
      {shown.map(({ rowKey, ...row }) => (
        <Line
          key={rowKey}
          data-row={rowKey}
          {...row}
          className={rowKey === chosen ? 'best' : ''}
          aria-pressed={rowKey === chosen}
        />
      ))}
      {rows.length > FIRST && (
        <button type="button" className="text" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : 'Show all ' + rows.length}
        </button>
      )}
    </section>
  );
}
