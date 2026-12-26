import { Reveal } from '../../components/motion.jsx';
import { useState } from 'react';
import { Head, Line, Section, Skeleton } from '../../components/ui.jsx';
import TradingKey from '../../components/TradingKey.jsx';
import { amount, cents, day, OPTION, price } from './common.js';

export default function Positions({ s, act }) {
  const [open, setOpen] = useState(false);
  const rows = s.derive?.positions || [];
  return (
    <Section
      title="Your positions"
      action={
        rows.length > 0 && (
          <button type="button" className="text" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Close' : 'Manage'}
          </button>
        )
      }
    >
      {!s.owner ? (
        <p className="why">Connect your wallet to see and manage them here.</p>
      ) : !s.derive && !s.deriveError ? (
        <Skeleton rows={1} icon label="Checking your Derive account." />
      ) : !s.derive ? (
        <p className="why">Derive could not be reached. Trying again.</p>
      ) : !rows.length ? (
        <p className="why">You have no open options on Derive.</p>
      ) : (
        <>
          <Head columns={['Position', 'Date', 'Paid', 'Worth now', 'Profit']} />
          {rows.map((p) => (
            <Row key={p.subaccount + p.id} p={p} open={open} s={s} act={act} />
          ))}
        </>
      )}
      {s.owner && (s.mode === 'call' || s.mode === 'put') && (
        <p className="why after">
          Covered calls and cash-secured puts settle by themselves. Vess cannot list them yet, so check them on
          Rysk.
        </p>
      )}
      <TradingKey venue="derive" terminal={act} />
    </Section>
  );
}
function Row({ p, open, s, act }) {
  const [error, setError] = useState('');
  const m = OPTION.exec(p.id);
  if (!m) return null;
  const [, u, year, month, date, strike, type] = m,
    size = Math.abs(p.amt),
    bought = p.amt > 0,
    ends = Date.UTC(year, month - 1, date) / 1000,
    worth = p.mark * size;
  return (
    <div>
      <Line
        icon={u}
        name={u + (type === 'C' ? ' above ' : ' below ') + price(+strike)}
        detail={(bought ? 'Bought ' : 'Sold ') + (type === 'C' ? 'call' : 'put') + ', ' + amount(size) + ' ' + u}
        phone={day(ends)}
        cells={[
          day(ends),
          (bought ? '' : 'Got ') + cents(p.entry * size),
          cents(worth),
          p.pnl == null ? (
            '—'
          ) : (
            <span key="p" className={p.pnl < 0 ? 'caution' : 'gain'}>
              {(p.pnl < 0 ? '−' : '+') + cents(Math.abs(p.pnl))}
            </span>
          ),
        ]}
      />
      <Reveal open={open}>
        <div className="offer">
          <p className={error ? 'caution' : ''}>
            {error ||
              (s.setUp
                ? `Closing now ${bought ? 'pays' : 'costs'} about ${cents(worth)}, at the best price on Derive.`
                : 'One signature first, so Vess can place your option orders for 7 days.')}
          </p>
          <button
            type="button"
            className="outline"
            disabled={s.busy}
            onClick={async () => {
              setError('');
              const r = await (s.setUp ? act.close(p, p.mark) : act.setUp());
              if (r?.error) setError(r.error);
            }}
          >
            {!s.setUp ? 'Set up Derive' : bought ? 'Sell back' : 'Buy back'}
          </button>
        </div>
      </Reveal>
    </div>
  );
}
