// Ride curves in the browser's own database; everything else fits in localStorage.
let db;
const open = () => (db ??= new Promise((ok, no) => {
  const r = indexedDB.open('pulse-cruise', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('curves');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { db = null; no(r.error); };
}));
async function run(mode, fn) {
  const tx = (await open()).transaction('curves', mode), req = fn(tx.objectStore('curves'));
  return new Promise((ok, no) => { tx.oncomplete = () => ok(req.result); tx.onerror = tx.onabort = () => no(tx.error); });
}
export const putCurve = (id, curve) => run('readwrite', (s) => s.put(curve, id));
export const getCurve = (id) => run('readonly', (s) => s.get(id));
export async function allCurves() {
  const [keys, values] = await Promise.all([run('readonly', (s) => s.getAllKeys()), run('readonly', (s) => s.getAll())]);
  return new Map(keys.map((k, i) => [k, values[i]]));
}
