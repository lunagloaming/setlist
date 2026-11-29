import { Playlist } from '../models/playlist';

const DB_NAME = 'setlist';
const STORE = 'playlists';

/** One cached playlist. Primary key is `id` (the Spotify playlist id) alone. */
export interface CachedPlaylist {
  id: string;
  /** Spotify's snapshot_id when this copy was fetched; a different value means the copy is stale. */
  snapshotId: string;
  /** Index in the order Spotify returned playlists. */
  position: number;
  playlist: Playlist;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export class PlaylistCache {
  private constructor(private readonly db: IDBDatabase) {}

  /** Returns null if IndexedDB is unavailable; callers then simply run uncached. */
  static async open(): Promise<PlaylistCache | null> {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      return new PlaylistCache(await wrap(req));
    } catch {
      return null;
    }
  }

  /** All cached playlists, in received order. */
  async all(): Promise<CachedPlaylist[]> {
    const rows = await wrap(this.db.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<CachedPlaylist[]>);
    return rows.sort((a, b) => a.position - b.position);
  }

  /**
   * Make the cache match what the API just returned, in one transaction: drop playlists that
   * are gone, discard any whose snapshot_id changed, and store the fresh copies.
   */
  async sync(fresh: CachedPlaylist[]): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const cached = new Map((await wrap(store.getAll() as IDBRequest<CachedPlaylist[]>)).map(c => [c.id, c]));
    const keep = new Set(fresh.map(f => f.id));
    for (const id of cached.keys()) if (!keep.has(id)) store.delete(id);
    for (const f of fresh) {
      if (cached.get(f.id)?.snapshotId !== f.snapshotId) store.delete(f.id); // stale: discard
      store.put(f);
    }
    await done(tx);
  }
}
