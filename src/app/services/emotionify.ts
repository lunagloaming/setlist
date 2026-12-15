/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, inject, Injectable, signal } from '@angular/core';
import { Track } from '../models/track';
import { EmotionifyDir, emotionifyOrder, insertionIndex, Move, reorderMoves } from '../util/emotionify';
import { SortValues } from '../util/sort';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { SpotifyApiError } from './spotify-library';
import { Toasts } from './toasts';
import { LargePlaylists } from './large-playlists';

const EMOTIONIFY_KEY = 'setlist.emotionify';
const TOAST_KEY = 'emotionify';
/** The progress message stays up this long at most (it is dismissed when the re-sort ends). */
const PROGRESS_TOAST_MS = 60 * 60_000;
/**
 * Spotify moves one track per request, and Setlist sends them about this many ms apart (see
 * PACE_MS in spotify-library): used for time estimates.
 */
const MS_PER_MOVE = 250;

/** "about 3 minutes", "about 1 hr 30 min": a rough duration for `n` moves. */
function roughTime(moves: number): string {
  const min = Math.max(1, Math.round((moves * MS_PER_MOVE) / 60_000));
  return min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)} hr ${min % 60} min`;
}

/** Re-sorts with more tracks than this work out their moves in a worker. */
const WORKER_MIN_TRACKS = 1000;

/** The moves that put a list into `order` (see reorderMoves), in a worker for a long list. */
function movesFor(order: number[]): Promise<Move[]> {
  if (order.length <= WORKER_MIN_TRACKS || typeof Worker === 'undefined') return Promise.resolve(reorderMoves(order));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/moves.worker', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Move[]>) => { worker.terminate(); resolve(data); };
    worker.onerror = e => { worker.terminate(); reject(new Error(e.message || 'Working out the moves failed')); };
    worker.postMessage(order);
  });
}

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
  private readonly large = inject(LargePlaylists);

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
    if (!this.large.allowed(id)) {
      const n = this.large.count(id);
      return void this.toasts.show(`${name} has ${n.toLocaleString('en')} tracks. Emotionify would load all of them with their `
        + `mood data, then move nearly every one on Spotify, one request each: ${roughTime(n)}, longer if Spotify `
        + 'slows us down. Keep this tab open until it is done, or the playlist is left half sorted.',
      TOAST_KEY, 30_000, {
        label: 'I insist',
        run: () => { this.large.insist(id); void this.enable(id, dir); },
      });
    }
    const what = dir === 'asc' ? 'Emotionify' : 'Reverse Emotionify';
    this.sorting.set(id);
    this.toasts.show(`Sorting ${name} into ${what} order…`, TOAST_KEY, PROGRESS_TOAST_MS);
    try {
      const tracks = await this.library.trackList(id);
      const valuesOf = await this.valuesFor(tracks);
      const moves = await movesFor(emotionifyOrder(tracks, valuesOf, dir));
      await this.library.reorderTracks(id, moves, p => this.toasts.show(p.waitSec
        ? `Spotify asked us to slow down; resuming in ${p.waitSec}s (${p.done}/${p.total} moved)`
        : `Sorting ${name}: ${p.done}/${p.total} moved${p.total - p.done > 200
          ? `, ${roughTime(p.total - p.done)} left; keep this tab open` : ''}`, TOAST_KEY, PROGRESS_TOAST_MS));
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
    // A large playlist is used only if it is already loaded whole; otherwise the track goes at the
    // end (and, if the user insisted, into place later with one move: see placeInOrder).
    const tracks = this.large.isLarge(playlistId)
      ? await this.library.loadedTracks(playlistId)
      : await this.library.trackList(playlistId);
    if (!tracks) return undefined;
    const valuesOf = await this.valuesFor([...tracks, track]);
    return insertionIndex(tracks, valuesOf, track, dir);
  }

  /**
   * The track at `at` in an emotionified playlist (`tracks`, every one) goes to its place in the
   * order: one move on Spotify, not a re-sort. Does nothing if it is in place or the playlist isn't
   * emotionified.
   */
  async placeInOrder(playlistId: string, tracks: Track[], at: number): Promise<void> {
    const dir = this.mode(playlistId);
    const track = tracks[at];
    if (!dir || !track) return;
    const rest = tracks.filter((_, i) => i !== at);
    const k = insertionIndex(rest, await this.valuesFor(tracks), track, dir);
    if (k === at) return;
    // Spotify's insert_before counts positions before the move.
    await this.library.reorderTracks(playlistId, [{ rangeStart: at, insertBefore: k < at ? k : k + 1 }]);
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
