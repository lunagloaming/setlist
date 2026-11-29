import { Signal } from '@angular/core';
import { Playlist, PlaylistDetail } from '../models/playlist';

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
  abstract getPlaylist(id: string): Promise<PlaylistDetail>;
  /** Replace the ordered favourites list with these playlist ids. */
  abstract setFavourites(ids: string[]): void;
}
