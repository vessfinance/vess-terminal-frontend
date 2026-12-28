import { useSyncExternalStore } from 'react';
import { privacyOn, switchPrivacy } from '../privacy/mode.js';
import { accountStore } from '../terminal/stores.js';
export default function Topbar({ terminal, title, drawer, open }) {
  const owner = useSyncExternalStore(accountStore.subscribe, accountStore.get);
  return (
    <header className="topbar tw:sticky tw:top-0 tw:z-30 tw:flex tw:items-center tw:gap-[14px] tw:h-16 tw:px-7 tw:mb-1">
      <button
        className="burger"
        id="burger"
        aria-controls="side"
        onClick={open}
        aria-expanded={drawer}
        aria-label="Open menu"
      >
        <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">
          <path d="M1 1h16M1 7h16M1 13h16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </button>
      <h2 id="pageTitle">{title}</h2>
      <div className="top-right tw:ml-auto tw:flex tw:items-center tw:gap-3">
        <button
          type="button"
          role="switch"
          aria-label="Privacy mode"
          aria-checked={privacyOn}
          onClick={switchPrivacy}
          className="privacy-switch"
          title={privacyOn ? 'Leave privacy mode' : 'Enter privacy mode'}
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M12 2 3.5 5.5V11C3.5 16 8 20.5 12 22c4-1.5 8.5-6 8.5-11V5.5Z" />
            {privacyOn && <path d="m8 11.5 3 3 5-5" />}
          </svg>
          <span>Privacy</span>
          <i />
        </button>
        {!privacyOn && (
          <>
            <span id="walletChain" hidden></span>
            <button
              id="connect"
              onClick={terminal?.connect}
              title={owner || 'Choose a browser wallet'}
              disabled={!!owner || !terminal}
              className={owner ? 'btn connected' : 'btn'}
            >
              {owner ? owner.slice(0, 6) + '…' + owner.slice(-4) : 'Connect wallet'}
            </button>
            <button id="disconnect" onClick={terminal?.disconnect} className="btn btn-sm" hidden={!owner}>
              Disconnect
            </button>
          </>
        )}
      </div>
    </header>
  );
}
