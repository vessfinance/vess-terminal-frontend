import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { privacyOn, guardPrivacy } from './privacy/mode.js';
import PrivateView from './privacy/PrivateView.jsx';
import Sidebar from './components/Sidebar.jsx';
import Topbar from './components/Topbar.jsx';
import Notices from './components/Notices.jsx';
import ReviewDialog from './components/ReviewDialog.jsx';
import WalletDialog from './components/WalletDialog.jsx';
import WithdrawalDialog from './components/WithdrawalDialog.jsx';
import FundingDialog from './components/FundingDialog.jsx';
import Yield from './features/Yield.jsx';
import Orders from './features/yield/Orders.jsx';
import Home from './features/Home.jsx';
import CreditNav from './features/credit/CreditNav.jsx';
import Lend from './features/credit/Lend.jsx';
import Borrow from './features/credit/Borrow.jsx';
import PTLoop from './features/credit/PTLoop.jsx';
import Leverage from './features/credit/Leverage.jsx';
import FixedRates from './features/credit/FixedRates.jsx';
import CreditPositions from './features/credit/CreditPositions.jsx';
import Perps from './features/Perps.jsx';
import Options from './features/Options.jsx';
import Swap from './features/Swap.jsx';

const routes = {
  '': 'home',
  '#home': 'home',
  '#positions': 'home',
  '#yield': 'yield',
  '#credit': 'lend',
  '#borrow': 'borrow',
  '#lend': 'lend',
  '#leverage': 'lev',
  '#perps': 'perps',
  '#swap': 'swap',
  '#swap/spot': 'swap',
  '#pt': 'pt',
  '#fixed': 'fixed',
  '#options': 'options',
  '#options/calls': 'options',
  '#options/puts': 'options',
  '#options/ladder': 'options',
};
const titles = {
  home: 'Home',
  credit: 'Credit',
  yield: 'Yield',
  perps: 'Perps',
  options: 'Options',
  swap: 'Swap & Bridge',
};
function currentRoute(previous) {
  if (location.hash === '#portfolio') history.replaceState(null, '', '#home');
  if (!privacyOn && location.hash === '#yield/portfolio') history.replaceState(null, '', '#positions');
  if (privacyOn && /^#yield(?:\/|$)/.test(location.hash)) history.replaceState(null, '', '#credit');
  if (privacyOn && location.hash.startsWith('#credit/')) return { view: 'lend', hash: location.hash };
  const view = location.hash.startsWith('#yield/') ? 'yield' : routes[location.hash];
  return view ? { view, hash: location.hash } : previous || { view: 'home', hash: '' };
}
function sidebarSetting() {
  try {
    const saved = localStorage.getItem('vess-sidebar');
    if (saved) return saved === 'compact';
  } catch {}
  return null;
}
export default function App() {
  const [route, setRoute] = useState(() => currentRoute());
  const { view } = route;
  const section = titles[view] ? view : 'credit';
  const [drawer, setDrawer] = useState(false);
  const [preference, setPreference] = useState(sidebarSetting);
  const compact = preference ?? view === 'perps';
  const [terminal, setTerminal] = useState(null);
  const [failed, setFailed] = useState(false);
  const previous = useRef(null);
  const close = () => setDrawer(false);
  function toggle() {
    setPreference(!compact);
    try {
      localStorage.setItem('vess-sidebar', compact ? 'expanded' : 'compact');
    } catch {}
  }
  useLayoutEffect(() => {
    document.body.dataset.view = view;
    if (privacyOn) {
      window.scrollTo(0, 0);
      return;
    }
    if (!terminal) return;
    const changed = previous.current !== view;
    previous.current = view;
    if (changed || view === 'options' || view === 'yield') window.scrollTo(0, 0);
    terminal.activateView(view, changed);
    if (route.hash === '#positions') document.getElementById('hFunding')?.scrollIntoView();
  }, [terminal, route]);
  useLayoutEffect(() => {
    document.body.classList.toggle('compact', compact);
    document.body.classList.toggle('nav-open', drawer);
    if (drawer) document.querySelector('#side a')?.focus();
  }, [drawer, compact]);
  useEffect(() => {
    const navigate = () => {
      close();
      setRoute(currentRoute);
    };
    const media = matchMedia('(max-width:900px)');
    const escape = (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('nav-open')) {
        close();
        requestAnimationFrame(() => document.getElementById('burger')?.focus());
      }
    };
    window.addEventListener('hashchange', navigate);
    document.addEventListener('keydown', escape);
    media.addEventListener('change', close);
    // Trading controllers bind once after the view elements exist. Keep all tickets
    // mounted so route changes preserve pending actions, drafts and wallet listeners.
    if (!privacyOn)
      import('./terminal/bootstrap.js')
        .then(({ terminal }) => setTerminal(terminal))
        .catch((e) => {
          console.error('Terminal initialization failed', e);
          setFailed(true);
        });
    const stop = guardPrivacy();
    return () => {
      stop();
      window.removeEventListener('hashchange', navigate);
      document.removeEventListener('keydown', escape);
      media.removeEventListener('change', close);
    };
  }, []);
  return (
    <>
      {!privacyOn && (
        <>
          <link rel="preload" href="/api/rates" as="fetch" crossOrigin="anonymous" />
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
          <link
            href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,500;12..96,600;12..96,700;12..96,800&family=JetBrains+Mono:wght@400;500;600&display=swap"
            rel="stylesheet"
          />
          <WalletDialog />
          <WithdrawalDialog />
          <FundingDialog />
        </>
      )}
      <Sidebar section={section} close={close} compact={compact} toggle={toggle} />
      <main className="main tw:min-w-0" inert={drawer}>
        <Topbar title={titles[section]} terminal={terminal} drawer={drawer} open={() => setDrawer(true)} />
        {privacyOn ? (
          <PrivateView
            market={route.hash.split('/')[1]}
            section={route.hash === '#swap/spot' ? 'spot' : section}
          />
        ) : (
          <>
            <ReviewDialog />
            <div className="wrap tw:mx-auto tw:max-w-[1320px] tw:px-7">
              {failed && (
                <p role="alert" className="lv-over">
                  The terminal could not start. Reload the page before trading.
                </p>
              )}
              <Notices />
              <CreditNav view={view} />
              <Home view={view} />
              {view === 'yield' && <Yield hash={route.hash} terminal={terminal} />}
              <Perps view={view} />
              <Options view={view} />
              <Swap view={view} />
              <FixedRates view={view} />
              <PTLoop view={view} />
              <Borrow view={view} refreshQuote={terminal?.refreshBorrowQuote} />
              <Leverage view={view} />
              <Lend view={view} />
              <CreditPositions view={view} />
            </div>
          </>
        )}
      </main>
      {!privacyOn && <Orders />}
      <div id="step" role="status" aria-live="polite"></div>
    </>
  );
}
