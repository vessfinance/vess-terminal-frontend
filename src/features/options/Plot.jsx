import { useEffect, useRef, useState } from 'react';

const TOP = 14,
  BOTTOM = 30,
  RIGHT = 58;
function useWidth(ref) {
  const [width, set] = useState(840);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => set(Math.round(e.contentRect.width)));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);
  return width;
}
export function ticks(low, high, count) {
  const unit = 10 ** Math.floor(Math.log10(high - low || 1)),
    gap = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10].map((m) => m * unit).find((g) => (high - low) / g <= count) || unit;
  const out = [];
  for (let v = Math.ceil(low / gap - 1e-9) * gap; v <= high + gap * 1e-6; v += gap)
    out.push(Math.abs(v) < gap / 1e6 ? 0 : v);
  return out;
}
// Lines or paired bars on one axis, with a line that follows the pointer and says every value.
export default function Plot({ label, lines = [], bars, marks = [], x: xText, y: yText, zero, xTicks, area }) {
  const box = useRef(null),
    width = useWidth(box),
    [at, setAt] = useState(null);
  const height = 330;
  const points = bars
    ? bars.flatMap((b) => [
        [b.k, b.C],
        [b.k, -b.P],
      ])
    : lines.flatMap((l) => l.points);
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const pad = bars ? (Math.max(...xs) - Math.min(...xs)) * 0.03 || 1 : 0;
  const x0 = Math.min(...xs) - pad,
    x1 = Math.max(...xs) + pad;
  let y0 = Math.min(...ys, ...(zero || bars ? [0] : [])),
    y1 = Math.max(...ys, ...(zero || bars ? [0] : []));
  const room = (y1 - y0 || 1) * 0.08;
  y0 -= room;
  y1 += room;
  const inner = width - RIGHT;
  const X = (v) => ((v - x0) / (x1 - x0 || 1)) * inner,
    Y = (v) => TOP + ((y1 - v) / (y1 - y0)) * (height - TOP - BOTTOM);
  const path = (list) =>
    list.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
  const stops = [...new Set(xs)].sort((a, b) => a - b);
  const near = (v) => stops.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  const point = (e) => {
    const r = box.current.getBoundingClientRect();
    setAt(near(x0 + ((e.clientX - r.left) / inner) * (x1 - x0)));
  };
  const step = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = at == null ? Math.floor(stops.length / 2) : stops.indexOf(at) + (e.key === 'ArrowRight' ? 1 : -1);
    setAt(stops[Math.max(0, Math.min(stops.length - 1, i))]);
  };
  const thick = bars && Math.max(3, Math.min(18, (inner / Math.max(1, stops.length)) * 0.55));
  const bar = bars && at != null && bars.find((b) => b.k === at);
  // Each line answers with its closest point, so two lines with different steps both speak.
  const values =
    at == null
      ? []
      : bars
        ? [
            { name: 'Calls', tone: 'main', value: bar?.C || 0 },
            { name: 'Puts', tone: 'warm', value: bar?.P || 0 },
          ]
        : lines.map((l) => {
            const p = l.points.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
            return { name: l.name, tone: l.tone, value: p[1], p };
          });
  const names = bars
    ? [
        ['Calls', 'main'],
        ['Puts', 'warm'],
      ]
    : lines.map((l) => [l.name, l.tone]);
  const wide = xText(stops[0] ?? 0).length > 7 ? 110 : 80;
  const bottom = xTicks || ticks(x0, x1, Math.max(2, Math.floor(inner / wide)));
  return (
    <div className="opt-plot">
      {names.length > 1 && (
        <p className="keys">
          {names.map(([name, tone]) => (
            <span key={name} className={tone}>
              {name}
            </span>
          ))}
        </p>
      )}
      <div
        className="plot-box"
        ref={box}
        tabIndex={0}
        role="img"
        aria-label={label}
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={step}
      >
        <svg width={width} height={height} aria-hidden="true">
          {ticks(y0, y1, 5).map((v) => (
            <g key={v}>
              <path className={v === 0 && (zero || bars) ? 'base' : 'grid'} d={`M0 ${Y(v)}H${inner}`} />
              <text x={width} y={Y(v) + 5} textAnchor="end">
                {yText(bars ? Math.abs(v) : v)}
              </text>
            </g>
          ))}
          {bottom.map((v) => (
            <text key={v} x={Math.max(22, Math.min(inner - 22, X(v)))} y={height - 6} textAnchor="middle">
              {xText(v)}
            </text>
          ))}
          {marks
            .filter((m) => m.x >= x0 && m.x <= x1)
            .map((m, i) => (
              <g key={m.name}>
                <path className="mark-line" d={`M${X(m.x)} ${TOP}V${height - BOTTOM}`} />
                <text
                  className="mark-name"
                  x={X(m.x) + (X(m.x) > inner - 130 ? -7 : 7)}
                  y={TOP + 12 + i * 19}
                  textAnchor={X(m.x) > inner - 130 ? 'end' : 'start'}
                >
                  {m.name}
                </text>
              </g>
            ))}
          {area && lines[0] && (
            <path
              className="fill"
              d={
                path(lines[0].points) +
                `L${X(lines[0].points.at(-1)[0])} ${Y(0)}L${X(lines[0].points[0][0])} ${Y(0)}Z`
              }
            />
          )}
          {bars?.map((b) => (
            <g key={b.k} className={at != null && at !== b.k ? 'dim' : ''}>
              {b.C > 0 && (
                <rect
                  className="main"
                  x={X(b.k) - thick / 2}
                  y={Y(b.C)}
                  width={thick}
                  height={Math.max(1, Y(0) - Y(b.C) - 1)}
                  rx="2"
                />
              )}
              {b.P > 0 && (
                <rect
                  className="warm"
                  x={X(b.k) - thick / 2}
                  y={Y(0) + 1}
                  width={thick}
                  height={Math.max(1, Y(-b.P) - Y(0) - 1)}
                  rx="2"
                />
              )}
            </g>
          ))}
          {[...lines].reverse().map((l) => (
            <path key={l.name} className={'line ' + l.tone} d={path(l.points)} />
          ))}
          {at != null && <path className="cross" d={`M${X(at)} ${TOP}V${height - BOTTOM}`} />}
          {values.map(
            (v) => v.p && <circle key={v.name} className={v.tone} cx={X(v.p[0])} cy={Y(v.p[1])} r="4.5" />,
          )}
        </svg>
        {at != null && (
          <div
            className="tip"
            role="status"
            style={X(at) > inner / 2 ? { right: width - X(at) + 12 } : { left: X(at) + 12 }}
          >
            <small>{xText(at, true)}</small>
            {values.map((v) => (
              <span key={v.name} className={v.tone}>
                {v.name} <b>{yText(v.value, true)}</b>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
