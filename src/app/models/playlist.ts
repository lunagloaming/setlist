export interface Playlist {
  id: string;
  name: string;
  owner: string;
  /** ISO timestamp of last modification. */
  modified: string;
  /** Placeholder cover colour (real cover URL later). */
  color: string;
  trackIds: string[];
}

/** Playlist with its tracks resolved. */
export interface PlaylistDetail extends Playlist {
  tracks: Track[];
  durationSec: number;
}

import type { Track } from './track';
