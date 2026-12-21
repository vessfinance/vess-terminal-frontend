import { useSyncExternalStore } from 'react';
import { pickerStore } from '../terminal/stores.js';

export default function WalletDialog() {
  const { title, message, choices, back } = useSyncExternalStore(pickerStore.subscribe, pickerStore.get);
  return (
    <dialog id="walletDialog" aria-labelledby="walletTitle" aria-describedby={message ? 'walletHint' : undefined}>
      <header>
        {back && (
          <button type="button" aria-label="Back to wallets" onClick={back}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M19 12H5m7-7-7 7 7 7" />
            </svg>
          </button>
        )}
        <h2 id="walletTitle">{title}</h2>
        <button type="button" id="walletCancel" aria-label="Close">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <p id="walletHint" role="status">
        {message}
      </p>
      <div id="walletChoices">
        {choices.map(({ label, icon, action, address, wallet }, i) => (
          <button
            key={i + '-' + label}
            type="button"
            className={address ? 'wallet-row num' : wallet ? 'wallet-row' : 'wallet-more'}
            onClick={action}
          >
            {wallet && (
              <span className="wallet-logo" aria-hidden="true" data-initial={label[0].toUpperCase()}>
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.hidden = true;
                    }}
                  />
                )}
              </span>
            )}
            {label}
          </button>
        ))}
      </div>
    </dialog>
  );
}
