/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { isPending, Track } from '../models/track';

export type SortKey = 'title' | 'album' | 'bpm' | 'key' | 'mood' | 'duration' | 'added';
export const SORT_KEYS: readonly SortKey[] = ['title', 'album', 'bpm', 'key', 'mood', 'duration', 'added'];
export interface SortState {
  key: SortKey;
  dir: 'asc' | 'desc';
}

/** The values a sort can use for a track (features may arrive after the track itself). */
export interface SortValues {
  bpm?: number;
  key?: string;
  energy?: number;
  valence?: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Camelot position: 1A, 1B, 2A, ... 12B. Undefined when there is no key. */
function camelotRank(key: string | undefined): number | undefined {
  const m = /^(\d{1,2})([AB])$/.exec(key ?? '');
  return m ? Number(m[1]) * 2 + (m[2] === 'B' ? 1 : 0) : undefined;
}

/**
 * Emotionify's default order, "Distance From Origin": ascending distance from (0, 0) on the
 * valence x energy plane, so sad/slow tracks come first and happy/energetic ones last.
 */
export function emotionifyDistance(valence: number | undefined, energy: number | undefined): number | undefined {
  return valence === undefined || energy === undefined ? undefined : Math.hypot(valence, energy);
}

/** The number or string a track sorts by, or undefined if it has none (those sort last either way). */
function sortValue(key: SortKey, t: Track, v: SortValues): number | string | undefined {
  if (isPending(t)) return undefined;
  switch (key) {
    case 'title': return t.title;
    case 'album': return t.album;
    case 'bpm': return v.bpm;
    case 'key': return camelotRank(v.key);
    case 'mood': return emotionifyDistance(v.valence, v.energy);
    case 'duration': return t.durationSec;
    case 'added': return t.addedAt; // ISO timestamps sort as text
  }
}

/**
 * Tracks in displayed order. Without a sort this is the natural (playlist) order. Ascending is a
 * stable sort, so ties keep natural order; descending is the exact reverse of ascending. Tracks
 * with no value for the column (e.g. features not loaded yet) always go last. For "mood" ascending
 * is Emotionify order and descending is reverse Emotionify order.
 *
 * Tracks still to load (pending entries of a long playlist) go last too, in their own order:
 * as each page arrives its tracks take their sorted places among those already shown.
 */
export function sortTracks(tracks: Track[], sort: SortState | null, valuesOf: (t: Track) => SortValues): Track[] {
  if (!sort) return tracks;
  const known: { t: Track; v: number | string }[] = [];
  const unknown: Track[] = [];
  for (const t of tracks) {
    const v = sortValue(sort.key, t, valuesOf(t));
    if (v === undefined) unknown.push(t); else known.push({ t, v });
  }
  known.sort((a, b) =>
    typeof a.v === 'string' ? collator.compare(a.v, b.v as string) : a.v - (b.v as number));
  const ordered = known.map(k => k.t);
  if (sort.dir === 'desc') ordered.reverse();
  return [...ordered, ...unknown];
}
