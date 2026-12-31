/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Injectable, signal, computed, inject } from '@angular/core';
import { PlaylistCache, CachedPlaylist } from './playlist-cache';
import { isCurrent, TrackStore } from './track-store';
import {
  API, ApiAudioFeatures, isPlaceholder, isPlayableId, ApiPlaylist, AUDIO_FEATURES_URL, FeatureRecord, FEATURES_BATCH, toFeatures, ApiPlaylistItem, FIRST_PAGE_URL, heldItemUrl, ITEMS_PAGE, latestAdded, originalId, Page, playlistItemsUrl, toCached, toTracks, thumbnail, TrackFeatures, FeaturesReply, FeaturesRequest, PagesReply, PagesWorkerMessage, TracksReply, TracksWorkerMessage, WorkerReply, WorkerStart,
} from './spotify-playlists';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { isPending, pendingTrack, Track } from '../models/track';
import { Focus, MusicLibrary, ReorderProgress } from './music-library';
import { Move } from '../util/emotionify';
import { Pacer } from '../util/pacer';
import { Limiter } from '../util/limiter';
import { isBrokenPage, isPassing, PASSING_WAITS_MS } from '../util/patient-fetch';
import { reconcile } from '../util/reconcile';
import { Toasts } from './toasts';
import { logEvent } from '../util/remote-log';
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
/** An ordinary request waits out this many rate limits, if each wait is at most so long. */
const SHORT_LIMIT_RETRIES = 3;
const SHORT_LIMIT_WAIT_SEC = 15;
/**
 * Give up on a request after this long: edits wait their turn, so one that never answers (iOS can
 * leave a request hanging after a suspension) must not hold up the rest. An edit given up on may have
 * been made; the next check for changes then finds it.
 */
const REQUEST_TIMEOUT_MS = 20_000;
/** The library check after a page load fetches tracks only of playlists up to this long. */
const BACKGROUND_MAX_TRACKS = 2000;
/** A playlist up to this many pages long is refetched whole when it changes (see checkForChange). */
const SMALL_PLAYLIST_PAGES = 5;
/**
 * After a change, the playing track is looked for this many pages either side of where it was
 * (it may have been removed, and reading the whole playlist to be sure is what we avoid).
 */
const MAX_HUNT_PAGES = 10;
/** A bulk request (not for the screen) for more pages than this goes to a worker (see bulkPages). */
const WORKER_MIN_PAGES = 3;
/** Pages of playlist items fetched at once (rows on screen go ahead of bulk loads). */
const PAGE_CONCURRENCY = 4;

/**
 * A playlist's tracks for one snapshot, in the session cache. `list` is set once they are known:
 * for a long playlist not cached, a list as long as the playlist with pending entries (see
 * models/track isPending) where pages haven't been fetched, filled in place as they arrive.
 */
interface Entry {
  snapshotId: string;
  tracks: Promise<Track[]>;
  list?: Track[];
  /** Pages being fetched, by page number. */
  pages?: Map<number, Promise<void>>;
  /** The worker fetching many of its pages (see bulkPages), and the pages it has yet to deliver. */
  bulk?: { worker: Worker; left: Set<number> };
}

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

