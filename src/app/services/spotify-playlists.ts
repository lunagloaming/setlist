/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Playlist } from '../models/playlist';
import { PENDING_PREFIX, Track } from '../models/track';
import { CachedPlaylist } from './playlist-cache';

export const API = 'https://api.spotify.com/v1';
export const FIRST_PAGE_URL = `${API}/me/playlists?limit=50`;

export interface ApiPlaylist {
  id: string;
  snapshot_id: string;
  name: string;
  owner?: { display_name?: string; id: string };
  /** Spotify returns these in descending order by size; dimensions may be null. */
  images?: { url: string; width: number | null; height: number | null }[] | null;
  /** Spotify renamed `tracks` to `items` in newer API versions; accept either. */
  tracks?: { total: number };
  items?: { total: number };
}

export interface Page<T> {
  items: (T | null)[];
  next: string | null;
  /** Number of items across all pages. */
  total?: number;
  /** Index of this page's first item in the whole list. */
  offset?: number;
}

/**
 * Id prefix of placeholder tracks: playlist entries Setlist can't show (removed or unavailable
 * tracks, which Spotify sends as empty items, and podcast episodes). They are kept in the track
 * list, hidden from view, so every position matches the one Spotify uses for edits.
 */
export const PLACEHOLDER_PREFIX = 'unavailable:';

export function isPlaceholder(t: { id: string }): boolean {
  return t.id.startsWith(PLACEHOLDER_PREFIX);
}

/** A track Spotify can play, add or give features for (not a local file, not a placeholder). */
export function isPlayableId(id: string): boolean {
  return !id.startsWith('local:') && !id.startsWith(PLACEHOLDER_PREFIX) && !id.startsWith(PENDING_PREFIX);
}

/** Smallest image that still covers a 40px thumbnail at 2x (images are sorted largest first). */
export function thumbnail(images: ApiPlaylist['images']): string | undefined {
  if (!images?.length) return undefined;
  for (let i = images.length - 1; i >= 0; i--) {
    if ((images[i].width ?? Infinity) >= 80) return images[i].url;
  }
  return images[0].url; // all smaller than 80px: take the largest
}

