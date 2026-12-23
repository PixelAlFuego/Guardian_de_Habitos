// Almacenamiento de audios en IndexedDB, uno por día lógico (clave dayKey).
// "Audio de ayer" = el audio más reciente con dayKey anterior al de hoy.

const DB_NAME = 'guardian-habitos-audio';
const STORE = 'audios';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'dayKey' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function saveAudio(dayKey, blob) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put({ dayKey, blob, savedAt: Date.now() });
  await txDone(tx);
  db.close();
}

export async function getAudio(dayKey) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readonly');
  const req = tx.objectStore(STORE).get(dayKey);
  await txDone(tx);
  db.close();
  return req.result || null;
}

// Audio grabado el día lógico anterior más cercano (normalmente ayer).
export async function getPreviousAudio(dayKey) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readonly');
  const req = tx.objectStore(STORE).getAll();
  await txDone(tx);
  db.close();
  const previous = (req.result || [])
    .filter((r) => r.dayKey < dayKey)
    .sort((a, b) => (a.dayKey < b.dayKey ? 1 : -1));
  return previous[0] || null;
}

// Conserva solo los últimos `keep` audios para no acumular datos.
export async function pruneOld(keep = 3) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  const req = store.getAll();
  req.onsuccess = () => {
    const all = (req.result || []).sort((a, b) => (a.dayKey < b.dayKey ? 1 : -1));
    all.slice(keep).forEach((r) => store.delete(r.dayKey));
  };
  await txDone(tx);
  db.close();
}
