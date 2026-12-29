// Indicators, order lines and hand-drawn lines for the price chart.
export const INDICATORS = ['Volume', 'EMA', 'Bollinger Bands', 'MACD', 'RSI'];
import { chartColors } from './theme.js';

export function ema(values, n) {
  const k = 2 / (n + 1);
  let last;
  return values.map((v, i) => {
    last = i ? v * k + last * (1 - k) : v;
    return i < n - 1 ? null : last;
  });
}
export function bands(values, n = 20, width = 2) {
  return values.map((_, i) => {
    if (i < n - 1) return null;
    const part = values.slice(i - n + 1, i + 1),
      mid = part.reduce((a, b) => a + b, 0) / n,
      dev = Math.sqrt(part.reduce((a, b) => a + (b - mid) ** 2, 0) / n);
    return { mid, high: mid + width * dev, low: mid - width * dev };
  });
}
export function macd(values) {
  const fast = ema(values, 12),
    slow = ema(values, 26);
  const line = values.map((_, i) => (slow[i] == null ? null : fast[i] - slow[i]));
  const start = line.findIndex((v) => v != null);
  if (start < 0) return { line, signal: line };
  const signal = [...Array(start).fill(null), ...ema(line.slice(start), 9)];
  return { line, signal };
}
export function rsi(values, n = 14) {
  let up = 0,
    down = 0;
  return values.map((v, i) => {
    if (!i) return null;
    const change = v - values[i - 1],
      gain = Math.max(change, 0),
      loss = Math.max(-change, 0);
    if (i <= n) {
      up += gain / n;
      down += loss / n;
      if (i < n) return null;
    } else {
      up = (up * (n - 1) + gain) / n;
      down = (down * (n - 1) + loss) / n;
    }
    return down ? 100 - 100 / (1 + up / down) : up ? 100 : 50;
  });
}

// Prices move freely: drag the chart up or down, drag or scroll the price axis. "Auto" fits them again.
// `fit` is the range the chart picks by itself.
function freePrices(chart, candles, box, fit, moved = () => {}) {
  let range = null;
  // The box outlives the chart, which is made again when the colours change.
  const life = new AbortController(),
    { signal } = life;
  const scale = candles.priceScale(),
    auto = document.createElement('button');
  Object.assign(auto, {
    type: 'button',
    className: 'chart-auto',
    textContent: 'Auto',
    title: 'Fit prices',
    hidden: true,
  });
  box.append(auto);
  const apply = (next) => {
    range = next;
    candles.applyOptions({ autoscaleInfoProvider: (base) => (next ? { priceRange: next } : fit(base)) });
    scale.applyOptions({ autoScale: true });
    auto.hidden = !next;
    moved();
  };
  const height = () => box.clientHeight - chart.timeScale().height();
  const seen = () => {
    const { top, bottom } = scale.options().scaleMargins,
      maxValue = candles.coordinateToPrice(height() * top),
      minValue = candles.coordinateToPrice(height() * (1 - bottom));
    return maxValue > minValue ? { minValue, maxValue } : null;
  };
  const spot = (e) => {
    const r = box.getBoundingClientRect(),
      x = e.clientX - r.left,
      y = e.clientY - r.top;
    return {
      y,
      axis: x > r.width - scale.width() && y < height(),
      pane: x <= r.width - scale.width() && y < height(),
    };
  };
  const press = (down) => {
    const at = spot(down);
    if (down.button || down.target === auto || (!at.axis && !at.pane)) return;
    // Fingers scroll the page over the chart, and scale prices on the axis.
    if (at.pane && down.pointerType === 'touch') return;
    const from = seen();
    if (!from) return;
    const { top, bottom } = scale.options().scaleMargins,
      size = from.maxValue - from.minValue,
      each = size / (height() * (1 - top - bottom)),
      middle = (from.maxValue + from.minValue) / 2;
    let moved = false;
    const move = (e) => {
      const dy = e.clientY - down.clientY;
      if (!moved && Math.abs(dy) < 6) return;
      moved = true;
      if (at.pane) return apply({ minValue: from.minValue + dy * each, maxValue: from.maxValue + dy * each });
      const half = (size / 2) * Math.exp(dy / 160);
      apply({ minValue: middle - half, maxValue: middle + half });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  box.addEventListener('pointerdown', press, { signal });
  box.addEventListener(
    'wheel',
    (e) => {
      const at = spot(e),
        from = at.axis && seen();
      if (!from) return;
      e.preventDefault();
      e.stopPropagation();
      const p = candles.coordinateToPrice(at.y),
        by = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) / 400);
      apply({ minValue: p - (p - from.minValue) * by, maxValue: p + (from.maxValue - p) * by });
    },
    { passive: false, capture: true, signal },
  );
  box.addEventListener('dblclick', (e) => spot(e).axis && apply(null), { signal });
  auto.onclick = () => apply(null);
  // Prices are handled here, so the library only moves time.
  chart.applyOptions({
    handleScale: {
      axisPressedMouseMove: { time: true, price: false },
      axisDoubleClickReset: { time: true, price: false },
    },
  });
  apply(null);
  return {
    reset: () => range && apply(null),
    held: () => !!range,
    stop() {
      life.abort();
      auto.remove();
    },
    refit: () => range || apply(null),
    height,
    // Everything in view now, and this price as well.
    show(price) {
      const now = seen();
      if (now) apply({ minValue: Math.min(now.minValue, price), maxValue: Math.max(now.maxValue, price) });
    },
  };
}

