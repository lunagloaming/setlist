/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, inject, Injectable, signal } from '@angular/core';
import { Track } from '../models/track';
import { EmotionifyDir, emotionifyOrder, insertionIndex, reorderMoves } from '../util/emotionify';
import { SortValues } from '../util/sort';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { SpotifyApiError } from './spotify-library';
import { Toasts } from './toasts';

const EMOTIONIFY_KEY = 'setlist.emotionify';
const TOAST_KEY = 'emotionify';
/** The progress message stays up this long at most (it is dismissed when the re-sort ends). */
const PROGRESS_TOAST_MS = 60 * 60_000;

function load(): Map<string, EmotionifyDir> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(EMOTIONIFY_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return new Map();
    return new Map(Object.entries(v).filter((e): e is [string, EmotionifyDir] => e[1] === 'asc' || e[1] === 'desc'));
  } catch {
    return new Map();
  }
}

/**
 * Playlists kept in Emotionify order ('asc') or Reverse Emotionify order ('desc'). Off unless the
 * user turns it on. Turning it on re-sorts the playlist on Spotify (for good); while on, tracks
 * copied or moved in go to their place in that order (see TrackActions).
 */
@Injectable({ providedIn: 'root' })
export class Emotionify {
  private readonly library = inject(MusicLibrary);
  private readonly state = inject(PlaybackState);
  private readonly toasts = inject(Toasts);

  /** Playlist id to order, as chosen; absent means off. */
  private readonly chosen = signal<ReadonlyMap<string, EmotionifyDir>>(load());
  /** Emotionify needs energy/valence; without them it is off everywhere (the choices are kept). */
  readonly available = this.library.featuresAvailable;
  /** Playlist id to order, for playlists Emotionify is in effect on. */
  readonly modes = computed<ReadonlyMap<string, EmotionifyDir>>(() => (this.available() ? this.chosen() : new Map()));
  constructor() {
    // Changed in another Setlist tab or window.
    addEventListener('storage', e => { if (e.key === EMOTIONIFY_KEY) this.chosen.set(load()); });
  }

  /** The playlist being re-sorted, if any (one at a time). */
  readonly sorting = signal<string | null>(null);

  mode(id: string): EmotionifyDir | undefined {
    return this.modes().get(id);
  }

  /** Off: just forget the setting; the playlist keeps its current order. */
  disable(id: string): void {
    this.set(id, undefined);
  }

  /** Re-sort the playlist into this order on Spotify, then keep it so. If that fails, nothing changes here. */
  async enable(id: string, dir: EmotionifyDir): Promise<void> {
    if (!this.available()) return void this.toasts.show("Emotionify needs mood data Spotify doesn't give this app", TOAST_KEY);
    if (this.sorting()) return void this.toasts.show('Wait for the current re-sort to finish', TOAST_KEY);
    const name = `“${this.name(id)}”`;
    const what = dir === 'asc' ? 'Emotionify' : 'Reverse Emotionify';
    this.sorting.set(id);
    this.toasts.show(`Sorting ${name} into ${what} order…`, TOAST_KEY, PROGRESS_TOAST_MS);
    try {
      const tracks = await this.library.trackList(id);
      const valuesOf = await this.valuesFor(tracks);
      const moves = reorderMoves(emotionifyOrder(tracks, valuesOf, dir));
      await this.library.reorderTracks(id, moves, p => this.toasts.show(p.waitSec
        ? `Spotify asked us to slow down; resuming in ${p.waitSec}s (${p.done}/${p.total} moved)`
        : `Sorting ${name}: ${p.done}/${p.total} moved`, TOAST_KEY, PROGRESS_TOAST_MS));
      this.set(id, dir);
      this.toasts.show(`${name} is in ${what} order`, TOAST_KEY);
    } catch (err) {
      const msg = err instanceof SpotifyApiError && err.status === 403
        ? `Can't reorder ${name}: it's someone else's playlist`
        : `Couldn't sort ${name}: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('Emotionify failed:', err);
      this.toasts.show(msg, TOAST_KEY, 8000);
    } finally {
      this.sorting.set(null);
      await this.state.reload(id).catch(() => {});
    }
  }

  /**
   * Where a track added to this playlist goes: its place in the playlist's order, or undefined
   * (the end) when the playlist isn't emotionified.
   */
  async insertPosition(playlistId: string, track: Track): Promise<number | undefined> {
    const dir = this.mode(playlistId);
    if (!dir) return undefined;
    const tracks = await this.library.trackList(playlistId);
    const valuesOf = await this.valuesFor([...tracks, track]);
    return insertionIndex(tracks, valuesOf, track, dir);
  }

  /** Energy/valence for these tracks, loading what's missing first. */
  private async valuesFor(tracks: Track[]): Promise<(t: Track) => SortValues> {
    const feats = await this.library.ensureFeatures(tracks.map(t => t.id));
    return t => {
      const f = feats.get(t.id);
      return { energy: f?.energy ?? t.energy, valence: f?.valence ?? t.valence };
    };
  }

  private name(id: string): string {
    return [...this.library.targets(), ...this.library.sources()].find(p => p.id === id)?.name ?? 'playlist';
  }

  private set(id: string, dir: EmotionifyDir | undefined): void {
    const next = new Map(this.chosen());
    if (dir) next.set(id, dir); else next.delete(id);
    this.chosen.set(next);
    try {
      localStorage.setItem(EMOTIONIFY_KEY, JSON.stringify(Object.fromEntries(next)));
    } catch { /* storage full or disabled: only for this session */ }
  }
}
