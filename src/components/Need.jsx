import Coin from './Coin.jsx';
import { money } from '../terminal/format.js';
import { short } from '../features/credit/common.js';

const DO = {
  get: (n) => 'Get ' + n.name,
  swap: (n) => 'Swap ' + n.from.name + ' to ' + n.name,
  bridge: (n) => 'Bridge ' + n.name,
  both: () => 'Swap and bridge',
};
export const needAction = (need) =>
  need.checking ? 'Checking your wallet' : need.short ? 'Not enough ' + need.name : DO[need.how](need);
// Nothing to press until there is enough.
export const blocked = (need) => !!(need?.short || need?.checking);
const MOVING = { swap: 'Swapping', bridge: 'Bridging', both: 'Swapping and bridging' };

// Right under the amount: first whether there is enough at all, then what it takes to have it on this network.
// max: the most the page itself would fill in. least: less than this is no use here.
export default function Need({ need, busy, max, least = 0, onBring, onGas, onUse }) {
  if (!need || need.checking) return null;
  const { name, chain, have, amount, missing, from, gas, total } = need,
    can = max > 0 ? max : need.can;
  if (need.short) {
    // What there is of the asset itself, or something else that could become a little of it.
    const other = !(total > 0) && from;
    return (
      <div className="need" role="status">
        <Coin symbol={name} key={name} />
        <div>
          <b>{total > 0 ? 'You have ' + short(total) + ' ' + name : 'You have no ' + name}</b>
          <p>
            {'This needs ' + short(amount) + '. '}
            {!from && !(total > 0)
              ? 'Add some to this wallet first.'
              : other
                ? short(from.amt) +
                  ' ' +
                  from.name +
                  ' on ' +
                  from.chain +
                  ' is about ' +
                  short(can) +
                  ' ' +
                  name +
                  '.'
                : ''}
          </p>
        </div>
        {can > 0 && can >= least && (
          <button type="button" className="need-go" disabled={busy} onClick={() => onUse(can)}>
            {'Use ' + short(can) + ' ' + name}
          </button>
        )}
      </div>
    );
  }
  const cost = need.move.fixed + need.move.part;
  return (
    <div className="need" role="status">
      <Coin symbol={name} key={name} />
      <div>
        <b>
          You need {short(have > 0 ? missing : amount)} {have > 0 ? 'more ' : ''}
          {name} on {chain}
        </b>
        <p>
          {from
            ? 'You have ' + short(from.amt) + ' ' + from.name + ' on ' + from.chain + '.'
            : 'We found nothing in this wallet to swap for it.'}
          {cost >= 0.01 && ' ' + MOVING[need.how] + ' costs about ' + money(cost) + '.'}
          {gas && (
            <>
              {' '}
              You also need a little {gas} there for network fees.{' '}
              <button type="button" className="text" onClick={() => onGas(need)}>
                Get {gas}
              </button>
            </>
          )}
        </p>
      </div>
      <button type="button" className="need-go" disabled={busy} onClick={onBring}>
        {needAction(need)}
      </button>
    </div>
  );
}