// Half the height of a label on the price axis.
const LABEL = 9;
export function chartTools(chart, candles, volume, box, fit = (base) => base()) {
  let kept = [],
    keptKey = '',
    away = null;
  // Lines that matter stay in view, as long as the candles keep enough height to be read.
  const include = (info) => {
    if (!info?.priceRange) return info;
    let { minValue: low, maxValue: high } = info.priceRange;
    const { top: above, bottom: below } = candles.priceScale().options().scaleMargins,
      space = (box.clientHeight - chart.timeScale().height()) * (1 - above - below),
      own = high - low,
      reach = (p) => Math.max(low - p, p - high, 0);
    for (const p of [...kept].sort((a, b) => reach(a) - reach(b))) {
      const bottom = Math.min(low, p),
        top = Math.max(high, p);
      if ((own / (top - bottom)) * space >= 22) [low, high] = [bottom, top];
    }
    return { ...info, priceRange: { minValue: low, maxValue: high } };
  };
  // One that is too far off waits at the edge it lies behind. A click brings it in.
  const tag = document.createElement('button');
  Object.assign(tag, { type: 'button', className: 'chart-away', hidden: true });
  tag.onclick = () => away && prices.show(away.price);
  box.append(tag);
  let placing = 0;
  const place = () => {
    cancelAnimationFrame(placing);
    placing = requestAnimationFrame(() => {
      const y = away && candles.priceToCoordinate(away.price),
        // Just past the edge its own label is still drawn there, so it does not need another one on top.
        out = box.clientHeight && y != null && away && (y < -LABEL || y > prices.height() + LABEL);
      tag.hidden = !out;
      if (!out) return;
      tag.textContent = (y < 0 ? '↑ ' : '↓ ') + away.away;
      tag.classList.toggle('up', y < 0);
      tag.style.right = candles.priceScale().width() + 8 + 'px';
      tag.style.top = y < 0 ? '4px' : prices.height() - 32 + 'px';
    });
  };
  const prices = freePrices(
    chart,
    candles,
    box,
    (base) => include(fit(base)),
    () => place(),
  );
  chart.timeScale().subscribeVisibleLogicalRangeChange(place);
  // Coming back to the page, turning the phone, or the full screen chart.
  const watch = new ResizeObserver(() => {
    prices.refit();
    place();
  });
  watch.observe(box);
  let bars = [],
    on = {},
    series = {},
    lines = [],
    linesKey = '',
    drawn = [],
    drawing = null;
  const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
  const add = (name, scale, color, lineWidth = 1) =>
    (series[name] ??= chart.addLineSeries({
      ...quiet,
      color,
      lineWidth,
      // Lines over the candles must not stretch prices that were set by hand.
      ...(scale ? { priceScaleId: scale } : { autoscaleInfoProvider: (base) => (prices.held() ? null : base()) }),
    }));
  const drop = (name) => {
    if (series[name]) chart.removeSeries(series[name]);
    delete series[name];
  };
  const points = (values) =>
    bars.flatMap((b, i) => (values[i] == null ? [] : [{ time: b.time, value: values[i] }]));

  function layout() {
    const low = ['MACD', 'RSI'].filter((x) => on[x]),
      floor = low.length * 0.2;
    candles.priceScale().applyOptions({ scaleMargins: { top: 0.09, bottom: floor + (on.Volume ? 0.16 : 0.04) } });
    volume.applyOptions({ visible: !!on.Volume });
    volume.priceScale().applyOptions({ scaleMargins: { top: 1 - floor - 0.15, bottom: floor } });
    low.forEach((name, i) => {
      const under = (low.length - 1 - i) * 0.2;
      chart
        .priceScale(name)
        .applyOptions({ scaleMargins: { top: 1 - under - 0.17, bottom: under + 0.01 }, visible: false });
    });
  }
  function draw() {
    const close = bars.map((b) => b.close);
    if (on.EMA) {
      add('ema20', '', chartColors().gold).setData(points(ema(close, 20)));
      add('ema50', '', chartColors().blue).setData(points(ema(close, 50)));
    } else ['ema20', 'ema50'].forEach(drop);
    if (on['Bollinger Bands']) {
      const b = bands(close);
      for (const key of ['high', 'mid', 'low'])
        add('b' + key, '', chartColors().gray).setData(points(b.map((x) => x && x[key])));
    } else ['bhigh', 'bmid', 'blow'].forEach(drop);
    if (on.MACD) {
      const { line, signal } = macd(close);
      series.bars ??= chart.addHistogramSeries({ ...quiet, priceScaleId: 'MACD' });
      series.bars.setData(
        points(line.map((v, i) => (signal[i] == null ? null : v - signal[i]))).map((p) => ({
          ...p,
          color: p.value >= 0 ? chartColors().upSoft : chartColors().downSoft,
        })),
      );
      add('macd', 'MACD', chartColors().gold).setData(points(line));
      add('signal', 'MACD', chartColors().blue).setData(points(signal));
    } else ['bars', 'macd', 'signal'].forEach(drop);
    if (on.RSI) {
      const s = add('rsi', 'RSI', chartColors().gold);
      s.setData(points(rsi(close)));
      if (!s.marks)
        s.marks = [30, 70].map((price) =>
          s.createPriceLine({
            price,
            color: chartColors().faint,
            lineWidth: 1,
            lineStyle: 2,
            title: '',
            axisLabelVisible: false,
          }),
        );
    } else drop('rsi');
    layout();
    place();
  }
  const clear = () => {
    drawn.forEach((s) => chart.removeSeries(s));
    drawn = [];
  };
  return {
    // Before the chart itself is removed.
    stop() {
      watch.disconnect();
      cancelAnimationFrame(placing);
      prices.stop();
      tag.remove();
    },
    // What `fit` wants to see has changed.
    refit: () => prices.refit(),
    // A new market or timeframe: hand-drawn lines belong to the old one.
    setBars(next, same) {
      bars = next;
      if (!same) prices.reset();
      clear();
      draw();
    },
    update(bar) {
      if (!bars.length || bar.time < bars.at(-1).time) return;
      if (bar.time === bars.at(-1).time) bars[bars.length - 1] = bar;
      else bars.push(bar);
      draw();
    },
    show(next) {
      on = next;
      draw();
    },
    // [{ price, title, bad, keep, away }], drawn across the chart. keep: worth a wider price range. away: what to say
    // when it is out of view all the same.
    setLines(next) {
      kept = next.filter((l) => l.keep).map((l) => l.price);
      away = next.find((l) => l.away);
      const near = kept.map((p) => p.toPrecision(4)).join();
      if (near !== keptKey) {
        keptKey = near;
        prices.refit();
      }
      place();
      const key = JSON.stringify(next.map(({ price, title, bad, plain }) => [price, title, bad, plain]));
      if (key === linesKey) return;
      linesKey = key;
      lines.forEach((l) => candles.removePriceLine(l));
      lines = next.map(({ price, title, bad, plain }) =>
        candles.createPriceLine({
          price,
          title,
          color: bad ? chartColors().down : plain ? chartColors().plain : chartColors().up,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          axisLabelTextColor: chartColors().onLabel,
        }),
      );
    },
    get drawn() {
      return drawn.length;
    },
    get drawing() {
      return !!drawing;
    },
    startDrawing: () => (drawing = []),
    stopDrawing: () => (drawing = null),
    clear,
    // Two clicks make a line. Returns true when it is finished.
    click(event) {
      if (!drawing || event.time == null || !event.point) return false;
      const value = candles.coordinateToPrice(event.point.y);
      if (value == null || drawing.some((p) => p.time === event.time)) return false;
      drawing.push({ time: event.time, value });
      if (drawing.length < 2) return false;
      const s = chart.addLineSeries({
        ...quiet,
        color: chartColors().strong,
        lineWidth: 2,
        autoscaleInfoProvider: () => null,
      });
      s.setData(drawing.sort((a, b) => a.time - b.time));
      drawn.push(s);
      drawing = null;
      return true;
    },
  };
}
