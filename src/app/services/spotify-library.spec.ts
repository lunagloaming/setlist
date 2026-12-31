/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { SpotifyLibrary } from './spotify-library';

describe('SpotifyLibrary.createPlaylist', () => {
  const api = (id: string, name: string) => ({ id, name, snapshot_id: `s-${id}`, owner: { id: 'me' }, images: [], items: { total: 0 } });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3_600_000 }));
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  it('waits for the list being loaded, creates a private playlist, and knows it as empty', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    let sendList!: () => void;
    const listReady = new Promise<void>(r => (sendList = r));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body && JSON.parse(init.body as string) });
      if (init.method === 'POST') return new Response(JSON.stringify(api('n', 'Night drive')), { status: 201 });
      if (!url.includes('/me/playlists')) return new Response(JSON.stringify({ items: [], next: null, total: 0 }));
      await listReady;
      return new Response(JSON.stringify({ items: [api('a', 'Old')], next: null, total: 1 }));
    });
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const library = TestBed.inject(SpotifyLibrary);
    const creating = library.createPlaylist('Night drive');
    await new Promise(r => setTimeout(r, 10));
    expect(calls.some(c => c.method === 'POST')).toBe(false);
    sendList();
    const p = await creating;
    expect(calls.find(c => c.method === 'POST')).toEqual({
      url: 'https://api.spotify.com/v1/me/playlists', method: 'POST', body: { name: 'Night drive', public: false },
    });
    expect(library.sources().map(x => x.name)).toEqual(['Night drive', 'Old']);
    library.setFavourites([p.id]);
    expect(library.targets().map(x => x.id)).toEqual(['n']);
    expect((await library.getPlaylist('n')).tracks).toEqual([]);
    expect(calls.some(c => c.url.includes('/playlists/n/'))).toBe(false);
  });
});

describe('SpotifyLibrary requests', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000 }));
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
  const list = { items: [{ id: 'a', name: 'A', snapshot_id: 's', owner: { id: 'me' }, images: [], items: { total: 0 } }], next: null, total: 1 };

  /** `api`: answers for Spotify's API, by token and count of earlier requests. */
  function library(api: (token: string, method: string, n: number) => Response) {
    const calls: { token: string; method: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (url.includes('/api/token')) return new Response(JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_in: 3600 }));
      const token = (init.headers as Record<string, string>)['Authorization'].slice(7);
      calls.push({ token, method: init.method ?? 'GET' });
      return api(token, init.method ?? 'GET', calls.length - 1);
    });
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    return { library: TestBed.inject(SpotifyLibrary), calls };
  }

  it('renews a refused sign-in and carries on, instead of signing out', async () => {
    const t = library(token => (token === 't1' ? new Response('{}', { status: 401 }) : new Response(JSON.stringify(list))));
    await vi.waitFor(() => expect(t.library.sources().map(p => p.id)).toEqual(['a']));
    expect(t.calls.slice(0, 2).map(c => c.token)).toEqual(['t1', 't2']);
    expect(localStorage.getItem('setlist.spotify.token')).toContain('r2');
  });

  it('reads again after a server error, but never repeats a change', async () => {
    const t = library((_, method, n) => (method === 'POST' || n === 0 ? new Response('{}', { status: 502 }) : new Response(JSON.stringify(list))));
    await vi.waitFor(() => expect(t.library.sources().length).toBe(1), 3000);
    await expect(t.library.createPlaylist('X')).rejects.toThrow('502');
    expect(t.calls.filter(c => c.method === 'POST').length).toBe(1);
  });
});
