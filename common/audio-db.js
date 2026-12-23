// Almacenamiento de audios en IndexedDB (ideal para Blobs: no pasan por
// chrome.storage, que no admite Blobs y además notificaría cada cambio a
// todas las pestañas).
//
// Almacenes:
//  - "audios":  audio diario temporal, uno por día lógico (clave dayKey).
//               Solo se conservan los últimos CONFIG.keepRecentAudios.
//  - "library": colección permanente que el usuario elige guardar
//               (título, etiqueta y música de fondo). Nunca se poda sola.
//  - "kv":      valores sueltos (p. ej. el acceso a la carpeta de música).
//
// Campo "music" de un audio: 'none' | 'generated' | 'file:<nombre de archivo>'.

import { CONFIG } from './state.js';

const DB_NAME = 'guardian-habitos-audio';
const DB_VERSION = 2;
const DAILY = 'audios';
const LIBRARY = 'library';
const KV = 'kv';

export const TITLE_MAX = 80;
export const TAG_MAX = 30;

// Una conexión por contexto (página o service worker), reutilizada entre
// operaciones. Si otra pestaña necesita actualizar el esquema, se cierra
// para no bloquearla y se reabre en la siguiente operación.
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // v1 → v2: se añaden almacenes; los audios diarios existentes se conservan.
      if (!db.objectStoreNames.contains(DAILY)) {
        db.createObjectStore(DAILY, { keyPath: 'dayKey' });
      }
      if (!db.objectStoreNames.contains(LIBRARY)) {
        const lib = db.createObjectStore(LIBRARY, { keyPath: 'id', autoIncrement: true });
        lib.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains(KV)) {
        db.createObjectStore(KV);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transacción abortada'));
  });
}

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

export function normalizeMusic(value) {
  if (value === 'generated') return 'generated';
  if (typeof value === 'string' && value.startsWith('file:') && value.length > 5) return value;
  return 'none';
}

// ---- Audio diario (temporal) ----

export async function saveAudio(dayKey, blob, extra = {}) {
  const rec = { dayKey, blob, savedAt: Date.now() };
  if (extra.title) rec.title = cleanText(extra.title, TITLE_MAX);
  if (extra.music) rec.music = normalizeMusic(extra.music);
  if (extra.fromLibraryId != null) rec.fromLibraryId = extra.fromLibraryId;
  if (extra.durationSec) rec.durationSec = Math.round(extra.durationSec);
  const db = await openDb();
  const tx = db.transaction(DAILY, 'readwrite');
  tx.objectStore(DAILY).put(rec);
  await txDone(tx);
}

export async function getAudio(dayKey) {
  const db = await openDb();
  const tx = db.transaction(DAILY, 'readonly');
  const req = tx.objectStore(DAILY).get(dayKey);
  await txDone(tx);
  return req.result || null;
}

// Audios diarios anteriores a `beforeDayKey`, del más reciente al más antiguo.
// Recorre con cursor y se detiene en `limit`: no carga el almacén entero.
export async function listRecentAudios(beforeDayKey, limit = CONFIG.keepRecentAudios) {
  const db = await openDb();
  const tx = db.transaction(DAILY, 'readonly');
  const range = beforeDayKey ? IDBKeyRange.upperBound(beforeDayKey, true) : null;
  const out = [];
  const req = tx.objectStore(DAILY).openCursor(range, 'prev');
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) return;
    out.push(cursor.value);
    if (out.length < limit) cursor.continue();
  };
  await txDone(tx);
  return out;
}

// Audio grabado el día lógico anterior más cercano (normalmente ayer).
export async function getPreviousAudio(dayKey) {
  const [rec] = await listRecentAudios(dayKey, 1);
  return rec || null;
}

// Conserva solo los últimos `keep` audios diarios. Los de la colección no se
// tocan (están en otro almacén). Usa un cursor de claves: no lee los audios.
export async function pruneOld(keep = CONFIG.keepRecentAudios) {
  const db = await openDb();
  const tx = db.transaction(DAILY, 'readwrite');
  let seen = 0;
  const req = tx.objectStore(DAILY).openKeyCursor(null, 'prev');
  req.onsuccess = () => {
    const cursor = req.result;
    if (!cursor) return;
    seen += 1;
    if (seen > keep) tx.objectStore(DAILY).delete(cursor.primaryKey);
    cursor.continue();
  };
  await txDone(tx);
}

// ---- Colección permanente ----

export async function addToLibrary({ blob, title, tag, music, sourceDayKey, durationSec }) {
  const item = {
    blob,
    title: cleanText(title, TITLE_MAX),
    tag: cleanText(tag, TAG_MAX),
    music: normalizeMusic(music),
    sourceDayKey: sourceDayKey || '',
    durationSec: Math.round(durationSec || 0),
    size: blob.size || 0,
    createdAt: Date.now()
  };
  const db = await openDb();
  const tx = db.transaction(LIBRARY, 'readwrite');
  const req = tx.objectStore(LIBRARY).add(item);
  await txDone(tx);
  return { ...item, id: req.result };
}

// Más recientes primero. Chrome guarda los Blobs de IndexedDB en disco y los
// devuelve como referencias: listar no carga el audio en memoria.
export async function listLibrary() {
  const db = await openDb();
  const tx = db.transaction(LIBRARY, 'readonly');
  const req = tx.objectStore(LIBRARY).index('createdAt').getAll();
  await txDone(tx);
  return (req.result || []).reverse();
}

export async function getLibraryItem(id) {
  const db = await openDb();
  const tx = db.transaction(LIBRARY, 'readonly');
  const req = tx.objectStore(LIBRARY).get(id);
  await txDone(tx);
  return req.result || null;
}

// Solo se pueden cambiar título, etiqueta y música.
export async function updateLibraryItem(id, patch = {}) {
  const db = await openDb();
  const tx = db.transaction(LIBRARY, 'readwrite');
  const store = tx.objectStore(LIBRARY);
  let updated = null;
  const req = store.get(id);
  req.onsuccess = () => {
    if (!req.result) return;
    updated = { ...req.result };
    if ('title' in patch) updated.title = cleanText(patch.title, TITLE_MAX);
    if ('tag' in patch) updated.tag = cleanText(patch.tag, TAG_MAX);
    if ('music' in patch) updated.music = normalizeMusic(patch.music);
    store.put(updated);
  };
  await txDone(tx);
  return updated;
}

export async function deleteLibraryItem(id) {
  const db = await openDb();
  const tx = db.transaction(LIBRARY, 'readwrite');
  tx.objectStore(LIBRARY).delete(id);
  await txDone(tx);
}

// ---- Valores sueltos ----

async function kvGet(key) {
  const db = await openDb();
  const tx = db.transaction(KV, 'readonly');
  const req = tx.objectStore(KV).get(key);
  await txDone(tx);
  return req.result;
}

async function kvSet(key, value) {
  const db = await openDb();
  const tx = db.transaction(KV, 'readwrite');
  tx.objectStore(KV).put(value, key);
  await txDone(tx);
}

async function kvDelete(key) {
  const db = await openDb();
  const tx = db.transaction(KV, 'readwrite');
  tx.objectStore(KV).delete(key);
  await txDone(tx);
}

// Acceso a la carpeta de música elegida por el usuario (FileSystemDirectoryHandle).
// Solo se guarda el acceso, no las canciones: no ocupa espacio.
export const getMusicDirHandle = () => kvGet('musicDir');
export const setMusicDirHandle = (handle) => kvSet('musicDir', handle);
export const clearMusicDir = () => kvDelete('musicDir');
