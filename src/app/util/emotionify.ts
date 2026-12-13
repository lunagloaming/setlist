/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Track } from '../models/track';
import { emotionifyDistance, sortTracks, SortValues } from './sort';

/** Emotionify order ('asc') or Reverse Emotionify ('desc'). */
export type EmotionifyDir = 'asc' | 'desc';

/**
 * Indexes of `tracks` in Emotionify order (reversed for 'desc'). Stable; tracks with no
 * energy/valence go last either way, as the Energy / valence column sort does.
 */
export function emotionifyOrder(tracks: Track[], valuesOf: (t: Track) => SortValues, dir: EmotionifyDir): number[] {
  // Sort positions rather than tracks, so a track that appears twice keeps both entries apart.
  const at = tracks.map((t, i) => ({ ...t, id: String(i) }));
  return sortTracks(at, { key: 'mood', dir }, t => valuesOf(tracks[Number(t.id)])).map(t => Number(t.id));
}

/**
 * Where to insert `track` into a playlist kept in Emotionify order: just after the last track that
 * belongs before it (or ties with it), or at the start if none does. Tracks without energy/valence
 * are skipped over. A track without energy/valence itself goes at the end.
 */
export function insertionIndex(tracks: Track[], valuesOf: (t: Track) => SortValues, track: Track, dir: EmotionifyDir): number {
  const distance = (t: Track) => { const v = valuesOf(t); return emotionifyDistance(v.valence, v.energy); };
  const d = distance(track);
  if (d === undefined) return tracks.length;
  for (let i = tracks.length - 1; i >= 0; i--) {
    const di = distance(tracks[i]);
    if (di !== undefined && (dir === 'asc' ? di <= d : di >= d)) return i + 1;
  }
  return 0;
}

/** One Spotify reorder: move the item at `rangeStart` to before the item now at `insertBefore`. */
export interface Move {
  rangeStart: number;
  insertBefore: number;
}

/**
 * The fewest single-item moves that rearrange a list into `order`, where `order[k]` is the
 * current index of the item that belongs at position k. The longest run already in order stays
 * put; every other item is moved in turn to just after its predecessor. Indexes in each move are
 * as Spotify sees them after the moves before it (insert_before counts positions before the move).
 */
export function reorderMoves(order: number[]): Move[] {
  const n = order.length;
  // rankAt[i]: target position of the item currently at i.
  const rankAt = new Array<number>(n);
  order.forEach((from, k) => (rankAt[from] = k));
  const keep = longestIncreasing(rankAt);
  const arr = [...rankAt];
  const moves: Move[] = [];
  for (let r = 0; r < n; r++) {
    if (keep.has(r)) continue;
    const p = arr.indexOf(r);
    arr.splice(p, 1);
    const q = r === 0 ? 0 : arr.indexOf(r - 1) + 1;
    arr.splice(q, 0, r);
    if (q === p) continue; // already in place
    moves.push({ rangeStart: p, insertBefore: q < p ? q : q + 1 });
  }
  return moves;
}

/** Values of one longest strictly increasing subsequence. */
function longestIncreasing(xs: number[]): Set<number> {
  const tails: number[] = []; // index into xs of the smallest tail of each length
  const prev = new Array<number>(xs.length).fill(-1);
  for (let i = 0; i < xs.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[tails[mid]] < xs[i]) lo = mid + 1; else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(xs[i]);
  return keep;
}
