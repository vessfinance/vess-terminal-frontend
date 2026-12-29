import { useRef, useSyncExternalStore } from 'react';
import { optionStore } from '../../terminal/stores.js';
import Assets from './Assets.jsx';
import Chain from './Chain.jsx';
import { Buy, Earn } from './Simple.jsx';

export default function Options({ view, hash, actions }) {
  const s = useSyncExternalStore(optionStore.subscribe, optionStore.get);
  // Where the back arrow of the full chain leads: the page it was opened from.
  const from = useRef('#options');
  if (view !== 'options') return null;
  const want =
    { '#options/down': 'down', '#options/calls': 'call', '#options/puts': 'put', '#options/ladder': 'chain' }[
      hash
    ] || 'up';
  // The store still holds the previous page for a moment after a click.
  const data = s?.mode === want ? s : { mode: want, loading: true, ready: false, unders: [] };
  const act = actions?.options || {};
  if (want === 'chain') return <Chain s={data} act={act} back={from.current} />;
  from.current = hash;
  const earn = want === 'call' || want === 'put';
  return (
    <div id="optionsPage">
      <nav className="modes named" aria-label="Options">
        {[
          ['#options', 'Up', 'Buy a call', want === 'up'],
          ['#options/down', 'Down', 'Buy a put', want === 'down'],
          ['#options/calls', 'Covered call', 'Earn on coins you hold', want === 'call'],
          ['#options/puts', 'Cash-secured put', 'Earn on dollars you hold', want === 'put'],
        ].map(([href, title, small, on]) => (
          <a key={href} href={href} data-word={title} aria-current={on ? 'page' : undefined}>
            {title}
            <small>{small}</small>
          </a>
        ))}
      </nav>
      <Assets s={data} act={act} />
      <div className="arrive" key={want}>
        {earn ? <Earn s={data} act={act} /> : <Buy s={data} act={act} />}
      </div>
    </div>
  );
}
