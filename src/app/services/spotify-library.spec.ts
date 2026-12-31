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

describe('SpotifyLibrary with another release shown in place of a track', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }));
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  /** A playlist showing `shown`, holding `held` (without a market); the changes sent for it. */
  async function removing(held: object | null) {
    const sent: { method: string; body: { items?: { uri: string }[]; uris?: string[] } }[] = [];
    let version = 1;
    const item = (id: string, name: string) => ({ item: { id, name, duration_ms: 1000, type: 'track', artists: [{ name: 'Band' }] } });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
      if (init.method) {
        sent.push({ method: init.method, body: JSON.parse(init.body as string) });
        return json({ snapshot_id: `s${++version}` });
      }
      if (url.includes('/me/playlists')) {
        return json({ items: [{ id: 'p', name: 'P', snapshot_id: 's1', owner: { id: 'me' }, images: [], items: { total: 1 } }], next: null, total: 1 });
      }
      if (!url.includes('market=')) return held ? json({ items: [held] }) : json({}, 404);
      return json({ items: [item('shown', 'Song')], next: null, total: 1, offset: 0 });
    });
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const library = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(library.sources().length).toBe(1));
    const [track] = await library.trackList('p');
    expect(await library.removeTrack('p', track, 0)).toBe('removed');
    await library.insertTrack('p', track, 0, true);
    expect((await library.trackList('p')).map(t => t.id)).toEqual(['shown']);
    return [sent[0].body.items![0].uri, sent[1].body.uris![0]];
  }
  const entry = (id: string, name: string) => ({ item: { id, name, type: 'track', artists: [{ name: 'Band' }] } });

  it('removes, and puts back, the one the playlist holds', async () => {
    expect(await removing(entry('original', 'Song'))).toEqual(['spotify:track:original', 'spotify:track:original']);
  });
  it('never takes a different song there for it', async () => {
    expect(await removing(entry('stranger', 'Another song'))).toEqual(['spotify:track:shown', 'spotify:track:shown']);
  });
  it('goes by what is shown if Spotify does not say', async () => {
    expect(await removing(null)).toEqual(['spotify:track:shown', 'spotify:track:shown']);
  });
});

describe('SpotifyLibrary when the sign-in runs out during a long load', () => {
  const TOTAL = 1000;
  /** Stands in for the page and track workers: refuses the first token after `before` pages. */
  class FakeWorker {
    static starts: { token: string; offsets: number[] }[] = [];
    static accepts = (token: string) => token !== 't1';
    onmessage: (e: { data: unknown }) => void = () => {};
    onerror = () => {};
    terminate(): void { this.onmessage = () => {}; }
    /** Tokens the library check (the tracks worker) was started with. */
    static checks: string[] = [];
    /** Whether the check meets the old sign-in; otherwise it leaves that to the pages worker. */
    static checkRefused = false;
    postMessage(m: { type: string; token: string; offsets?: number[]; jobs?: object[] }): void {
      if (m.type === 'start' && m.jobs) {
        FakeWorker.checks.push(m.token);
        queueMicrotask(() => this.onmessage({ data: { type: !FakeWorker.checkRefused || FakeWorker.accepts(m.token) ? 'done' : 'unauthorized' } }));
      }
      if (m.type !== 'start' || !m.offsets) return;
      FakeWorker.starts.push({ token: m.token, offsets: m.offsets });
      const ok = FakeWorker.accepts(m.token);
      const page = (offset: number) => ({ type: 'page', offset,
        tracks: Array.from({ length: 100 }, (_, i) => ({ id: `t${offset + i}`, title: '', artists: '', album: '', durationSec: 1, color: '' })) });
      queueMicrotask(() => {
        for (const o of ok ? m.offsets! : m.offsets!.slice(0, FakeWorker.starts.length === 1 ? 2 : 0)) this.onmessage({ data: page(o) });
        this.onmessage({ data: { type: ok ? 'done' : 'unauthorized' } });
      });
    }
  }
  beforeEach(() => {
    FakeWorker.starts = [];
    FakeWorker.checks = [];
    FakeWorker.checkRefused = false;
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000 }));
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.includes('/api/token')
      ? { access_token: 't2', refresh_token: 'r2', expires_in: 3600 }
      : { items: [{ id: 'p', name: 'P', snapshot_id: 's', owner: { id: 'me' }, images: [], items: { total: TOTAL } }], next: null, total: 1 })));
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  async function load() {
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const library = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(library.sources().length).toBe(1));
    return library.trackList('p');
  }

  it('renews it and loads the rest', async () => {
    FakeWorker.accepts = token => token !== 't1';
    const tracks = await load();
    expect(tracks.map(t => t.id)).toEqual(Array.from({ length: TOTAL }, (_, i) => `t${i}`));
    expect(FakeWorker.starts.map(s => [s.token, s.offsets.length])).toEqual([['t1', 10], ['t2', 8]]);
  });

  it('gives up if the new one is refused too', async () => {
    FakeWorker.accepts = () => false;
    await expect(load()).rejects.toThrow("Couldn't renew");
    expect(FakeWorker.starts.length).toBe(2);
  });

  it('carries on with the library check too, once', async () => {
    FakeWorker.checkRefused = true;
    for (const [accepts, checks] of [[(t: string) => t !== 't1', ['t1', 't2']], [() => false, ['t1', 't2']]] as const) {
      FakeWorker.accepts = accepts;
      FakeWorker.checks = [];
      localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000 }));
      TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
      const library = TestBed.inject(SpotifyLibrary);
      await vi.waitFor(() => expect(FakeWorker.checks.length).toBe(2));
      await new Promise(r => setTimeout(r, 20));
      expect(FakeWorker.checks).toEqual(checks);
      expect(library.busy()).toBe(false);
      TestBed.resetTestingModule();
    }
  });
});