/** For the Pacer: a 429 is a rate limit, with Spotify's Retry-After when the browser let us read it. */
function rateLimitOf(err: unknown): number | undefined | false {
  return err instanceof SpotifyApiError && err.status === 429 ? err.retryAfterSec : false;
}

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
   * Edits of ours under way, per playlist. Spotify may have made one already while its answer is still
   * coming: a list read meanwhile can hold it, and applying the edit to that list would make it twice.
   * So nothing read from Spotify replaces a playlist's copy until its edits are done.
   */
  private readonly editing = new Map<string, number>();

  /** Do an edit of a playlist (see `editing`) and log what became of it. `info`: filled in on the way. */
  private async edit<T>(what: string, id: string, job: (info: Record<string, unknown>) => Promise<T>): Promise<T> {
    const count = () => this.details.get(id)?.list?.length;
    const info: Record<string, unknown> = {};
    const from = this.snapshots.get(id), before = count(), started = Date.now();
    this.editing.set(id, (this.editing.get(id) ?? 0) + 1);
    try {
      return await job(info);
    } catch (err) {
      info['error'] = err instanceof SpotifyApiError ? err.status : String(err);
      throw err;
    } finally {
      const left = this.editing.get(id)! - 1;
      if (left) this.editing.set(id, left); else this.editing.delete(id);
      logEvent('edit', { what, playlistId: id, ...info, from, to: this.snapshots.get(id), before, after: count(), ms: Date.now() - started });
    }
  }

  /** Copies found to have the wrong number of tracks (playlist id and snapshot): put right once each. */
  private readonly miscounted = new Set<string>();

  /**
   * Our copy is for the snapshot Spotify has, but not as long as Spotify says (`total`): something went
   * wrong with an edit. Without this it would stay so until the playlist's next change.
   */
  private async isMiscounted(id: string, snapshotId: string, total: number | undefined): Promise<boolean> {
    const entry = this.details.get(id);
    await entry?.tracks.catch(() => {});
    const ours = entry?.list?.length;
    const key = `${id} ${snapshotId}`;
    if (total === undefined || ours === undefined || ours === total || this.miscounted.has(key)) return false;
    if (this.details.get(id) !== entry || this.editing.has(id)) return false;
    this.miscounted.add(key);
    logEvent('mismatch', { playlistId: id, snapshotId, ours, spotify: total });
    return true;
  }

  /**
   * Session-only track cache. An entry is used only while its snapshotId equals the playlist's
   * current one, so a changed playlist can never be shown from an old copy.
   */
  private readonly details = new Map<string, Entry>();
  override readonly updated = signal<ReadonlyMap<string, PlaylistDetail>>(new Map());
  override readonly loadProgress = signal<ReadonlyMap<string, number>>(new Map());
  /** Requests for a playlist's track pages since it was last idle: asked, and finished. */
  private readonly pageCounts = new Map<string, { asked: number; done: number }>();
  private readonly pageLimiter = new Limiter(PAGE_CONCURRENCY);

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
  private featuresToken: string | undefined;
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

  /** The playlist list as Spotify has it is in (or couldn't be fetched). */
  private readonly listed: Promise<void>;

  constructor() {
    super();
    TrackStore.requestPersistence();
    // Favourites changed in another Setlist tab or window: follow them, so the number keys here
    // mean the same playlists as the list on screen there.
    addEventListener('storage', e => {
      if (e.key !== FAVOURITES_KEY) return;
      this.favouriteIds.set(loadFavourites());
      void this.adoptNew().catch(err => console.warn('Could not read new playlists', err));
    });
    this.listed = this.loadPlaylists();
    this.listed.catch(err => console.warn('Could not refresh playlists', err));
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
    this.featuresToken = token;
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
            void SpotifyAuth.refresh(this.featuresToken).then(r => { if (r === 'ok') return this.sendFeaturesRequest(); return; });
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

  async createPlaylist(name: string): Promise<Playlist> {
    // A list still on its way from Spotify, asked for before this playlist existed, would drop it again.
    await this.listed.catch(err => { if (!this.all().length) throw err; });
    const created = await this.get<ApiPlaylist>(`${API}/me/playlists`, { method: 'POST', body: { name, public: false } });
    const [{ id, snapshotId, playlist }] = toCached({ items: [created], next: null }, new Set());
    this.addToList(id, snapshotId, playlist);
    this.hold(id, snapshotId, Promise.resolve({ tracks: [], save: true }));
    // Saved before it can become a favourite: other tabs look for it there (see adoptNew).
    await PlaylistCache.open()
      .then(c => c?.add(id, snapshotId, playlist))
      .catch(err => console.warn('Playlist cache write failed', err));
    return playlist;
  }

  private addToList(id: string, snapshotId: string, playlist: Playlist): void {
    this.snapshots.set(id, snapshotId);
    this.all.update(l => [playlist, ...l]);
  }

  /** Favourites not in our list may have been created in another tab, which saved them: add those. */
  private async adoptNew(): Promise<void> {
    const unknown = () => this.favouriteIds().filter(id => !this.snapshots.has(id));
    if (!unknown().length) return;
    const saved = new Map((await (await PlaylistCache.open())?.all() ?? []).map(c => [c.id, c]));
    for (const id of unknown()) {
      const c = saved.get(id);
      if (c) this.addToList(id, c.snapshotId, c.playlist);
    }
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
    const { p, tracks } = await this.loadPlaylist(id);
    return this.detailOf(id, p, tracks);
  }

  private detailOf(id: string, p: Playlist, raw: Track[]): PlaylistDetail {
    const all = raw.filter(t => !isPlaceholder(t));
    const tracks = this.hidden.filter(id, all);
    let unloaded = 0;
    for (const t of all) if (isPending(t)) unloaded++;
    const detail: PlaylistDetail = {
      ...p, trackIds: tracks.map(t => t.id), tracks, durationSec: tracks.reduce((s, t) => s + t.durationSec, 0),
      ...(unloaded && { unloaded }),
    };
    if (tracks.length === all.length) return detail;
    const shown = new Set(tracks.map(t => t.id));
    return { ...detail, allTracks: all, hiddenIds: [...new Set(all.map(t => t.id).filter(t => !shown.has(t)))] };
  }

  /** Tell the UI a playlist's tracks changed in the background (see MusicLibrary.updated). */
  private publish(id: string): void {
    const p = this.all().find(x => x.id === id);
    const list = this.details.get(id)?.list;
    if (p && list) this.updated.update(m => new Map(m).set(id, this.detailOf(id, p, list)));
  }

  /**
   * The playlist's tracks exactly as Spotify has them, placeholders included, so positions match
   * the API's (use these, never getPlaylist's, for any position sent to Spotify). Every one of
   * them: pages not fetched yet are fetched first (for what needs the whole list, as a re-sort).
   */
  private async allTracks(id: string): Promise<Track[]> {
    for (let tries = 0; ; tries++) {
      const tracks = await this.knownTracks(id);
      const missing = tracks.filter(isPending);
      if (!missing.length) return tracks;
      if (tries >= 3) throw new Error("Couldn't load the whole playlist");
      await this.want(id, missing, false);
    }
  }

  /** The tracks as far as they are known: entries not fetched yet are pending (positions are right). */
  private async knownTracks(id: string): Promise<Track[]> {
    return (await this.loadPlaylist(id)).tracks;
  }

  private async loadPlaylist(id: string): Promise<{ p: Playlist; tracks: Track[] }> {
    const p = this.all().find(x => x.id === id);
    const snapshotId = this.snapshots.get(id);
    if (!p || snapshotId === undefined) throw new Error(`Unknown playlist ${id}`);
    let entry = this.details.get(id);
    if (entry?.snapshotId !== snapshotId) entry = this.hold(id, snapshotId, this.loadTracks(id, snapshotId, p.trackCount ?? 0));
    const tracks = await entry.tracks;
    return { p: this.all().find(x => x.id === id) ?? p, tracks: this.details.get(id)?.list ?? tracks };
  }

  /**
   * Keep `load` as the playlist's tracks for this snapshot in the session cache; once in, record
   * its runtime and save it (`save`) if it is whole, and publish it. Failures aren't kept.
   */
  private hold(id: string, snapshotId: string, load: Promise<{ tracks: Track[]; save: boolean }>): Entry {
    const entry: Entry = { snapshotId, tracks: load.then(r => r.tracks) };
    entry.tracks.catch(() => {}); // the caller hears of a failure; this copy needn't
    this.details.set(id, entry);
    load.then(({ tracks, save }) => {
      entry.list = tracks;
      if (this.details.get(id) === entry) this.settled(id, entry, save);
    }, () => { if (this.details.get(id) === entry) this.details.delete(id); });
    return entry;
  }

  /** The entry's list changed (or arrived): runtime and saved copy once it is whole, and tell the UI. */
  private settled(id: string, entry: Entry, save: boolean): void {
    const tracks = entry.list!;
    if (!tracks.some(isPending)) {
      this.recordRuntime(id, entry.snapshotId, tracks);
      if (save) this.persist(id, entry.snapshotId, tracks);
    }
    if (this.all().find(x => x.id === id)?.trackCount !== tracks.length) {
      this.all.update(l => l.map(x => (x.id === id ? { ...x, trackCount: tracks.length } : x)));
    }
    this.publish(id);
  }

  override async want(id: string, entries: Track[], urgent = true): Promise<void> {
    const entry = this.details.get(id);
    const list = entry?.list;
    if (!entry || !list) return;
    const at = new Map(list.map((t, i) => [t, i]));
    const pages = new Set<number>();
    for (const t of entries) {
      const i = isPending(t) ? at.get(t) : undefined;
      if (i !== undefined) pages.add(Math.floor(i / ITEMS_PAGE));
    }
    const numbers = [...pages];
    if (!urgent && numbers.length > WORKER_MIN_PAGES && typeof Worker !== 'undefined') {
      return this.bulkPages(id, entry, numbers);
    }
    // Rows on screen whose page the bulk worker hasn't got to yet: it fetches them next.
    const bulk = entry.bulk;
    const inBulk = bulk ? numbers.filter(n => bulk.left.has(n)) : [];
    if (bulk && inBulk.length) {
      bulk.worker.postMessage({ type: 'priority', offsets: inBulk.map(n => n * ITEMS_PAGE) } satisfies PagesWorkerMessage);
    }
    await Promise.all(numbers.map(n => this.fetchPage(id, entry, n, urgent)));
  }

  /**
   * Fetch many pages of a playlist in a worker (requests and parsing off the main thread; see
   * workers/pages.worker), filling them in as they arrive. Pages already on their way aren't
   * asked for again. If the sign-in runs out on the way, it is renewed and a new worker does the rest.
   * Resolves once all are in; rejects if the worker failed.
   */
  private async bulkPages(id: string, entry: Entry, numbers: number[]): Promise<void> {
    entry.pages ??= new Map();
    const pages = entry.pages;
    const already = numbers.filter(n => pages.has(n)).map(n => pages.get(n)!);
    const todo = numbers.filter(n => !pages.has(n));
    if (!todo.length) return void await Promise.all(already);
    let token = SpotifyAuth.accessToken();
    if (!token) {
      await SpotifyAuth.refresh();
      token = SpotifyAuth.accessToken();
    }
    if (!token) throw new Error('Not signed in to Spotify');
    const waiting = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
    for (const n of todo) {
      const job = new Promise<void>((resolve, reject) => waiting.set(n, { resolve, reject }));
      pages.set(n, job);
      job.catch(() => { if (pages.get(n) === job) pages.delete(n); }); // asked again, it tries again
    }
    this.countPages(id, todo.length, 0);
    const newWorker = () => new Worker(new URL('../workers/pages.worker', import.meta.url), { type: 'module' });
    const bulk = { worker: newWorker(), left: new Set(todo) };
    entry.bulk = bulk;
    const finish = (err?: Error) => {
      bulk.worker.terminate();
      if (entry.bulk === bulk) entry.bulk = undefined;
      this.countPages(id, 0, waiting.size);
      for (const w of waiting.values()) {
        if (err) w.reject(err); else w.resolve();
      }
      waiting.clear();
    };
    /** The sign-in was renewed and no page has come since: refused again, renewing is no use. */
    let renewed = false;
    const renew = async (refused: string) => {
      const ok = !renewed && await SpotifyAuth.refresh(refused) === 'ok';
      const fresh = SpotifyAuth.accessToken();
      if (this.details.get(id) !== entry) return finish(); // as for a page, below
      if (!ok || !fresh) return finish(new Error("Couldn't renew the Spotify sign-in"));
      renewed = true;
      bulk.worker = newWorker();
      begin(fresh);
    };
    const begin = (token: string) => {
      const { worker } = bulk;
      worker.onmessage = ({ data }: MessageEvent<PagesReply>) => {
        receive(data, token);
      };
      worker.onerror = e => finish(new Error(e.message || 'The page loader failed'));
      worker.postMessage({ type: 'start', token, id, offsets: [...bulk.left].map(n => n * ITEMS_PAGE) } satisfies PagesWorkerMessage);
    };
    const receive = (data: PagesReply, token: string) => {
      switch (data.type) {
        case 'page': {
          renewed = false;
          const n = data.offset / ITEMS_PAGE;
          bulk.left.delete(n);
          // A newer copy replaced this one meanwhile: it asks for itself; stop fetching for this one.
          if (this.details.get(id) !== entry) return finish();
          this.fillPage(id, entry, data.offset, data.tracks);
          this.countPages(id, 0, 1);
          waiting.get(n)?.resolve();
          waiting.delete(n);
          break;
        }
        case 'done':
          finish();
          break;
        case 'unauthorized':
          bulk.worker.terminate();
          void renew(token);
          break;
        case 'error':
          finish(new Error(data.message));
          break;
      }
    };
    begin(token);
    await Promise.all([...already, ...todo.map(n => pages.get(n)!)]);
  }

  /** Put a fetched page's tracks into a lazily loaded list, where it still has pending entries. */
  private fillPage(id: string, entry: Entry, offset: number, tracks: Track[]): void {
    const list = entry.list!;
    tracks.forEach((t, j) => {
      if (isPending(list[offset + j])) list[offset + j] = t;
    });
    this.settled(id, entry, true);
  }

  /** Fetch one page of a lazily loaded playlist into its pending entries (once, however often asked). */
  private fetchPage(id: string, entry: Entry, n: number, urgent: boolean): Promise<void> {
    entry.pages ??= new Map();
    const known = entry.pages.get(n);
    if (known) return known;
    this.countPages(id, 1, 0);
    const offset = n * ITEMS_PAGE;
    const job = this.pageLimiter.run(async () => {
      // A newer copy replaced this one meanwhile (an edit, a change merged in): it asks for itself.
      if (this.details.get(id) !== entry) return;
      const page = await this.loader.run(() => this.request<Page<ApiPlaylistItem>>(playlistItemsUrl(id, offset)), rateLimitOf);
      if (this.details.get(id) !== entry) return;
      this.fillPage(id, entry, offset, toTracks({ ...page, offset }));
    }, urgent).finally(() => this.countPages(id, 0, 1));
    entry.pages.set(n, job);
    job.catch(() => entry.pages?.delete(n)); // asked again, it tries again
    return job;
  }

  /** Keep loadProgress up to date: `asked` more page requests, `done` more finished. */
  private countPages(id: string, asked: number, done: number): void {
    const c = this.pageCounts.get(id) ?? { asked: 0, done: 0 };
    c.asked += asked;
    c.done += done;
    const next = new Map(this.loadProgress());
    if (c.done >= c.asked) {
      this.pageCounts.delete(id);
      next.delete(id);
    } else {
      this.pageCounts.set(id, c);
      next.set(id, c.done / c.asked);
    }
    this.loadProgress.set(next);
  }

  /**
   * Fetch just the playlist's current snapshot_id (plus the cheap header fields). If it differs from
   * the one we hold, merge the change into our copy (see below) and adopt it, and refresh the list
   * entry and the persisted playlist list to match.
   */
  override refreshIfChanged(id: string, focus: Focus = { onScreen: [] }, noticed?: () => void): Promise<boolean> {
    // One check per playlist at a time (opening it and the regular check can coincide).
    let check = this.checking.get(id);
    if (!check) {
      check = this.checkForChange(id, focus, noticed).finally(() => this.checking.delete(id));
      this.checking.set(id, check);
    }
    return check;
  }

  private readonly checking = new Map<string, Promise<boolean>>();

  override refreshing(id: string): boolean {
    return this.checking.has(id);
  }

  private async checkForChange(id: string, focus: Focus, noticed?: () => void): Promise<boolean> {
    const known = this.snapshots.get(id);
    if (known === undefined) return false;
    const fields = 'snapshot_id,name,images,owner(id,display_name),items(total),tracks(total)';
    const r = await this.get<Pick<ApiPlaylist, 'snapshot_id' | 'name' | 'images' | 'owner' | 'items' | 'tracks'>>(
      `${API}/playlists/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`,
    );
    console.debug('[setlist] checked playlist for changes', { id, held: known, spotify: r.snapshot_id });
    // A local edit (applyChange) moved the snapshot on while we asked: that one is newer.
    if (this.snapshots.get(id) !== known) return false;
    const total = (r.items ?? r.tracks)?.total;
    const miscounted = r.snapshot_id === known && await this.isMiscounted(id, known, total);
    if (r.snapshot_id === known && !miscounted) return false;
    // Spotify hasn't caught up with our own edit yet: what we hold is newer.
    if (this.isSuperseded(id, r.snapshot_id)) return false;
    const before = this.details.get(id)?.list?.length;
    const log = (result: string, after?: number) =>
      logEvent('change', { playlistId: id, from: known, to: r.snapshot_id, before, spotify: total, after, result });
    // Most likely that edit itself (see `editing`); if not, the next check finds it.
    if (this.editing.has(id)) { log('put off: an edit is under way'); return false; }
    console.debug('[setlist] playlist changed on Spotify', { id, from: known, to: r.snapshot_id });
    if (!miscounted) noticed?.();
    // Refetch only the pages that matter now and make the new copy from them; the rest go back to
    // pending, to load again when shown or otherwise needed. Until then the old copy stays in use.
    const held = this.details.get(id);
    const oldList = held?.list ?? (held ? undefined : await this.storedCopy(id, known));
    const merged = oldList && await this.refetch(id, oldList, focus).catch(err => {
      console.warn('Could not refetch the changed playlist; reloading it as it is shown', err);
      return undefined;
    });
    // Our own edit moved the snapshot on meanwhile: that copy is newer (the next check gets the rest).
    // Or it is about to.
    if (this.snapshots.get(id) !== known || this.editing.has(id)) { log('dropped: edited meanwhile'); return false; }
    // Nothing to put a wrong copy right with: loading it again would only find the same one, saved.
    if (miscounted && !merged) { log('could not be put right'); return false; }
    log(miscounted ? 'put right' : 'taken over', merged?.length);
    this.snapshots.set(id, r.snapshot_id);
    this.runtimes.update(m => { const n = new Map(m); n.delete(id); return n; });
    if (merged) this.hold(id, r.snapshot_id, Promise.resolve({ tracks: merged, save: true }));
    else this.details.delete(id);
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

  /** The saved copy of a playlist's tracks for a given snapshot, if there is one. */
  private async storedCopy(id: string, snapshotId: string): Promise<Track[] | undefined> {
    return (await (await this.store)?.get(id, snapshotId).catch(() => null)) ?? undefined;
  }

  /**
   * A changed playlist, refetched as far as it matters (eventual consistency: the rest loads when
   * shown or needed):
   *  - a short playlist (SMALL_PLAYLIST_PAGES or fewer): every page;
   *  - otherwise the pages holding the `focus` entries (the rows on screen and the playing track),
   *    or the first page if none are known. If the playing track isn't on its old page any more,
   *    it is hunted for (see below).
   * Entries we held keep their objects (see util/reconcile). Rejects if a page couldn't be fetched.
   */
  private async refetch(id: string, oldList: Track[], focus: Focus): Promise<Track[]> {
    const at = new Map(oldList.map((t, i) => [t, i]));
    const pageOf = (t: Track) => { const i = at.get(t); return i === undefined ? undefined : Math.floor(i / ITEMS_PAGE); };
    const oldPages = Math.ceil(oldList.length / ITEMS_PAGE);
    const everything = oldPages <= SMALL_PLAYLIST_PAGES;
    const playing = focus.playing;
    const entries = [...(playing ? [playing] : []), ...focus.onScreen];
    const wanted = everything ? [] : entries.map(pageOf).filter((n): n is number => n !== undefined);
    const pages = new Map<number, Track[]>();
    let total = 0;
    const fetchPages = (numbers: number[]) => {
      const todo = [...new Set(numbers)].filter(n => n >= 0 && !pages.has(n));
      this.countPages(id, todo.length, 0);
      return Promise.all(todo.map(n => this.pageLimiter.run(async () => {
        try {
          const page = await this.loader.run(() => this.request<Page<ApiPlaylistItem>>(playlistItemsUrl(id, n * ITEMS_PAGE)), rateLimitOf);
          total = page.total ?? total;
          pages.set(n, toTracks({ ...page, offset: n * ITEMS_PAGE }));
        } finally {
          this.countPages(id, 0, 1);
        }
      }, true)));
    };
    await fetchPages(wanted.length ? wanted : [0]);
    if (everything) {
      await fetchPages(Array.from({ length: Math.ceil(total / ITEMS_PAGE) }, (_, n) => n));
    } else {
      // Spotify can't say where a track is, only what is on a page: hunt for the playing track
      // outwards from where it was (next page, previous, two on, two back, ...), keeping every
      // page read on the way. Edits elsewhere usually shift it a little, if at all.
      const page = playing && !isPending(playing) ? pageOf(playing) : undefined;
      const found = () => [...pages.values()].some(p => p.some(t => t.id === playing!.id));
      for (let d = 1; page !== undefined && d <= MAX_HUNT_PAGES && !found(); d++) {
        const next = page + d, prev = page - d;
        if (next * ITEMS_PAGE >= total && prev < 0) break; // walked off both ends
        if (next * ITEMS_PAGE < total) await fetchPages([next]);
        if (!found() && prev >= 0) await fetchPages([prev]);
      }
    }
    const fresh: Track[] = Array.from({ length: total }, pendingTrack);
    for (const [n, tracks] of pages) {
      tracks.forEach((t, j) => { if (n * ITEMS_PAGE + j < total) fresh[n * ITEMS_PAGE + j] = t; });
    }
    return reconcile(oldList, fresh);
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

  override async loadedTracks(id: string): Promise<Track[] | null> {
    const tracks = await this.knownTracks(id);
    return tracks.some(isPending) ? null : tracks;
  }

  async reorderTracks(playlistId: string, moves: Move[], progress?: (p: ReorderProgress) => void): Promise<void> {
    return this.edit('reorder', playlistId, async info => {
      if (!moves.length) return;
      this.pacer.reset();
      const tracks = [...(await this.allTracks(playlistId))];
      let snapshot = this.snapshots.get(playlistId);
      const total = moves.length;
      info['moves'] = total;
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
    });
  }

  /** Found among the tracks fetched so far; only if it isn't there, the rest are fetched to be sure. */
  async trackPosition(playlistId: string, trackId: string): Promise<number> {
    const known = await this.knownTracks(playlistId);
    const i = known.findIndex(t => t.id === trackId);
    if (i >= 0 || !known.some(isPending)) return i;
    return (await this.allTracks(playlistId)).findIndex(t => t.id === trackId);
  }

  async appendTrack(playlistId: string, track: Track): Promise<number> {
    return this.edit('append', playlistId, async info => {
      const position = (await this.knownTracks(playlistId)).length;
      Object.assign(info, { trackId: track.id, position });
      const added = { ...track, addedAt: new Date().toISOString() };
      const r = await this.get<{ snapshot_id: string }>(itemsUrl(playlistId), {
        method: 'POST',
        body: { uris: [trackUri(track)] },
      });
      await this.applyChange(playlistId, r.snapshot_id, ts => [...ts, added]);
      return position;
    });
  }

  async insertTrack(playlistId: string, track: Track, position: number, restore = false): Promise<void> {
    return this.edit('insert', playlistId, async info => {
      const tracks = await this.knownTracks(playlistId);
      const at = Math.max(0, Math.min(position, tracks.length));
      Object.assign(info, { trackId: track.id, position: at, restore });
      const r = await this.get<{ snapshot_id: string }>(itemsUrl(playlistId), {
        method: 'POST',
        body: { uris: [trackUri(restore ? { ...track, id: this.originals.get(track.id) ?? track.id } : track)], position: at },
      });
      // Spotify dates the entry now, wherever the track came from. One put back by an undo keeps its
      // date in our copy, or a list sorted by date would show it at the far end instead of its place.
      const added = { ...track, addedAt: (restore && track.addedAt) || new Date().toISOString() };
      await this.applyChange(playlistId, r.snapshot_id, ts => {
        const next = [...ts];
        next.splice(Math.min(at, ts.length), 0, added);
        return next;
      });
    });
  }

  async removeTrack(playlistId: string, track: Track, position: number): Promise<'removed' | 'hidden'> {
    return this.edit('remove', playlistId, async info => {
      let tracks = await this.knownTracks(playlistId);
      if (tracks[position]?.id !== track.id && !tracks.some(t => t.id === track.id)) tracks = await this.allTracks(playlistId);
      // The occurrence we expect; failing that, the last one (a track we appended sits at the end).
      const at = tracks[position]?.id === track.id ? position : tracks.map(t => t.id).lastIndexOf(track.id);
      Object.assign(info, { trackId: track.id, position: at, copies: tracks.filter(t => t.id === track.id).length });
      if (at < 0) return 'removed';
      const held = await this.original(playlistId, track, at);
      if (held.id !== track.id) info['original'] = held.id;
      const item = { uri: trackUri(held), positions: [at] };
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
        info['hidden'] = true;
        return 'hidden';
      }
      await this.applyChange(playlistId, r.snapshot_id, ts => ts.filter((_, i) => i !== at));
      return 'removed';
    });
  }

  /** Tracks shown in place of others (see heldItemUrl), and the ids of those: an undo puts back the original. */
  private readonly originals = new Map<string, string>();

  /** `track`, shown at `at` in a playlist, as the playlist holds it. If Spotify can't say, as shown. */
  private async original(playlistId: string, track: Track, at: number): Promise<Track> {
    if (!isPlayableId(track.id)) return track;
    try {
      const page = await this.get<Page<ApiPlaylistItem>>(heldItemUrl(playlistId, at));
      const id = originalId(track, page.items[0]);
      if (id === track.id) return track;
      this.originals.set(track.id, id);
      return { ...track, id };
    } catch (err) {
      console.warn('Could not check which release the playlist holds', err);
      return track;
    }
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
      // The current list, as fetched so far (pages fill it in place).
      next = entry.tracks.then(() => change(entry.list ?? []));
    } else {
      // Not in memory; patch the persisted copy if there is one (still no network).
      const stored = await this.fromStore(id).catch(() => null);
      if (!stored) return;
      next = Promise.resolve(change(stored));
    }
    const updated = this.hold(id, snapshotId, next.then(tracks => ({ tracks, save: true })));
    this.supersede(id, this.snapshots.get(id), snapshotId);
    this.snapshots.set(id, snapshotId);
    await updated.tracks;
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

  /**
   * The persistent store's copy if it has one; else a list as long as the playlist, all pending:
   * pages are fetched only as they are wanted (rows on screen, see want()), never all of them
   * up front. `count` is the playlist's length as the playlist list gave it; when that is unknown
   * (or zero), the first page is fetched to learn it.
   */
  private async loadTracks(id: string, _snapshotId: string, count: number): Promise<{ tracks: Track[]; save: boolean }> {
    const stored = await this.fromStore(id).catch(() => null);
    if (stored) return { tracks: stored, save: false };
    this.trackWorker?.postMessage({ type: 'skip', id } satisfies TracksWorkerMessage);
    this.trackJobDone(id); // the worker drops it; it loads here, as wanted
    if (count > 0) return { tracks: Array.from({ length: count }, pendingTrack), save: true };
    const page = await this.loader.run(() => this.request<Page<ApiPlaylistItem>>(playlistItemsUrl(id)), rateLimitOf);
    const tracks = toTracks({ ...page, offset: 0 });
    while (tracks.length < (page.total ?? 0)) tracks.push(pendingTrack());
    return { tracks, save: true };
  }

  /** Read runtimes of persisted playlists, so they show without any fetch. */
  private async loadPersisted(): Promise<void> {
    const metas = await (await this.store)?.meta().catch(() => []) ?? [];
    // Legacy-format entries are left out so the worker refetches them.
    this.persisted = new Map(metas.filter(isCurrent).map(m => [m.id, m.snapshotId]));
    for (const m of metas) this.recordSeconds(m.id, m.snapshotId, m.sec, m.modified ?? '');
  }

  /** Publish a fresh playlist list and remember the snapshot ids that decide cache validity. */
  private setList(records: CachedPlaylist[]): void {
    const before = new Map(this.snapshots);
    this.snapshots.clear();
    for (const r of records) {
      // A list fetched just after our own edit may still name the snapshot from before it (and one
      // fetched during it, the one after: see `editing`).
      const mine = before.get(r.id);
      this.snapshots.set(r.id, mine && (this.isSuperseded(r.id, r.snapshotId) || this.editing.has(r.id)) ? mine : r.snapshotId);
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
   * then in list order), filling the session cache and the runtimes shown in the sidebar. If the
   * sign-in runs out on the way it is renewed, once, and the rest follows (`renewed`: it was).
   */
  private async loadAllTracks(renewed = false): Promise<void> {
    const store = await this.store;
    // List is final: drop persisted playlists that are gone or changed, then pick up the rest.
    await store?.prune(this.snapshots).catch(() => {});
    await this.loadPersisted();
    const token = SpotifyAuth.accessToken();
    if (!token) return;
    const fav = new Map(this.favouriteIds().map((id, i) => [id, i]));
    // Long playlists are left out: they load page by page as they are viewed (see loadTracks), and
    // fetching thousands of tracks nobody is looking at costs requests and memory for a runtime.
    const counts = new Map(this.all().map(p => [p.id, p.trackCount ?? 0]));
    const jobs = [...this.snapshots]
      .filter(([id, snapshotId]) =>
        this.details.get(id)?.snapshotId !== snapshotId && this.persisted.get(id) !== snapshotId
        && (counts.get(id) ?? 0) <= BACKGROUND_MAX_TRACKS)
      .map(([id, snapshotId], i) => ({ id, snapshotId, rank: fav.get(id) ?? fav.size + i }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ id, snapshotId }) => ({ id, snapshotId }));
    if (!jobs.length) return this.progress.set(null);
    this.trackJobs = new Set(jobs.map(j => j.id));
    this.trackJobsDone.clear();
    this.progress.set(LIST_SHARE);

    const refused = await new Promise<boolean>(resolve => {
      const worker = new Worker(new URL('../workers/tracks.worker', import.meta.url), { type: 'module' });
      this.trackWorker = worker;
      this.inFlight.update(n => n + 1);
      const finish = (unauthorized = false) => {
        worker.terminate();
        if (this.trackWorker === worker) this.trackWorker = null;
        this.inFlight.update(n => n - 1);
        this.trackJobs = new Set();
        this.progress.set(null);
        resolve(unauthorized);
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
              this.hold(id, snapshotId, Promise.resolve({ tracks, save: false }));
            }
            break;
          }
          case 'done':
            finish();
            break;
          case 'unauthorized':
            finish(true);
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
    if (refused && !renewed && await SpotifyAuth.refresh(token) === 'ok') await this.loadAllTracks(true);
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
    loaded: (n: number) => void, renewed = false): Promise<void> {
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
            // Renew the sign-in and start over, once; only if it is really over, sign in again.
            finish(() => void SpotifyAuth.refresh(token).then(r => {
              const fresh = SpotifyAuth.accessToken();
              if (r === 'ok' && fresh && !renewed) return this.loadRest(fresh, next, first, progressive, loaded, true);
              if (r === 'rejected') return this.signInAgain<void>();
              throw new Error('Spotify unreachable');
            }).then(resolve, reject));
            break;
          case 'error':
            finish(() => reject(new Error(data.message)));
            break;
        }
      };
      worker.onerror = e => finish(() => reject(new Error(e.message)));
      worker.postMessage({ token, next, first } satisfies WorkerStart);
    });
  }

  private readonly pacer = new Pacer({
    gapMs: PACE_MS, slowGapMs: PACE_SLOW_MS, maxWaitSec: MAX_RATE_LIMIT_WAIT_SEC, maxRetries: MAX_RATE_LIMIT_RETRIES,
  });
  /**
   * For pages of playlist items: no gap (the page limiter keeps a few at a time), but patient with
   * rate limits, and slower for the rest of the session once rate-limited.
   */
  private readonly loader = new Pacer({
    gapMs: 0, slowGapMs: PACE_MS, maxWaitSec: MAX_RATE_LIMIT_WAIT_SEC, maxRetries: MAX_RATE_LIMIT_RETRIES,
  });

  /**
   * get(), paced for long runs (see PACE_MS) and patient with rate limits: on a 429 it waits as
   * long as Spotify asks (or backs off 1, 2, 4, ... s when that can't be read) and tries again.
   * `waiting` hears each wait, in seconds. See util/pacer.
   */
  private paced<T>(url: string, init: { method?: string; body?: unknown } = {}, waiting?: (sec: number) => void): Promise<T> {
    return this.pacer.run(() => this.request<T>(url, init), rateLimitOf, waiting);
  }

  /** request(), for a single one: a short rate limit is waited out. */
  private async get<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    for (let limited = 0; ; limited++) {
      try {
        return await this.request<T>(url, init);
      } catch (err) {
        const asked = rateLimitOf(err);
        if (asked === false || limited >= SHORT_LIMIT_RETRIES) throw err;
        const sec = asked ?? 2 ** limited * (1 + 0.25 * Math.random());
        if (sec > SHORT_LIMIT_WAIT_SEC) throw err;
        await new Promise(resolve => setTimeout(resolve, sec * 1000));
      }
    }
  }

  /** The sign-in is over: start again with the PKCE flow. Never settles: the page goes to Spotify. */
  private async signInAgain<T>(): Promise<T> {
    SpotifyAuth.clear();
    await SpotifyAuth.login();
    return new Promise<T>(() => {});
  }

  /**
   * A Spotify Web API request. The sign-in is renewed when it has run out (or Spotify says so), and
   * reading is tried again after server errors and dropped connections. Changes aren't: one that
   * got an error may still have been made, and repeating it could add a track twice.
   */
  private async request<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const reading = !init.method || init.method === 'GET';
    let refused: string | undefined;
    for (let failed = 0; ;) {
      let token = SpotifyAuth.accessToken();
      if (!token || token === refused) {
        const r = await SpotifyAuth.refresh(refused);
        // Keep the sign-in and the cached list rather than bouncing to the sign-in page.
        if (r === 'network') throw new Error('Spotify unreachable');
        token = r === 'ok' ? SpotifyAuth.accessToken() : null;
        if (!token) return this.signInAgain<T>();
      }
      const again = reading && failed < PASSING_WAITS_MS.length;
      const pause = () => new Promise(resolve => setTimeout(resolve, PASSING_WAITS_MS[failed++]));
      let res: Response;
      try {
        res = await fetch(url, {
          method: init.method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          // Playlists change under us (other apps, other devices): never answer from the browser's
          // HTTP cache, which would keep showing the old snapshot until its copy expired. Audio
          // features never change, so those may come from it.
          ...(!url.startsWith(AUDIO_FEATURES_URL) && { cache: 'no-store' as const }),
        });
      } catch (err) {
        if (!again) throw err;
        await pause();
        continue;
      }
      if (res.status === 401 && refused === undefined) { // nothing was done: safe to repeat, changes too
        refused = token;
        continue;
      }
      if (res.status === 401) return this.signInAgain<T>(); // a brand-new token refused as well
      if (again && isPassing(res.status)) {
        await pause();
        continue;
      }
      if (!res.ok) {
        const detail = await res.json().then(j => j?.error?.message as string | undefined, () => undefined);
        const retryAfter = Number(res.headers.get('Retry-After')); // often unreadable cross-origin
        throw new SpotifyApiError(res.status, `Spotify API ${res.status}${detail ? `: ${detail}` : ''} for ${url}`,
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
      }
      const body = await res.json();
      if (reading && isBrokenPage(body)) {
        if (!again) throw new Error(`Spotify sent an empty answer for ${url}`);
        await pause();
        continue;
      }
      return body;
    }
  }
}

function itemsUrl(playlistId: string): string {
  return `${API}/playlists/${encodeURIComponent(playlistId)}/items`;
}

function trackUri(track: Track): string {
  if (track.id.startsWith('local:')) throw new Error("Local files can't be added to playlists");
  return `spotify:track:${track.id}`;
}
