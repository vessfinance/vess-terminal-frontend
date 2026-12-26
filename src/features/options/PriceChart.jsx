import { useEffect, useRef, useState } from 'react';
import { chartTools, INDICATORS } from '../../terminal/chartTools.js';
import { chartColors } from '../../terminal/theme.js';
import { candles, SPANS } from '../../terminal/optionChart.js';
import { Bone } from '../../components/ui.jsx';
import { price } from './common.js';

const decimals = (p) => Math.max(0, Math.min(8, 4 - Math.floor(Math.log10(p || 1))));
// Candles up to now, then the days until the option ends: the likely range, the strike and a price you can drag.
export default function PriceChart({ asset, spot, exp, swing, put, lines, target, onTarget, step, span, on }) {
  const box = useRef(null),
    shade = useRef(null),
    chart = useRef(null),
    now = useRef({});
  const [ready, setReady] = useState(false),
    [state, setState] = useState('loading'),
    [ohlc, setOhlc] = useState(null);
  now.current = { spot, exp, swing, put, lines, target, step, onTarget };

  useEffect(() => {
    let dead = false,
      api,
      frame;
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
        setReady(true);
      },
      () => setState('failed'),
    );
    return () => {
      dead = true;
      cancelAnimationFrame(frame);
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
          api.list = list;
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
            api.c.timeScale().setVisibleLogicalRange({
              from: list.length - past,
              to: list.length + ahead + (past + ahead) * 0.21,
            });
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
    if (!last || !(spot > 0) || state) return;
    Object.assign(last, { close: spot, high: Math.max(last.high, spot), low: Math.min(last.low, spot) });
    const { time, open, high, low, close } = last;
    api.bars.update({ time, open, high, low, close });
  }, [spot, state]);

  const drag = (e) => {
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.buttons) return;
    const y = e.clientY - box.current.getBoundingClientRect().top,
      p = chart.current?.bars.coordinateToPrice(y);
    if (p > 0) onTarget(Math.max(step, Math.round(p / step) * step));
  };
  const nudge = (e) => {
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    onTarget(Math.max(step, target + by * step));
  };
  const f = (v) => price(v).slice(1);
  return (
    <div className="candles">
      <div ref={box} className="candles-box" role="img" aria-label={asset + ' price'} />
      <div ref={shade} className="candles-over">
        <svg aria-hidden="true">
          <path className="cone" />
          <path className="edge" />
        </svg>
        {onTarget && (
          <button
            type="button"
            className="aim"
            hidden
            role="slider"
            aria-label={asset + ' price when the option ends'}
            aria-valuenow={target}
            aria-valuetext={price(target)}
            onPointerDown={drag}
            onPointerMove={drag}
            onKeyDown={nudge}
          >
            {price(target)}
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

function place({ c, bars, list, steps, whole }, { spot, swing, target }) {
  if (!list.length || !(spot > 0)) return null;
  const scale = c.timeScale(),
    first = list.length - 1;
  const x0 = scale.logicalToCoordinate(first),
    x1 = scale.logicalToCoordinate(first + steps);
  const y = (p) => bars.priceToCoordinate(p);
  const aim = y(target),
    size = [scale.width(), y(spot * Math.exp(swing)), y(spot * Math.exp(-swing)), y(spot)];
  if (x0 == null || x1 == null || size.some((v) => v == null)) return null;
  return {
    x0,
    x1,
    y,
    aim,
    whole,
    width: scale.width(),
    key: [x0, x1, aim, whole, ...size].map((v) => (typeof v === 'number' ? v.toFixed(1) : v)).join(),
  };
}
function paint(root, { x0, x1, y, aim, whole, width }, { spot, swing }) {
  if (!root) return;
  const [cone, edge] = root.querySelectorAll('path');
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
  root.style.width = width + 'px';
  const button = root.querySelector('button');
  if (!button) return;
  button.hidden = !whole || aim == null || x1 > width - 4 || x1 < 0;
  button.style.left = x1 + 'px';
  button.style.top = aim + 'px';
}
export { INDICATORS };
