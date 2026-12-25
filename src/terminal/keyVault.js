// Keeps a venue's trading key across page reloads, so one approval lasts its full seven days.
// The key is encrypted with a browser key that cannot be exported, and only the encrypted copy is stored.
// It can place orders and never withdraw. Disconnecting, revoking or expiry deletes it.
const NAME = 'vess-keys';
let opened;
function database() {
  return (opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Storage blocked'));
  }).catch((e) => {
    opened = null;
    throw e;
  }));
}
async function store(mode, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', mode),
      request = run(tx.objectStore('keys'));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export async function keep(id, { key, address, exp }) {
  const secret = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secret, new TextEncoder().encode(key));
  await store('readwrite', (s) => s.put({ secret, iv, box, address, exp }, id));
}
export async function recall(id) {
  const saved = await store('readonly', (s) => s.get(id));
  if (!saved) return null;
  if (!(saved.exp > Date.now() / 1000)) {
    await forget(id);
    return null;
  }
  const key = new TextDecoder().decode(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, saved.secret, saved.box),
  );
  return { key, address: saved.address, exp: saved.exp };
}
export const forget = (id) => store('readwrite', (s) => s.delete(id));
