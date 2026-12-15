/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/// <reference lib="webworker" />
import { ApiPlaylistItem, latestAdded, Page, playlistItemsUrl, toTracks, TracksReply, TracksWorkerMessage } from '../services/spotify-playlists';
import { TrackStore } from '../services/track-store';
import { Track } from '../models/track';
import { retryDelaySec } from '../util/retry';

/**
 * Background loading of every playlist's tracks (and so its runtime).
 *
 * A few playlists load at a time. The next one started is always one the user can currently
 * see (the main thread reports that); if the user scrolls and the playlists being loaded are no
 * longer visible while visible ones are waiting, those requests are aborted and the playlists
 * put back, keeping the pages already fetched, so nothing is repeated when they resume.
 * Each finished playlist is posted back tagged with the snapshot it was requested for.
 */
const CONCURRENCY = 3;

interface Job {
  id: string;
  snapshotId: string;
  tracks: Track[];
  /** Next page to fetch; null once complete. */
  url: string | null;
  ctrl?: AbortController;
}

const reply = (m: TracksReply) => postMessage(m);
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

class Unauthorized extends Error {}

async function getPage(url: string, token: string, signal: AbortSignal): Promise<Page<ApiPlaylistItem> | null> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal, cache: 'no-store' });
    if (res.status === 401) throw new Unauthorized();
    if (res.status === 429 && attempt < 5) {
      // Retry-After if readable, else 2, 4, 8, 16, 32 seconds.
      await sleep(retryDelaySec(res, attempt) * 1000, signal);
      if (signal.aborted) return null;
      continue;
    }
    if (!res.ok) throw new Error(`Spotify API ${res.status} for ${url}`);
    return res.json();
  }
}

let token = '';
let store: TrackStore | null = null;
let started = false;
let finished = false;
let visible: string[] = [];
const pending: Job[] = [];
const active = new Map<string, Job>();

/** A visible playlist if any is waiting, else the next in the original order. */
function pickNext(): Job | undefined {
  for (const id of visible) {
    const i = pending.findIndex(j => j.id === id);
    if (i >= 0) return pending.splice(i, 1)[0];
  }
  return pending.shift();
}

/** Stop loading playlists that are off screen while visible ones are waiting for a slot. */
function preempt(): void {
  const wanted = new Set(visible);
  let waiting = pending.filter(j => wanted.has(j.id)).length;
  for (const job of active.values()) {
    if (waiting <= 0) break;
    if (wanted.has(job.id)) continue;
    job.ctrl?.abort();
    active.delete(job.id);
    pending.push(job); // resumes from job.url later
    waiting--;
  }
}

function pump(): void {
  if (finished) return;
  while (active.size < CONCURRENCY) {
    const job = pickNext();
    if (!job) break;
    active.set(job.id, job);
    void run(job);
  }
  if (!active.size && !pending.length) {
    finished = true;
    reply({ type: 'done' });
  }
}

async function run(job: Job): Promise<void> {
  const ctrl = new AbortController();
  job.ctrl = ctrl;
  try {
    while (job.url) {
      const page = await getPage(job.url, token, ctrl.signal);
      if (ctrl.signal.aborted || !page) return; // paused or skipped; progress stays on the job
      job.tracks.push(...toTracks(page));
      job.url = page.next;
    }
    const saved = (await store?.put(job.id, job.snapshotId, job.tracks).catch(() => false)) ?? false;
    const sec = job.tracks.reduce((s, t) => s + t.durationSec, 0);
    // Persisted: the main thread reads them back when needed, so don't hold them in memory twice.
    reply({ type: 'tracks', id: job.id, snapshotId: job.snapshotId, sec, modified: latestAdded(job.tracks), tracks: saved ? undefined : job.tracks });
  } catch (err) {
    if (ctrl.signal.aborted) return;
    if (err instanceof Unauthorized) {
      finished = true;
      pending.length = 0;
      for (const j of active.values()) j.ctrl?.abort();
      active.clear();
      return reply({ type: 'unauthorized' });
    }
    console.warn('Background track load failed for', job.id, err); // one bad playlist shouldn't stop the rest
  }
  // Only the run that still owns the slot may free it (a paused run may have been replaced).
  if (active.get(job.id) === job) active.delete(job.id);
  pump();
}

addEventListener('message', async ({ data }: MessageEvent<TracksWorkerMessage>) => {
  switch (data.type) {
    case 'skip': {
      // The main thread is fetching this one itself.
      const i = pending.findIndex(j => j.id === data.id);
      if (i >= 0) pending.splice(i, 1);
      const job = active.get(data.id);
      if (job) {
        job.ctrl?.abort();
        active.delete(data.id);
      }
      pump();
      break;
    }
    case 'priority':
      visible = data.ids;
      preempt();
      pump();
      break;
    case 'start':
      if (started) return;
      started = true;
      token = data.token;
      visible = data.visible;
      store = await TrackStore.open().catch(() => null);
      pending.push(...data.jobs.map(j => ({ ...j, tracks: [], url: playlistItemsUrl(j.id) })));
      pump();
      break;
  }
});
