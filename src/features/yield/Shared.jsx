import { useEffect, useId, useState } from 'react';

export const rate = (n) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: 2 }) : '—';
export const usd = (n, d = 2) =>
  Number.isFinite(n)
    ? n.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: d,
        minimumFractionDigits: d,
      })
    : '—';
export const date = (ms, year = false) =>
  new Date(ms).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: year ? 'numeric' : undefined,
  });
export const venue = (name) =>
  ({
    derive: 'Derive',
    paradex: 'Paradex',
    hypercall: 'Hypercall',
    ethereum: 'Ethereum',
    base: 'Base',
    arc: 'Arc',
    hyperliquid: 'Hyperliquid',
  })[name] || name;
export const errorText = (e) =>
  e?.code === 4001 || e?.code === 'ACTION_REJECTED'
    ? 'Wallet request cancelled.'
    : e.shortMessage || e.message || 'Request failed.';
export function Updated({ feed }) {
  return feed ? (
    <small className={feed.stale ? 'y-warn' : ''}>
      {feed.stale ? 'Delayed · ' : 'Updated '}
      {new Date(feed.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
    </small>
  ) : null;
}
export function Metrics({ items }) {
  return (
    <div className="y-metrics">
      {items.map(([label, value, note]) => (
        <div className="y-box" key={label}>
          <small>{label}</small>
          <strong>{value}</strong>
          {note && <small>{note}</small>}
        </div>
      ))}
    </div>
  );
}
export function Pair({ label, children }) {
  return (
    <div className="y-pair">
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}
export function Tabs({ items, value, onChange, label }) {
  return (
    <div className="y-pills" role="group" aria-label={label}>
      {items.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}
export function Chart({ points = [], field, format, threshold, title }) {
  const [hover, setHover] = useState(null);
  const id = useId();
  const valid = points.filter((p) => Number.isFinite(p[field]));
  if (valid.length < 2) return <p>History unavailable.</p>;
  const values = valid.map((p) => p[field]);
  if (Number.isFinite(threshold)) values.push(threshold);
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const x = (p) => (500 * (p.t - valid[0].t)) / Math.max(1, valid.at(-1).t - valid[0].t);
  const y = (n) => (hi === lo ? 70 : 130 - (120 * (n - lo)) / (hi - lo));
  const line = valid.map((p) => x(p).toFixed(2) + ',' + y(p[field]).toFixed(2)).join(' ');
  const selected = valid[hover] || valid.at(-1);
  return (
    <div className="y-chart">
      <div>
        <small>{title}</small>
        <b>
          {date(selected.t)} · {format(selected[field])}
        </b>
      </div>
      <svg
        viewBox="0 0 500 140"
        preserveAspectRatio="none"
        role="img"
        aria-label={title}
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const at = (500 * (e.clientX - r.left)) / r.width;
          setHover(valid.findIndex((p) => x(p) >= at));
        }}
      >
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor="var(--accent)" stopOpacity=".25" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon points={'0,140 ' + line + ' 500,140'} fill={'url(#' + id + ')'} />
        <polyline
          points={line}
          stroke="var(--accent)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          fill="none"
        />
        {Number.isFinite(threshold) && (
          <path d={'M0 ' + y(threshold) + 'h500'} stroke="var(--risky)" strokeDasharray="5 4" />
        )}
        <line x1={x(selected)} x2={x(selected)} y1="0" y2="140" stroke="var(--line2)" />
      </svg>
      <div>
        <small>{date(valid[0].t)}</small>
        {Number.isFinite(threshold) && <small className="y-warn">Breakeven {rate(threshold)}</small>}
        <small>{date(valid.at(-1).t)}</small>
      </div>
    </div>
  );
}
export function useRead(load, deps) {
  const [state, set] = useState({});
  const [revision, update] = useState(0);
  useEffect(() => {
    let cancelled = false,
      timer;
    async function read() {
      try {
        const value = await load();
        if (!cancelled) set({ value });
      } catch (e) {
        if (!cancelled) set({ error: errorText(e) });
      }
      if (!cancelled) timer = setTimeout(read, 45000);
    }
    read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [...deps, revision]);
  return { ...state, reload: () => update((x) => x + 1) };
}
