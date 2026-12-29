import { useEffect, useRef, useState } from 'react';
import { chartTools, INDICATORS } from '../../terminal/chartTools.js';
import { chartColors } from '../../terminal/theme.js';
import { candles, SPANS } from '../../terminal/optionChart.js';
import { Bone } from '../../components/ui.jsx';
import { day, price } from './common.js';

const DAY = 86400;
const decimals = (p) => Math.max(0, Math.min(8, 4 - Math.floor(Math.log10(p || 1))));
// Candles up to now, then the days until the option ends: the likely range, the strike and an example price to move.
// at: the day of that price, in seconds, when it is before the last one. days: whether another day can be chosen at all.
// note: what it comes to.
export default function PriceChart({
  asset,
  spot,
  exp,
  swing,
  lines,
  target,
  at,
  days,
  note,
  onTarget,
  step,
  span,
  on,
}) {
  const box = useRef(null),
    shade = useRef(null),
    chart = useRef(null),
    now = useRef({});
  const [ready, setReady] = useState(false),
    [state, setState] = useState('loading'),
    [ohlc, setOhlc] = useState(null);
  now.current = { spot, exp, swing, lines, target, at, note, step };
  // A point on the chart as a price and a day. Close to the end it is the last day.
  const aimAt = (x, y) => {
    const api = chart.current,
      seen = api && place(api, now.current),
      p = api?.bars.coordinateToPrice(y);
    if (!seen || !onTarget || !(p > 0)) return;
    const value = Math.min(spot * 5, Math.max(step, Math.round(p / step) * step));
    if (!days) return onTarget(value);
    const last = api.list.at(-1).time,
      wanted = last + ((exp - last) * (x - seen.x0)) / (seen.x1 - seen.x0),
      left = Math.round((exp - wanted) / DAY);
    onTarget(value, left < 1 ? null : dayBefore(left));
  };
  // Whole days before the end, and never one that has passed.
  const dayBefore = (left) => {
    const n = Math.min(left, Math.floor((exp - Date.now() / 1000) / DAY));
    return n > 0 ? exp - n * DAY : null;
  };
  now.current.aimAt = aimAt;

  useEffect(() => {
    let dead = false,
      api,
      frame,
      sized;
    import('lightweight-charts').then(
      ({ createChart }) => {
        if (dead) return;
        const { fontFamily } = getComputedStyle(box.current);
        const c = createChart(box.current, {
          autoSize: true,
          layout: {
            background: { type: 'solid', color: 'transparent' },
            textColor: chartColors().text,
            fontFamily,
            fontSize: 13,
          },
          grid: { vertLines: { visible: false }, horzLines: { color: chartColors().grid } },
          rightPriceScale: { borderVisible: false },
          crosshair: { mode: 0 },
          handleScroll: { vertTouchDrag: false },
          timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
        });
        const bars = c.addCandlestickSeries({
          upColor: chartColors().up,
          downColor: chartColors().down,
          borderVisible: false,
          wickUpColor: chartColors().up,
          wickDownColor: chartColors().down,
          priceLineVisible: false,
        });
        const volume = c.addHistogramSeries({
          priceFormat: { type: 'volume' },
          priceScaleId: '',
          lastValueVisible: false,
          priceLineVisible: false,
        });
        // Empty steps that make room for the days ahead.
        const ahead = c.addLineSeries({
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
        });
        // The strike, the range and the dragged price stay in the picture.
        const fit = (base) => {
          const info = base(),
            { spot: s, swing: w, lines: marks, target: t } = now.current;
          const all = [s * Math.exp(w), s * Math.exp(-w), t, ...marks.map((l) => l.price)].filter((v) => v > 0);
          if (!info?.priceRange) return info;
          const { minValue, maxValue } = info.priceRange;
          return {
            ...info,
            priceRange: { minValue: Math.min(minValue, ...all), maxValue: Math.max(maxValue, ...all) },
          };
        };
        api = chart.current = {
          c,
          bars,
          volume,
          ahead,
          tools: chartTools(c, bars, volume, box.current, fit),
          list: [],
          steps: 0,
        };
        c.subscribeCrosshairMove((e) => setOhlc(e.seriesData?.get(bars) || null));
        // A click in the days ahead brings the example there.
        c.subscribeClick(({ point }) => {
          const seen = point && place(api, now.current);
          if (seen?.whole && point.x > seen.x0) now.current.aimAt(point.x, point.y);
        });
        // The library has no event for a moved price scale, so the drawing on top follows it frame by frame.
        let key = '';
        const follow = () => {
          frame = requestAnimationFrame(follow);
          const next = place(api, now.current);
          if (!next || next.key === key) return;
          key = next.key;
          paint(shade.current, next, now.current);
        };
        follow();
        // A turned phone or a narrower window shows the same days.
        let width = 0;
        sized = new ResizeObserver(([e]) => {
          if (width && e.contentRect.width !== width) api.view?.();
          width = e.contentRect.width;
        });
        sized.observe(box.current);
        setReady(true);
      },
      () => setState('failed'),
    );
    return () => {
      dead = true;
      cancelAnimationFrame(frame);
      sized?.disconnect();
      api?.tools.stop();
      api?.c.remove();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const api = chart.current;
    if (!ready || !api) return;
    let dead = false,
      again;
    const load = (first) =>
      candles(asset, span).then(
        (list) => {
          if (dead || !chart.current) return;
          if (!list.length) return setState('none');
          const every = SPANS[span] / 1000,
            last = list.at(-1).time,
            digits = decimals(list.at(-1).close);
          const steps = Math.min(900, Math.max(2, Math.round((exp - last) / every)));
          // A copy: the live price below moves the last candle, and the loaded list is shared.
          api.list = list.map((b) => ({ ...b }));
          api.asset = asset;
          api.steps = steps;
          api.whole = last + steps * every >= exp - every;
          api.bars.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
          api.bars.setData(list);
          api.volume.setData(
            list.map((b) => ({
              time: b.time,
              value: b.volume,
              color: b.close >= b.open ? chartColors().upSoft : chartColors().downSoft,
            })),
          );
          api.ahead.setData(Array.from({ length: steps }, (_, i) => ({ time: last + (i + 1) * every })));
          api.tools.setBars(
            list.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })),
            !first,
          );
          if (first) {
            // Past and future in one view, with the past a little wider.
            const ahead = Math.min(steps, 420);
            const past = Math.min(list.length, Math.max(70, Math.min(steps, 260) * 1.6));
            api.view = () =>
              api.c.timeScale().setVisibleLogicalRange({
                from: list.length - past,
                to: list.length + ahead + (past + ahead) * 0.21,
              });
            api.view();
          }
          setState('');
        },
        () => {
          if (dead) return;
          setState('failed');
          again = setTimeout(() => load(first), 8000);
        },
      );
    setState('loading');
    load(true);
    const timer = setInterval(() => load(false), 60000);
    return () => {
      dead = true;
      clearTimeout(again);
      clearInterval(timer);
    };
  }, [ready, asset, span, exp]);
  useEffect(() => {
    if (ready) chart.current?.tools.show(on);
  }, [ready, on]);
  useEffect(() => {
    if (ready) chart.current?.tools.setLines(lines);
  }, [ready, JSON.stringify(lines)]);
  // The newest candle follows the live price.
  useEffect(() => {
    const api = chart.current,
      last = api?.list.at(-1);
    // Right after a switch the old asset's candles are still here, with the new asset's price.
    if (!last || !(spot > 0) || state || api.asset !== asset) return;
    Object.assign(last, { close: spot, high: Math.max(last.high, spot), low: Math.min(last.low, spot) });
    const { time, open, high, low, close } = last;
    api.bars.update({ time, open, high, low, close });
  }, [spot, state, asset]);

  // The prices on the side make room for the example, but hold still while it is being dragged.
  const dragging = useRef(false);
  const settle = () => {
    dragging.current = false;
    chart.current?.tools.refit();
  };
  useEffect(() => {
    if (ready && !dragging.current) settle();
  }, [ready, target]);
  const drag = (e) => {
    if (e.type === 'pointerdown') {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragging.current = true;
    } else if (!e.buttons) return;
    const { left, top } = box.current.getBoundingClientRect(),
      room = shade.current.clientHeight;
    aimAt(e.clientX - left, Math.max(20, Math.min(room - 20, e.clientY - top)));
  };
  const nudge = (e) => {
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    if (days && /Left|Right/.test(e.key)) {
      const left = Math.round((exp - (at ?? exp)) / DAY) - by;
      return onTarget(target, left < 1 ? null : dayBefore(left));
    }
    onTarget(Math.max(step, target + by * step), at);
  };
  const f = (v) => price(v).slice(1);
  return (
    <div className="candles">
      <div ref={box} className="candles-box" role="img" aria-label={asset + ' price'} />
      <div ref={shade} className="candles-over">
        <svg aria-hidden="true">
          <path className="cone" />
          <path className="edge" />
          <path className="edge" />
        </svg>
        {onTarget && (
          <button
            type="button"
            className={'aim' + (days ? ' any' : '')}
            hidden
            role="slider"
            aria-label={'Example price for ' + asset}
            aria-valuenow={target}
            aria-valuetext={price(target) + (at ? ', sold on ' : ' on ') + day(at ?? exp)}
            onPointerDown={drag}
            onPointerMove={drag}
            onLostPointerCapture={settle}
            onKeyDown={nudge}
          >
            {price(target)}
            {note && <span>{note}</span>}
          </button>
        )}
      </div>
      {ohlc && (
        <p className="candles-ohlc">
          O {f(ohlc.open)} H {f(ohlc.high)} L {f(ohlc.low)} C {f(ohlc.close)}
        </p>
      )}
      {state === 'loading' && (
        <>
          <Bone kind="bars" />
          <span className="sr-only" role="status">
            Loading prices.
          </span>
        </>
      )}
      {state && state !== 'loading' && (
        <p className="candles-note" role="status">
          {state === 'none' ? 'No price history for ' + asset + '.' : 'Prices could not be loaded. Trying again.'}
        </p>
      )}
    </div>
  );
}

