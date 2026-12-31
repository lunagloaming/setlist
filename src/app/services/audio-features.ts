/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { SpotifyAuth } from '../auth/spotify-auth';
import { SpotifyApiError } from './spotify-api';
import {
  ApiAudioFeatures, AUDIO_FEATURES_URL, FeatureRecord, FEATURES_BATCH, FeaturesReply, FeaturesRequest, isPlayableId,
  toFeatures, TrackFeatures,
} from './spotify-playlists';
import { Toasts } from './toasts';
import { TrackStore } from './track-store';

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

/**
 * BPM, key, energy and valence by track id: from the persistent store where they are saved, else from
 * Spotify, in a worker (want) or at once (ensure). Off once Spotify has refused them to this app.
 */
export class AudioFeatures {
  readonly features = signal<ReadonlyMap<string, TrackFeatures>>(new Map());
  readonly available = signal(!featuresRefusedRecently());
  /** Tracks Spotify has no features for. */
  private readonly none = new Set<string>();
  /** Tracks already looked up in the persistent store (so we only ask it once). */
  private readonly checked = new Set<string>();
  private worker: Worker | null = null;
  /** Bumped by every want(): a newer one supersedes those before it. */
  private seq = 0;
  /** The latest request to the worker, and the token it went out with. */
  private request: (Omit<FeaturesRequest, 'token'> & { token?: string; renewed: boolean }) | null = null;

  /** `get`: a request to Spotify, paced (see SpotifyLibrary.paced). */
  constructor(
    private readonly store: Promise<TrackStore | null>,
    private readonly get: <T>(url: string) => Promise<T>,
    private readonly toasts: Toasts,
  ) {}

  private known(id: string): boolean {
    return this.features().has(id) || this.none.has(id);
  }

  /** Features saved in this browser for these tracks. */
  private async stored(ids: string[]): Promise<FeatureRecord[]> {
    return await (await this.store)?.getFeatures(ids).catch(() => []) ?? [];
  }

  /** See MusicLibrary.wantFeatures. */
  async want(visible: string[], all: string[]): Promise<void> {
    if (!this.available()) return;
    const seq = ++this.seq;
    const playable = (ids: string[]) => [...new Set(ids)].filter(isPlayableId);
    const everything = playable(all);

    // Persisted values first: no network needed for those.
    const unchecked = everything.filter(id => !this.known(id) && !this.checked.has(id));
    if (unchecked.length) {
      const stored = await this.stored(unchecked);
      if (seq !== this.seq) return; // a newer request superseded this one
      for (const id of unchecked) this.checked.add(id);
      this.apply(stored);
    }

    const high = playable(visible).filter(id => !this.known(id));
    const low = everything.filter(id => !this.known(id));
    if (!high.length && !low.length) return;
    this.request = { high, low, renewed: false };
    await this.send();
  }

  private async send(): Promise<void> {
    const request = this.request;
    if (!request) return;
    const token = await SpotifyAuth.token();
    if (request !== this.request) return; // a newer one goes out itself
    request.token = token;
    this.worker ??= this.startWorker();
    const { high, low } = request;
    this.worker.postMessage({ token, high, low } satisfies FeaturesRequest);
  }

  /** The token ran out while the worker was running: renew it and send the request again, once. */
  private async renew(): Promise<void> {
    if (!this.request || this.request.renewed) return;
    this.request.renewed = true;
    await SpotifyAuth.token(this.request.token);
    await this.send();
  }

  private startWorker(): Worker {
    const worker = new Worker(new URL('../workers/features.worker', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      this.worker = null;
    };
    worker.onmessage = ({ data }: MessageEvent<FeaturesReply>) => {
      switch (data.type) {
        case 'features':
          this.apply(data.records);
          break;
        case 'unauthorized':
          this.renew().catch(err => console.warn('Could not request audio features', err));
          break;
        case 'unavailable':
          this.refused();
          stop();
          break;
        case 'error':
          console.warn('Audio features batch failed', data.message);
          break;
      }
    };
    worker.onerror = e => {
      console.warn('Audio features worker failed', e.message);
      stop();
    };
    return worker;
  }

  /** Spotify refused audio features (403): this app isn't allowed them. Remember, and say so once. */
  private refused(): void {
    if (!this.available()) return;
    this.available.set(false);
    try {
      localStorage.setItem(FEATURES_REFUSED_KEY, String(Date.now()));
    } catch { /* only for this session */ }
    this.toasts.show("Spotify doesn't give this app BPM, key or mood data, so those columns and Emotionify are off", 'features', 10_000);
  }

  private apply(records: FeatureRecord[]): void {
    if (!records.length) return;
    const next = new Map(this.features());
    for (const r of records) {
      if (r.f) next.set(r.id, r.f);
      else this.none.add(r.id);
    }
    this.features.set(next);
  }

  /** See MusicLibrary.loadCachedFeatures. */
  async loadCached(ids: string[]): Promise<void> {
    const todo = [...new Set(ids)].filter(id => isPlayableId(id) && !this.known(id));
    if (!todo.length) return;
    this.apply(await this.stored(todo));
    for (const id of todo) this.checked.add(id);
  }

  /** See MusicLibrary.ensureFeatures. */
  async ensure(ids: string[]): Promise<ReadonlyMap<string, TrackFeatures>> {
    const want = [...new Set(ids)].filter(isPlayableId);
    await this.loadCached(want);
    const todo = want.filter(id => !this.known(id));
    const unavailable = () => new Error("Spotify isn't providing energy/valence data to this app");
    if (todo.length && !this.available()) throw unavailable();
    for (let i = 0; i < todo.length; i += FEATURES_BATCH) {
      const batch = todo.slice(i, i + FEATURES_BATCH);
      let body: { audio_features: (ApiAudioFeatures | null)[] };
      try {
        body = await this.get(`${AUDIO_FEATURES_URL}?ids=${batch.join(',')}`);
      } catch (err) {
        if (err instanceof SpotifyApiError && err.status === 403) {
          this.refused();
          throw unavailable();
        }
        throw err;
      }
      // Results are in request order; null where Spotify has nothing.
      const records: FeatureRecord[] = batch.map((id, j) => {
        const a = body.audio_features?.[j];
        return a ? { id, f: toFeatures(a) } : { id };
      });
      this.apply(records);
      void (await this.store)?.putFeatures(records).catch(() => {});
    }
    const all = this.features();
    return new Map(want.flatMap(id => { const f = all.get(id); return f ? [[id, f] as const] : []; }));
  }
}
