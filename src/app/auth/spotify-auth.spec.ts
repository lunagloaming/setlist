/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { OfflineError, SpotifyAuth } from './spotify-auth';

describe('SpotifyAuth.handleCallback', () => {
  const realFetch = globalThis.fetch;
  const path = location.pathname;
  beforeEach(() => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }))) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', path);
  });

  const comeBack = (layout: string | null) => {
    sessionStorage.setItem('setlist.spotify.pkce', JSON.stringify({ verifier: 'v', state: 's', layout }));
    history.replaceState(null, '', `${path}?code=c&state=s`);
    return SpotifyAuth.handleCallback();
  };

  it('puts back a layout forced in the address before signing in', async () => {
    expect(await comeBack('mobile')).toBe(true);
    expect(location.search).toBe('?mobile');
  });

  it('otherwise leaves a clean address', async () => {
    expect(await comeBack(null)).toBe(true);
    expect(location.search).toBe('');
  });

  it('counts as offline, not as a crash or a refusal, when Spotify cannot be reached or has trouble', async () => {
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    await expect(comeBack(null)).rejects.toBeInstanceOf(OfflineError);
    globalThis.fetch = (async () => new Response('{}', { status: 503 })) as typeof fetch;
    await expect(comeBack(null)).rejects.toBeInstanceOf(OfflineError);
    globalThis.fetch = (async () => new Response('{}', { status: 400 })) as typeof fetch;
    expect(await comeBack(null)).toBe(false);
  });
});

describe('SpotifyAuth.refresh', () => {
  const KEY = 'setlist.spotify.token';
  const store = (accessToken: string, refreshToken: string, expiresAt = 0) =>
    localStorage.setItem(KEY, JSON.stringify({ accessToken, refreshToken, expiresAt }));
  const stored = () => JSON.parse(localStorage.getItem(KEY)!);
  let asked: string[];
  let answer: (refreshToken: string) => Response;
  beforeEach(() => {
    asked = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const r = (init.body as URLSearchParams).get('refresh_token')!;
      asked.push(r);
      await new Promise(done => setTimeout(done, 5));
      return answer(r);
    });
    answer = () => new Response(JSON.stringify({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }));
  });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  it('uses the refresh token once, however many ask at the same time', async () => {
    store('old', 'r1');
    expect(await Promise.all([SpotifyAuth.refresh(), SpotifyAuth.refresh(), SpotifyAuth.refresh('old')])).toEqual(['ok', 'ok', 'ok']);
    expect(asked).toEqual(['r1']);
    expect(stored().refreshToken).toBe('r2');
  });

  it('keeps the sign-in when Spotify has trouble, and only then', async () => {
    store('old', 'r1');
    for (const status of [500, 503, 429]) {
      answer = () => new Response('{}', { status });
      expect(await SpotifyAuth.refresh()).toBe('network');
    }
    answer = () => new Response('{"error":"invalid_grant"}', { status: 400 });
    expect(await SpotifyAuth.refresh()).toBe('rejected');
    expect(stored().refreshToken).toBe('r1');
  });

  it("takes another tab's new sign-in when its own refresh token was already used", async () => {
    store('old', 'r1');
    answer = () => {
      store('theirs', 'r9', Date.now() + 3_600_000);
      return new Response('{"error":"invalid_grant"}', { status: 400 });
    };
    expect(await SpotifyAuth.refresh()).toBe('ok');
    expect(SpotifyAuth.accessToken()).toBe('theirs');
  });

  it('renews a token Spotify refused although it has not expired', async () => {
    store('refused', 'r1', Date.now() + 3_600_000);
    expect(await SpotifyAuth.refresh()).toBe('ok');
    expect(asked).toEqual([]);
    expect(await SpotifyAuth.refresh('refused')).toBe('ok');
    expect(SpotifyAuth.accessToken()).toBe('new');
  });
});
