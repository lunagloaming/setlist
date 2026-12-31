/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { SpotifyAuth } from '../auth/spotify-auth';
import { isPending, pendingTrack, Track } from '../models/track';
import { Limiter } from '../util/limiter';
import { Pacer } from '../util/pacer';
import { reconcile } from '../util/reconcile';
import { Focus } from './music-library';
import { PACED, rateLimitOf, request } from './spotify-api';
import { ApiPlaylistItem, ITEMS_PAGE, Page, PagesReply, PagesWorkerMessage, playlistItemsUrl, toTracks } from './spotify-playlists';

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

/** Slower than this (ms apart) once Spotify has rate-limited us; and how long to wait it out. */
const SLOW_GAP_MS = 250;
const MAX_RATE_LIMIT_WAIT_SEC = 60;
const MAX_RATE_LIMIT_RETRIES = 6;

/**
 * A playlist's tracks for one snapshot, in the session cache (see SpotifyLibrary). `list` is set once they are known:
 * for a long playlist not cached, a list as long as the playlist with pending entries (see
 * models/track isPending) where pages haven't been fetched, filled in place as they arrive.
 */
export interface TrackCopy {
  snapshotId: string;
  tracks: Promise<Track[]>;
  list?: Track[];
  /** Pages being fetched, by page number. */
  pages?: Map<number, Promise<void>>;
  /** The worker fetching many of its pages (see bulkPages), and the pages it has yet to deliver. */
  bulk?: { worker: Worker; left: Set<number> };
}

/**
 * Fetches playlists' tracks from Spotify, page by page, as they are wanted: a few pages at a time, those
 * for the screen first, and many at once in a worker. Fills them into the copies it is given.
 */
export class TrackPages {
  /** See MusicLibrary.loadProgress. */
  readonly progress = signal<ReadonlyMap<string, number>>(new Map());
  /** Requests for a playlist's track pages since it was last idle: asked, and finished. */
  private readonly counts = new Map<string, { asked: number; done: number }>();
  private readonly limiter = new Limiter(PAGE_CONCURRENCY);
  /**
   * For pages of playlist items: no gap (the page limiter keeps a few at a time), but patient with
   * rate limits, and slower for the rest of the session once rate-limited.
   */
  private readonly loader = new Pacer({
    gapMs: 0, slowGapMs: SLOW_GAP_MS, maxWaitSec: MAX_RATE_LIMIT_WAIT_SEC, maxRetries: MAX_RATE_LIMIT_RETRIES,
  });

  /**
   * `isCurrent`: whether a copy is still the one in use (an edit or a change on Spotify replaces it, and
   * what arrives for the old one is then of no use). `filled`: told when a page has been put into one.
   */
  constructor(
    private readonly isCurrent: (id: string, copy: TrackCopy) => boolean,
    private readonly filled: (id: string, copy: TrackCopy) => void,
  ) {}

  /** A page of a playlist's items, from `offset`. */
  private page(id: string, offset: number): Promise<Page<ApiPlaylistItem>> {
    return this.loader.run(() => request<Page<ApiPlaylistItem>>(playlistItemsUrl(id, offset), {}, PACED), rateLimitOf);
  }

  /** A playlist whose length isn't known, as far as its first page tells: the rest is pending. */
  async first(id: string): Promise<Track[]> {
    const page = await this.page(id, 0);
    const tracks = toTracks({ ...page, offset: 0 });
    while (tracks.length < (page.total ?? 0)) tracks.push(pendingTrack());
    return tracks;
  }

  /** Fetch these pending entries of a playlist's copy (see MusicLibrary.want). */
  async want(id: string, entry: TrackCopy, entries: Track[], urgent: boolean): Promise<void> {
    const list = entry.list;
    if (!list) return;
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
  private async bulkPages(id: string, entry: TrackCopy, numbers: number[]): Promise<void> {
    entry.pages ??= new Map();
    const pages = entry.pages;
    const already = numbers.filter(n => pages.has(n)).map(n => pages.get(n)!);
    const todo = numbers.filter(n => !pages.has(n));
    if (!todo.length) return void await Promise.all(already);
    const token = await SpotifyAuth.token();
    const waiting = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
    for (const n of todo) {
      const job = new Promise<void>((resolve, reject) => waiting.set(n, { resolve, reject }));
      pages.set(n, job);
      job.catch(() => { if (pages.get(n) === job) pages.delete(n); }); // asked again, it tries again
    }
    this.count(id, todo.length, 0);
    const newWorker = () => new Worker(new URL('../workers/pages.worker', import.meta.url), { type: 'module' });
    const bulk = { worker: newWorker(), left: new Set(todo) };
    entry.bulk = bulk;
    const finish = (err?: Error) => {
      bulk.worker.terminate();
      if (entry.bulk === bulk) entry.bulk = undefined;
      this.count(id, 0, waiting.size);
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
      if (!this.isCurrent(id, entry)) return finish(); // as for a page, below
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
          if (!this.isCurrent(id, entry)) return finish();
          this.fillPage(id, entry, data.offset, data.tracks);
          this.count(id, 0, 1);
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
  private fillPage(id: string, entry: TrackCopy, offset: number, tracks: Track[]): void {
    const list = entry.list!;
    tracks.forEach((t, j) => {
      if (isPending(list[offset + j])) list[offset + j] = t;
    });
    this.filled(id, entry);
  }

  /** Fetch one page of a lazily loaded playlist into its pending entries (once, however often asked). */
  private fetchPage(id: string, entry: TrackCopy, n: number, urgent: boolean): Promise<void> {
    entry.pages ??= new Map();
    const known = entry.pages.get(n);
    if (known) return known;
    this.count(id, 1, 0);
    const offset = n * ITEMS_PAGE;
    const job = this.limiter.run(async () => {
      // A newer copy replaced this one meanwhile (an edit, a change merged in): it asks for itself.
      if (!this.isCurrent(id, entry)) return;
      const page = await this.page(id, offset);
      if (!this.isCurrent(id, entry)) return;
      this.fillPage(id, entry, offset, toTracks({ ...page, offset }));
    }, urgent).finally(() => this.count(id, 0, 1));
    entry.pages.set(n, job);
    job.catch(() => entry.pages?.delete(n)); // asked again, it tries again
    return job;
  }

  /** Keep progress up to date: `asked` more page requests, `done` more finished. */
  private count(id: string, asked: number, done: number): void {
    const c = this.counts.get(id) ?? { asked: 0, done: 0 };
    c.asked += asked;
    c.done += done;
    const next = new Map(this.progress());
    if (c.done >= c.asked) {
      this.counts.delete(id);
      next.delete(id);
    } else {
      this.counts.set(id, c);
      next.set(id, c.done / c.asked);
    }
    this.progress.set(next);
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
  async refetch(id: string, oldList: Track[], focus: Focus): Promise<Track[]> {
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
      this.count(id, todo.length, 0);
      return Promise.all(todo.map(n => this.limiter.run(async () => {
        try {
          const page = await this.page(id, n * ITEMS_PAGE);
          total = page.total ?? total;
          pages.set(n, toTracks({ ...page, offset: n * ITEMS_PAGE }));
        } finally {
          this.count(id, 0, 1);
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
}
