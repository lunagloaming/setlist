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
  /** Placeholder cover colour (real cover URL later). */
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
  tracks: Track[];
  durationSec: number;
}

import type { Track } from './track';