/** Stable placeholder cover colour until the image arrives (or if there is none). */
export function colorFor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 45% 38%)`;
}

/**
 * Convert one API page into cache records, skipping nulls and anything in `seen`
 * (Spotify can return the same playlist twice across pages when offsets shift mid-fetch).
 * `seen` is updated; `position` continues from `seen.size`.
 */
export function toCached(page: Page<ApiPlaylist>, seen: Set<string>): CachedPlaylist[] {
  const out: CachedPlaylist[] = [];
  for (const p of page.items) {
    if (!p || seen.has(p.id)) continue;
    const playlist: Playlist = {
      id: p.id,
      name: p.name,
      owner: p.owner?.display_name ?? p.owner?.id ?? '',
      color: colorFor(p.id),
      imageUrl: thumbnail(p.images),
      largeImageUrl: p.images?.[0]?.url, // Spotify lists images largest first
      trackIds: [],
      trackCount: (p.items ?? p.tracks)?.total ?? 0,
    };
    out.push({ id: p.id, snapshotId: p.snapshot_id, position: seen.size, playlist });
    seen.add(p.id);
  }
  return out;
}

/** Messages between SpotifyLibrary and the background playlist worker. */
export interface WorkerStart {
  token: string;
  /** URL of the page after the first one, or null if there is none. */
  next: string | null;
  /** Records from the first page, already shown by the UI. */
  first: CachedPlaylist[];
}
export type WorkerReply =
  | { type: 'page'; items: CachedPlaylist[] }
  | { type: 'done' }
  | { type: 'unauthorized' }
  | { type: 'error'; message: string };

export interface ApiTrack {
  id: string | null;
  name: string;
  duration_ms: number;
  artists?: { name: string }[];
  album?: { name: string; images?: ApiPlaylist['images'] };
  type?: string;
  /** Present because we ask with a market: false if it can't be played there, not even as another release. */
  is_playable?: boolean;
}
/** Spotify renamed the playlist item's `track` field to `item`; accept either. */
export interface ApiPlaylistItem {
  added_at?: string | null;
  item?: ApiTrack | null;
  track?: ApiTrack | null;
}

/** A playlist's last-modified time: the most recent time any track was added ('' if unknown). */
export function latestAdded(tracks: Track[]): string {
  let max = '';
  for (const t of tracks) if (t.addedAt && t.addedAt > max) max = t.addedAt;
  return max;
}

/** Most playlist items Spotify returns per request. */
export const ITEMS_PAGE = 100;

/** A page of a playlist's items (`offset` from its start), with every field Setlist shows. */
export function playlistItemsUrl(id: string, offset = 0): string {
  return `${API}/playlists/${encodeURIComponent(id)}/items?limit=${ITEMS_PAGE}&offset=${offset}&additional_types=track&market=from_token`;
}

/**
 * One entry of a playlist as the playlist itself holds it. Asked with a market (as playlistItemsUrl
 * does, to learn what can be played), Spotify may put another release in the place of a track, and since
 * February 2026 it no longer says so; edits need the original.
 */
export function heldItemUrl(id: string, position: number): string {
  const track = 'id,name,type,artists(name)';
  return `${API}/playlists/${encodeURIComponent(id)}/items?limit=1&offset=${position}&additional_types=track`
    + `&fields=${encodeURIComponent(`items(item(${track}),track(${track}))`)}`;
}

/**
 * The id of the track a playlist holds where it shows `shown`, given the entry asked for without a
 * market (see heldItemUrl). Another id counts only if title and artists agree: otherwise the playlist
 * has changed and this is some other song.
 */
export function originalId(shown: Track, held: ApiPlaylistItem | null | undefined): string {
  const t = held?.item ?? held?.track;
  if (!t?.id || t.id === shown.id) return shown.id;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return same(t.name, shown.title) && same((t.artists ?? []).map(a => a.name).join(', '), shown.artists) ? t.id : shown.id;
}

/**
 * Convert one page of playlist items to tracks, one per item, so positions match Spotify's.
 * Items that aren't playable tracks (deleted/unavailable entries, episodes) become placeholders
 * (see PLACEHOLDER_PREFIX).
 */
export function toTracks(page: Page<ApiPlaylistItem>): Track[] {
  const out: Track[] = [];
  for (const [i, entry] of page.items.entries()) {
    const t = entry?.item ?? entry?.track;
    if (!t || (t.type && t.type !== 'track')) {
      const id = `${PLACEHOLDER_PREFIX}${(page.offset ?? 0) + i}`;
      out.push({ id, title: '', artists: '', album: '', durationSec: 0, color: colorFor(id), addedAt: entry?.added_at ?? undefined });
      continue;
    }
    const id = t.id ?? `local:${t.name}`; // local files have no id
    out.push({
      id,
      title: t.name,
      artists: (t.artists ?? []).map(a => a.name).join(', '),
      album: t.album?.name ?? '',
      durationSec: Math.round(t.duration_ms / 1000),
      color: colorFor(id),
      imageUrl: thumbnail(t.album?.images),
      largeImageUrl: t.album?.images?.[0]?.url, // largest first
      addedAt: entry?.added_at ?? undefined,
      ...(t.is_playable === false && t.id && { unavailable: true as const }),
    });
  }
  return out;
}

/** Messages for the background track worker. */
export type TracksWorkerMessage =
  | { type: 'start'; token: string; jobs: { id: string; snapshotId: string }[]; visible: string[] }
  /** Playlists currently on screen, most important first; they are loaded before the rest. */
  | { type: 'priority'; ids: string[] }
  /** The main thread is fetching this playlist itself; no need to do it again. */
  | { type: 'skip'; id: string };
export type TracksReply =
  /** `tracks` is present only when the worker could not persist them (so the main thread must keep them). */
  | { type: 'tracks'; id: string; snapshotId: string; sec: number; modified: string; tracks?: Track[] }
  | { type: 'done' }
  | { type: 'unauthorized' }
  | { type: 'error'; message: string };

/** Messages for the pages worker: fetch these pages of one playlist (offsets), a few at a time. */
export type PagesWorkerMessage =
  | { type: 'start'; token: string; id: string; offsets: number[] }
  /** These offsets are wanted on screen: fetch them next. */
  | { type: 'priority'; offsets: number[] };
export type PagesReply =
  | { type: 'page'; offset: number; tracks: Track[] }
  | { type: 'done' }
  | { type: 'unauthorized' }
  | { type: 'error'; message: string };

/** What Spotify's audio features give us for the track table. */
export interface TrackFeatures {
  bpm: number;
  /** Camelot notation, e.g. "8A"; '' when Spotify could not detect a key. */
  key: string;
  /** 0..1 */
  energy: number;
  /** 0..1 */
  valence: number;
}
/** `f` absent: Spotify has no features for this track (remembered so we don't ask again). */
export interface FeatureRecord {
  id: string;
  f?: TrackFeatures;
}
export interface ApiAudioFeatures {
  id: string;
  tempo: number;
  /** Pitch class, 0 = C ... 11 = B; -1 if not detected. */
  key: number;
  /** 1 = major, 0 = minor. */
  mode: number;
  energy: number;
  valence: number;
}

// Camelot number for each pitch class (C, C#, D, ... B), major (B) and minor (A).
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

export function camelot(key: number, mode: number): string {
  if (!Number.isInteger(key) || key < 0 || key > 11) return '';
  return mode === 1 ? `${CAMELOT_MAJOR[key]}B` : `${CAMELOT_MINOR[key]}A`;
}

export function toFeatures(a: ApiAudioFeatures): TrackFeatures {
  return { bpm: Math.round(a.tempo), key: camelot(a.key, a.mode), energy: a.energy, valence: a.valence };
}

export const AUDIO_FEATURES_URL = `${API}/audio-features`;
/** Spotify's per-request cap on audio-features lookups. */
export const FEATURES_BATCH = 100;

/** Messages for the background audio-features worker. */
export interface FeaturesRequest {
  token: string;
  /** Track ids to load first (the rows on screen). Replaces any earlier request's lists. */
  high: string[];
  /** Then these (the rest of the playlist). */
  low: string[];
}
export type FeaturesReply =
  | { type: 'features'; records: FeatureRecord[] }
  | { type: 'unauthorized' }
  /** Spotify refuses audio features to this app (HTTP 403). */
  | { type: 'unavailable' }
  | { type: 'error'; message: string };

