import { useEffect, useRef, useState } from 'react';
import { amountText, Facts, Go } from '../../components/ui.jsx';
import { money, shortDate } from '../../terminal/format.js';
import { assetName, errorText, usd as exact, useRead } from './common.js';

export const tradeModule = () => import('../../terminal/yieldTrade.js');

// Opens or closes a call, a put and a perpetual on Derive at one price.
// Ask for a price, look at it, accept it. Nothing trades before the last step.
export function HedgeOrder({ row, owner, terminal, usd, stale, closing, onDone }) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState('');
  const [request, setRequest] = useState(null);
  const [priced, setPriced] = useState(null);
  const [notice, setNotice] = useState(null);
  const [unknown, setUnknown] = useState(false);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  const { value, error, reload } = useRead(async () => {
    if (!owner) return null;
    const t = await tradeModule();
    const [mgr, accounts, limits] = await Promise.all([t.manager(row.asset), t.accounts(owner), t.limits(row)]);
    return {
      mgr,
      limits,
      unitsFor: t.unitsFor,
      accounts: accounts
        .filter(
          (a) =>
            a.margin_type === mgr.margin_type &&
            a.risk_universe_id === mgr.universe &&
            (!closing || a.subaccount_id === closing),
        )
        .sort((a, b) => b.subaccount_value - a.subaccount_value),
    };
  }, [owner, row.slug]);

  const selected = request?.subaccount_id || +id;
  const account = selected ? value?.accounts.find((a) => a.subaccount_id === selected) : value?.accounts[0];
  const names = [row.quote.callName, row.quote.putName, row.future.name];
  const held = names.map((n) => account?.positions.find((p) => p.instrument_name === n)?.amount);
  const matching = held.every(Boolean) && +held[0] === -held[1] && +held[1] === +held[2] && +held[0] !== 0;
  const conflict = !closing && held.some((n) => n != null && +n !== 0);
  const size = closing
    ? matching
      ? held[0].replace('-', '')
      : '0'
    : value
      ? value.unitsFor(usd, row.future.index, value.limits)
      : '0';
  const least = value ? Number(value.limits.min) / 1e18 : 0;
  const small = !closing && value && +size < least;
  const asset = assetName(row.asset);
  const ends = shortDate(row.expiry);

  async function run(action) {
    if (busy) return;
    setBusy(action);
    setNotice(null);
    try {
      const t = await tradeModule();
      if (action === 'fund') await t.fund(row.asset, value.mgr);
      if (action === 'ask') {
        active.current = new AbortController();
        const perp = closing ? (+held[0] > 0 ? 'short' : 'long') : row.perp;
        setRequest(
          await t.requestQuote(
            owner,
            { ...row, perp },
            account.subaccount_id,
            size,
            !!closing,
            active.current.signal,
          ),
        );
      }
      if (action === 'price') setPriced(await t.priceQuote(request));
      if (action === 'accept' && (await t.acceptQuote(request, priced))) {
        setRequest(null);
        setPriced(null);
        setNotice({ good: true, text: closing ? 'All three trades are closed.' : 'All three trades are open.' });
        reload();
        onDone?.();
      }
      if (action === 'cancel') {
        await t.cancelQuote(request);
        setRequest(null);
        setPriced(null);
        setNotice({ text: 'Request cancelled.' });
      }
    } catch (e) {
      setNotice({ bad: true, text: errorText(e) });
      if (action === 'accept') setPriced(null);
      if (e.unknown) setUnknown(true);
    } finally {
      setBusy('');
    }
  }

  let text, label, go, off;
  if (!owner) {
    text = `Nothing closes it for you. Close all three trades before ${ends}, or you hold the perp alone.`;
    label = 'Connect wallet';
    go = terminal?.connect;
    off = !terminal;
  } else if (error && !value) {
    text = 'Derive could not be reached. ' + error;
    label = 'Try again';
    go = reload;
  } else if (!value) {
    text = 'Checking your Derive account.';
    label = 'Get a quote';
    off = true;
  } else if (priced) {
    const price = (name) => +priced.legs.find((l) => l.instrument_name === name).price;
    const fixed = row.quote.strike + price(names[0]) - price(names[1]);
    text = closing
      ? 'This closes all three trades at the prices above.'
      : `This fixes ${asset} at ${exact(fixed)} for ${ends}. Quotes expire, so check the price before you accept.`;
    label = closing ? 'Accept and close' : 'Accept and open';
    go = () => run('accept');
    off = unknown;
  } else if (request) {
    text = 'Asking market makers for one price on all three trades.';
    label = 'See the price';
    go = () => run('price');
    off = unknown;
  } else if (closing) {
    text = matching
      ? 'All three trades close together, at one quote.'
      : 'The three trades no longer match, so they cannot close together.';
    label = 'Get a quote';
    go = () => run('ask');
    off = !matching;
  } else if (!account) {
    text = 'This opens on Derive, and you have no USDC there yet.';
    label = 'Add USDC';
    go = () => run('fund');
  } else if (conflict) {
    text = `This Derive account already holds ${asset}. Pick another account.`;
    label = 'Get a quote';
    off = true;
  } else if (stale || !row.open) {
    text = stale
      ? 'Market data is delayed. Trading opens again when it updates.'
      : 'This market is closed for new positions right now.';
    label = 'Get a quote';
    off = true;
  } else if (small) {
    text = `The smallest size here is ${amountText(least)} ${row.asset}, about ${money(least * row.future.index)}.`;
    label = 'Get a quote';
    off = true;
  } else {
    text =
      row.apyStress < 0
        ? `In the stress case this loses ${Math.abs(row.apyStress * 100).toFixed(1)}% a year. Nothing closes it for you before ${ends}.`
        : `Nothing closes it for you. Close all three trades before ${ends}, or you hold the perp alone.`;
    label = 'Get a quote';
    go = () => run('ask');
  }
  return (
    <div data-order>
      {priced && (
        <Facts
          items={[
            ...priced.legs.map((l) => [
              (l.direction === 'buy' ? 'Buy ' : 'Sell ') + l.amount + ' ' + l.instrument_name,
              exact(+l.price),
            ]),
            [+priced.cost < 0 ? 'You receive' : 'You pay', exact(Math.abs(+priced.cost))],
            ['Maximum fee', exact(+priced.fee)],
          ]}
        />
      )}
      <div className="foot">
        <div className="say">
          <p className={notice?.bad || conflict ? 'caution' : ''} role="status">
            {notice?.text || text}
          </p>
          {account && (
            <p className="mute">
              {!closing && size !== '0' && amountText(+size, 6) + ' ' + row.asset + ' in each trade. '}
              {value.accounts.length > 1 && !request && !closing ? (
                <select
                  className="inline"
                  aria-label="Derive account"
                  value={account.subaccount_id}
                  onChange={(e) => setId(e.target.value)}
                >
                  {value.accounts.map((a) => (
                    <option key={a.subaccount_id} value={a.subaccount_id}>
                      {money(+a.subaccount_value) + ' in Derive account ' + a.subaccount_id}
                    </option>
                  ))}
                </select>
              ) : (
                money(+account.subaccount_value) + ' in your Derive account.'
              )}
            </p>
          )}
          {request ? (
            <button type="button" className="text" disabled={!!busy || unknown} onClick={() => run('cancel')}>
              Cancel request
            </button>
          ) : (
            account &&
            !closing &&
            label !== 'Add USDC' && (
              <button type="button" className="text" disabled={!!busy} onClick={() => run('fund')}>
                Add USDC
              </button>
            )
          )}
        </div>
        <Go busy={['ask', 'price', 'accept'].includes(busy)} disabled={off || !!busy} onClick={go}>
          {notice?.good ? 'Done' : label}
        </Go>
      </div>
    </div>
  );
}
