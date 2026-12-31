/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/// <reference lib="webworker" />
import { PlaylistCache, CachedPlaylist } from '../services/playlist-cache';
import { ApiPlaylist, Page, toCached, WorkerReply, WorkerStart } from '../services/spotify-playlists';
import { fetchPage, Unauthorized } from '../util/patient-fetch';
import { installWorkerLog } from '../util/remote-log';

installWorkerLog('playlists worker');

/**
 * Background loading of everything past the first page of playlists (which the UI shows
 * immediately and so is fetched on the main thread). Fetches the remaining pages, then
 * brings the IndexedDB cache in line with the full list.
 */
const reply = (m: WorkerReply) => postMessage(m);

addEventListener('message', async ({ data }: MessageEvent<WorkerStart>) => {
  try {
    const all = [...data.first];
    const seen = new Set(all.map(f => f.id));
    let url = data.next;
    while (url) {
      const page: Page<ApiPlaylist> = await fetchPage(url, data.token, { limits: 5 });
      const items = toCached(page, seen);
      all.push(...items);
      reply({ type: 'page', items });
      url = page.next;
    }
    const cache = await PlaylistCache.open();
    await cache?.sync(all).catch(err => console.warn('Playlist cache write failed', err));
    reply({ type: 'done' });
  } catch (err) {
    reply(err instanceof Unauthorized ? { type: 'unauthorized' } : { type: 'error', message: String(err) });
  }
});
