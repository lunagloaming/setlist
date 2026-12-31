/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Injectable, signal, computed, inject } from '@angular/core';
import { PlaylistCache, CachedPlaylist } from './playlist-cache';
import { isCurrent, TrackStore } from './track-store';
import {
  API, ApiPlaylist, ApiPlaylistItem, FIRST_PAGE_URL, heldItemUrl, isPlaceholder, isPlayableId, latestAdded,
  originalId, Page, thumbnail, toCached, TrackFeatures, TracksReply,
  TracksWorkerMessage, WorkerReply, WorkerStart,
} from './spotify-playlists';
import { PlaylistVersions } from './playlist-versions';
import { TrackCopy, TrackPages } from './track-pages';
import { AudioFeatures } from './audio-features';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { isPending, pendingTrack, Track } from '../models/track';
import { Focus, MusicLibrary, NotEditableError, ReorderProgress } from './music-library';
import { ApiRequest, PACED, rateLimitOf, request, signInAgain, SpotifyApiError } from './spotify-api';
import { Move } from '../util/emotionify';
import { Pacer } from '../util/pacer';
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
/** The library check after a page load fetches tracks only of playlists up to this long. */
const BACKGROUND_MAX_TRACKS = 2000;
/** Share of the library-check progress bar given to fetching the playlist list (the rest is tracks). */
const LIST_SHARE = 0.2;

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

  /** Which version of each playlist we hold, and whether Spotify's is news. */
  private readonly versions = new PlaylistVersions();

  /** Do an edit of a playlist (see PlaylistVersions) and log what became of it. `info`: filled in on the way. */
  private async edit<T>(what: string, id: string, job: (info: Record<string, unknown>) => Promise<T>): Promise<T> {
    const count = () => this.details.get(id)?.list?.length;
    const info: Record<string, unknown> = {};
    const from = this.versions.get(id), before = count(), started = Date.now();
    try {
      return await this.versions.during(id, () => job(info));
    } catch (err) {
      info['error'] = err instanceof SpotifyApiError ? err.status : String(err);
      throw err;
    } finally {
      logEvent('edit', { what, playlistId: id, ...info, from, to: this.versions.get(id), before, after: count(), ms: Date.now() - started });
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
    if (this.details.get(id) !== entry || this.versions.isEditing(id)) return false;
    this.miscounted.add(key);
    logEvent('mismatch', { playlistId: id, snapshotId, ours, spotify: total });
    return true;
  }

  /**
   * Session-only track cache. An entry is used only while its snapshotId equals the playlist's
   * current one, so a changed playlist can never be shown from an old copy.
   */
  private readonly details = new Map<string, TrackCopy>();
  override readonly updated = signal<ReadonlyMap<string, PlaylistDetail>>(new Map());
  private readonly pages = new TrackPages((id, copy) => this.details.get(id) === copy, (id, copy) => this.settled(id, copy, true));
  override readonly loadProgress = this.pages.progress;

  /** Runtime of each playlist whose tracks are known, valid for the stated snapshot. */
  private readonly runtimes = signal(new Map<string, { snapshotId: string; sec: number; modified: string }>());
  readonly durations = computed(() => new Map([...this.runtimes()].map(([id, r]) => [id, r.sec])));
  private trackWorker: Worker | null = null;
  private visible: string[] = [];
  private readonly store: Promise<TrackStore | null> = TrackStore.open().catch(() => null);
  /** Snapshot of each playlist whose tracks are in the persistent store. */
  private persisted = new Map<string, string>();

  private readonly audio = new AudioFeatures(this.store, url => this.paced(url), inject(Toasts));
  readonly features = this.audio.features;
  readonly featuresAvailable = this.audio.available;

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
    void this.audio.want(visible, all).catch(err => console.warn('Could not request audio features', err));
  }

  override loadCachedFeatures(ids: string[]): Promise<void> {
    return this.audio.loadCached(ids);
  }

  ensureFeatures(ids: string[]): Promise<ReadonlyMap<string, TrackFeatures>> {
    return this.audio.ensure(ids);
  }

  async createPlaylist(name: string): Promise<Playlist> {
    // A list still on its way from Spotify, asked for before this playlist existed, would drop it again.
    await this.listed.catch(err => { if (!this.all().length) throw err; });
    const created = await request<ApiPlaylist>(`${API}/me/playlists`, { method: 'POST', body: { name, public: false } });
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
    this.versions.adopt(id, snapshotId);
    this.all.update(l => [playlist, ...l]);
  }

  /** Favourites not in our list may have been created in another tab, which saved them: add those. */
  private async adoptNew(): Promise<void> {
    const unknown = () => this.favouriteIds().filter(id => !this.versions.has(id));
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
    const snapshotId = this.versions.get(id);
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
  private hold(id: string, snapshotId: string, load: Promise<{ tracks: Track[]; save: boolean }>): TrackCopy {
    const entry: TrackCopy = { snapshotId, tracks: load.then(r => r.tracks) };
    entry.tracks.catch(() => {}); // the caller hears of a failure; this copy needn't
    this.details.set(id, entry);
    load.then(({ tracks, save }) => {
      entry.list = tracks;
      if (this.details.get(id) === entry) this.settled(id, entry, save);
    }, () => { if (this.details.get(id) === entry) this.details.delete(id); });
    return entry;
  }

  /** The entry's list changed (or arrived): runtime and saved copy once it is whole, and tell the UI. */
  private settled(id: string, entry: TrackCopy, save: boolean): void {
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
    if (entry) await this.pages.want(id, entry, entries, urgent);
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
    const known = this.versions.get(id);
    if (known === undefined) return false;
    const fields = 'snapshot_id,name,images,owner(id,display_name),items(total),tracks(total)';
    const r = await request<Pick<ApiPlaylist, 'snapshot_id' | 'name' | 'images' | 'owner' | 'items' | 'tracks'>>(
      `${API}/playlists/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`,
    );
    console.debug('[setlist] checked playlist for changes', { id, held: known, spotify: r.snapshot_id });
    // A local edit (applyChange) moved the snapshot on while we asked: that one is newer.
    if (this.versions.get(id) !== known) return false;
    const total = (r.items ?? r.tracks)?.total;
    const miscounted = r.snapshot_id === known && await this.isMiscounted(id, known, total);
    if (r.snapshot_id === known && !miscounted) return false;
    // Spotify hasn't caught up with our own edit yet: what we hold is newer.
    if (this.versions.isPast(id, r.snapshot_id)) return false;
    const before = this.details.get(id)?.list?.length;
    const log = (result: string, after?: number) =>
      logEvent('change', { playlistId: id, from: known, to: r.snapshot_id, before, spotify: total, after, result });
    // Most likely that edit itself (see PlaylistVersions); if not, the next check finds it.
    if (this.versions.isEditing(id)) { log('put off: an edit is under way'); return false; }
    console.debug('[setlist] playlist changed on Spotify', { id, from: known, to: r.snapshot_id });
    if (!miscounted) noticed?.();
    // Refetch only the pages that matter now and make the new copy from them; the rest go back to
    // pending, to load again when shown or otherwise needed. Until then the old copy stays in use.
    const held = this.details.get(id);
    const oldList = held?.list ?? (held ? undefined : await this.storedCopy(id, known));
    const merged = oldList && await this.pages.refetch(id, oldList, focus).catch(err => {
      console.warn('Could not refetch the changed playlist; reloading it as it is shown', err);
      return undefined;
    });
    // Our own edit moved the snapshot on meanwhile: that copy is newer (the next check gets the rest).
    // Or it is about to.
    if (this.versions.get(id) !== known || this.versions.isEditing(id)) { log('dropped: edited meanwhile'); return false; }
    // Nothing to put a wrong copy right with: loading it again would only find the same one, saved.
    if (miscounted && !merged) { log('could not be put right'); return false; }
    log(miscounted ? 'put right' : 'taken over', merged?.length);
    this.versions.adopt(id, r.snapshot_id);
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
      let snapshot = this.versions.get(playlistId);
      const total = moves.length;
      info['moves'] = total;
      let done = 0;
      try {
        for (const m of moves) {
          const r = await this.paced<{ snapshot_id: string }>(itemsUrl(playlistId), {
            method: 'PUT',
            body: { range_start: m.rangeStart, insert_before: m.insertBefore, range_length: 1, ...(snapshot && { snapshot_id: snapshot }) },
          }, waitSec => progress?.({ done, total, waitSec }));
          this.versions.replaced(playlistId, snapshot, r.snapshot_id);
          snapshot = r.snapshot_id;
          const [t] = tracks.splice(m.rangeStart, 1);
          tracks.splice(m.insertBefore > m.rangeStart ? m.insertBefore - 1 : m.insertBefore, 0, t);
          progress?.({ done: ++done, total });
        }
      } catch (err) {
        throw err instanceof SpotifyApiError && err.status === 403 ? new NotEditableError() : err;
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
      const r = await request<{ snapshot_id: string }>(itemsUrl(playlistId), {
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
      const r = await request<{ snapshot_id: string }>(itemsUrl(playlistId), {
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
        r = await request<{ snapshot_id: string }>(itemsUrl(playlistId), {
          method: 'DELETE',
          body: { tracks: [item], items: [item], snapshot_id: this.versions.get(playlistId) },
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
      const page = await request<Page<ApiPlaylistItem>>(heldItemUrl(playlistId, at));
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
    this.versions.edited(id, snapshotId);
    await updated.tracks;
  }

  private async fromStore(id: string): Promise<Track[] | null> {
    const snapshotId = this.versions.get(id);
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
    return { tracks: await this.pages.first(id), save: true };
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
    this.versions.adoptAll(records);
    this.all.set(records.map(r => r.playlist));
    // Runtimes for a changed snapshot are stale.
    this.runtimes.update(m => new Map([...m].filter(([id, r]) => this.versions.get(id) === r.snapshotId)));
  }

  private recordRuntime(id: string, snapshotId: string, tracks: Track[]): void {
    this.recordSeconds(id, snapshotId, tracks.reduce((s, t) => s + t.durationSec, 0), latestAdded(tracks));
  }

  private recordSeconds(id: string, snapshotId: string, sec: number, modified: string): void {
    if (this.versions.get(id) !== snapshotId) return;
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
    await store?.prune(this.versions.all()).catch(() => {});
    await this.loadPersisted();
    const token = SpotifyAuth.accessToken();
    if (!token) return;
    const fav = new Map(this.favouriteIds().map((id, i) => [id, i]));
    // Long playlists are left out: they load page by page as they are viewed (see loadTracks), and
    // fetching thousands of tracks nobody is looking at costs requests and memory for a runtime.
    const counts = new Map(this.all().map(p => [p.id, p.trackCount ?? 0]));
    const jobs = [...this.versions.all()]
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
            if (this.versions.get(id) !== snapshotId) break; // the playlist has moved on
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
      const firstPage = await request<Page<ApiPlaylist>>(FIRST_PAGE_URL);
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
              if (r === 'rejected') return signInAgain<void>();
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
  /** request(), paced for long runs (see PACE_MS). `waiting` hears each rate-limit wait, in seconds. */
  private paced<T>(url: string, init: ApiRequest = {}, waiting?: (sec: number) => void): Promise<T> {
    return this.pacer.run(() => request<T>(url, init, PACED), rateLimitOf, waiting);
  }
}

function itemsUrl(playlistId: string): string {
  return `${API}/playlists/${encodeURIComponent(playlistId)}/items`;
}

function trackUri(track: Track): string {
  if (track.id.startsWith('local:')) throw new Error("Local files can't be added to playlists");
  return `spotify:track:${track.id}`;
}
