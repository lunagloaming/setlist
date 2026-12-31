/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { isPending } from '../models/track';
import { SpotifyLibrary } from './spotify-library';

/** Long playlists, loaded page by page as they are needed: through the library. */
describe('pages of a long playlist', () => {
  /** What Spotify has: track ids, and the version. */
  let real: string[];
  let version: number;
  /** Pages asked for (numbers), in order. */
  let read: number[];
  /** While set, pages wait for it. */
  let gate: Promise<void> | null;
  let broken: Set<number>;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3_600_000 }));
    real = Array.from({ length: 1000 }, (_, i) => `t${i}`);
    version = 1;
    read = [];
    gate = null;
    broken = new Set();
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
      const head = { id: 'p', name: 'P', snapshot_id: `s${version}`, owner: { id: 'me' }, images: [], items: { total: real.length } };
      if (url.includes('/me/playlists')) return json({ items: [head], next: null, total: 1 });
      if (!url.includes('/items')) return json(head);
      const offset = Number(new URL(url).searchParams.get('offset'));
      read.push(offset / 100);
      if (gate) await gate;
      if (broken.has(offset / 100)) return json({}, 400);
      return json({
        items: real.slice(offset, offset + 100).map(id => ({ item: { id, name: id, duration_ms: 1000, type: 'track' } })),
        next: null, total: real.length, offset,
      });
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  async function open() {
    // The library check would load it whole; without workers it can't.
    vi.stubGlobal('Worker', undefined);
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const lib = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(lib.sources().length).toBe(1));
    const { tracks } = await lib.getPlaylist('p');
    return { lib, tracks, now: () => lib.updated().get('p')!.tracks };
  }

  it('opens at once, reading only the pages asked for, each once', async () => {
    const { lib, tracks, now } = await open();
    expect(tracks.length).toBe(1000);
    expect(tracks.every(isPending)).toBe(true);
    expect(read).toEqual([]);
    await Promise.all([lib.want('p', [tracks[250], tracks[299]]), lib.want('p', [tracks[251]])]);
    expect(read).toEqual([2]);
    expect(now()[250].id).toBe('t250');
    expect(lib.updated().get('p')!.unloaded).toBe(900);
    expect(await lib.loadedTracks('p')).toBeNull();
  });

  it('says how far it has got, and nothing once done', async () => {
    const { lib, tracks } = await open();
    let go!: () => void;
    gate = new Promise(r => (go = r));
    const wanted = lib.want('p', [tracks[0], tracks[100]]);
    expect(lib.loadProgress().get('p')).toBe(0);
    go();
    await wanted;
    await new Promise(r => setTimeout(r));
    expect(lib.loadProgress().has('p')).toBe(false);
  });

  it('asks again for a page that failed', async () => {
    const { lib, tracks, now } = await open();
    broken.add(0);
    await expect(lib.want('p', [tracks[0]])).rejects.toThrow('400');
    broken.clear();
    await lib.want('p', [tracks[0]]);
    expect(now()[0].id).toBe('t0');
  });

  it('puts rows on screen ahead of the rest waiting', async () => {
    const { lib, tracks } = await open();
    let go!: () => void;
    gate = new Promise(r => (go = r));
    const all = [0, 1, 2, 3, 4, 5].map(n => lib.want('p', [tracks[n * 100]], false));
    const urgent = lib.want('p', [tracks[900]]);
    go();
    await Promise.all([...all, urgent]);
    expect(read).toEqual([0, 1, 2, 3, 9, 4, 5]);
  });

  it('after a change, reads the pages that matter and hunts for the playing track', async () => {
    const { lib, tracks, now } = await open();
    await lib.want('p', [tracks[450]]);
    const playing = now()[450];
    real = [...Array.from({ length: 160 }, (_, i) => `new${i}`), ...real]; // it moves to 610: two pages on
    version = 2;
    read = [];
    expect(await lib.refreshIfChanged('p', { playing, onScreen: [] })).toBe(true);
    expect(read).toEqual([4, 5, 3, 6]);
    expect(now().length).toBe(1160);
    expect(now()[610]).toBe(playing); // the very same entry
    expect(isPending(now()[0])).toBe(true);
  });

  it('starts the playlist afresh if the change cannot be read', async () => {
    const { lib, tracks } = await open();
    await lib.want('p', [tracks[0]]);
    version = 2;
    broken = new Set([0]);
    expect(await lib.refreshIfChanged('p')).toBe(true);
    expect((await lib.getPlaylist('p')).tracks.every(isPending)).toBe(true);
  });
});
