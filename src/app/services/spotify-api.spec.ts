/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { SpotifyAuth } from '../auth/spotify-auth';
import { BRIEF, PACED, request, send, SpotifyApiError } from './spotify-api';

describe('the Spotify client', () => {
  type Answer = number | Error | object;
  /** Answers for the API in turn (the last one again and again), and for renewing the sign-in. */
  let answers: Answer[];
  let renewal: number | Error;
  let asked: { token: string; init: RequestInit }[];
  const signIn = (expiresAt = Date.now() + 3_600_000) =>
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't1', refreshToken: 'r1', expiresAt }));

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    renewal = 200;
    signIn();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.includes('/api/token')) {
        if (renewal instanceof Error) throw renewal;
        return new Response(JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_in: 3600 }), { status: renewal });
      }
      asked.push({ token: (init.headers as Record<string, string>)['Authorization'].slice(7), init });
      const a = answers[Math.min(asked.length, answers.length) - 1];
      if (a instanceof Error) throw a;
      return typeof a === 'number' ? new Response('{}', { status: a }) : new Response(JSON.stringify(a));
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

  /** How it ends, given a minute. */
  const run = async <T>(p: Promise<T>) => {
    let end: { v?: T; e?: unknown } = {};
    p.then(v => (end = { v }), e => (end = { e }));
    await vi.advanceTimersByTimeAsync(60_000);
    return end;
  };
  const add = { method: 'POST', body: { uris: ['x'] } };

  it('reads again after server errors and dropped connections', async () => {
    answers = [502, new TypeError('Load failed'), { ok: 1 }];
    expect((await run(request('u'))).v).toEqual({ ok: 1 });
    expect(asked.length).toBe(3);
  });

  it('never repeats a change that may have been made', async () => {
    for (const trouble of [502, new TypeError('Load failed')]) {
      asked = [];
      answers = [trouble, { ok: 1 }];
      expect((await run(request('u', add))).e).toBeInstanceOf(Error);
      expect(asked.length).toBe(1);
    }
  });

  it('gives up on a change that gets no answer, without repeating it', async () => {
    let tries = 0;
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      tries++;
      return new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)));
    });
    expect(((await run(request('u', add))).e as Error).name).toBe('TimeoutError');
    expect(tries).toBe(1);
  });

  it('gives up on an answer whose body never comes', async () => {
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => new Response(new ReadableStream({
      start: c => init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)),
    })));
    expect(((await run(request('u'))).e as Error).name).toBe('TimeoutError');
  });

  it('repeats a change Spotify did not get to: after a rate limit, and after renewing the sign-in', async () => {
    answers = [429, 401, { ok: 1 }];
    expect((await run(request('u', add))).v).toEqual({ ok: 1 });
    expect(asked.map(a => a.token)).toEqual(['t1', 't1', 't2']);
  });

  it('leaves rate limits to the caller when paced, and says how it failed', async () => {
    answers = [429];
    const { e } = await run(request('u', {}, PACED));
    expect(e).toBeInstanceOf(SpotifyApiError);
    expect((e as SpotifyApiError).status).toBe(429);
    expect(asked.length).toBe(1);
  });

  it('renews a sign-in that has run out before asking', async () => {
    signIn(0);
    answers = [{ ok: 1 }];
    await run(request('u'));
    expect(asked.map(a => a.token)).toEqual(['t2']);
  });

  it('keeps the sign-in when Spotify cannot be reached to renew it', async () => {
    const login = vi.spyOn(SpotifyAuth, 'login').mockResolvedValue();
    signIn(0);
    renewal = new TypeError('Failed to fetch');
    expect(((await run(request('u'))).e as Error).message).toBe('Spotify unreachable');
    expect(login).not.toHaveBeenCalled();
    expect(localStorage.getItem('setlist.spotify.token')).toContain('r1');
  });

  it('signs in again when the sign-in is over, or a new one is refused as well', async () => {
    const login = vi.spyOn(SpotifyAuth, 'login').mockResolvedValue();
    signIn(0);
    renewal = 400;
    expect(await run(request('u'))).toEqual({}); // never settles: the page goes to Spotify
    expect(login).toHaveBeenCalledTimes(1);
    signIn();
    renewal = 200;
    answers = [401];
    expect(await run(request('u'))).toEqual({});
    expect(login).toHaveBeenCalledTimes(2);
  });

  it('send() never leaves the page: how it went is up to the caller (the player)', async () => {
    const login = vi.spyOn(SpotifyAuth, 'login').mockResolvedValue();
    answers = [401];
    expect((await run(send('u', {}, BRIEF))).v?.status).toBe(401);
    signIn(0);
    renewal = 400;
    expect(((await run(send('u', {}, BRIEF))).e as Error).message).toBe('Not signed in to Spotify');
    expect(login).not.toHaveBeenCalled();
  });

  it('keeps playlists out of the browser cache, and lets audio features use it', async () => {
    answers = [{ ok: 1 }];
    await run(request('https://api.spotify.com/v1/playlists/p'));
    await run(request('https://api.spotify.com/v1/audio-features?ids=a'));
    expect(asked.map(a => a.init.cache)).toEqual(['no-store', undefined]);
  });
});