function place({ c, bars, list, steps, whole }, { spot, exp, swing, target, at, note }) {
  if (!list.length || !(spot > 0)) return null;
  const scale = c.timeScale(),
    first = list.length - 1;
  const x0 = scale.logicalToCoordinate(first),
    x1 = scale.logicalToCoordinate(first + steps);
  const y = (p) => bars.priceToCoordinate(p);
  const aim = y(target),
    size = [scale.width(), y(spot * Math.exp(swing)), y(spot * Math.exp(-swing)), y(spot)];
  if (x0 == null || x1 == null || size.some((v) => v == null)) return null;
  const last = list.at(-1).time,
    xa = at ? x0 + (x1 - x0) * Math.max(0, Math.min(1, (at - last) / (exp - last))) : x1;
  return {
    x0,
    x1,
    xa,
    y,
    aim,
    whole,
    width: scale.width(),
    key: [x0, x1, xa, aim, note, whole, ...size].map((v) => (typeof v === 'number' ? v.toFixed(1) : v)).join(),
  };
}
function paint(root, { x0, x1, xa, y, aim, whole, width }, { spot, swing }) {
  if (!root) return;
  const [cone, edge, chosen] = root.querySelectorAll('path');
  let up = '',
    down = '';
  for (let i = 0; i <= 24; i++) {
    const x = (x0 + ((x1 - x0) * i) / 24).toFixed(1),
      g = swing * Math.sqrt(i / 24);
    up += (i ? 'L' : 'M') + x + ' ' + y(spot * Math.exp(g)).toFixed(1);
    down = 'L' + x + ' ' + y(spot * Math.exp(-g)).toFixed(1) + down;
  }
  cone.setAttribute('d', whole ? up + down + 'Z' : '');
  edge.setAttribute('d', whole ? `M${x1.toFixed(1)} 0V4000` : '');
  chosen.setAttribute('d', whole && xa !== x1 ? `M${xa.toFixed(1)} 0V4000` : '');
  root.style.width = width + 'px';
  const button = root.querySelector('button');
  if (!button) return;
  button.hidden = !whole || aim == null || xa > width - 4 || xa < 0;
  // The label stays whole, also when its day is close to the edge.
  const half = button.offsetWidth / 2 + 2;
  button.style.left = Math.max(half, Math.min(width - half, xa)) + 'px';
  button.style.top = aim + 'px';
}
export { INDICATORS };
