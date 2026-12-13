/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Injectable, signal, computed, inject } from '@angular/core';
import { PlaylistCache, CachedPlaylist } from './playlist-cache';
import { isCurrent, TrackStore } from './track-store';
import {
  API, ApiAudioFeatures, isPlaceholder, isPlayableId, ApiPlaylist, AUDIO_FEATURES_URL, FeatureRecord, FEATURES_BATCH, toFeatures, ApiPlaylistItem, FIRST_PAGE_URL, latestAdded, Page, playlistItemsUrl, toCached, toTracks, thumbnail, TrackFeatures, FeaturesReply, FeaturesRequest, TracksReply, TracksWorkerMessage, WorkerReply, WorkerStart,
} from './spotify-playlists';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { MusicLibrary, ReorderProgress } from './music-library';
import { Move } from '../util/emotionify';
import { Toasts } from './toasts';
import { HiddenTracks } from './hidden-tracks';

const FAVOURITES_KEY = 'setlist.favourites';

/**
 * Long runs of requests (a playlist reorder, loading every track's features) are paced: one at a
 * time, at least this many ms apart; slower once Spotify has rate-limited us during the run.
 */
const PACE_MS = 250;
const PACE_SLOW_MS = 1000;
/** On a 429 without a readable Retry-After, wait 1, 2, 4, ... seconds, at most this long. */
const MAX_RATE_LIMIT_WAIT_SEC = 60;
/** Give up on a request after this many 429s in a row. */
const MAX_RATE_LIMIT_RETRIES = 6;

/**
 * When Spotify refused audio features, remembered so the next visit starts without those columns;
 * asked again after this long (ms), in case access has been granted since.
 */
const FEATURES_REFUSED_KEY = 'setlist.featuresRefused';
const FEATURES_RECHECK_MS = 7 * 24 * 60 * 60_000;

function featuresRefusedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(FEATURES_REFUSED_KEY));
    return at > 0 && Date.now() - at < FEATURES_RECHECK_MS;
  } catch {
    return false;
  }
}

/** Share of the library-check progress bar given to fetching the playlist list (the rest is tracks). */
const LIST_SHARE = 0.2;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A Spotify Web API request that came back with an error status. */
export class SpotifyApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterSec?: number) {
    super(message);
  }
}

