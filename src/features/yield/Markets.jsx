import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import {
  Amount,
  amountText,
  Bone,
  Examples,
  FootBones,
  Result,
  Section,
  setAmount,
} from '../../components/ui.jsx';
import Need, { needAction } from '../../components/Need.jsx';
import Picker from '../../components/Picker.jsx';
import { dollars, shortDate } from '../../terminal/format.js';
import { fundsStore } from '../../terminal/stores.js';
import { useStore } from '../credit/common.js';
import List from '../credit/Markets.jsx';
import Term from '../credit/Term.jsx';
import { assetKind, assetName, percent, useRead, venue } from './common.js';
import Positions from './Positions.jsx';

const Trade = lazy(() => import('./Trade.jsx'));

const COLUMNS = ['Market', 'Venue', 'Ends', 'You can make', 'APY'];
const KINDS = ['All', 'Crypto', 'Stocks'];
const kindOf = (r) => (assetKind(r.asset) === 'crypto' ? 'Crypto' : 'Stocks');
const sideOf = (r) => (r.perp === 'short' ? 'Long forward, short perp' : 'Short forward, long perp');

// What the feed's APY makes on this deposit by the end date. The APY is at Lockstep's own choice of leverage.
const profit = (r, amount) => amount * ((1 + Math.max(-1, r.apy)) ** ((r.expiry - Date.now()) / 31536e6) - 1);
// The APY uses the funding of the past 90 days. A market whose last 30 days would have lost money is not a good
// suggestion, however high that APY is.
function pays(r) {
  const month = r.funding?.trailing?.d30;
  if (!Number.isFinite(month) || !Number.isFinite(r.breakevenFundingApr)) return r.apy > 0;
  return r.perp === 'short' ? month > r.breakevenFundingApr : month < r.breakevenFundingApr;
}
// 0 holds up in every case, 1 pays unless funding turns bad, 2 does not pay now, 3 is closed.
const rank = (r) => (!r.open ? 3 : !(r.apy > 0) || !pays(r) ? 2 : r.apyStress > 0 ? 0 : 1);
const WHY = [
  'It pays at recent funding, and still pays if funding turns bad.',
  'It pays at recent funding, but loses money if funding turns bad.',
  'At the funding of the past 30 days it would lose money.',
  'Funding is too low to open it right now.',
];

// The trade below the list, before its prices and its code are there.
const TradeBones = () => (
  <>
    <span className="text after">
      <Bone w="15em" />
    </span>
    <Term loading={3} label={<Bone w="4em" />} />
    <FootBones />
  </>
);

