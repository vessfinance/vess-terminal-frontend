// One poll of the live market feed, shared by every Yield view that prices or manages a position.
import { useSyncExternalStore } from 'react';
import { carryOver } from '../lockstep/lib/carryOver';
import { isBasisVenue } from '../lockstep/lib/venues';
import { hostEnv } from './host.js';

const FRESH_MS = 30000,
  RETRY_MS = 5000,
  QUIET_MS = 60000;
let state = { data: null, error: null };
const listeners = new Set();
let timer,
  failingSince = null,
  controller;

async function load() {
  controller = new AbortController();
  const { signal } = controller;
  let next = FRESH_MS;
  try {
    const res = await fetch(hostEnv.NEXT_PUBLIC_KEEPER_URL + '/opportunities', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    const fresh = await res.json();
    if (!res.ok || !Array.isArray(fresh?.opportunities)) throw Error('Market data unavailable.');
    // a venue missing from one refresh keeps its last markets
    const opportunities = carryOver(
      state.data?.opportunities,
      // the keeper still serves frozen rows from venues Lockstep dropped
      fresh.opportunities.filter((o) => isBasisVenue(o.network)),
    );
    state = { data: { ...fresh, opportunities }, error: null };
    failingSince = null;
  } catch (e) {
    if (signal.aborted) return;
    next = RETRY_MS;
    failingSince ??= Date.now();
    if (Date.now() - failingSince > QUIET_MS) state = { ...state, error: e.message };
  }
  if (signal.aborted) return;
  for (const f of listeners) f();
  timer = setTimeout(load, next);
}
function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) void load();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearTimeout(timer);
    controller?.abort();
  };
}
export const useOpportunities = () => useSyncExternalStore(subscribe, () => state);
