/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Track } from '../models/track';
import { colorFor, FeatureRecord, latestAdded } from './spotify-playlists';
import { done, openDb, STORE_FEATURES, STORE_META, STORE_TRACKS, wrap } from './db';

/**
 * Persistent track cache in IndexedDB, built to stay well inside browser storage limits:
 *  - compact rows (colour is derived, common image URL prefix dropped),
 *  - a hard byte budget (a fraction of the origin's quota, capped), with least-recently-used
 *    playlists evicted to stay under it,
 *  - quota errors are survivable: evict, retry once, then give up quietly.
 * Everything here is an optimisation; every failure just means "not cached".
 */

const IMAGE_PREFIX = 'https://i.scdn.co/image/';
const MAX_BUDGET = 64 * 1024 * 1024;
const FALLBACK_BUDGET = 32 * 1024 * 1024;
/** Bump when stored rows gain fields; older entries are then treated as missing and refetched. */
const FORMAT = 4; // 3: placeholders for unplayable entries, so positions match Spotify's; 4: unavailable
/** Features are tiny (~60 bytes each); stop adding past this many tracks. */
const MAX_FEATURES = 150_000;
const QUOTA_FRACTION = 0.1;
/** Don't add to a nearly full origin, whatever our own share is. */
const FULL_ORIGIN = 0.8;

type Row = [id: string, title: string, artists: string, album: string, sec: number, img: string, addedAt: string, largeImg: string,
  unavailable?: 1];

export interface TrackMeta {
  id: string;
  snapshotId: string;
  /** Total runtime in seconds. */
  sec: number;
  /** Latest added-at among the tracks ('' if none). Absent in entries written before it was stored. */
  modified?: string;
  /** Row layout version (see FORMAT); absent or lower means a legacy entry. */
  format?: number;
  /** Approximate stored size. */
  bytes: number;
  lastUsed: number;
}
interface TrackRecord { id: string; rows: Row[] }
/** f = [bpm, key, energy, valence]; absent when Spotify has none. */
interface FeatureRow { id: string; f?: [number, string, number, number] }

const shorten = (u: string | undefined) => (u?.startsWith(IMAGE_PREFIX) ? u.slice(IMAGE_PREFIX.length) : u) ?? '';
const expand = (u: string) => (!u ? undefined : u.startsWith('http') ? u : IMAGE_PREFIX + u);

export function isCurrent(m: TrackMeta | undefined): m is TrackMeta {
  return m?.format === FORMAT;
}

function encode(tracks: Track[]): { rows: Row[]; bytes: number } {
  let bytes = 0;
  const rows = tracks.map((t): Row => {
    const img = shorten(t.imageUrl);
    const large = shorten(t.largeImageUrl);
    const row: Row = [t.id, t.title, t.artists, t.album, t.durationSec, img, t.addedAt ?? '', large];
    if (t.unavailable) row.push(1);
    bytes += 40 + t.id.length + t.title.length + t.artists.length + t.album.length + img.length + large.length + (t.addedAt?.length ?? 0);
    return row;
  });
  return { rows, bytes };
}

function decode(rows: Row[]): Track[] {
  return rows.map(([id, title, artists, album, durationSec, img, addedAt, large, unavailable]) => ({
    id, title, artists, album, durationSec, color: colorFor(id),
    imageUrl: expand(img),
    largeImageUrl: expand(large),
    addedAt: addedAt || undefined,
    ...(unavailable && { unavailable: true as const }),
  }));
}

async function budget(): Promise<number> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota) {
      if (e.usage && e.usage / e.quota > FULL_ORIGIN) return 0;
      return Math.min(MAX_BUDGET, Math.floor(e.quota * QUOTA_FRACTION));
    }
  } catch { /* fall through */ }
  return FALLBACK_BUDGET;
}

export class TrackStore {
  private constructor(private readonly db: IDBDatabase, private readonly limit: number) {}

  /** Null if IndexedDB is unavailable or the origin has no room to spare. */
  static async open(): Promise<TrackStore | null> {
    const [db, limit] = await Promise.all([openDb(), budget()]);
    return db && limit > 0 ? new TrackStore(db, limit) : null;
  }

  /** Ask the browser not to evict the origin's storage under pressure. Best effort; main thread only. */
  static requestPersistence(): void {
    void navigator.storage?.persist?.().catch(() => {});
  }

  /** Cached audio features for these tracks (only the ones we have). */
  async getFeatures(ids: string[]): Promise<FeatureRecord[]> {
    const store = this.db.transaction(STORE_FEATURES).objectStore(STORE_FEATURES);
    const rows = await Promise.all(ids.map(id => wrap(store.get(id) as IDBRequest<FeatureRow | undefined>)));
    return rows.flatMap((r): FeatureRecord[] =>
      r ? [{ id: r.id, f: r.f && { bpm: r.f[0], key: r.f[1], energy: r.f[2], valence: r.f[3] } }] : []);
  }

