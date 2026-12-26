import { lazy, Suspense, useState } from 'react';
import { amountText, Head, Line, Section, Skeleton } from '../../components/ui.jsx';
import { Reveal } from '../../components/motion.jsx';
import TradingKey from '../../components/TradingKey.jsx';
import { money, shortDate } from '../../terminal/format.js';
import { assetName, useRead } from './common.js';
import { HedgeOrder, tradeModule } from './HedgeOrder.jsx';

const Portfolio = lazy(() => import('../../lockstep-host').then((m) => ({ default: m.Portfolio })));

// A call and a put on one strike with the opposite perpetual, all the same size, count as one position.
function combosOf(account) {
  return account.positions.flatMap((call) => {
    const match = /^([A-Z0-9]+)-(\d{8})-([0-9.]+)-C$/.exec(call.instrument_name);
    if (!match || !Number(call.amount)) return [];
    const find = (name) => account.positions.find((p) => p.instrument_name === name);
    const put = find(call.instrument_name.slice(0, -1) + 'P');
    const perp = find(match[1] + '-PERP');
    if (!put || !perp || Number(put.amount) !== -Number(call.amount) || Number(perp.amount) !== Number(put.amount))
      return [];
    const [, asset, day] = match;
    return [{ account, asset, call, put, perp, ends: Date.parse(day.replace(/(....)(..)(..)/, '$1-$2-$3')) }];
  });
}

// Lockstep's own list closes, hedges and protects a position, with the trading key this browser holds.
export default function Positions({ owner, terminal }) {
  const [wallet, setWallet] = useState(false);
  return (
    <Section
      title="Your positions"
      action={
        owner && (
          <button type="button" className="text" onClick={async () => (await tradeModule()).withdraw()}>
            Withdraw from Derive
          </button>
        )
      }
    >
      {!owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : (
        <>
          <Suspense fallback={<Skeleton rows={1} icon label="Checking your accounts." />}>
            <div className="ls held-positions">
              <Portfolio />
            </div>
          </Suspense>
          <button type="button" className="text after" aria-expanded={wallet} onClick={() => setWallet(!wallet)}>
            {wallet ? 'Hide' : 'Close one with your wallet instead'}
          </button>
          <Reveal open={wallet}>
            <ByWallet owner={owner} />
          </Reveal>
        </>
      )}
      <TradingKey venue="derive" terminal={terminal} />
    </Section>
  );
}

// For a position this browser has no trading key for: one quote, signed by the wallet, closes all three trades.
function ByWallet({ owner }) {
  const { value, error, reload } = useRead(async () => (await tradeModule()).accounts(owner), [owner]);
  const combos = (value || []).filter((a) => a.margin_type?.startsWith('PM')).flatMap(combosOf);
  if (error && !value)
    return (
      <div className="offer">
        <p>Your Derive account could not be read.</p>
        <button type="button" className="text" onClick={reload}>
          Try again
        </button>
      </div>
    );
  if (!value) return <Skeleton rows={1} icon label="Checking your Derive account." />;
  if (!combos.length)
    return <p className="why">No position has three trades of the same size to close together.</p>;
  return (
    <>
      <Head columns={['Market', 'Venue', 'Ends', 'Size', 'Profit']} />
      {combos.map((c) => (
        <Combo key={c.account.subaccount_id + c.call.instrument_name} c={c} owner={owner} reload={reload} />
      ))}
    </>
  );
}

function Combo({ c, owner, reload }) {
  const [market, setMarket] = useState(null);
  const [error, setError] = useState('');
  const profit = [c.call, c.put, c.perp].reduce((n, p) => n + +p.unrealized_pnl, 0);
  const size = Math.abs(+c.call.amount);
  async function open() {
    if (market) return setMarket(null);
    setError('');
    try {
      setMarket(await (await tradeModule()).holdingMarket(c));
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <div>
      <Line
        icon={c.asset}
        name={assetName(c.asset)}
        detail={+c.call.amount > 0 ? 'Long forward, short perp' : 'Short forward, long perp'}
        phone={'Derive, ends ' + shortDate(c.ends)}
        cells={[
          'Derive',
          shortDate(c.ends),
          amountText(size) + ' ' + c.asset,
          <span key="p" className={profit < 0 ? 'caution' : 'gain'}>
            {(profit < 0 ? '−' : '+') + money(Math.abs(profit))}
          </span>,
        ]}
        note={
          <button type="button" className="text" aria-expanded={!!market} onClick={open}>
            {market ? 'Keep it open' : 'Close position'}
          </button>
        }
      />
      {error && (
        <p className="caution" role="alert">
          {error}
        </p>
      )}
      <Reveal open={!!market}>
        <div className="manage">
          {market && <HedgeOrder row={market} owner={owner} closing={c.account.subaccount_id} onDone={reload} />}
        </div>
      </Reveal>
    </div>
  );
}
