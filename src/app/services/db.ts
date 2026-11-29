/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
export const DB_NAME = 'setlist';
export const DB_VERSION = 3;
export const STORE_PLAYLISTS = 'playlists';
/** Track rows, keyed by playlist id. Large; read one playlist at a time. */
export const STORE_TRACKS = 'tracks';
/** Small per-playlist bookkeeping for the tracks store (snapshot, runtime, size, last use). */
export const STORE_META = 'meta';
/** Per-track audio features (BPM, key, energy, valence), keyed by track id. Independent of playlists. */
export const STORE_FEATURES = 'features';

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
      for (const name of [STORE_PLAYLISTS, STORE_TRACKS, STORE_META, STORE_FEATURES]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
    };
    return await wrap(req);
  } catch {
    return null;
  }
}
