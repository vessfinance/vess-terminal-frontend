// One value a day per wallet, kept in this browser. There is no server copy, so a chart starts on the first visit.
const KEY = 'vess-history:',
  DAYS = 31;
const today = () => new Date().toISOString().slice(0, 10);

export function readHistory(owner) {
  try {
    const rows = JSON.parse(localStorage.getItem(KEY + owner.toLowerCase()));
    return Array.isArray(rows)
      ? rows.filter((r) => /^\d{4}-\d\d-\d\d$/.test(r?.day) && Number.isFinite(r.net))
      : [];
  } catch {
    return [];
  }
}
export function saveHistory(owner, net, values) {
  const rows = readHistory(owner).filter((r) => r.day !== today());
  rows.push({ day: today(), net, ...values });
  try {
    localStorage.setItem(KEY + owner.toLowerCase(), JSON.stringify(rows.slice(-DAYS)));
  } catch {}
  return rows.slice(-DAYS);
}
