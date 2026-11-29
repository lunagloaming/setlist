export const DB_NAME = 'setlist';
export const DB_VERSION = 2;
export const STORE_PLAYLISTS = 'playlists';
/** Track rows, keyed by playlist id. Large; read one playlist at a time. */
export const STORE_TRACKS = 'tracks';
/** Small per-playlist bookkeeping for the tracks store (snapshot, runtime, size, last use). */
export const STORE_META = 'meta';

export function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Opens the shared database (upgrading it if needed); null if IndexedDB is unavailable. */
export async function openDb(): Promise<IDBDatabase | null> {
  try {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [STORE_PLAYLISTS, STORE_TRACKS, STORE_META]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
    };
    return await wrap(req);
  } catch {
    return null;
  }
}
