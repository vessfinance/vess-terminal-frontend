import Logo from './Logo.jsx';
import ThemeButton from './ThemeButton.jsx';

const LINKS = [
  ['home', '#home', 'Home', 'M3 9.5 10 4l7 5.5V17H3z'],
  ['yield', '#yield', 'Yield', 'M3 5h14M5 10h10M7.5 15h5'],
  ['credit', '#credit', 'Credit', 'M10 3v14M5 7l5-4 5 4M5 13l5 4 5-4'],
  ['perps', '#perps', 'Perps', 'M3 14l4.5-5 3.5 3L17 5'],
  ['options', '#options', 'Options', 'M3 13h6l5-8h3'],
  ['swap', '#swap', 'Swap & Bridge', 'M4 7h12l-3-3M16 13H4l3 3'],
];

// Icons only. Labels appear when the rail is hovered or focused. On phones it is a bottom bar.
export default function Sidebar({ section }) {
  return (
    <aside className="side" id="side" aria-label="Sections">
      <a className="logo" aria-label="Vess home" href="#home">
        <Logo />
        <span>Vess</span>
      </a>
      <nav className="side-nav">
        {LINKS.map(([key, href, label, path]) => (
          <a
            key={key}
            href={href}
            data-view={key}
            aria-label={label}
            className={section === key ? 'on' : ''}
            aria-current={section === key ? 'page' : undefined}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d={path} />
            </svg>
            <span>{label}</span>
          </a>
        ))}
      </nav>
      <ThemeButton />
    </aside>
  );
}
