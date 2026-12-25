import Coin from './Coin.jsx';
import { short } from '../features/credit/common.js';

const DO = {
  get: (n) => 'Get ' + n.name,
  swap: (n) => 'Swap ' + n.from.name + ' to ' + n.name,
  bridge: (n) => 'Bridge ' + n.name,
  both: () => 'Swap and bridge',
};
export const needAction = (need) => DO[need.how](need);

// The money is not where this market needs it. Says so right under the amount, with the way to fix it.
export default function Need({ need, busy, onBring, onGas }) {
  if (!need) return null;
  const { name, chain, have, amount, missing, from, gas } = need;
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
            ? 'You have ' +
              short(from.amt) +
              ' ' +
              from.name +
              ' on ' +
              from.chain +
              (from.usd < need.worth ? '.' : ' to use for it.')
            : 'There is nothing in this wallet to swap for it yet.'}
          {gas && (
            <>
              {' '}
              Network fees there are paid in {gas}, and you have none.{' '}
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