  /** Every cached audio feature record (for a backup). */
  async allFeatures(): Promise<FeatureRecord[]> {
    const rows = await wrap(this.db.transaction(STORE_FEATURES).objectStore(STORE_FEATURES).getAll() as IDBRequest<FeatureRow[]>);
    return rows.map(r => ({ id: r.id, f: r.f && { bpm: r.f[0], key: r.f[1], energy: r.f[2], valence: r.f[3] } }));
  }

  /** How many tracks have cached features (or are known to have none). */
  async featureCount(): Promise<number> {
    return wrap(this.db.transaction(STORE_FEATURES).objectStore(STORE_FEATURES).count());
  }

  /** Store audio features. Silently does nothing once the cap is reached; throws on a storage error. */
  async putFeatures(records: FeatureRecord[]): Promise<void> {
    const tx = this.db.transaction(STORE_FEATURES, 'readwrite');
    const store = tx.objectStore(STORE_FEATURES);
    if ((await wrap(store.count())) > MAX_FEATURES) return;
    for (const r of records) {
      store.put({ id: r.id, f: r.f && [r.f.bpm, r.f.key, r.f.energy, r.f.valence] } satisfies FeatureRow);
    }
    await done(tx);
  }

  async meta(): Promise<TrackMeta[]> {
    return wrap(this.db.transaction(STORE_META).objectStore(STORE_META).getAll() as IDBRequest<TrackMeta[]>);
  }

  /** The cached tracks, only if they are for exactly this snapshot. Marks the entry as recently used. */
  async get(id: string, snapshotId: string): Promise<Track[] | null> {
    const tx = this.db.transaction([STORE_META, STORE_TRACKS], 'readwrite');
    const metas = tx.objectStore(STORE_META);
    const meta = await wrap(metas.get(id) as IDBRequest<TrackMeta | undefined>);
    // Legacy-format entries are treated as missing, so they get refetched.
    if (!isCurrent(meta) || meta.snapshotId !== snapshotId) return null;
    const rec = await wrap(tx.objectStore(STORE_TRACKS).get(id) as IDBRequest<TrackRecord | undefined>);
    if (!rec) return null;
    metas.put({ ...meta, lastUsed: Date.now() });
    return decode(rec.rows);
  }

  /** Store (replacing any older copy). Returns whether it was stored. */
  async put(id: string, snapshotId: string, tracks: Track[]): Promise<boolean> {
    const { rows, bytes } = encode(tracks);
    if (bytes > this.limit) return false;
    const meta: TrackMeta = {
      id, snapshotId, bytes, lastUsed: Date.now(), modified: latestAdded(tracks), format: FORMAT, sec: tracks.reduce((s, t) => s + t.durationSec, 0),
    };
    for (const evictAll of [false, true]) {
      try {
        await this.write(meta, rows, evictAll);
        return true;
      } catch (err) {
        // Only a full disk is worth retrying (after making room); anything else, give up.
        if ((err as DOMException | undefined)?.name !== 'QuotaExceededError') return false;
      }
    }
    return false;
  }

  /** Drop everything that is not a current playlist at its current snapshot. */
  async prune(valid: ReadonlyMap<string, string>): Promise<void> {
    const tx = this.db.transaction([STORE_META, STORE_TRACKS], 'readwrite');
    const metas = await wrap(tx.objectStore(STORE_META).getAll() as IDBRequest<TrackMeta[]>);
    for (const m of metas) if (valid.get(m.id) !== m.snapshotId) this.remove(tx, m.id);
    await done(tx);
  }

  private remove(tx: IDBTransaction, id: string): void {
    tx.objectStore(STORE_META).delete(id);
    tx.objectStore(STORE_TRACKS).delete(id);
  }

  /** One transaction: evict least-recently-used entries until the new one fits, then store it. */
  private async write(meta: TrackMeta, rows: Row[], evictHalf: boolean): Promise<void> {
    const tx = this.db.transaction([STORE_META, STORE_TRACKS], 'readwrite');
    const others = (await wrap(tx.objectStore(STORE_META).getAll() as IDBRequest<TrackMeta[]>))
      .filter(m => m.id !== meta.id)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    let total = meta.bytes + others.reduce((s, m) => s + m.bytes, 0);
    let evict = evictHalf ? Math.ceil(others.length / 2) : 0;
    for (const m of others) {
      if (total <= this.limit && evict <= 0) break;
      this.remove(tx, m.id);
      total -= m.bytes;
      evict--;
    }
    tx.objectStore(STORE_META).put(meta);
    tx.objectStore(STORE_TRACKS).put({ id: meta.id, rows } satisfies TrackRecord);
    await done(tx);
  }
}
