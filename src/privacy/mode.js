import { terminalState } from '../terminal/state.js';

const key = 'vess-privacy';
function read() {
  try {
    return sessionStorage.getItem(key) === 'on' || localStorage.getItem(key) === 'on';
  } catch {
    return true;
  }
}
export const privacyOn = read();

// A new document discards public controllers, their timers, and wallet subscriptions.
// Leaving privacy in another tab must never reconnect this tab's wallet.
export function guardPrivacy() {
  if (privacyOn) {
    try {
      sessionStorage.setItem(key, 'on');
    } catch {}
    return () => {};
  }
  const check = () => {
    if (read()) location.reload();
  };
  window.addEventListener('storage', check);
  window.addEventListener('pageshow', check);
  check();
  return () => {
    window.removeEventListener('storage', check);
    window.removeEventListener('pageshow', check);
  };
}
export function switchPrivacy() {
  if (!privacyOn && (terminalState.busy || terminalState.batch)) {
    alert('Finish your current wallet action before switching modes.');
    return;
  }
  if (
    privacyOn &&
    !confirm('Leave privacy mode? Vess will resume public portfolio lookups and reconnect your saved wallet.')
  )
    return;
  try {
    if (privacyOn) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } else {
      localStorage.setItem(key, 'on');
      sessionStorage.setItem(key, 'on');
    }
    location.reload();
  } catch {
    alert('Unable to switch modes. Check browser storage permissions.');
  }
}
