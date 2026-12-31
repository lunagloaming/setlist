/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { effect, Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { sortTracks } from '../util/sort';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { SpotifyLibrary } from './spotify-library';
import { SpotifyPlayer } from './spotify-player';
import { TableColumns } from './table-columns';
import { TrackActions } from './track-actions';

/** Move and undo with the real library, queue and actions, against a stand-in for Spotify. */
describe('move, undo, then previous', () => {
  let lists: Record<string, string[]>;
  let version: Record<string, number>;
  let plays: string[];
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }));
    lists = { src: ['a', 'b', 'c', 'd'], fav: ['x'], other: ['o'] };
    version = { src: 1, fav: 1, other: 1 };
    plays = [];
    const added = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const json = (o: unknown) => new Response(JSON.stringify(o));
      const u = new URL(url, 'http://x');
      const header = (id: string) => ({ id, name: id, snapshot_id: `${id}${version[id]}`, owner: { id: 'me' }, images: [], items: { total: lists[id].length } });
      if (u.pathname.endsWith('/me/playlists')) return json({ items: Object.keys(lists).map(header), next: null, total: 3 });
      const m = /playlists\/(\w+)(\/items)?/.exec(u.pathname);
      if (!m) return json({ audio_features: [] });
      const [, id, items] = m;
      if (!items) return json(header(id));
      const body = init.body ? JSON.parse(init.body as string) : null;
      if (init.method === 'POST') {
        lists[id].splice(body.position ?? lists[id].length, 0, body.uris[0].split(':').pop());
        return json({ snapshot_id: `${id}${++version[id]}` });
      }
      if (init.method === 'DELETE') {
        lists[id].splice(body.items[0].positions[0], 1);
        return json({ snapshot_id: `${id}${++version[id]}` });
      }
      return json({ items: lists[id].map((t, i) => ({ added_at: added(i), item: { id: t, name: t, duration_ms: 100_000, type: 'track', is_playable: true } })), next: null, total: lists[id].length, offset: 0 });
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  async function begin(open: string, sort?: 'added' | 'title') {
    localStorage.setItem('setlist.favourites', JSON.stringify(['fav']));
    const engine = { listen: () => {}, play: async (id: string) => void plays.push(id), pause: async () => {}, resume: async () => {}, seek: async () => {}, isLoaded: () => true };
    TestBed.configureTestingModule({ providers: [SpotifyLibrary, { provide: MusicLibrary, useExisting: SpotifyLibrary }, { provide: SpotifyPlayer, useValue: engine }] });
    const library = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(library.sources().length + library.targets().length).toBe(3));
    library.setFavourites(['fav']);
    const state = TestBed.inject(PlaybackState);
    const actions = TestBed.inject(TrackActions);
    runInInjectionContext(TestBed.inject(Injector), () => effect(() => state.setDisplayed(state.selected()?.id ?? null,
      sortTracks(state.shownTracks(), state.sortFor(state.selectedId()), state.sortValues())))); // as the mobile interface does
    if (sort) {
      if (sort === 'added' && !TestBed.inject(TableColumns).shown().added) TestBed.inject(TableColumns).toggle('added');
      state.sort.set({ key: sort, dir: 'asc' });
      expect(state.effectiveSort()?.key).toBe(sort);
    }
    const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise(r => setTimeout(r, 5)); } };
    await state.startPlaylist('src');
    await settle();
    state.next();
    await settle();
    if (open !== 'src') { await state.select(open); await settle(); }
    return { state, actions, settle };
  }

  for (const [name, open, sort] of [
    ['the playlist open', 'src', undefined], ['another playlist open', 'other', undefined], ['sorted by date added', 'src', 'added'],
    ['sorted by title', 'src', 'title'],
  ] as const) {
    it(`goes back to the restored song with ${name}`, async () => {
      const { state, actions, settle } = await begin(open, sort);
      expect(state.current()?.id).toBe('b');
      await actions.send(1, false);
      await settle();
      expect(state.current()?.id).toBe('c');
      await actions.undo();
      await settle();
      expect(lists['src']).toEqual(['a', 'b', 'c', 'd']);
      expect(state.queue().map(t => t.id)).toEqual(['a', 'b', 'c', 'd']);
      state.prev();
      expect(state.current()?.id).toBe('b');
    });
  }
});
