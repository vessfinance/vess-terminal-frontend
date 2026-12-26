import { useState } from 'react';
import { dayOf } from '../../terminal/format.js';

const HEIGHT = 150;
const moment = (t) =>
  new Date(t)
    .toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    .replace('Sept', 'Sep');
// One value over time, against a level that matters. Hover, touch or the arrow keys read any point of it.
// say: how a value is written. clip: [low, high], so that one wild day does not flatten the rest. fill: from zero up.
export default function Trace({ label, points, level, levelText, say, note = 'Today', down, clip, fill }) {
  const [at, setAt] = useState(null),
    [width, setWidth] = useState(840);
  const low = Math.min(level, ...(clip ? [clip[0]] : points.map((p) => p.v))),
    high = Math.max(level, ...(clip ? [clip[1]] : points.map((p) => p.v))),
    pad = (high - low) * 0.12 || 0.01;
  const from = points[0].t,
    span = points.at(-1).t - from || 1,
    last = points.length - 1;
  const under = fill ? 0 : pad;
  const x = (t) => (t - from) / span,
    y = (v) => (HEIGHT * (high + pad - Math.max(low, Math.min(high, v)))) / (high - low + pad + under);
  const path = points.map((q) => (840 * x(q.t)).toFixed(1) + ' ' + y(q.v).toFixed(1)).join('L');
  // Several points a day get their hour.
  const when = span / last < 20 * 36e5 ? moment : dayOf;
  const p = points[Math.min(at ?? 0, last)],
    left = x(p.t),
    edge = 100 / width;
  const read = (e) => {
    const box = e.currentTarget.getBoundingClientRect(),
      t = from + ((e.clientX - box.left) / box.width) * span;
    setWidth(box.width);
    setAt(points.reduce((best, q, i) => (Math.abs(q.t - t) < Math.abs(points[best].t - t) ? i : best), 0));
  };
  const step = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    setWidth(e.currentTarget.clientWidth);
    setAt((i) => Math.max(0, Math.min(last, i == null ? last : i + (e.key === 'ArrowRight' ? 1 : -1))));
  };
  return (
    <>
      <div
        className={'price' + (down ? ' down' : '')}
        role="group"
        aria-label={label}
        tabIndex={0}
        onPointerMove={read}
        onPointerDown={read}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={step}
      >
        <svg viewBox={'0 0 840 ' + HEIGHT} preserveAspectRatio="none" aria-hidden="true">
          {fill && <path className="fill" d={'M0 ' + HEIGHT + 'L' + path + 'L840 ' + HEIGHT + 'Z'} />}
          <path className="base" d={'M0 ' + y(level) + 'H840'} />
          <path d={'M' + path} />
        </svg>
        {levelText && <span style={{ top: y(level) }}>{levelText}</span>}
        {at != null && (
          <div className="cursor" style={{ left: left * 100 + '%' }}>
            <i style={{ top: y(p.v) }} />
            <span className={left < edge ? 'first' : left > 1 - edge ? 'last' : ''} role="status">
              <b>{say(p.v)}</b> {when(p.t)}
            </span>
          </div>
        )}
      </div>
      <div className="dates">
        <span>{dayOf(from)}</span>
        <span>{note}</span>
      </div>
    </>
  );
}
