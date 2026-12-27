import Coin from './Coin.jsx';
import { money } from '../terminal/format.js';
import { short } from '../features/credit/common.js';

const DO = {
  get: (n) => 'Bridge ' + n.name,
  swap: (n) => 'Swap ' + n.from.name + ' to ' + n.name,
  bridge: (n) => 'Bridge ' + n.name,
  both: () => 'Swap and bridge',
};
// Money can always be brought in, also when this wallet does not seem to have enough of it.
export const needAction = (need) => DO[need.bare ? 'get' : need.how](need);
const MOVING = { swap: 'Swapping', bridge: 'Bridging', both: 'Swapping and bridging' };

// Right under the amount: what is missing here, what there is, and the button that brings it over.
// max: the most the page itself would fill in. least: less than this is no use here. note: one more thing to know.
export default function Need({ need, busy, max, least = 0, note, onBring, onGas, onUse }) {
  if (!need) return null;
  const { name, chain, have, amount, missing, from, gas, bare, price } = need,
    // Next to nothing is not worth a "more".
    more = have >= amount * 0.01,
    can = max > 0 ? max : need.can,
    cost = need.move.fixed + need.move.part;
  return (
    <div className="need" role="status">
      <Coin symbol={name} key={name} />
      <div>
        <b>
          You need {short(more ? missing : amount)} {more ? 'more ' : ''}
          {name} on {chain}
        </b>
        <p>
          {!bare
            ? 'You have ' + short(from.amt) + ' ' + from.name + ' on ' + from.chain + '.'
            : from?.usd >= 1
              ? 'You have ' + short(from.amt) + ' ' + from.name + ' on ' + from.chain + ', which is not enough.'
              : 'You can pay with any token, from any network.'}
          {bare && !(from?.usd >= 1) && need.wallet >= 0.01 && (
            <> This wallet holds about {money(need.wallet)} in all.</>
          )}
          {!bare && cost >= 0.01 && ' ' + MOVING[need.how] + ' costs about ' + money(cost) + '.'}
          {note && ' ' + note}
          {gas && (
            <>
              {' '}
              You also need a little {gas} there for network fees.{' '}
              <button type="button" className="text" onClick={() => onGas(need)}>
                Get {gas}
              </button>
            </>
          )}
          {bare && onUse && can * price >= 1 && can >= least && can < amount && (
            <>
              {' '}
              <button type="button" className="text" disabled={busy} onClick={() => onUse(can)}>
                Use {short(can)} {name} instead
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