describe('SpotifyLibrary edits while Spotify is checked for changes', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });
  /** Edit `abc` (add x, or remove b), with a check for changes after it or `during` it; the list shown, and Spotify's. */
  async function setup(during: boolean, method: string) {
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3_600_000 }));
    const list = ['a', 'b', 'c']; let v = 1; let answer!: () => void; const gate = new Promise<void>(r => (answer = r));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const json = (o: unknown) => new Response(JSON.stringify(o));
      const head = () => ({ id: 'p', name: 'P', snapshot_id: `s${v}`, owner: { id: 'me' }, images: [], items: { total: list.length } });
      if (init.method) {
        const b = JSON.parse(init.body as string);
        if (init.method === 'POST') list.splice(b.position ?? list.length, 0, b.uris[0].split(':')[2]); else list.splice(b.items[0].positions[0], 1);
        const s = `s${++v}`;
        if (during) await gate; // done at Spotify; its answer is slow
        return json({ snapshot_id: s });
      }
      if (url.includes('/me/playlists')) return json({ items: [head()], next: null, total: 1 });
      if (url.includes('/items')) return json({ items: list.map(t => ({ item: { id: t, name: t, duration_ms: 1000, type: 'track' } })), next: null, total: list.length, offset: 0 });
      return json(head());
    });
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const lib = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(lib.sources().length).toBe(1));
    const tracks = await lib.trackList('p');
    const edit = method === 'POST' ? lib.insertTrack('p', { ...tracks[0], id: 'x', title: 'x' }, 1) : lib.removeTrack('p', tracks[1], 1);
    await new Promise(r => setTimeout(r, 20));
    if (during) { await lib.refreshIfChanged('p'); answer(); }
    await edit;
    await lib.refreshIfChanged('p');
    return { shown: (await lib.trackList('p')).map(t => t.id).join(''), real: list.join('') };
  }
  for (const method of ['POST', 'DELETE']) {
    for (const during of [false, true]) {
      it(`${method}: makes the edit once with a check ${during ? 'during' : 'after'} it`, async () => {
        const { shown, real } = await setup(during, method);
        expect(shown).toBe(real);
      });
    }
  }

  it('puts right a copy with the wrong number of tracks, trying once', async () => {
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3_600_000 }));
    let reads = 0;
    let real = ['a', 'x', 'b'];
    let total = 4; // as when a song was added twice to our copy
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (o: unknown) => new Response(JSON.stringify(o));
      const head = { id: 'p', name: 'P', snapshot_id: 's1', owner: { id: 'me' }, images: [], items: { total } };
      if (url.includes('/me/playlists')) return json({ items: [head], next: null, total: 1 });
      if (!url.includes('/items')) return json(head);
      reads++;
      return json({ items: real.map(t => ({ item: { id: t, name: t, duration_ms: 1000, type: 'track' } })), next: null, total: real.length, offset: 0 });
    });
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const lib = TestBed.inject(SpotifyLibrary);
    await vi.waitFor(() => expect(lib.sources().length).toBe(1));
    real = ['a', 'x', 'x', 'b'];
    expect((await lib.trackList('p')).length).toBe(4);
    real = ['a', 'x', 'b'];
    total = 3;
    let noticed = 0;
    expect(await lib.refreshIfChanged('p', { onScreen: [] }, () => noticed++)).toBe(true);
    expect((await lib.trackList('p')).map(t => t.id)).toEqual(['a', 'x', 'b']);
    expect(noticed).toBe(0); // nobody changed it
    total = 7; // Spotify contradicts itself: not again and again
    expect(await lib.refreshIfChanged('p')).toBe(false);
    expect(reads).toBe(2);
  });
});
