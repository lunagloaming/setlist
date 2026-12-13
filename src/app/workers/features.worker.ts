/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/// <reference lib="webworker" />
import {
  ApiAudioFeatures, AUDIO_FEATURES_URL, FeatureRecord, FeaturesReply, FeaturesRequest, FEATURES_BATCH, toFeatures,
} from '../services/spotify-playlists';
import { TrackStore } from '../services/track-store';
import { retryDelaySec } from '../util/retry';

/**
 * Background loading of audio features (BPM, key, energy, valence). Each request from the main
 * thread replaces the queue: `high` (rows on screen) is drained before `low` (the rest of the
 * playlist), so scrolling or switching playlists naturally re-prioritises. Results are stored in
 * IndexedDB (best effort) and posted back.
 */
const reply = (m: FeaturesReply) => postMessage(m);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

let token = '';
let high: string[] = [];
let low: string[] = [];
let stopped = false;
let running = false;
let store: TrackStore | null | undefined;

class Stop extends Error {}

/** Take the next batch, from the visible ids if any are waiting. */
function take(): string[] {
  const batch = (high.length ? high : low).splice(0, FEATURES_BATCH);
  const taken = new Set(batch);
  high = high.filter(id => !taken.has(id));
  low = low.filter(id => !taken.has(id));
  return batch;
}

async function fetchBatch(ids: string[]): Promise<FeatureRecord[]> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${AUDIO_FEATURES_URL}?ids=${ids.join(',')}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      reply({ type: 'unauthorized' });
      throw new Stop();
    }
    if (res.status === 403) {
      reply({ type: 'unavailable' });
      high = [];
      low = [];
      throw new Stop();
    }
    if (res.status === 429 && attempt < 5) {
      // Retry-After if readable, else 2, 4, 8, 16, 32 seconds.
      await sleep(retryDelaySec(res, attempt) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`Spotify API ${res.status} for audio-features`);
    const body: { audio_features: (ApiAudioFeatures | null)[] } = await res.json();
    // Results are in request order; null where Spotify has nothing.
    return ids.map((id, i) => {
      const a = body.audio_features?.[i];
      return a ? { id, f: toFeatures(a) } : { id };
    });
  }
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    if (store === undefined) store = await TrackStore.open().catch(() => null);
    while (!stopped) {
      const ids = take();
      if (!ids.length) break;
      try {
        const records = await fetchBatch(ids);
        await store?.putFeatures(records).catch(() => {});
        reply({ type: 'features', records });
      } catch (err) {
        if (err instanceof Stop) {
          stopped = true;
        } else {
          reply({ type: 'error', message: String(err) }); // drop this batch, carry on with the rest
        }
      }
    }
  } finally {
    running = false;
  }
}

addEventListener('message', ({ data }: MessageEvent<FeaturesRequest>) => {
  token = data.token;
  high = [...data.high];
  low = [...data.low];
  stopped = false;
  void pump();
});
