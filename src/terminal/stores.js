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
const activityStore = store([]);
const pickerStore = store({ title: 'Connect wallet', message: '', choices: [] });

export { activityStore, statusStore, holdingsStore, pickerStore, accountStore };

export const lendStore = store(null);
export const borrowStore = store(null);
