/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { NotSignedInError, SpotifyAuth } from '../auth/spotify-auth';
import { CachedPlaylist } from './playlist-cache';
import { signInAgain } from './spotify-api';
import { TracksReply, TracksWorkerMessage, WorkerReply, WorkerStart } from './spotify-playlists';

/** Share of the progress bar given to fetching the playlist list (the rest is tracks). */
const LIST_SHARE = 0.2;

type LoadedTracks = Extract<TracksReply, { type: 'tracks' }>;

/** The sign-in ran out while a worker was using it: it stopped, and can be started again with a new one. */
class RanOut extends Error {}

/**
 * The check of the whole library after a page load: first the list of playlists, then the tracks of those
 * that are new or have changed. Workers do the fetching; what they bring goes to SpotifyLibrary, which
 * keeps it. If the sign-in runs out on the way it is renewed, once for each of the two.
 */
export class LibraryCheck {
  /** See MusicLibrary.progress. */
  readonly progress = signal<number | null>(null);
  private trackWorker: Worker | null = null;
  private visible: string[] = [];
  /** Playlists whose tracks are being loaded, and those finished (or loaded another way). */
  private jobs = new Set<string>();
  private readonly finished = new Set<string>();

  /** `loaded` of `total` playlists are in. */
  listProgress(loaded: number, total: number): void {
    this.progress.set(total ? LIST_SHARE * Math.min(1, loaded / total) : 0);
  }

  /** The check is over, or got nowhere. */
  end(): void {
    this.progress.set(null);
  }

  /** The playlists on screen: their tracks are loaded first. */
  setVisible(ids: string[]): void {
    this.visible = ids;
    this.tell({ type: 'priority', ids });
  }

  /** This playlist's tracks are being loaded another way: the check needn't. */
  skip(id: string): void {
    this.tell({ type: 'skip', id });
    this.jobDone(id);
  }

  private tell(m: TracksWorkerMessage): void {
    this.trackWorker?.postMessage(m);
  }

  private jobDone(id: string): void {
    if (!this.jobs.has(id) || this.finished.has(id)) return;
    this.finished.add(id);
    this.progress.set(LIST_SHARE + (1 - LIST_SHARE) * (this.finished.size / this.jobs.size));
  }

  /**
   * The whole playlist list, given its `first` page and the address of the `next`. `arrived` hears of
   * the list so far as pages come in (starting over if the sign-in had to be renewed).
   */
  async list(first: CachedPlaylist[], next: string, arrived: (soFar: CachedPlaylist[]) => void): Promise<CachedPlaylist[]> {
    const token = SpotifyAuth.accessToken();
    if (!token) throw new Error('No access token for background load');
    const read = (token: string) => this.readList({ token, next, first }, arrived);
    try {
      return await read(token);
    } catch (err) {
      if (!(err instanceof RanOut)) throw err;
    }
    try {
      return await read(await SpotifyAuth.token(token));
    } catch (err) {
      if (err instanceof NotSignedInError) return signInAgain();
      throw err instanceof RanOut ? new Error('Spotify unreachable') : err;
    }
  }

  private readList(start: WorkerStart, arrived: (soFar: CachedPlaylist[]) => void): Promise<CachedPlaylist[]> {
    const worker = new Worker(new URL('../workers/playlists.worker', import.meta.url), { type: 'module' });
    const list = [...start.first];
    return new Promise<CachedPlaylist[]>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        switch (data.type) {
          case 'page':
            list.push(...data.items);
            arrived(list);
            break;
          case 'done':
            resolve(list);
            break;
          case 'unauthorized':
            reject(new RanOut());
            break;
          case 'error':
            reject(new Error(data.message));
            break;
        }
      };
      worker.onerror = e => reject(new Error(e.message));
      worker.postMessage(start);
    }).finally(() => worker.terminate());
  }

  /**
   * Load the tracks of these playlists, in this order except that those on screen go first. `arrived`
   * hears of each as it is in. A failure isn't thrown: playlists not loaded here load when opened.
   * `jobs` is asked again after the sign-in had to be renewed, for what is left.
   */
  async tracks(jobs: () => Promise<{ id: string; snapshotId: string }[]>, arrived: (t: LoadedTracks) => void): Promise<void> {
    for (let renewed = false; ; renewed = true) {
      const todo = await jobs();
      const token = SpotifyAuth.accessToken();
      if (!token || !todo.length) return;
      this.jobs = new Set(todo.map(j => j.id));
      this.finished.clear();
      this.progress.set(LIST_SHARE);
      try {
        await this.readTracks(token, todo, arrived);
        return;
      } catch (err) {
        if (!(err instanceof RanOut)) return console.warn('Background track load failed', err);
      } finally {
        this.jobs = new Set();
        this.end();
      }
      if (renewed || await SpotifyAuth.refresh(token) !== 'ok') return;
    }
  }

  private readTracks(token: string, jobs: { id: string; snapshotId: string }[], arrived: (t: LoadedTracks) => void): Promise<void> {
    const worker = new Worker(new URL('../workers/tracks.worker', import.meta.url), { type: 'module' });
    this.trackWorker = worker;
    return new Promise<void>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<TracksReply>) => {
        switch (data.type) {
          case 'tracks':
            this.jobDone(data.id);
            arrived(data);
            break;
          case 'done':
            resolve();
            break;
          case 'unauthorized':
            reject(new RanOut());
            break;
          case 'error':
            reject(new Error(data.message));
            break;
        }
      };
      worker.onerror = e => reject(new Error(e.message));
      this.tell({ type: 'start', token, jobs, visible: this.visible });
    }).finally(() => {
      worker.terminate();
      if (this.trackWorker === worker) this.trackWorker = null;
    });
  }
}
