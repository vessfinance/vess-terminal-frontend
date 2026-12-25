import { useEffect, useState, useSyncExternalStore } from 'react';
import { Modes } from '../components/ui.jsx';
import { accountStore } from '../terminal/stores.js';
import Markets from './yield/Markets.jsx';
import Stats from './yield/Stats.jsx';
import Vaults from './yield/Vaults.jsx';

// #yield and #yield/vaults/<slug>, #yield/explore and #yield/explore/<slug>, #yield/stats
export default function Yield({ hash, terminal }) {
  const owner = useSyncExternalStore(accountStore.subscribe, accountStore.get);
  const [, part, slug] = hash.split('/');
  const section = part === 'explore' || part === 'stats' ? part : 'vaults';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((x) => x + 1);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      let nextCheck = 30000;
      setLoading(true);
      try {
        const res = await fetch('/api/yield/lockstep', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (!res.ok) throw Error();
        const body = await res.json();
        if (!body.vaults && !body.markets) throw Error();
        if (body.vaults?.stale || body.markets?.stale) nextCheck = 10000;
        if (!controller.signal.aborted) setData(body);
      } catch {
        if (!controller.signal.aborted) setData(null);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, nextCheck);
        }
      }
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [revision]);

  const shared = { owner, terminal, loading, refresh, slug };
  return (
    <div id="yieldPage">
      <Modes
        label="Yield"
        items={[
          ['#yield', 'Vaults', section === 'vaults'],
          ['#yield/explore', 'Markets', section === 'explore'],
          ['#yield/stats', 'Stats', section === 'stats'],
        ]}
      />
      <div className="arrive" key={section}>
        {section === 'stats' ? (
          <Stats feed={data} feedLoading={loading} refresh={refresh} revision={revision} />
        ) : section === 'explore' ? (
          <Markets feed={data?.markets} {...shared} />
        ) : (
          <Vaults feed={data?.vaults} {...shared} />
        )}
      </div>
    </div>
  );
}
