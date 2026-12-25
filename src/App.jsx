import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import Sidebar from './components/Sidebar.jsx';
import Guard from './components/Guard.jsx';
import Topbar from './components/Topbar.jsx';
import Notices from './components/Notices.jsx';
import ReviewDialog from './components/ReviewDialog.jsx';
import WalletDialog from './components/WalletDialog.jsx';
import WithdrawalDialog from './components/WithdrawalDialog.jsx';
import FundingDialog from './components/FundingDialog.jsx';
import Yield from './features/Yield.jsx';
import Orders from './features/yield/Orders.jsx';
import Home from './features/home/Home.jsx';
import CreditNav from './features/credit/CreditNav.jsx';
import Lend from './features/credit/Lend.jsx';
import Borrow from './features/credit/Borrow.jsx';
import Multiply from './features/credit/Multiply.jsx';
import Perps from './features/Perps.jsx';
import Options from './features/options/Options.jsx';
import Swap from './features/Swap.jsx';

const routes = {
  '': 'home',
  '#home': 'home',
  '#yield': 'yield',
  '#credit': 'lend',
  '#borrow': 'borrow',
  '#lend': 'lend',
  '#leverage': 'lev',
  '#perps': 'perps',
  '#swap': 'swap',
  '#pt': 'pt',
  '#fixed': 'lend',
  '#options': 'options',
  '#options/down': 'options',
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
// One calm column. Only the options chain needs the wider desk.
const CALM = new Set(['home', 'yield', 'lend', 'borrow', 'lev', 'pt', 'swap', 'perps']);
function currentRoute(previous) {
  if (location.hash === '#portfolio') history.replaceState(null, '', '#home');
  if (['#positions', '#yield/portfolio', '#yield/guide'].includes(location.hash))
    history.replaceState(null, '', '#yield/explore');
  const view = location.hash.startsWith('#yield/') ? 'yield' : routes[location.hash];
  return view ? { view, hash: location.hash } : previous || { view: 'home', hash: '' };
}
export default function App() {
  const [route, setRoute] = useState(() => currentRoute());
  const { view } = route;
  const section = titles[view] ? view : 'credit';
  const [terminal, setTerminal] = useState(null);
  const [failed, setFailed] = useState(false);
  const previous = useRef(null);
  useLayoutEffect(() => {
    document.body.dataset.view = view;
    if (!terminal) return;
    const changed = previous.current !== view;
    previous.current = view;
    if (changed || view === 'options' || view === 'yield') window.scrollTo(0, 0);
    terminal.activateView(view, changed);
  }, [terminal, route]);
  useEffect(() => {
    const navigate = () => setRoute(currentRoute);
    window.addEventListener('hashchange', navigate);
    // Trading controllers bind once after the view elements exist. Keep all tickets
    // mounted so route changes preserve pending actions, drafts and wallet listeners.
    import('./terminal/bootstrap.js')
      .then(({ terminal }) => setTerminal(terminal))
      .catch((e) => {
        console.error('Terminal initialization failed', e);
        setFailed(true);
      });
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const credit = terminal?.credit;
  return (
    <>
      <WalletDialog />
      <WithdrawalDialog />
      <FundingDialog />
      <Sidebar section={section} />
      <main className="main">
        <Topbar title={titles[section]} terminal={terminal} />
        <ReviewDialog />
        <div
          className={
            CALM.has(view) || (view === 'options' && route.hash !== '#options/ladder') ? 'wrap calm' : 'wrap desk'
          }
        >
          {failed && (
            <p role="alert" className="lv-over">
              The terminal could not start. Reload the page before trading.
            </p>
          )}
          <Notices />
          <CreditNav view={view} />
          <Home view={view} terminal={terminal} />
          <Guard page={route.hash} show={view === 'yield'}>
            {view === 'yield' && <Yield hash={route.hash} terminal={terminal} />}
          </Guard>
          <Perps view={view} terminal={terminal} />
          <Guard page={route.hash} show={view === 'options'}>
            <Options view={view} hash={route.hash} actions={terminal} />
          </Guard>
          <Swap view={view} actions={terminal?.limit} />
          <Lend view={view} actions={credit} />
          <Borrow view={view} actions={credit} />
          <Multiply view={view} kind="pt" actions={credit} />
          <Multiply view={view} kind="lev" actions={credit} />
        </div>
      </main>
      <Orders />
      <div id="step" role="status" aria-live="polite"></div>
    </>
  );
}
