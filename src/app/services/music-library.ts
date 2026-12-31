/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Signal, signal } from '@angular/core';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { TrackFeatures } from './spotify-playlists';
import { Move } from '../util/emotionify';

/**
 * What matters in a playlist that has changed (see MusicLibrary.refreshIfChanged): the playing
 * track, if it plays from there, and the rows on screen.
 */
export interface Focus { playing?: Track; onScreen: Track[] }

/** How a long reorder is getting on: moves done of total, and any rate-limit wait (seconds). */
export interface ReorderProgress {
  done: number;
  total: number;
  waitSec?: number;
}

/** The playlist is someone else's, and the user may not change it. */
export class NotEditableError extends Error {
  constructor() {
    super("This playlist can't be changed: it's someone else's");
  }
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
  /**
   * The playlist as it is known now. A long playlist that isn't cached comes back at once with
   * pending entries (grey rows) in place of the tracks not fetched yet; fetch them with want().
   */
  abstract getPlaylist(id: string): Promise<PlaylistDetail>;
  /**
   * Playlists whose tracks changed in the background (pages arriving, a change on Spotify merged
   * in), by id: the newest detail, as getPlaylist() would give it now.
   */
  readonly updated: Signal<ReadonlyMap<string, PlaylistDetail>> = signal(new Map());
  /** How far the track requests in progress for a playlist have got (0..1), by id; absent when none are. */
  readonly loadProgress: Signal<ReadonlyMap<string, number>> = signal(new Map());
  /**
   * Fetch these pending entries of a playlist (the rows on screen, or the track about to play).
   * `urgent`: ahead of bulk work. Resolves once they are in (see updated), rejects if that failed.
   */
  async want(_id: string, _entries: Track[], _urgent = true): Promise<void> {}
  /** A change check (refreshIfChanged) for this playlist is still under way. */
  refreshing?(_id: string): boolean;
  /**
   * Ask the source whether a playlist changed since its tracks were cached (a quick check, not a
   * full load). Resolves to true if it did; the next getPlaylist() then gives the new version.
   * Only what matters now is refetched: the pages of the `focus` entries (the playing track is
   * hunted for if it moved off its page). Nothing waits for the rest, sorted or not. `noticed` is
   * called as soon as a change is found, before any of that. The rest becomes pending, to
   * load when shown or needed; tracks that stayed keep their objects.
   */
  async refreshIfChanged(_id: string, _focus: Focus = { onScreen: [] }, _noticed?: () => void): Promise<boolean> {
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
  /** trackList() if every track is already loaded (no network), else null. */
  async loadedTracks(id: string): Promise<Track[] | null> {
    return this.trackList(id);
  }
  /**
   * Rearrange a playlist with single-track moves, one request at a time (see util/emotionify
   * reorderMoves for the index conventions). `progress` hears how many are done, and about waits.
   * Rejects with NotEditableError if the playlist isn't the user's to change.
   */
  abstract reorderTracks(playlistId: string, moves: Move[], progress?: (p: ReorderProgress) => void): Promise<void>;
  /** Index of the first occurrence of a track in a playlist's own order, or -1. */
  abstract trackPosition(playlistId: string, trackId: string): Promise<number>;
  /** Append a track to the end of a playlist; resolves to the index it was added at. */
  abstract appendTrack(playlistId: string, track: Track): Promise<number>;
  /** Insert a track so it ends up at `position`. */
  /** `restore`: it is being put back, so it keeps the date it had here (Spotify dates it anew). */
  abstract insertTrack(playlistId: string, track: Track, position: number, restore?: boolean): Promise<void>;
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
  /** Create an empty playlist of the user's own. It isn't a favourite yet. */
  abstract createPlaylist(name: string): Promise<Playlist>;
  /** Replace the ordered favourites list with these playlist ids. */
  abstract setFavourites(ids: string[]): void;
}
