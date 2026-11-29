import { Signal } from '@angular/core';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { TrackFeatures } from './spotify-playlists';

/**
 * Seam between the UI and wherever music data lives. The dummy
 * implementation is replaced by a Spotify-backed one (PKCE auth,
 * Web API, IndexedDB cache) in a later phase.
 */
export abstract class MusicLibrary {
  /** Favourite playlists, in order; array index + 1 is the shortcut number. */
  abstract readonly targets: Signal<Playlist[]>;
  /** Everything else, searchable. */
  abstract readonly sources: Signal<Playlist[]>;
  /** True while asynchronous API calls are in flight. */
  abstract readonly busy: Signal<boolean>;
  /** Total runtime in seconds by playlist id, for playlists where it is known. */
  abstract readonly durations: Signal<ReadonlyMap<string, number>>;
  /** Tell the library which playlists are on screen, so their data is loaded first. */
  abstract setVisible(ids: string[]): void;
  /** BPM, key, energy and valence by track id, as they are loaded. */
  abstract readonly features: Signal<ReadonlyMap<string, TrackFeatures>>;
  /**
   * The track table wants features: `visible` (on screen) are loaded first, then the rest of `all`
   * (the open playlist, in displayed order). Each call supersedes the previous one.
   */
  abstract wantFeatures(visible: string[], all: string[]): void;
  abstract getPlaylist(id: string): Promise<PlaylistDetail>;
  /** Replace the ordered favourites list with these playlist ids. */
  abstract setFavourites(ids: string[]): void;
}
