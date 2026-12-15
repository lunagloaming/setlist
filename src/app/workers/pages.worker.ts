/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/// <reference lib="webworker" />
import { ApiPlaylistItem, Page, PagesReply, PagesWorkerMessage, playlistItemsUrl, toTracks } from '../services/spotify-playlists';
import { retryDelaySec } from '../util/retry';

/**
 * Fetches many pages of one playlist (a sort, a duplicate check or Emotionify needs all of it) off
 * the main thread: the requests, and parsing what comes back, which for thousands of tracks is
 * real work. Pages go back one at a time as they arrive; offsets the main thread marks as wanted
 * on screen jump the line.
 */
const CONCURRENCY = 4;
const MAX_RETRIES = 6;

const reply = (m: PagesReply) => postMessage(m);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
class Unauthorized extends Error {}

let token = '';
let id = '';
const line: number[] = [];
let running = 0;
let stopped = false;

async function getPage(url: string): Promise<Page<ApiPlaylistItem>> {
  for (let retry = 0; ; retry++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (res.status === 401) throw new Unauthorized();
    if (res.status === 429 && retry < MAX_RETRIES) {
      await sleep(Math.min(60, retryDelaySec(res, retry, 1)) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`Spotify API ${res.status} for ${url}`);
    return res.json();
  }
}

function pump(): void {
  while (!stopped && running < CONCURRENCY && line.length) {
    const offset = line.shift()!;
    running++;
    getPage(playlistItemsUrl(id, offset)).then(
      page => { if (!stopped) reply({ type: 'page', offset, tracks: toTracks({ ...page, offset }) }); },
      err => {
        if (stopped) return;
        stopped = true;
        reply(err instanceof Unauthorized ? { type: 'unauthorized' } : { type: 'error', message: String(err?.message ?? err) });
      },
    ).finally(() => {
      running--;
      if (!stopped && !running && !line.length) reply({ type: 'done' });
      pump();
    });
  }
}

addEventListener('message', ({ data }: MessageEvent<PagesWorkerMessage>) => {
  if (data.type === 'start') {
    token = data.token;
    id = data.id;
    line.push(...data.offsets);
    if (!line.length) reply({ type: 'done' });
    pump();
  } else {
    const wanted = data.offsets.filter(o => line.includes(o));
    for (const o of wanted) line.splice(line.indexOf(o), 1);
    line.unshift(...wanted);
  }
});
