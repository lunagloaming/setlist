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
