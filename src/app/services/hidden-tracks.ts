/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

const HIDDEN_KEY = 'setlist.hidden';

/**
 * Tracks we "removed" from playlists we aren't allowed to edit (someone else's playlist, where we
 * turned out not to be a collaborator). Spotify keeps them, so we hide them ourselves: by playlist
 * id, every occurrence of each track id. Kept in localStorage so it survives page loads.
 */
export class HiddenTracks {
  private readonly byPlaylist: Map<string, Set<string>>;

  constructor(private readonly storage: Storage | null = globalThis.localStorage ?? null) {
    this.byPlaylist = new Map();
    try {
      const v: unknown = JSON.parse(storage?.getItem(HIDDEN_KEY) ?? '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [id, ids] of Object.entries(v)) {
          if (!Array.isArray(ids)) continue;
          const set = new Set(ids.filter((x): x is string => typeof x === 'string'));
          if (set.size) this.byPlaylist.set(id, set);
        }
      }
    } catch { /* corrupt or unavailable: start empty */ }
  }

  has(playlistId: string, trackId: string): boolean {
    return this.byPlaylist.get(playlistId)?.has(trackId) ?? false;
  }

  hide(playlistId: string, trackId: string): void {
    const set = this.byPlaylist.get(playlistId) ?? new Set<string>();
    set.add(trackId);
    this.byPlaylist.set(playlistId, set);
    this.save();
  }

  /** Returns whether it was hidden. */
  unhide(playlistId: string, trackId: string): boolean {
    const set = this.byPlaylist.get(playlistId);
    if (!set?.delete(trackId)) return false;
    if (!set.size) this.byPlaylist.delete(playlistId);
    this.save();
    return true;
  }

  /**
   * The playlist's tracks without the hidden ones. Hidden ids are kept even while the playlist
   * doesn't contain them (snapshots come and go; a track re-added later stays hidden): only
   * reset() forgets them.
   */
  filter<T extends { id: string }>(playlistId: string, tracks: T[]): T[] {
    const set = this.byPlaylist.get(playlistId);
    return set ? tracks.filter(t => !set.has(t.id)) : tracks;
  }

  /** Forget everything hidden in this playlist: it shows as Spotify has it again. */
  reset(playlistId: string): void {
    if (this.byPlaylist.delete(playlistId)) this.save();
  }

  private save(): void {
    try {
      this.storage?.setItem(HIDDEN_KEY, JSON.stringify(Object.fromEntries([...this.byPlaylist].map(([k, v]) => [k, [...v]]))));
    } catch { /* storage full or disabled: hidden only for this session */ }
  }
}
