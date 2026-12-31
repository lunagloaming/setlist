/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { SpotifyLibrary } from './spotify-library';
import { FeaturesReply } from './spotify-playlists';
import { Toasts } from './toasts';

/** Audio features, as the rest of Setlist sees them: through the library. */
describe('audio features', () => {
  /** Stands in for the features worker; `reply` sends what it would. */
  class FakeWorker {
    static made: FakeWorker[] = [];
    onmessage: (e: { data: FeaturesReply }) => void = () => {};
    onerror: (e: { message: string }) => void = () => {};
    sent: { token: string; high: string[]; low: string[] }[] = [];
    terminated = false;
    constructor() { FakeWorker.made.push(this); }
    postMessage(m: { token: string; high: string[]; low: string[] }): void { this.sent.push(m); }
    terminate(): void { this.terminated = true; }
    reply(data: FeaturesReply): void { this.onmessage({ data }); }
  }
  const f = { bpm: 120, key: '8A', energy: 0.5, valence: 0.6 };
  const settle = () => new Promise(r => setTimeout(r, 5));
  /** Requests for features made by the page itself, and the status they get. */
  let asked: string[];
  let status: number;

  beforeEach(() => {
    FakeWorker.made = [];
    asked = [];
    status = 200;
    localStorage.clear();
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000 }));
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/api/token')) return new Response(JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_in: 3600 }));
      if (!url.includes('/audio-features')) return new Response(JSON.stringify({ items: [], next: null, total: 0 }));
      const ids = url.split('ids=')[1].split(',');
      asked.push(ids.join());
      return new Response(JSON.stringify({ audio_features: ids.map(id =>
        (id === 'none' ? null : { id, tempo: 119.6, key: 9, mode: 0, energy: 0.5, valence: 0.6 })) }), { status });
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); TestBed.resetTestingModule(); });

  async function library() {
    TestBed.configureTestingModule({ providers: [SpotifyLibrary] });
    const lib = TestBed.inject(SpotifyLibrary);
    await settle();
    return lib;
  }

  it('asks for the rows on screen first, for playable tracks only, and not again for what it knows', async () => {
    const lib = await library();
    lib.wantFeatures(['b', 'local:x'], ['a', 'b', 'c', 'unavailable:3']);
    await settle();
    const [worker] = FakeWorker.made;
    expect(worker.sent).toEqual([{ token: 't1', high: ['b'], low: ['a', 'b', 'c'] }]);
    worker.reply({ type: 'features', records: [{ id: 'b', f }, { id: 'a' }] }); // Spotify has none for a
    expect([...lib.features()]).toEqual([['b', f]]);
    lib.wantFeatures(['b'], ['a', 'b', 'c']);
    await settle();
    expect(worker.sent[1]).toEqual({ token: 't1', high: [], low: ['c'] });
    expect(FakeWorker.made.length).toBe(1);
  });

  it('renews a refused sign-in and asks again, once per request', async () => {
    const lib = await library();
    lib.wantFeatures([], ['a']);
    await settle();
    const [worker] = FakeWorker.made;
    worker.reply({ type: 'unauthorized' });
    await settle();
    worker.reply({ type: 'unauthorized' });
    await settle();
    expect(worker.sent.map(s => s.token)).toEqual(['t1', 't2']);
  });

  it('turns itself off when Spotify refuses features, says so once, and remembers', async () => {
    const lib = await library();
    const shown = vi.spyOn(TestBed.inject(Toasts), 'show');
    lib.wantFeatures([], ['a']);
    await settle();
    FakeWorker.made[0].reply({ type: 'unavailable' });
    expect(FakeWorker.made[0].terminated).toBe(true);
    expect(lib.featuresAvailable()).toBe(false);
    await expect(lib.ensureFeatures(['a'])).rejects.toThrow("isn't providing");
    expect(shown).toHaveBeenCalledTimes(1);
    lib.wantFeatures([], ['a']);
    await settle();
    expect(FakeWorker.made.length).toBe(1);
    TestBed.resetTestingModule();
    expect((await library()).featuresAvailable()).toBe(false);
  });

  it('starts a new worker after one that broke', async () => {
    const lib = await library();
    lib.wantFeatures([], ['a']);
    await settle();
    FakeWorker.made[0].onerror({ message: 'broke' });
    lib.wantFeatures([], ['a']);
    await settle();
    expect(FakeWorker.made.map(w => w.sent.length)).toEqual([1, 1]);
  });

  it('gets what is missing at once when all are needed', async () => {
    const lib = await library();
    expect([...await lib.ensureFeatures(['a', 'none', 'local:x', 'a'])]).toEqual([['a', { ...f, bpm: 120 }]]);
    expect([...await lib.ensureFeatures(['a', 'none'])].length).toBe(1);
    expect(asked).toEqual(['a,none']);
  });

  it('is off, too, when that is refused', async () => {
    const lib = await library();
    status = 403;
    await expect(lib.ensureFeatures(['a'])).rejects.toThrow("isn't providing");
    expect(lib.featuresAvailable()).toBe(false);
  });
});