function loadFavourites(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAVOURITES_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

@Injectable()
export class SpotifyLibrary extends MusicLibrary {
  /** In the order Spotify returned them. */
  private readonly all = signal<Playlist[]>([]);
  private readonly favouriteIds = signal<string[]>(loadFavourites());

  /** The list with last-modified times filled in where tracks are known. */
  private readonly list = computed<Playlist[]>(() => {
    const runtimes = this.runtimes();
    return this.all().map(p => {
      const modified = runtimes.get(p.id)?.modified;
      return modified ? { ...p, modified } : p;
    });
  });

  readonly targets = computed<Playlist[]>(() => {
    const byId = new Map(this.list().map(p => [p.id, p]));
    return this.favouriteIds().flatMap(id => byId.get(id) ?? []);
  });
  readonly sources = computed<Playlist[]>(() => {
    const fav = new Set(this.favouriteIds());
    return this.list().filter(p => !fav.has(p.id));
  });

  /** Latest known snapshot_id per playlist, from the playlist list. */
  private readonly snapshots = new Map<string, string>();
  /**
   * Snapshots our own edits have replaced, per playlist. Just after an edit Spotify can still
   * report the snapshot from before it; taking that as news would bring back the old track list.
   */
  private readonly superseded = new Map<string, Set<string>>();

  private supersede(id: string, old: string | undefined, now: string): void {
    if (!old || old === now) return;
    const set = this.superseded.get(id) ?? new Set<string>();
    set.add(old);
    this.superseded.set(id, set);
  }

  /** A snapshot Spotify reports for a playlist is one we have already moved past ourselves. */
  private isSuperseded(id: string, snapshotId: string): boolean {
    return this.superseded.get(id)?.has(snapshotId) ?? false;
  }
  /**
   * Session-only track cache. An entry is used only while its snapshotId equals the playlist's
   * current one, so a changed playlist can never be shown from an old copy.
   */
  private readonly details = new Map<string, { snapshotId: string; tracks: Promise<Track[]> }>();

  /** Runtime of each playlist whose tracks are known, valid for the stated snapshot. */
  private readonly runtimes = signal(new Map<string, { snapshotId: string; sec: number; modified: string }>());
  readonly durations = computed(() => new Map([...this.runtimes()].map(([id, r]) => [id, r.sec])));
  private trackWorker: Worker | null = null;
  private visible: string[] = [];
  private readonly store: Promise<TrackStore | null> = TrackStore.open().catch(() => null);
  /** Snapshot of each playlist whose tracks are in the persistent store. */
  private persisted = new Map<string, string>();

  readonly features = signal<ReadonlyMap<string, TrackFeatures>>(new Map());
  private readonly toasts = inject(Toasts);
  private featuresWorker: Worker | null = null;
  /** Tracks Spotify has no features for. */
  private readonly noFeatures = new Set<string>();
  /** Tracks already looked up in the persistent store (so we only ask it once). */
  private readonly featuresChecked = new Set<string>();
  private featuresSeq = 0;
  private lastFeaturesRequest: Omit<FeaturesRequest, 'token'> | null = null;
  private featuresRefreshed = false;
  readonly featuresAvailable = signal(!featuresRefusedRecently());

  /** Tracks "removed" from playlists we can't edit; see removeTrack(). */
  private readonly hidden = new HiddenTracks();

  readonly progress = signal<number | null>(null);
  /** Background track jobs of the current library check, and those finished (or loaded another way). */
  private trackJobs = new Set<string>();
  private readonly trackJobsDone = new Set<string>();

  private trackJobDone(id: string): void {
    if (!this.trackJobs.has(id) || this.trackJobsDone.has(id)) return;
    this.trackJobsDone.add(id);
    this.progress.set(LIST_SHARE + (1 - LIST_SHARE) * (this.trackJobsDone.size / this.trackJobs.size));
  }

  private readonly inFlight = signal(0);
  readonly busy = computed(() => this.inFlight() > 0);

  constructor() {
    super();
    TrackStore.requestPersistence();
    // Favourites changed in another Setlist tab or window: follow them, so the number keys here
    // mean the same playlists as the list on screen there.
    addEventListener('storage', e => {
      if (e.key === FAVOURITES_KEY) this.favouriteIds.set(loadFavourites());
    });
    this.loadPlaylists().catch(err => console.warn('Could not refresh playlists', err));
  }

  setVisible(ids: string[]): void {
    this.visible = ids;
    this.trackWorker?.postMessage({ type: 'priority', ids } satisfies TracksWorkerMessage);
  }

  wantFeatures(visible: string[], all: string[]): void {
    void this.requestFeatures(visible, all).catch(err => console.warn('Could not request audio features', err));
  }

  private async requestFeatures(visible: string[], all: string[]): Promise<void> {
    if (!this.featuresAvailable()) return;
    const seq = ++this.featuresSeq;
    const playable = (ids: string[]) => [...new Set(ids)].filter(isPlayableId);
    const everything = playable(all);
    const known = (id: string) => this.features().has(id) || this.noFeatures.has(id);

    // Persisted values first: no network needed for those.
    const unchecked = everything.filter(id => !known(id) && !this.featuresChecked.has(id));
    if (unchecked.length) {
      const stored = await (await this.store)?.getFeatures(unchecked).catch(() => []) ?? [];
      if (seq !== this.featuresSeq) return; // a newer request superseded this one
      for (const id of unchecked) this.featuresChecked.add(id);
      this.applyFeatures(stored);
    }

    const high = playable(visible).filter(id => !known(id));
    const low = everything.filter(id => !known(id));
    if (!high.length && !low.length) return;
    this.lastFeaturesRequest = { high, low };
    this.featuresRefreshed = false;
    await this.sendFeaturesRequest();
  }

  private async sendFeaturesRequest(): Promise<void> {
    const req = this.lastFeaturesRequest;
    if (!req) return;
    let token = SpotifyAuth.accessToken();
    if (!token) {
      await SpotifyAuth.refresh();
      token = SpotifyAuth.accessToken();
    }
    if (!token) return;
    this.featuresWorker ??= this.startFeaturesWorker();
    this.featuresWorker.postMessage({ token, ...req } satisfies FeaturesRequest);
  }

  private startFeaturesWorker(): Worker {
    const worker = new Worker(new URL('../workers/features.worker', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<FeaturesReply>) => {
      switch (data.type) {
        case 'features':
          this.applyFeatures(data.records);
          break;
        case 'unauthorized':
          // Token expired while the worker was running: refresh and resend once.
          if (!this.featuresRefreshed) {
            this.featuresRefreshed = true;
            void SpotifyAuth.refresh().then(() => this.sendFeaturesRequest());
          }
          break;
        case 'unavailable':
          this.featuresRefused();
          worker.terminate();
          this.featuresWorker = null;
          break;
        case 'error':
          console.warn('Audio features batch failed', data.message);
          break;
      }
    };
    worker.onerror = e => {
      console.warn('Audio features worker failed', e.message);
      worker.terminate();
      this.featuresWorker = null;
    };
    return worker;
  }

  /** Spotify refused audio features (403): this app isn't allowed them. Remember, and say so once. */
  private featuresRefused(): void {
    if (!this.featuresAvailable()) return;
    this.featuresAvailable.set(false);
    try {
      localStorage.setItem(FEATURES_REFUSED_KEY, String(Date.now()));
    } catch { /* only for this session */ }
    this.toasts.show("Spotify doesn't give this app BPM, key or mood data, so those columns and Emotionify are off", 'features', 10_000);
  }

  private applyFeatures(records: { id: string; f?: TrackFeatures }[]): void {
    if (!records.length) return;
    const next = new Map(this.features());
    for (const r of records) {
      if (r.f) next.set(r.id, r.f);
      else this.noFeatures.add(r.id);
    }
    this.features.set(next);
  }

  setFavourites(ids: string[]): void {
    // Keep saved favourites we can't see yet (the playlist list may still be loading) rather than
    // silently forgetting them; they sit after the ones just chosen.
    const known = new Set(this.all().map(p => p.id));
    const chosen = new Set(ids);
    const unseen = this.favouriteIds().filter(id => !chosen.has(id) && !known.has(id));
    const next = [...ids, ...unseen];
    this.favouriteIds.set(next);
    try {
      localStorage.setItem(FAVOURITES_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('Could not save favourites', err);
    }
  }

  /**
   * The playlist as the user sees it: without placeholders for entries that can't be shown, and
   * without tracks hidden by removeTrack().
   */
  async getPlaylist(id: string): Promise<PlaylistDetail> {
    const { p, tracks: raw } = await this.loadPlaylist(id);
    const all = raw.filter(t => !isPlaceholder(t));
    const tracks = this.hidden.filter(id, all);
    const detail: PlaylistDetail = {
      ...p, trackIds: tracks.map(t => t.id), tracks, durationSec: tracks.reduce((s, t) => s + t.durationSec, 0),
    };
    if (tracks.length === all.length) return detail;
    const shown = new Set(tracks.map(t => t.id));
    return { ...detail, allTracks: all, hiddenIds: [...new Set(all.map(t => t.id).filter(t => !shown.has(t)))] };
  }

  /**
   * The playlist's tracks exactly as Spotify has them, placeholders included, so positions match
   * the API's (use these, never getPlaylist's, for any position sent to Spotify).
   */
  private async allTracks(id: string): Promise<Track[]> {
    return (await this.loadPlaylist(id)).tracks;
  }

  private async loadPlaylist(id: string): Promise<{ p: Playlist; tracks: Track[] }> {
    const p = this.all().find(x => x.id === id);
    const snapshotId = this.snapshots.get(id);
    if (!p || snapshotId === undefined) throw new Error(`Unknown playlist ${id}`);
    let entry = this.details.get(id);
    if (entry?.snapshotId !== snapshotId) {
      const tracks = this.loadTracks(id, snapshotId);
      entry = { snapshotId, tracks };
      this.details.set(id, entry);
      void tracks.then(t => {
        this.recordRuntime(id, snapshotId, t);
        if (p.trackCount !== t.length) this.all.update(l => l.map(x => (x.id === id ? { ...x, trackCount: t.length } : x)));
      }, () => {});
      // Don't cache failures.
      tracks.catch(() => { if (this.details.get(id) === entry) this.details.delete(id); });
    }
    return { p, tracks: await entry.tracks };
  }

  /**
   * Fetch just the playlist's current snapshot_id (plus the cheap header fields). If it differs from
   * the one we hold, adopt it so getPlaylist() reloads the tracks, and refresh the list entry and
   * the persisted playlist list to match.
   */
  override async refreshIfChanged(id: string): Promise<boolean> {
    const known = this.snapshots.get(id);
    if (known === undefined) return false;
    const fields = 'snapshot_id,name,images,owner(id,display_name)';
    const r = await this.get<Pick<ApiPlaylist, 'snapshot_id' | 'name' | 'images' | 'owner'>>(
      `${API}/playlists/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`,
    );
    // A local edit (applyChange) moved the snapshot on while we asked: that one is newer.
    if (this.snapshots.get(id) !== known || r.snapshot_id === known) return false;
    // Spotify hasn't caught up with our own edit yet: what we hold is newer.
    if (this.isSuperseded(id, r.snapshot_id)) return false;
    this.snapshots.set(id, r.snapshot_id);
    this.details.delete(id);
    this.runtimes.update(m => { const n = new Map(m); n.delete(id); return n; });
    const old = this.all().find(p => p.id === id);
    if (old) {
      const playlist: Playlist = {
        ...old,
        name: r.name ?? old.name,
        owner: r.owner?.display_name ?? r.owner?.id ?? old.owner,
        ...(r.images !== undefined && { imageUrl: thumbnail(r.images), largeImageUrl: r.images?.[0]?.url }),
      };
      this.all.update(l => l.map(p => (p.id === id ? playlist : p)));
      void PlaylistCache.open()
        .then(c => c?.update(id, r.snapshot_id, playlist))
        .catch(err => console.warn('Playlist cache write failed', err));
    }
    return true;
  }

  override async loadCachedFeatures(ids: string[]): Promise<void> {
    const todo = [...new Set(ids)].filter(id => isPlayableId(id) && !this.features().has(id) && !this.noFeatures.has(id));
    if (!todo.length) return;
    this.applyFeatures(await (await this.store)?.getFeatures(todo).catch(() => []) ?? []);
    for (const id of todo) this.featuresChecked.add(id);
  }

  async ensureFeatures(ids: string[]): Promise<ReadonlyMap<string, TrackFeatures>> {
    const want = [...new Set(ids)].filter(isPlayableId);
    const missing = () => want.filter(id => !this.features().has(id) && !this.noFeatures.has(id));
    let todo = missing();
    if (todo.length) {
      this.applyFeatures(await (await this.store)?.getFeatures(todo).catch(() => []) ?? []);
      for (const id of todo) this.featuresChecked.add(id);
      todo = missing();
    }
    const unavailable = () => new Error("Spotify isn't providing energy/valence data to this app");
    if (todo.length && !this.featuresAvailable()) throw unavailable();
    for (let i = 0; i < todo.length; i += FEATURES_BATCH) {
      const batch = todo.slice(i, i + FEATURES_BATCH);
      let body: { audio_features: (ApiAudioFeatures | null)[] };
      try {
        body = await this.paced(`${AUDIO_FEATURES_URL}?ids=${batch.join(',')}`);
      } catch (err) {
        if (err instanceof SpotifyApiError && err.status === 403) {
          this.featuresRefused();
          throw unavailable();
        }
        throw err;
      }
      // Results are in request order; null where Spotify has nothing.
      const records: FeatureRecord[] = batch.map((id, j) => {
        const a = body.audio_features?.[j];
        return a ? { id, f: toFeatures(a) } : { id };
      });
      this.applyFeatures(records);
      void (await this.store)?.putFeatures(records).catch(() => {});
    }
    const all = this.features();
    return new Map(want.flatMap(id => { const f = all.get(id); return f ? [[id, f] as const] : []; }));
  }

  trackList(id: string): Promise<Track[]> {
    return this.allTracks(id);
  }

  async reorderTracks(playlistId: string, moves: Move[], progress?: (p: ReorderProgress) => void): Promise<void> {
    if (!moves.length) return;
    this.paceMs = PACE_MS;
    const tracks = [...(await this.allTracks(playlistId))];
    let snapshot = this.snapshots.get(playlistId);
    const total = moves.length;
    let done = 0;
    try {
      for (const m of moves) {
        const r = await this.paced<{ snapshot_id: string }>(itemsUrl(playlistId), {
          method: 'PUT',
          body: { range_start: m.rangeStart, insert_before: m.insertBefore, range_length: 1, ...(snapshot && { snapshot_id: snapshot }) },
        }, waitSec => progress?.({ done, total, waitSec }));
        this.supersede(playlistId, snapshot, r.snapshot_id);
        snapshot = r.snapshot_id;
        const [t] = tracks.splice(m.rangeStart, 1);
        tracks.splice(m.insertBefore > m.rangeStart ? m.insertBefore - 1 : m.insertBefore, 0, t);
        progress?.({ done: ++done, total });
      }
    } finally {
      // Whatever got done is on Spotify now: keep our copy in step, even after a failure part-way.
      if (done && snapshot) await this.applyChange(playlistId, snapshot, () => tracks).catch(() => {});
    }
  }

  async trackPosition(playlistId: string, trackId: string): Promise<number> {
    return (await this.allTracks(playlistId)).findIndex(t => t.id === trackId);
  }

  async appendTrack(playlistId: string, track: Track): Promise<number> {
    const position = (await this.allTracks(playlistId)).length;
    const added = { ...track, addedAt: new Date().toISOString() };
    const r = await this.get<{ snapshot_id: string }>(itemsUrl(playlistId), {
      method: 'POST',
      body: { uris: [trackUri(track)] },
    });
    await this.applyChange(playlistId, r.snapshot_id, ts => [...ts, added]);
    return position;
  }

  async insertTrack(playlistId: string, track: Track, position: number): Promise<void> {
    const tracks = await this.allTracks(playlistId);
    const at = Math.max(0, Math.min(position, tracks.length));
    const r = await this.get<{ snapshot_id: string }>(itemsUrl(playlistId), {
      method: 'POST',
      body: { uris: [trackUri(track)], position: at },
    });
    // Spotify dates the entry now, wherever the track came from.
    const added = { ...track, addedAt: new Date().toISOString() };
    await this.applyChange(playlistId, r.snapshot_id, ts => {
      const next = [...ts];
      next.splice(Math.min(at, ts.length), 0, added);
      return next;
    });
  }

  async removeTrack(playlistId: string, track: Track, position: number): Promise<'removed' | 'hidden'> {
    const tracks = await this.allTracks(playlistId);
    // The occurrence we expect; failing that, the last one (a track we appended sits at the end).
    const at = tracks[position]?.id === track.id ? position : tracks.map(t => t.id).lastIndexOf(track.id);
    if (at < 0) return 'removed';
    const item = { uri: trackUri(track), positions: [at] };
    // `tracks` is the older field name and `items` the newer; Spotify ignores the one it doesn't know.
    let r: { snapshot_id: string };
    try {
      r = await this.get<{ snapshot_id: string }>(itemsUrl(playlistId), {
        method: 'DELETE',
        body: { tracks: [item], items: [item], snapshot_id: this.snapshots.get(playlistId) },
      });
    } catch (err) {
      // Forbidden: not ours, and we aren't a collaborator (Spotify doesn't say which playlists we
      // can edit, so trying is the only way to find out). Hide it on our side instead.
      if (!(err instanceof SpotifyApiError) || err.status !== 403) throw err;
      this.hidden.hide(playlistId, track.id);
      return 'hidden';
    }
    await this.applyChange(playlistId, r.snapshot_id, ts => ts.filter((_, i) => i !== at));
    return 'removed';
  }

  override unhideTrack(playlistId: string, trackId: string): boolean {
    return this.hidden.unhide(playlistId, trackId);
  }

  override resetHidden(playlistId: string): void {
    this.hidden.reset(playlistId);
  }

  /**
   * Bring the session cache in line with a change just made to a playlist, without a round trip:
   * `snapshotId` is what Spotify returned for the change. Does nothing if the playlist's tracks
   * were never loaded (or are still loading); the next view fetches them fresh.
   */
  async applyChange(id: string, snapshotId: string, change: (tracks: Track[]) => Track[]): Promise<void> {
    const entry = this.details.get(id);
    let next: Promise<Track[]>;
    if (entry) {
      next = entry.tracks.then(change);
    } else {
      // Not in memory; patch the persisted copy if there is one (still no network).
      const stored = await this.fromStore(id).catch(() => null);
      if (!stored) return;
      next = Promise.resolve(change(stored));
    }
    const updated = { snapshotId, tracks: next };
    this.details.set(id, updated);
    this.supersede(id, this.snapshots.get(id), snapshotId);
    this.snapshots.set(id, snapshotId);
    next.then(t => {
      this.recordRuntime(id, snapshotId, t);
      this.persist(id, snapshotId, t);
      this.all.update(l => l.map(p => (p.id === id ? { ...p, trackCount: t.length } : p)));
    }, () => {});
    next.catch(() => { if (this.details.get(id) === updated) this.details.delete(id); });
    await next;
  }

  private async fromStore(id: string): Promise<Track[] | null> {
    const snapshotId = this.snapshots.get(id);
    const store = await this.store;
    return store && snapshotId !== undefined ? store.get(id, snapshotId) : null;
  }

  private persist(id: string, snapshotId: string, tracks: Track[]): void {
    void this.store
      .then(s => s?.put(id, snapshotId, tracks))
      .then(saved => { if (saved) this.persisted.set(id, snapshotId); })
      .catch(() => {});
  }

  /** Persistent store first, then the network (saving the result). */
  private async loadTracks(id: string, snapshotId: string): Promise<Track[]> {
    const stored = await this.fromStore(id).catch(() => null);
    if (stored) return stored;
    this.trackWorker?.postMessage({ type: 'skip', id } satisfies TracksWorkerMessage);
    this.trackJobDone(id); // the worker drops it; loaded here instead
    const tracks = await this.fetchTracks(id);
    this.persist(id, snapshotId, tracks);
    return tracks;
  }

  /** Read runtimes of persisted playlists, so they show without any fetch. */
  private async loadPersisted(): Promise<void> {
    const metas = await (await this.store)?.meta().catch(() => []) ?? [];
    // Legacy-format entries are left out so the worker refetches them.
    this.persisted = new Map(metas.filter(isCurrent).map(m => [m.id, m.snapshotId]));
    for (const m of metas) this.recordSeconds(m.id, m.snapshotId, m.sec, m.modified ?? '');
  }

  private async fetchTracks(id: string): Promise<Track[]> {
    const tracks: Track[] = [];
    for (let url: string | null = playlistItemsUrl(id); url; ) {
      const page: Page<ApiPlaylistItem> = await this.get(url);
      tracks.push(...toTracks(page));
      url = page.next;
    }
    return tracks;
  }

  /** Publish a fresh playlist list and remember the snapshot ids that decide cache validity. */
  private setList(records: CachedPlaylist[]): void {
    const before = new Map(this.snapshots);
    this.snapshots.clear();
    for (const r of records) {
      // A list fetched just after our own edit may still name the snapshot from before it.
      const mine = before.get(r.id);
      this.snapshots.set(r.id, mine && this.isSuperseded(r.id, r.snapshotId) ? mine : r.snapshotId);
    }
    this.all.set(records.map(r => r.playlist));
    // Runtimes for a changed snapshot are stale.
    this.runtimes.update(m => new Map([...m].filter(([id, r]) => this.snapshots.get(id) === r.snapshotId)));
  }

  private recordRuntime(id: string, snapshotId: string, tracks: Track[]): void {
    this.recordSeconds(id, snapshotId, tracks.reduce((s, t) => s + t.durationSec, 0), latestAdded(tracks));
  }

  private recordSeconds(id: string, snapshotId: string, sec: number, modified: string): void {
    if (this.snapshots.get(id) !== snapshotId) return;
    this.runtimes.update(m => new Map(m).set(id, { snapshotId, sec, modified }));
  }

  /**
   * Once the full list is known, fetch every playlist's tracks in a worker (favourites first,
   * then in list order), filling the session cache and the runtimes shown in the sidebar.
   */
  private async loadAllTracks(): Promise<void> {
    const store = await this.store;
    // List is final: drop persisted playlists that are gone or changed, then pick up the rest.
    await store?.prune(this.snapshots).catch(() => {});
    await this.loadPersisted();
    const token = SpotifyAuth.accessToken();
    if (!token) return;
    const fav = new Map(this.favouriteIds().map((id, i) => [id, i]));
    const jobs = [...this.snapshots]
      .filter(([id, snapshotId]) =>
        this.details.get(id)?.snapshotId !== snapshotId && this.persisted.get(id) !== snapshotId)
      .map(([id, snapshotId], i) => ({ id, snapshotId, rank: fav.get(id) ?? fav.size + i }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ id, snapshotId }) => ({ id, snapshotId }));
    if (!jobs.length) return this.progress.set(null);
    this.trackJobs = new Set(jobs.map(j => j.id));
    this.trackJobsDone.clear();
    this.progress.set(LIST_SHARE);

    await new Promise<void>(resolve => {
      const worker = new Worker(new URL('../workers/tracks.worker', import.meta.url), { type: 'module' });
      this.trackWorker = worker;
      this.inFlight.update(n => n + 1);
      const finish = () => {
        worker.terminate();
        if (this.trackWorker === worker) this.trackWorker = null;
        this.inFlight.update(n => n - 1);
        this.trackJobs = new Set();
        this.progress.set(null);
        resolve();
      };
      worker.onmessage = ({ data }: MessageEvent<TracksReply>) => {
        switch (data.type) {
          case 'tracks': {
            const { id, snapshotId, sec, modified, tracks } = data;
            this.trackJobDone(id);
            if (this.snapshots.get(id) !== snapshotId) break; // the playlist has moved on
            this.recordSeconds(id, snapshotId, sec, modified);
            if (!tracks) {
              this.persisted.set(id, snapshotId); // read back from IndexedDB when opened
            } else if (this.details.get(id)?.snapshotId !== snapshotId) {
              this.details.set(id, { snapshotId, tracks: Promise.resolve(tracks) });
            }
            break;
          }
          case 'done':
            finish();
            break;
          case 'unauthorized': // token expired mid-run; the next foreground call will refresh it
            finish();
            break;
          case 'error':
            console.warn('Background track load failed', data.message);
            finish();
            break;
        }
      };
      worker.onerror = e => {
        console.warn('Background track worker failed', e.message);
        finish();
      };
      worker.postMessage({ type: 'start', token, jobs, visible: this.visible } satisfies TracksWorkerMessage);
    });
  }

  /**
   * Foreground: the cache, then the first page (what the user can see) on the main thread.
   * Background: all remaining pages and the cache write run in a Web Worker.
   */
  private async loadPlaylists(): Promise<void> {
    this.inFlight.update(n => n + 1);
    try {
      const cache = await PlaylistCache.open();
      // Show the cached list straight away; it is replaced once the full list is in.
      const cached = (await cache?.all().catch(() => [])) ?? [];
      if (cached.length) {
        this.setList(cached);
        void this.loadPersisted();
      }

      const seen = new Set<string>();
      this.progress.set(0);
      const firstPage = await this.get<Page<ApiPlaylist>>(FIRST_PAGE_URL);
      const first = toCached(firstPage, seen);
      const total = firstPage.total ?? 0;
      const listProgress = (n: number) => this.progress.set(total ? LIST_SHARE * Math.min(1, n / total) : 0);
      listProgress(first.length);
      if (!cached.length) this.setList(first);
      if (!firstPage.next) {
        this.setList(first);
        await cache?.sync(first).catch(err => console.warn('Playlist cache write failed', err));
        void this.loadAllTracks()
          .catch(err => console.warn('Background track load failed', err))
          .finally(() => { if (!this.trackJobs.size) this.progress.set(null); });
        return;
      }

      const token = SpotifyAuth.accessToken();
      if (!token) throw new Error('No access token for background load');
      await this.loadRest(token, firstPage.next, first, !cached.length, listProgress);
      void this.loadAllTracks()
          .catch(err => console.warn('Background track load failed', err))
          .finally(() => { if (!this.trackJobs.size) this.progress.set(null); });
    } catch (err) {
      this.progress.set(null);
      throw err;
    } finally {
      this.inFlight.update(n => n - 1);
    }
  }

  private loadRest(token: string, next: string, first: CachedPlaylist[], progressive: boolean,
    loaded: (n: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('../workers/playlists.worker', import.meta.url), { type: 'module' });
      const fresh = [...first];
      const finish = (fn: () => void) => {
        worker.terminate();
        fn();
      };
      worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        switch (data.type) {
          case 'page':
            fresh.push(...data.items);
            loaded(fresh.length);
            // With nothing cached, fill the list in as pages arrive.
            if (progressive) this.setList(fresh);
            break;
          case 'done':
            this.setList(fresh);
            finish(resolve);
            break;
          case 'unauthorized':
            SpotifyAuth.clear();
            void SpotifyAuth.login();
            break; // the page is navigating away
          case 'error':
            finish(() => reject(new Error(data.message)));
            break;
        }
      };
      worker.onerror = e => finish(() => reject(new Error(e.message)));
      worker.postMessage({ token, next, first } satisfies WorkerStart);
    });
  }

  private lastPaced = 0;
  private paceMs = PACE_MS;

  /**
   * get(), paced for long runs (see PACE_MS) and patient with rate limits: on a 429 it waits as
   * long as Spotify asks (or backs off 1, 2, 4, ... s when that can't be read) and tries again.
   * `waiting` hears each wait, in seconds.
   */
  private async paced<T>(url: string, init: { method?: string; body?: unknown } = {}, waiting?: (sec: number) => void): Promise<T> {
    for (let limited = 0; ; limited++) {
      const gap = this.lastPaced + this.paceMs - Date.now();
      if (gap > 0) await sleep(gap);
      this.lastPaced = Date.now();
      try {
        return await this.get<T>(url, init);
      } catch (err) {
        if (!(err instanceof SpotifyApiError) || err.status !== 429 || limited >= MAX_RATE_LIMIT_RETRIES) throw err;
        this.paceMs = PACE_SLOW_MS;
        const sec = Math.min(MAX_RATE_LIMIT_WAIT_SEC, err.retryAfterSec ?? 2 ** limited * (1 + 0.25 * Math.random()));
        waiting?.(Math.ceil(sec));
        await sleep(sec * 1000);
      }
    }
  }

  private async get<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    let token = SpotifyAuth.accessToken();
    if (!token) {
      const r = await SpotifyAuth.refresh();
      // Offline: keep tokens and the cached list rather than bouncing to login.
      if (r === 'network') throw new Error('Spotify unreachable');
      if (r === 'ok') token = SpotifyAuth.accessToken();
    }
    const res = token
      ? await fetch(url, {
          method: init.method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
        })
      : null;
    if (!res || res.status === 401) {
      // Token missing or rejected: start over with the PKCE flow.
      SpotifyAuth.clear();
      await SpotifyAuth.login();
      return new Promise<T>(() => {});
    }
    if (!res.ok) {
      const detail = await res.json().then(j => j?.error?.message as string | undefined, () => undefined);
      const retryAfter = Number(res.headers.get('Retry-After')); // often unreadable cross-origin
      throw new SpotifyApiError(res.status, `Spotify API ${res.status}${detail ? `: ${detail}` : ''} for ${url}`,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }
    return res.json();
  }
}

function itemsUrl(playlistId: string): string {
  return `${API}/playlists/${encodeURIComponent(playlistId)}/items`;
}

function trackUri(track: Track): string {
  if (track.id.startsWith('local:')) throw new Error("Local files can't be added to playlists");
  return `spotify:track:${track.id}`;
}
