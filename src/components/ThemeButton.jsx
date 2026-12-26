import { useSyncExternalStore } from 'react';
import { switchTheme, themeStore } from '../terminal/theme.js';

const SUN =
  'M10 6.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8M10 1.8v1.8M10 16.4v1.8M1.8 10h1.8M16.4 10h1.8M4.2 4.2l1.3 1.3M14.5 14.5l1.3 1.3M4.2 15.8l1.3-1.3M14.5 5.5l1.3-1.3';
const MOON = 'M16.8 11.6A7 7 0 0 1 8.4 3.2a7 7 0 1 0 8.4 8.4Z';

// Names the side it switches to.
export default function ThemeButton() {
  const light = useSyncExternalStore(themeStore.subscribe, themeStore.get) === 'light',
    label = light ? 'Dark mode' : 'Light mode';
  return (
    <button
      type="button"
      className="theme"
      aria-label={label}
      onClick={(e) => switchTheme(e.currentTarget.firstChild)}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" key={label}>
        <path d={light ? MOON : SUN} />
      </svg>
      <span>{label}</span>
    </button>
  );
}
