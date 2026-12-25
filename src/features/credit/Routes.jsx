import { useState } from 'react';
import { Fold, Head, Line } from '../../components/ui.jsx';

const FIRST = 10;
function Group({ title, rows, columns }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <div className="group">
      <p>{title}</p>
      <Head columns={columns} />
      {shown.map((row) => (
        <Line key={row.rowKey} {...row} />
      ))}
      {rows.length > shown.length && (
        <button type="button" className="text" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </div>
  );
}
// The suggested route, why it was suggested, and every alternative behind one link.
export default function Routes({
  title,
  compare,
  why,
  columns,
  best,
  alternative,
  groups,
  tools,
  empty,
  id,
  details,
}) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const pick = (row) => ({
    ...row,
    onClick: () => {
      row.onClick();
      setOpen(false);
      setMore(false);
    },
  });
  return (
    <section className="part" id={id}>
      <div className="part-head">
        <h2>{title}</h2>
        <button type="button" className="text" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Close' : compare}
        </button>
      </div>
      <p className="why">{why}</p>
      {best && (
        <>
          <Head columns={columns} />
          <Line className="best" {...best} />
        </>
      )}
      {best && details && (
        <>
          <div className="offer more">
            <button type="button" className="text" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Hide details' : details.label}
            </button>
          </div>
          <Fold open={more}>
            <div className="detail">{details.content}</div>
          </Fold>
        </>
      )}
      {alternative && (
        <div className="offer">
          <p>{alternative.text}</p>
          <button type="button" className="text" onClick={alternative.go}>
            {alternative.label}
          </button>
        </div>
      )}
      <Fold open={open}>
        {tools && <div className="tools">{tools}</div>}
        {groups.some((g) => g.rows.length) ? (
          groups.map((g) => <Group key={g.title} {...g} columns={g.columns || columns} rows={g.rows.map(pick)} />)
        ) : (
          <p className="why">{empty}</p>
        )}
      </Fold>
    </section>
  );
}
