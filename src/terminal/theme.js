// Dark unless light was chosen. The choice stays in this browser. CSS does the rest through data-theme on <html>.
const KEY = 'vess-theme';
const listeners = new Set();
const saved = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
let turning;
let theme = saved() === 'light' ? 'light' : 'dark';
const apply = () => (document.documentElement.dataset.theme = theme);
apply();

export const themeStore = {
  get: () => theme,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
// `from` is the button, where the new colours start.
export function switchTheme(from) {
  theme = theme === 'light' ? 'dark' : 'light';
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* it still lasts until the page is closed */
  }
  const change = () => {
    apply();
    listeners.forEach((fn) => fn());
  };
  // The new colours spread over the whole page from the button, instead of every part changing on its own.
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
  const root = document.documentElement,
    box = from?.getBoundingClientRect?.(),
    x = box ? box.left + box.width / 2 : 0,
    y = box ? box.top + box.height / 2 : innerHeight;
  root.style.setProperty('--turn-x', x + 'px');
  root.style.setProperty('--turn-y', y + 'px');
  root.style.setProperty('--turn-r', Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 'px');
  root.classList.add('turning');
  const turn = (turning = document.startViewTransition(change));
  // A second click takes over from the first one.
  turn.finished.catch(() => {}).finally(() => turn === turning && root.classList.remove('turning'));
}

// Charts are drawn on a canvas, which cannot read CSS variables.
const CHART = {
  dark: {
    up: '#8fdcb8',
    down: '#e58f78',
    upSoft: 'rgba(143,220,184,.35)',
    downSoft: 'rgba(229,143,120,.32)',
    text: 'rgba(242,244,240,.62)',
    grid: 'rgba(242,244,240,.07)',
    gray: 'rgba(242,244,240,.55)',
    faint: 'rgba(242,244,240,.25)',
    plain: '#c9cec8',
    strong: '#f2f4f0',
    onLabel: '#151816',
    gold: '#e3c98f',
    blue: '#9cc4e6',
  },
  light: {
    up: '#2a8f65',
    down: '#c4573a',
    upSoft: 'rgba(42,143,101,.3)',
    downSoft: 'rgba(196,87,58,.28)',
    text: 'rgba(19,25,22,.66)',
    grid: 'rgba(19,25,22,.08)',
    gray: 'rgba(19,25,22,.45)',
    faint: 'rgba(19,25,22,.25)',
    plain: '#59625d',
    strong: '#131916',
    onLabel: '#ffffff',
    gold: '#a87a1e',
    blue: '#3576ad',
  },
};
export const chartColors = () => CHART[theme];
