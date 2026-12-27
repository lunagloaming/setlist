/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Playlist } from '../models/playlist';

import { done, openDb, STORE_PLAYLISTS as STORE, wrap } from './db';

/** One cached playlist. Primary key is `id` (the Spotify playlist id) alone. */
export interface CachedPlaylist {
  id: string;
  /** Spotify's snapshot_id when this copy was fetched; a different value means the copy is stale. */
  snapshotId: string;
  /** Index in the order Spotify returned playlists. */
  position: number;
  playlist: Playlist;
}

export class PlaylistCache {
  private constructor(private readonly db: IDBDatabase) {}

  /** Returns null if IndexedDB is unavailable; callers then simply run uncached. */
  static async open(): Promise<PlaylistCache | null> {
    const db = await openDb();
    return db ? new PlaylistCache(db) : null;
  }

  /** All cached playlists, in received order. */
  async all(): Promise<CachedPlaylist[]> {
    const rows = await wrap(this.db.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<CachedPlaylist[]>);
    return rows.sort((a, b) => a.position - b.position);
  }

  /** Add a new playlist ahead of the others, as Spotify lists it. */
  async add(id: string, snapshotId: string, playlist: Playlist): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const rows = await wrap(store.getAll() as IDBRequest<CachedPlaylist[]>);
    store.put({ id, snapshotId, playlist, position: rows.reduce((min, r) => Math.min(min, r.position), 1) - 1 });
    await done(tx);
  }

  /** Update one playlist's snapshot and details in place, keeping its position. No-op if absent. */
  async update(id: string, snapshotId: string, playlist: Playlist): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const old = await wrap(store.get(id) as IDBRequest<CachedPlaylist | undefined>);
    if (old) store.put({ ...old, snapshotId, playlist });
    await done(tx);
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
