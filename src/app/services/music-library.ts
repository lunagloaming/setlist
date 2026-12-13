/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Signal } from '@angular/core';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { TrackFeatures } from './spotify-playlists';
import { Move } from '../util/emotionify';

/** How a long reorder is getting on: moves done of total, and any rate-limit wait (seconds). */
export interface ReorderProgress {
  done: number;
  total: number;
  waitSec?: number;
}

/**
 * Seam between the UI and wherever music data lives: SpotifyLibrary in the app (Web API, with
 * IndexedDB caches), DummyLibrary for offline development and tests.
 */
export abstract class MusicLibrary {
  /** Favourite playlists, in order; array index + 1 is the shortcut number. */
  abstract readonly targets: Signal<Playlist[]>;
  /** Everything else, searchable. */
  abstract readonly sources: Signal<Playlist[]>;
  /**
   * How far the check of the whole library has got (0..1), while one runs (as after a page load):
   * the playlist list, then the tracks of playlists that changed. Null when none is running.
   */
  abstract readonly progress: Signal<number | null>;
  /** True while asynchronous API calls are in flight. */
  abstract readonly busy: Signal<boolean>;
  /** Total runtime in seconds by playlist id, for playlists where it is known. */
  abstract readonly durations: Signal<ReadonlyMap<string, number>>;
  /** Tell the library which playlists are on screen, so their data is loaded first. */
  abstract setVisible(ids: string[]): void;
  /**
   * False once the source has refused audio features (Spotify does for apps without extended
   * access): the table then shows Date Added instead, and Emotionify is off.
   */
  abstract readonly featuresAvailable: Signal<boolean>;
  /** BPM, key, energy and valence by track id, as they are loaded. */
  abstract readonly features: Signal<ReadonlyMap<string, TrackFeatures>>;
  /**
   * The track table wants features: `visible` (on screen) are loaded first, then the rest of `all`
   * (the open playlist, in displayed order). Each call supersedes the previous one.
   */
  abstract wantFeatures(visible: string[], all: string[]): void;
  abstract getPlaylist(id: string): Promise<PlaylistDetail>;
  /**
   * Ask the source whether a playlist changed since its tracks were cached (a quick check, not a
   * full load). Resolves to true if it did; the next getPlaylist() then loads the new version.
   */
  async refreshIfChanged(_id: string): Promise<boolean> {
    return false;
  }
  /**
   * Energy/valence (and the rest) for every one of these tracks that has them, loading whatever is
   * missing now rather than in the background. Rejects if the source can't provide them at all.
   */
  abstract ensureFeatures(ids: string[]): Promise<ReadonlyMap<string, TrackFeatures>>;
  /** Load whatever audio features for these tracks are cached locally (no network). */
  async loadCachedFeatures(_ids: string[]): Promise<void> {}
  /**
   * A playlist's tracks in the source's own order, hidden ones and placeholders for unplayable
   * entries included, so positions match the source's (see spotify-playlists PLACEHOLDER_PREFIX).
   */
  abstract trackList(id: string): Promise<Track[]>;
  /**
   * Rearrange a playlist with single-track moves, one request at a time (see util/emotionify
   * reorderMoves for the index conventions). `progress` hears how many are done, and about waits.
   */
  abstract reorderTracks(playlistId: string, moves: Move[], progress?: (p: ReorderProgress) => void): Promise<void>;
  /** Index of the first occurrence of a track in a playlist's own order, or -1. */
  abstract trackPosition(playlistId: string, trackId: string): Promise<number>;
  /** Append a track to the end of a playlist; resolves to the index it was added at. */
  abstract appendTrack(playlistId: string, track: Track): Promise<number>;
  /** Insert a track so it ends up at `position`. */
  abstract insertTrack(playlistId: string, track: Track, position: number): Promise<void>;
  /**
   * Remove a track, preferring the occurrence at `position`. Does nothing if it isn't there.
   * If the playlist can't be edited (someone else's, and we aren't a collaborator), the track is
   * hidden here instead, and stays hidden across sessions: resolves to 'hidden' in that case.
   */
  abstract removeTrack(playlistId: string, track: Track, position: number): Promise<'removed' | 'hidden'>;
  /** Show a track removeTrack() hid again. Returns whether it was hidden. */
  unhideTrack(_playlistId: string, _trackId: string): boolean {
    return false;
  }
  /** Forget every track hidden in this playlist, so it shows as Spotify has it. */
  resetHidden(_playlistId: string): void {}
  /** Replace the ordered favourites list with these playlist ids. */
  abstract setFavourites(ids: string[]): void;
}
