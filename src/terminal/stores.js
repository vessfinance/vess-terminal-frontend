function store(value) {
  const subscribers = new Set();
  return {
    get: () => value,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      subscribers.forEach((fn) => fn());
    },
  };
}
const statusStore = store('');
const accountStore = store(null);
const holdingsStore = store(null);
// Every confirmed transaction of this visit, and what the wallet did, action by action.
const activityStore = store([]);
const doneStore = store([]);
const pickerStore = store({ title: 'Connect wallet', message: '', choices: [] });

export { activityStore, doneStore, statusStore, holdingsStore, pickerStore, accountStore };

export const lendStore = store(null);
export const borrowStore = store(null);
export const levStore = store(null);
export const ptStore = store(null);
export const depositsStore = store({ list: [], network: '' });
export const loansStore = store({ list: [], network: '' });
export const fundsStore = store(null);
export const fixedStore = store(null);
export const optionStore = store(null);
// Which venues hold a Vess trading key for this wallet.
export const keysStore = store({ hl: false, derive: false });
// The Hyperliquid position that is open for changes, and the table cell it is drawn in.
export const perpManageStore = store(null);
// The price, expiry and open orders of a limit order.
export const limitStore = store(null);
