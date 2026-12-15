/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
export interface Playlist {
  id: string;
  name: string;
  owner: string;
  /** ISO timestamp of last modification, when known. */
  modified?: string;
  /** Colour shown until the cover loads, or instead of it (derived from the id). */
  color: string;
  /** Cover image URL, when the source provides one. */
  imageUrl?: string;
  /** Largest cover image, for the playlist header; absent in entries cached before this was stored. */
  largeImageUrl?: string;
  trackIds: string[];
  /** Number of tracks when trackIds is not populated. */
  trackCount?: number;
}

/** Playlist with its tracks resolved. */
export interface PlaylistDetail extends Playlist {
  /** The tracks shown: Spotify's list without any we hid (see MusicLibrary.removeTrack). */
  tracks: Track[];
  durationSec: number;
  /** Only when some of its tracks are hidden: every track in Spotify's order, and the hidden ids. */
  allTracks?: Track[];
  hiddenIds?: string[];
  /**
   * Entries not fetched yet (pending tracks, see models/track isPending): present only while some
   * are. A long playlist loads the pages that are on screen, or otherwise needed, and no more.
   */
  unloaded?: number;
}

import type { Track } from './track';
