import { privacyOn } from '../privacy/mode.js';

export default function Sidebar({ section, close, compact, toggle }) {
  const label = compact ? 'Expand sidebar' : 'Collapse sidebar';
  return (
    <>
      <aside
        onClick={(event) => {
          if (event.target.closest('a')) close();
        }}
        className="side tw:fixed tw:inset-y-0 tw:left-0 tw:z-40 tw:flex tw:flex-col tw:py-5 tw:px-[14px]"
        id="side"
        aria-label="Sections"
      >
        <div className="side-header">
          <a className="logo" aria-label="Vess home" href="#home">
            <img src="/vess-logo.jpg" width="42" height="42" alt="" />
            <span>Vess</span>
          </a>
          <button
            type="button"
            className="rail-toggle"
            id="railToggle"
            aria-controls="side"
            aria-label={label}
            title={label}
            onClick={toggle}
            aria-expanded={!compact}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="2" y="3" width="20" height="18" rx="3" />
              <path d="M9 4v16m8-11-3 3 3 3" />
            </svg>
          </button>
          <button type="button" className="drawer-close" aria-label="Close menu" onClick={close}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M3 3l12 12M15 3L3 15" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <nav className="side-nav tw:flex tw:flex-col tw:gap-0.5">
          <a
            aria-label="Home"
            title="Home"
            href="#home"
            data-view="home"
            className={section === 'home' ? 'on' : ''}
            aria-current={section === 'home' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 11l8-6 8 6v8a1 1 0 01-1 1h-4v-6h-6v6H5a1 1 0 01-1-1z" />
            </svg>
            <span>Home</span>
          </a>
          <a
            aria-label="Credit"
            title="Credit"
            href="#credit"
            data-view="credit"
            className={section === 'credit' ? 'on' : ''}
            aria-current={section === 'credit' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="3" />
              <path d="M2 10h20M6 15h4" />
            </svg>
            <span>Credit</span>
          </a>
          {!privacyOn && (
            <a
              aria-label="Yield"
              title="Yield"
              href="#yield"
              data-view="yield"
              className={section === 'yield' ? 'on' : ''}
              aria-current={section === 'yield' ? 'page' : undefined}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 20h16M12 20v-7M12 13C6 13 4 10 4 6c5 0 8 2 8 7ZM12 11c0-5 3-8 9-8 0 5-3 8-9 8Z" />
              </svg>
              <span>Yield</span>
            </a>
          )}
          <a
            aria-label="Perps"
            title="Perps"
            href="#perps"
            data-view="perps"
            className={section === 'perps' ? 'on' : ''}
            aria-current={section === 'perps' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 19V5m0 14h16" />
              <path d="M8 15l3-4 3 2 4-6" />
            </svg>
            <span>Perps</span>
          </a>
          <a
            aria-label="Options"
            title="Options"
            href="#options"
            data-view="options"
            className={section === 'options' ? 'on' : ''}
            aria-current={section === 'options' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 18h16" />
              <path d="M6 14l4-6 4 4 4-6" />
              <circle cx="18" cy="6" r="1.5" />
            </svg>
            <span>Options</span>
          </a>
          <a
            aria-label="Swap &amp; Bridge"
            title="Swap &amp; Bridge"
            href="#swap"
            data-view="swap"
            className={section === 'swap' ? 'on' : ''}
            aria-current={section === 'swap' ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 7h11m0 0l-3.5-3.5M18 7l-3.5 3.5" />
              <path d="M17 17H6m0 0l3.5 3.5M6 17l3.5-3.5" />
            </svg>
            <span>Swap &amp; Bridge</span>
          </a>
        </nav>
      </aside>
      <div className="scrim" id="scrim" onClick={close}></div>
    </>
  );
}
