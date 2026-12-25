import { useSyncExternalStore } from 'react';
import ThemeButton from './ThemeButton.jsx';
import { accountStore } from '../terminal/stores.js';

export default function Topbar({ terminal, title }) {
  const owner = useSyncExternalStore(accountStore.subscribe, accountStore.get);
  return (
    <header className="topbar">
      <h2 id="pageTitle" className="sr-only">
        {title}
      </h2>
      <span id="walletChain" hidden></span>
      <ThemeButton />
      <button
        id="connect"
        type="button"
        onClick={terminal?.connect}
        title={owner || 'Choose a browser wallet'}
        disabled={!!owner || !terminal}
        className={owner ? 'connected' : ''}
      >
        {owner ? owner.slice(0, 6) + '…' + owner.slice(-4) : 'Connect wallet'}
      </button>
      <button id="disconnect" type="button" onClick={terminal?.disconnect} hidden={!owner}>
        Disconnect
      </button>
    </header>
  );
}
