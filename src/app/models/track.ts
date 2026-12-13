/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
export interface Track {
  id: string;
  title: string;
  artists: string;
  album: string;
  /**
   * Tempo. Spotify tracks don't carry BPM, key, energy or valence: those load separately as audio
   * features (MusicLibrary.features), where Spotify provides them at all.
   */
  bpm?: number;
  /** Camelot notation, e.g. "8A" */
  key?: string;
  /** 0..1 */
  energy?: number;
  /** 0..1 */
  valence?: number;
  durationSec: number;
  /** Colour shown until the artwork loads, or instead of it (derived from the id). */
  color: string;
  /** When it was added to the playlist (ISO), when the source provides it. */
  addedAt?: string;
  /** Artwork URL, when the source provides one. */
  imageUrl?: string;
  /** Largest artwork, shown when hovering the now-playing image. */
  largeImageUrl?: string;
}
