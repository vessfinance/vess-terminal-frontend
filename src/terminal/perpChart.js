export const TF_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
export const bar = (k) => ({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c });
export const vbar = (k) => ({
  time: Math.floor(k.t / 1000),
  value: +k.v,
  color: +k.c >= +k.o ? 'rgba(75,210,156,.35)' : 'rgba(255,129,141,.35)',
});
export const decOf = (px) => Math.max(0, Math.min(6, 4 - Math.floor(Math.log10(px || 1)))); // 5 significant figures
const localT = (t) => new Date(t * 1000);

export function createPerpChart(LightweightCharts, element, legend) {
  const theme = getComputedStyle(element);
  const buy = theme.getPropertyValue('--buy').trim();
  const sell = theme.getPropertyValue('--sell').trim();
  const tv = LightweightCharts.createChart(element, {
    autoSize: true,
    layout: {
      background: { type: 'solid', color: 'transparent' },
      textColor: theme.getPropertyValue('--mute').trim(),
      fontFamily: 'JetBrains Mono, monospace',
      fontSize: 11,
    },
    grid: { vertLines: { color: 'rgba(255,255,255,.035)' }, horzLines: { color: 'rgba(255,255,255,.035)' } },
    rightPriceScale: { borderColor: 'rgba(255,255,255,.08)' },
    crosshair: { mode: 0 },
    timeScale: {
      borderColor: 'rgba(255,255,255,.08)',
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (t, type) =>
        localT(t).toLocaleString(
          undefined,
          type < 3 ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hour12: false },
        ),
    },
    localization: {
      timeFormatter: (t) =>
        localT(t).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }),
    },
  });
  const tvC = tv.addCandlestickSeries({
    upColor: buy,
    downColor: sell,
    borderVisible: false,
    wickUpColor: buy,
    wickDownColor: sell,
  });
  tvC.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.24 } });
  const tvV = tv.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    lastValueVisible: false,
    priceLineVisible: false,
  });
  tvV.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  tv.subscribeCrosshairMove((e) => legend(e.seriesData?.get(tvC)));
  return { tv, tvC, tvV };
}

export function drawCandles({ tv, tvC, tvV }, c, chartDec) {
  tvC.applyOptions({ priceFormat: { type: 'price', precision: chartDec, minMove: 10 ** -chartDec } });
  tvC.setData(c);
  tvV.setData(
    c[0].v != null
      ? c.map((k) => ({
          time: k.time,
          value: k.v,
          color: k.close >= k.open ? 'rgba(75,210,156,.35)' : 'rgba(255,129,141,.35)',
        }))
      : [],
  );
  tv.timeScale().setVisibleLogicalRange({ from: c.length - 120, to: c.length + 4 });
}

export function bookDepth(levels) {
  const N = 11,
    cum = (l) => {
      let t = 0;
      return l.slice(0, N).map((x) => ({ ...x, tot: (t += +x.sz) }));
    };
  const bids = cum(levels[0]),
    asks = cum(levels[1]),
    max = Math.max(bids.at(-1)?.tot || 0, asks.at(-1)?.tot || 0) || 1;

  return { bids, asks, max };
}