export default function Markets({ feed, owner, terminal, loading, refresh, slug }) {
  const [amount, setValue] = useState(10000);
  const [kind, setKind] = useState('All');
  const [place, setPlace] = useState('');
  // The exact figures for the chosen market, once Trade has worked them out.
  const [exact, setExact] = useState(null);
  // While an order is being signed the market stays put, also when the feed has a gap.
  const [locked, setLocked] = useState(null);
  const now = useRef(null);
  const [tools, setTools] = useState(null);
  useStore(fundsStore);
  useEffect(() => {
    if (owner) import('../../terminal/yieldVaults.js').then((m) => setTools(() => m));
  }, [owner]);
  // What suits you best comes first: the highest APY among the markets that hold up.
  const all = [...(feed?.rows || [])].sort((a, b) => rank(a) - rank(b) || b.apy - a.apy);
  const picked = all.find((r) => r.slug === slug);
  const r = locked || picked || all[0];
  now.current = r;
  const { have = null, max = 0, need: missing } = (owner && tools?.marketFunds(amount)) || {};
  // Money that already sits on the venue counts. Derive tells how much, Paradex only tells its own user.
  const onDerive = r?.venue === 'derive';
  const there = useRead(
    async () => (owner ? (await import('../../terminal/yieldTrade.js')).freeOnDerive(owner) : null),
    [owner],
  );
  const free = onDerive ? there.value || 0 : 0,
    sure = onDerive && there.value != null;
  const need = r?.open && (sure || !onDerive || there.error) && !(free >= amount) ? missing : null;
  const go = (m) => {
    if (!locked) location.hash = '#yield/explore/' + m.slug;
  };
  const known = exact?.slug === r?.slug && exact?.amount === amount ? exact : null;
  const figures = (m) => (known && m.slug === r.slug ? known : { profit: profit(m, amount), apy: m.apy });
  const row = (m) => {
    const { profit: sum, apy } = figures(m);
    return {
      rowKey: m.slug,
      icon: m.asset,
      name: assetName(m.asset),
      detail: m.open ? sideOf(m) : 'Closed right now',
      phone: venue(m.venue) + ', ends ' + shortDate(m.expiry),
      cells: [
        venue(m.venue),
        shortDate(m.expiry),
        <span key="sum" className={sum < 0 ? 'caution' : undefined}>
          {(sum < 0 ? '−' : '') + dollars(sum)}
        </span>,
        percent(apy),
      ],
      onClick: () => go(m),
      'aria-label': 'Select ' + assetName(m.asset) + ' on ' + venue(m.venue) + ', ends ' + shortDate(m.expiry),
    };
  };
  const listed = all.filter((m) => (kind === 'All' || kindOf(m) === kind) && (!place || m.venue === place));
  // The menu at the top names each asset once, at its best date and venue.
  const assets = all.filter((m, i) => m.open && all.findIndex((x) => x.asset === m.asset) === i);
  const main = r && figures(r);
  return (
    <>
      <div className="pair">
        <div>
          <span className="caption">You deposit</span>
          <Amount
            id="hedgeAmt"
            label="USDC to deposit"
            initial="10000"
            onInput={(e) => setValue(+e.target.value)}
            unit={<span className="unit-text">USDC</span>}
          />
          <div className="under">
            {have == null ? (
              <>
                <span>Examples</span>
                <Examples id="hedgeAmt" values={[1000, 10000, 50000]} />
              </>
            ) : (
              <>
                <span>
                  {have >= 0.01 ? 'You have ' + amountText(have, 2) + ' USDC' : 'You have no USDC yet'}
                  {free >= 1 && ', and ' + amountText(free, 2) + ' on Derive'}
                </span>
                {max >= 0.01 && (
                  <button type="button" className="text" onClick={() => setAmount('hedgeAmt', max)}>
                    Max
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <div>
          <span className="caption">{main?.profit < 0 ? 'You can lose' : 'You can make'}</span>
          <Result
            loading={!r && loading}
            bad={main?.profit < 0}
            unit={r && <span className="unit-text">by {shortDate(r.expiry)}</span>}
          >
            {dollars(main?.profit)}
          </Result>
          <div className="under">
            <span>
              {!main ? (
                !r && loading ? (
                  <Bone w="12em" />
                ) : (
                  ' '
                )
              ) : (
                percent(main.apy) +
                ' APY' +
                (known ? ' if funding averages ' + percent(known.funding) : ' at past funding')
              )}
            </span>
          </div>
        </div>
      </div>
      {need && (
        <Need
          need={need}
          max={max}
          note={!sure && 'USDC you already have on ' + venue(r.venue) + ' counts too.'}
          onBring={() => tools.bringUsdc(need)}
          onGas={(n) => tools.vaultGas(n)}
          onUse={(x) => setAmount('hedgeAmt', x)}
        />
      )}
      {!r && loading ? (
        <>
          <List
            title="Where funding pays"
            columns={COLUMNS}
            rows={[]}
            loading={{
              label: 'Loading markets.',
              detail: true,
              icon: true,
              tabs: ['1.4em', '3em', '3em', '4em', '5em'],
            }}
          />
          <TradeBones />
        </>
      ) : !r ? (
        <Section
          title="Markets"
          action={
            <button type="button" className="text" onClick={refresh}>
              Try again
            </button>
          }
        >
          <p className="why" role="status">
            {feed ? 'No market is open right now.' : 'Market data is unavailable right now.'}
          </p>
        </Section>
      ) : (
        <>
          <List
            id="hedgeRoute"
            title="Where funding pays"
            columns={COLUMNS}
            why={
              (slug && !picked && !loading && !locked
                ? 'That market is no longer listed, so we picked one for you. '
                : '') + WHY[rank(r)]
            }
            rows={listed.map(row)}
            chosen={r.slug}
            empty="No market matches these filters."
            tabs={{ label: 'Kind of market', items: KINDS.map((k) => [k, k]), value: kind, onChange: setKind }}
            tools={
              <>
                <Picker
                  id="hedgePick"
                  label="Market"
                  value={r.asset}
                  options={assets.map((m) => ({
                    value: m.asset,
                    name: assetName(m.asset),
                    detail: 'Ends ' + shortDate(m.expiry),
                    figure: percent(m.apy),
                  }))}
                  onChange={(v) => go(assets.find((m) => m.asset === v))}
                />
                <select
                  className="chooser"
                  aria-label="Venue"
                  value={place}
                  onChange={(e) => setPlace(e.target.value)}
                >
                  <option value="">All venues</option>
                  {[...new Set(all.map((m) => m.venue))].map((v) => (
                    <option key={v} value={v}>
                      {venue(v)}
                    </option>
                  ))}
                </select>
              </>
            }
          />
          <Suspense fallback={<TradeBones />}>
            <Trade
              key={r.slug}
              row={r}
              history={feed?.history?.[r.historyKey]}
              stale={!!feed?.stale}
              {...{ owner, terminal, amount }}
              // Nothing opens without it. When the venue does not say what is there, the order step asks.
              bring={need && sure ? { label: needAction(need), run: () => tools.bringUsdc(need) } : null}
              onFigures={setExact}
              onBusy={(busy) => setLocked(busy ? now.current : null)}
            />
          </Suspense>
        </>
      )}
      <Positions key={owner} owner={owner} terminal={terminal} />
    </>
  );
}
