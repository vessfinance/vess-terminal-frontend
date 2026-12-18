import { useSyncExternalStore } from 'react';
import { pickerStore } from '../terminal/stores.js';
export default function WalletDialog() {
  const screen = useSyncExternalStore(pickerStore.subscribe, pickerStore.get);
  return (
    <>
      <dialog className="panel" id="walletDialog" aria-labelledby="walletTitle" aria-describedby="walletHint">
        <div className="panel-h">
          <h2 id="walletTitle">{screen.title}</h2>
          <button className="btn btn-sm" type="button" id="walletCancel">
            Cancel
          </button>
        </div>
        <p id="walletHint" role="status">
          {screen.message}
        </p>
        <p className="fine">On a phone, open Vess in your wallet’s browser.</p>
        <label className="fine">
          <input type="checkbox" id="rememberWallet" defaultChecked /> Reconnect this wallet on reload in this tab
        </label>
        <div id="walletChoices">
          {screen.choices.map(({ label, icon, action, address }, i) => (
            <button key={i + '-' + label} type="button" className={address ? 'btn num' : 'btn'} onClick={action}>
              {icon && <img src={icon} alt="" />}
              {label}
            </button>
          ))}
        </div>
      </dialog>
    </>
  );
}
