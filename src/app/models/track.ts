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
  /** Spotify doesn't offer it in the user's country: listed, but skipped when playing. */
  unavailable?: true;
  /** Largest artwork, shown when hovering the now-playing image. */
  largeImageUrl?: string;
}

/**
 * Id prefix of a pending entry: a place in a playlist whose track hasn't been fetched yet (long
 * playlists load page by page, as their rows come into view). Shown as a grey row; never played.
 */
export const PENDING_PREFIX = 'loading:';
let pendingSeq = 0;

/** A new pending entry. Each is its own object (and id), so rows and queue entries stay distinct. */
export function pendingTrack(): Track {
  const id = `${PENDING_PREFIX}${++pendingSeq}`;
  return { id, title: '', artists: '', album: '', durationSec: 0, color: 'var(--line)' };
}

export function isPending(t: { id: string } | undefined): boolean {
  return !!t && t.id.startsWith(PENDING_PREFIX);
}
