export default function CreditNav({ view }) {
  return (
    <>
      <nav
        className="market-nav"
        id="creditNav"
        aria-label="Credit markets"
        hidden={view !== 'lend' && view !== 'borrow' && view !== 'pt' && view !== 'lev' && view !== 'fixed'}
      >
        <a href="#lend" aria-current={view === 'lend' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 19V8m0 0l-4 4m4-4l4 4M5 5h14" />
          </svg>
          Lend
        </a>
        <a href="#borrow" aria-current={view === 'borrow' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" />
          </svg>
          Borrow
        </a>
        <a href="#pt" aria-current={view === 'pt' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="13" r="7" />
            <path d="M12 9.5V13l2.5 1.5M9.5 3h5" />
          </svg>
          PT Loop
        </a>
        <a href="#leverage" aria-current={view === 'lev' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 17l5-5 4 4 7-8M15 8h5v5" />
          </svg>
          Leverage
        </a>
        <a href="#fixed" aria-current={view === 'fixed' ? 'page' : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="4" y="5" width="16" height="15" rx="2" />
            <path d="M4 10h16M9 3v4M15 3v4M9 15l2 2 4-4" />
          </svg>
          Fixed Rates
        </a>
      </nav>
    </>
  );
}
