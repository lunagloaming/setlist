/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { SpotifyLibrary } from './spotify-library';
import { toCached } from './spotify-playlists';

/** The check of the whole library after a page load, by the playlists and tracks workers. */
describe('the library check', () => {
  type Message = Record<string, unknown>;
  class FakeWorker {
    static made: FakeWorker[] = [];
    onmessage: (e: { data: unknown }) => void = () => {};
    onerror: (e: { message: string }) => void = () => {};
    sent: Message[] = [];
    terminated = false;
    constructor() { FakeWorker.made.push(this); }
    postMessage(m: Message): void { this.sent.push(m); }
    terminate(): void { this.terminated = true; }
    reply(data: Message): void { if (!this.terminated) this.onmessage({ data }); }
  }
  const api = (id: string, total = 10) => ({ id, name: id, snapshot_id: `s-${id}`, owner: { id: 'me' }, images: [], items: { total } });
  const cached = (...ids: string[]) => toCached({ items: ids.map(id => api(id)), next: null }, new Set());
  const settle = () => new Promise(r => setTimeout(r, 5));
  const made = () => FakeWorker.made;
  let renewals: number;
  let first: { items: object[]; next: string | null; total: number };

  beforeEach(() => {
    FakeWorker.made = [];
    renewals = 0;
    first = { items: [api('a'), api('b'), api('long', 2001)], next: null, total: 3 };
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000 }));
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.includes('/api/token')) return new Response(JSON.stringify(first));
      return new Response(JSON.stringify({ access_token: `t${++renewals + 1}`, refresh_token: 'r2', expires_in: 3600 }));
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  async function library() {
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const lib = TestBed.inject(SpotifyLibrary);
    await settle();
    return lib;
  }
  const tracks = (id: string, sec: number) => ({ type: 'tracks', id, snapshotId: `s-${id}`, sec, modified: '2026-01-01T00:00:00Z' });

  it('loads tracks, favourites first and long playlists not at all, and fills in the running times', async () => {
    localStorage.setItem('setlist.favourites', '["b"]');
    const lib = await library();
    const [worker] = made();
    expect((worker.sent[0]['jobs'] as { id: string }[]).map(j => j.id)).toEqual(['b', 'a']);
    expect(lib.busy()).toBe(true);
    expect(lib.progress()).toBeCloseTo(0.2);
    worker.reply(tracks('b', 100));
    expect(lib.progress()).toBeCloseTo(0.6);
    expect(lib.durations().get('b')).toBe(100);
    expect(lib.targets()[0].modified).toBe('2026-01-01T00:00:00Z');
    worker.reply(tracks('a', 200));
    worker.reply({ type: 'done' });
    await settle();
    expect(lib.busy()).toBe(false);
    expect(lib.progress()).toBeNull();
    expect(worker.terminated).toBe(true);
  });

  it('ignores tracks of a version that is no longer the current one', async () => {
    const lib = await library();
    made()[0].reply({ ...tracks('a', 100), snapshotId: 'old' });
    expect(lib.durations().has('a')).toBe(false);
  });

  it('tells the worker what is on screen, and to leave out a playlist being opened', async () => {
    const lib = await library();
    lib.setVisible(['b']);
    await lib.getPlaylist('a');
    expect(made()[0].sent.slice(1)).toEqual([{ type: 'priority', ids: ['b'] }, { type: 'skip', id: 'a' }]);
    expect(lib.progress()).toBeCloseTo(0.6);
  });

  it('ends when the worker fails', async () => {
    const lib = await library();
    made()[0].onerror({ message: 'broke' });
    await settle();
    expect(lib.busy()).toBe(false);
    expect(lib.progress()).toBeNull();
  });

  it('renews a sign-in that ran out on the way and loads what is left, once', async () => {
    const lib = await library();
    made()[0].reply(tracks('a', 100));
    made()[0].reply({ type: 'unauthorized' });
    await settle();
    expect(made()[1].sent[0]['token']).toBe('t2');
    made()[1].reply({ type: 'unauthorized' });
    await settle();
    expect([made().length, renewals]).toEqual([2, 1]);
    expect(lib.progress()).toBeNull();
  });

  it('reads the rest of a long playlist list in a worker, showing it as it comes', async () => {
    first = { items: [api('a')], next: 'page2', total: 4 };
    const lib = await library();
    const [worker] = made();
    expect(worker.sent[0]).toMatchObject({ token: 't1', next: 'page2' });
    expect(lib.progress()).toBeCloseTo(0.05);
    worker.reply({ type: 'page', items: cached('b') });
    expect(lib.sources().map(p => p.id)).toEqual(['a', 'b']);
    expect(lib.progress()).toBeCloseTo(0.1);
    worker.reply({ type: 'done' });
    await settle();
    expect(worker.terminated).toBe(true);
    expect((made()[1].sent[0]['jobs'] as { id: string }[]).map(j => j.id)).toEqual(['a', 'b']);
  });

  it('renews a sign-in that ran out on the way and reads the list again, once', async () => {
    first = { items: [api('a')], next: 'page2', total: 3 };
    const lib = await library();
    made()[0].reply({ type: 'page', items: cached('b') });
    made()[0].reply({ type: 'unauthorized' });
    await settle();
    expect(made()[1].sent[0]).toMatchObject({ token: 't2', next: 'page2' });
    made()[1].reply({ type: 'page', items: cached('b', 'c') });
    expect(lib.sources().map(p => p.id)).toEqual(['a', 'b', 'c']);
    made()[1].reply({ type: 'unauthorized' });
    await settle();
    expect(made().length).toBe(2);
    expect(lib.busy()).toBe(false);
    expect(lib.progress()).toBeNull();
  });
});
